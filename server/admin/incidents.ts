// Incidents (#287): when personal data may have leaked, or something else went wrong that a regulator or the
// organisation must hear about, an administrator or a security administrator opens an incident here. It holds:
//   - the time the organisation became aware, which starts the clock (changing it needs a reason, kept in the ledger);
//   - the rule the notice is made under, with a starting deadline the administrator can change (Saudi PDPL 72 hours;
//     UAE federal and DIFC ask for the period, which the regulations or the organisation set). These are starting
//     points to confirm with counsel, and the page says so;
//   - an owner and a second person (someone who may read incidents), both reminded at 50, 80 and 100 percent of the
//     clock through the reminders the assistant already keeps (server/resident/remind.ts delivers them, under the
//     person's own reach rule): no timer of its own. Reminders carry the reference and the clock, never the title.
//     Someone who can no longer read incidents is sent none, and a reminder that cannot be set is shown on the page
//     and kept in the timeline. The incident reads as overdue once the clock has run out;
//   - SDAIA's three stages as a checklist (notice, containment, documentation); closing needs the documentation step;
//   - a notice template in English and Arabic, filled from what the incident holds;
//   - a scoping helper that lists, as counts and ids, the people, conversations, data classes and models involved,
//     from jobs, messages, the ledger and the day-level usage counts. It never reads what a message says.
// Every step is a line in the ledger with the incident's id as its subject; that is the incident's timeline. The
// evidence file carries the timeline, the scoping results and an extract of the ledger, and names the ledger's head
// when it was made, so it can be checked against the ledger later (verifyEvidence, reusing server/ledger.ts); the
// export keeps the whole file's fingerprint in the ledger, so a file changed after export does not check.
// Sullam files nothing with a regulator.
// Mounted at /api/admin/incidents. Administrators and security administrators act; auditors read.
import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { all, get, getSetting, run, now, uid, J, hydrate } from '../db.ts';
import { config } from '../config.ts';
import { getUserById, listPeople, requirePerm, type AppEnv } from '../auth.ts';
import { can, type User } from '../policy.ts';
import { record, verifyRows } from '../ledger.ts';
import { notify } from '../notify.ts';
import { publish } from '../events.ts';
import { plainError } from '../errors.ts';
import { listConnections } from '../providers/store.ts';
import { listConnectors } from '../connectors/store.ts';
import { dayOf } from '../usage/store.ts';
import { getReminder, insertReminder, ReminderError, setReminder, whenDue } from '../resident/notices.ts';
import { TIME_ZONE } from '../resident/when.ts';
import './store.ts'; // registers the incidents table

type Bi = { en: string; ar: string };

// ---- what an incident can be ----------------------------------------------------------------------------------
export type IncidentKind = 'personal_data' | 'security' | 'ai_behaviour' | 'supplier';
export const KINDS: Record<IncidentKind, Bi> = {
  personal_data: { en: 'Personal data', ar: 'بيانات شخصية' },
  security: { en: 'Security', ar: 'أمن المعلومات' },
  ai_behaviour: { en: 'AI behaviour', ar: 'سلوك الذكاء الاصطناعي' },
  supplier: { en: 'A supplier told us', ar: 'أبلغنا مورّد' },
};

export type RegimeId = 'sa_pdpl' | 'uae_federal' | 'difc' | 'other';
export interface RegimeDef {
  name: Bi;
  /** What the rule asks, in plain words. */
  rule: Bi;
  /** The starting deadline in hours; null when the administrator must enter it. */
  hours: number | null;
  /** What to enter when there is no starting deadline. */
  ask: Bi | null;
}
export const REGIMES: Record<RegimeId, RegimeDef> = {
  sa_pdpl: {
    name: { en: 'Saudi Arabia: Personal Data Protection Law', ar: 'السعودية: نظام حماية البيانات الشخصية' },
    rule: {
      en: 'Notify SDAIA within 72 hours of becoming aware, when harm to people is likely. Facts not yet known can follow later, with the reason. Keep copies of what you sent and of the corrective actions.',
      ar: 'إبلاغ سدايا خلال 72 ساعة من العلم، متى كان الضرر على الأشخاص محتملًا. ويجوز إرسال ما لم يُعرف بعد لاحقًا مع ذكر السبب. واحتفظوا بنسخ مما أُرسل ومن الإجراءات التصحيحية.',
    },
    hours: 72,
    ask: null,
  },
  uae_federal: {
    name: { en: 'UAE federal: Decree-Law 45 of 2021', ar: 'الإمارات (اتحادي): المرسوم بقانون رقم 45 لسنة 2021' },
    rule: {
      en: 'Notify the UAE Data Office within the period its Executive Regulations set, with a description, the data protection officer’s details, the likely effects and the measures taken. Enter that period.',
      ar: 'إبلاغ مكتب الإمارات للبيانات خلال المدة التي تحددها اللائحة التنفيذية، مع وصف الحادثة وبيانات مسؤول حماية البيانات والآثار المحتملة والإجراءات المتخذة. أدخلوا تلك المدة.',
    },
    hours: null,
    ask: { en: 'The period the Executive Regulations set, in hours', ar: 'المدة التي تحددها اللائحة التنفيذية، بالساعات' },
  },
  difc: {
    name: { en: 'DIFC: Data Protection Law 2020', ar: 'مركز دبي المالي العالمي: قانون حماية البيانات 2020' },
    rule: {
      en: 'Notify the Commissioner as soon as practicable; a processor tells the controller without undue delay. Enter your own target.',
      ar: 'إبلاغ المفوّض في أقرب وقت ممكن عمليًا، وعلى المعالج إبلاغ المتحكم دون تأخير غير مبرر. أدخلوا المهلة التي تلتزمون بها داخليًا.',
    },
    hours: null,
    ask: { en: 'Your internal target, in hours', ar: 'مهلتكم الداخلية، بالساعات' },
  },
  other: {
    name: { en: 'Another rule', ar: 'قاعدة أخرى' },
    rule: { en: 'Name the rule and its deadline.', ar: 'اذكروا القاعدة ومهلتها.' },
    hours: null,
    ask: { en: 'Its deadline, in hours', ar: 'مهلتها، بالساعات' },
  },
};
export const COUNSEL: Bi = {
  en: 'These deadlines are starting points. Confirm with your legal adviser which rules apply to this incident and what they ask.',
  ar: 'هذه المهل نقطة بداية. تحققوا مع مستشاركم القانوني من القواعد التي تنطبق على هذه الحادثة وما تطلبه.',
};

/** SDAIA's three stages: notice, containment, documentation. Closing needs the documentation step. */
export const STAGES: { id: string; name: Bi; items: { id: string; text: Bi }[] }[] = [
  {
    id: 'notice',
    name: { en: 'Notice', ar: 'الإبلاغ' },
    items: [
      { id: 'facts', text: { en: 'Write down what happened: when it started, when it was found and how.', ar: 'دوّنوا ما حدث: متى بدأ، ومتى اكتُشف وكيف.' } },
      { id: 'scope', text: { en: 'Work out which people, conversations and kinds of data are involved.', ar: 'حدّدوا الأشخاص والمحادثات وأنواع البيانات المعنية.' } },
      { id: 'effects', text: { en: 'Describe the likely effects on the people involved and the risk of harm.', ar: 'صِفوا الآثار المحتملة على الأشخاص المعنيين وخطر الضرر.' } },
      { id: 'contact', text: { en: 'Name the data protection officer or the person the regulator can contact.', ar: 'سمّوا مسؤول حماية البيانات أو الشخص الذي يمكن للجهة الرقابية التواصل معه.' } },
      { id: 'notify', text: { en: 'Decide whether the regulator must be told, and send the notice yourselves if so. Sullam sends nothing to a regulator.', ar: 'قرّروا هل يجب إبلاغ الجهة الرقابية، وأرسلوا الإشعار بأنفسكم إن لزم. لا يرسل سُلّم شيئًا إلى أي جهة رقابية.' } },
      { id: 'later', text: { en: 'Send facts that were not known at first as soon as you have them, with the reason they came later.', ar: 'أرسلوا ما لم يكن معروفًا في البداية فور معرفته، مع سبب التأخير.' } },
    ],
  },
  {
    id: 'containment',
    name: { en: 'Containment', ar: 'الاحتواء' },
    items: [
      { id: 'contain', text: { en: 'Stop it: the emergency stop, turning a model connection off or removing a connected system, as needed.', ar: 'أوقفوه: بالإيقاف الطارئ، أو إيقاف ارتباط نموذج، أو إزالة نظام مرتبط، بحسب الحاجة.' } },
      { id: 'confirm', text: { en: 'Check that it has stopped and that nothing else is exposed.', ar: 'تحققوا من أنه توقف وأن لا شيء آخر مكشوف.' } },
      { id: 'people', text: { en: 'Decide whether the people affected must be told, and tell them if so.', ar: 'قرّروا هل يجب إبلاغ الأشخاص المتأثرين، وأبلغوهم إن لزم.' } },
    ],
  },
  {
    id: 'documentation',
    name: { en: 'Documentation', ar: 'التوثيق' },
    items: [{ id: 'document', text: { en: 'Keep a copy of every notice and report you sent, and write down the corrective actions taken.', ar: 'احتفظوا بنسخة من كل إشعار وتقرير أُرسل، ودوّنوا الإجراءات التصحيحية المتخذة.' } }],
  },
];
/** The documentation step: an incident cannot be closed until it is ticked. */
export const CLOSE_NEEDS = 'document';
const ITEM_IDS = new Set(STAGES.flatMap((s) => s.items.map((i) => i.id)));

/** The facts the notice is written from (SDAIA's notice fields; UAE Art. 9). */
export const NOTICE_FIELDS: { id: string; label: Bi; blank: Bi }[] = [
  { id: 'description', label: { en: 'What happened', ar: 'ما حدث' }, blank: { en: 'what happened, when it started, and how it was found', ar: 'ما حدث، ومتى بدأ، وكيف اكتُشف' } },
  { id: 'data', label: { en: 'Personal data and people involved', ar: 'البيانات الشخصية والأشخاص المعنيون' }, blank: { en: 'the kinds of personal data and about how many people', ar: 'أنواع البيانات الشخصية وعدد الأشخاص تقريبًا' } },
  { id: 'effects', label: { en: 'Likely effects', ar: 'الآثار المحتملة' }, blank: { en: 'the likely effects on the people involved', ar: 'الآثار المحتملة على الأشخاص المعنيين' } },
  { id: 'measures', label: { en: 'What we have done and will do', ar: 'ما اتخذناه وما سنتخذه' }, blank: { en: 'the measures taken and planned', ar: 'الإجراءات المتخذة والمخطط لها' } },
  { id: 'people', label: { en: 'Telling the people affected', ar: 'إبلاغ الأشخاص المتأثرين' }, blank: { en: 'whether and how the people affected were told', ar: 'هل أُبلغ الأشخاص المتأثرون وكيف' } },
  { id: 'contact', label: { en: 'Contact', ar: 'جهة التواصل' }, blank: { en: 'the data protection officer’s name, role, email and phone', ar: 'اسم مسؤول حماية البيانات ومنصبه وبريده وهاتفه' } },
];
const NOTICE_IDS = new Set(NOTICE_FIELDS.map((f) => f.id));

/** The points of the clock at which the owner and the second person are reminded. */
export const REMIND_AT = [50, 80, 100] as const;

// ---- rows ----------------------------------------------------------------------------------------------------------
interface Regime {
  id: RegimeId;
  hours: number;
  /** The rule's name, for "another rule". */
  name?: string;
}
interface Supplier {
  who: string;
  when: string;
  what: string;
}
interface Check {
  done: boolean;
  by: string;
  byName: string;
  at: string;
}
interface PlannedReminder {
  /** Empty when the reminder could not be set. */
  id: string;
  userId: string;
  pct: number;
  dueAt: string;
  /** Why it could not be set: the person already has the most reminders waiting, or something else went wrong. */
  failed?: 'full' | 'error';
}
export interface IncidentRow {
  id: string;
  ref: string;
  title: string;
  kind: IncidentKind;
  status: 'open' | 'closed';
  aware_at: string;
  regime: Regime;
  deadline_at: string;
  owner_id: string;
  second_id: string | null;
  supplier: Supplier | null;
  notice: Record<string, string> | null;
  checklist: Record<string, Check> | null;
  reminders: PlannedReminder[] | null;
  scoping: ScopeResult[] | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  closed_by: string | null;
}

export class IncidentError extends Error {
  constructor(
    public en: string,
    public ar: string,
    public status: 400 | 404 | 409 = 400,
  ) {
    super(en);
  }
}

export const getIncident = (id: string) => {
  const r = get<any>('SELECT * FROM incidents WHERE id = ?', id);
  return r ? hydrate<IncidentRow>(r) : undefined;
};
const listRows = () => all<any>('SELECT * FROM incidents ORDER BY status = \'closed\', created_at DESC LIMIT 500').map((r) => hydrate<IncidentRow>(r));

const str = (v: any, max = 200) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');
const HOUR = 3_600_000;
const MAX_HOURS = 24 * 366;

function readTime(v: any, what: Bi, at = new Date()): string {
  const t = typeof v === 'string' && v ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) throw new IncidentError(`Enter ${what.en} as a date and time.`, `أدخلوا ${what.ar} تاريخًا ووقتًا.`);
  // A few minutes of grace for a clock that runs a little ahead.
  if (t > at.getTime() + 5 * 60_000) throw new IncidentError(`${cap(what.en)} cannot be in the future.`, `لا يمكن أن يكون ${what.ar} في المستقبل.`);
  return new Date(t).toISOString();
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const AWARE: Bi = { en: 'the time you became aware', ar: 'وقت العلم' };

function readRegime(v: any, prev?: Regime): Regime {
  const id = (v?.id ?? prev?.id) as RegimeId;
  const def = REGIMES[id];
  if (!def) throw new IncidentError('Choose the rule the notice is made under.', 'اختاروا القاعدة التي يُقدَّم الإشعار بموجبها.');
  const given = v?.hours === undefined || v?.hours === null || v?.hours === '' ? undefined : Number(v.hours);
  const hours = given ?? (id === prev?.id ? prev.hours : def.hours ?? NaN);
  // At least one hour, as the message says: a fraction of an hour would round the deadline down to the awareness time.
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_HOURS)
    throw new IncidentError(def.ask ? `Enter ${def.ask.en.charAt(0).toLowerCase() + def.ask.en.slice(1)}, between 1 and ${MAX_HOURS}.` : `Enter the deadline in hours, between 1 and ${MAX_HOURS}.`, def.ask ? `أدخلوا ${def.ask.ar}، بين 1 و${MAX_HOURS}.` : `أدخلوا المهلة بالساعات، بين 1 و${MAX_HOURS}.`);
  const out: Regime = { id, hours: Math.round(hours * 100) / 100 };
  if (id === 'other') {
    const name = str(v?.name ?? prev?.name, 120);
    if (!name) throw new IncidentError('Name the rule the notice is made under.', 'اذكروا اسم القاعدة التي يُقدَّم الإشعار بموجبها.');
    out.name = name;
  }
  return out;
}

/** Being told is being aware: the organisation knew at the latest when the supplier's notice arrived. */
function notAfterSupplier(supplier: Supplier | null | undefined, awareAt: string) {
  if (supplier?.when && Date.parse(awareAt) > Date.parse(supplier.when))
    throw new IncidentError(
      'The organisation became aware no later than when the supplier told you. Leave the time you became aware empty, or set it at or before the supplier’s notice.',
      'علمت الجهة في موعد لا يتجاوز وقت إبلاغ المورّد. اتركوا وقت العلم فارغًا، أو اجعلوه عند وقت إشعار المورّد أو قبله.',
    );
}

const deadlineOf = (awareAt: string, hours: number) => new Date(Date.parse(awareAt) + hours * HOUR).toISOString();

/** Who may own an incident: someone who may act on it here. */
const mayManage = (u: User | undefined) => !!u && can(u, 'incident.manage');
/** Who may be the second person: someone who may at least read incidents. */
const mayRead = (u: User | undefined) => !!u && can(u, 'incident.read');
function readPeople(body: any, prev?: IncidentRow) {
  const ownerId = str(body.owner ?? prev?.owner_id, 80);
  const secondId = str(body.second ?? prev?.second_id ?? '', 80);
  const owner = getUserById(ownerId);
  if (!owner || owner.roles.includes('service') || !mayManage(owner))
    throw new IncidentError('Choose an owner who may act on incidents: an administrator or a security administrator.', 'اختاروا مسؤولًا عن الحادثة يجوز له التصرف فيها: مسؤول منصة أو مسؤول أمن.');
  const second = secondId ? getUserById(secondId) : undefined;
  if (!second || second.roles.includes('service'))
    throw new IncidentError('Choose a second person who is told about the deadline.', 'اختاروا شخصًا ثانيًا يُبلَّغ بالمهلة.');
  // The second person is reminded and sent a link to the incident, so they must be able to open it. Checked when
  // they are chosen, so a second person who later loses access does not block every other change to the incident:
  // from then on they are sent no reminders (planReminders, and the check when one falls due), and the page asks
  // for another second person.
  if (!mayRead(second) && second.id !== prev?.second_id)
    throw new IncidentError('Choose a second person who may read incidents: an administrator, a security administrator or an auditor.', 'اختاروا شخصًا ثانيًا يجوز له الاطلاع على الحوادث: مسؤول منصة أو مسؤول أمن أو مدقق.');
  if (second.id === owner.id) throw new IncidentError('The second person must be someone other than the owner.', 'يجب أن يكون الشخص الثاني غير المسؤول عن الحادثة.');
  return { owner, second };
}

// ---- the clock -----------------------------------------------------------------------------------------------------
export interface Clock {
  deadlineAt: string;
  hours: number;
  /** How much of the clock has gone, in percent (past 100 once overdue). */
  pct: number;
  /** Milliseconds to the deadline: negative once it has passed. For a closed incident, as it stood at closing. */
  leftMs: number;
  overdue: boolean;
  state: 'running' | 'half' | 'late' | 'overdue' | 'closed';
  /** Closed after the deadline had passed. */
  closedLate: boolean;
}
/** Where the clock stands at `at` (now, unless a check passes another time). */
export function clockOf(inc: Pick<IncidentRow, 'aware_at' | 'deadline_at' | 'status' | 'closed_at'>, at = new Date()): Clock {
  const start = Date.parse(inc.aware_at);
  const end = Date.parse(inc.deadline_at);
  const closed = inc.status === 'closed';
  const stop = closed && inc.closed_at ? Date.parse(inc.closed_at) : at.getTime();
  const total = Math.max(1, end - start);
  const pct = Math.max(0, Math.floor(((stop - start) / total) * 100));
  const leftMs = end - stop;
  const overdue = !closed && leftMs <= 0;
  const state = closed ? 'closed' : overdue ? 'overdue' : pct >= 80 ? 'late' : pct >= 50 ? 'half' : 'running';
  return { deadlineAt: inc.deadline_at, hours: Math.round((total / HOUR) * 100) / 100, pct, leftMs, overdue, state, closedLate: closed && leftMs < 0 };
}

const when = (iso: string, ar: boolean) =>
  `${new Intl.DateTimeFormat(ar ? 'ar-AE-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: TIME_ZONE }).format(new Date(iso))} (${TIME_ZONE})`;
const hoursText = (h: number) => String(Math.round(h * 100) / 100);

/**
 * The reminder's words, in the language of the person it goes to: the reference and the clock only, never the title.
 * Reminders reach the morning brief, phone pushes and the person's assistant (my_agenda), and a title describes the
 * breach (for a supplier's notice it is the supplier's own words by default).
 */
export function reminderText(inc: Pick<IncidentRow, 'ref' | 'aware_at' | 'deadline_at'>, pct: number, userId: string) {
  const ar = getUserById(userId)?.locale === 'ar';
  const h = hoursText((Date.parse(inc.deadline_at) - Date.parse(inc.aware_at)) / HOUR);
  const due = when(inc.deadline_at, ar);
  if (pct >= 100)
    return ar
      ? `الحادثة ${inc.ref} متأخرة: انتهت مهلة ${h} ساعة في ${due}. الإعدادات ← الحوادث.`
      : `Incident ${inc.ref} is overdue: the ${h}-hour clock ran out at ${due}. Settings → Incidents.`;
  return ar
    ? `الحادثة ${inc.ref}: مضى ${pct}٪ من مهلة ${h} ساعة. الموعد ${due}. الإعدادات ← الحوادث.`
    : `Incident ${inc.ref}: ${pct}% of the ${h}-hour clock has passed. Due ${due}. Settings → Incidents.`;
}

/**
 * Sets the incident's reminders again from its clock: pending ones are cancelled; each point of the clock still
 * ahead gets a reminder for the owner and the second person. If the clock has already passed a point (the awareness
 * time was set or moved back) and a person has not been reminded of it, they are reminded of the latest one now.
 * The reminders are the assistant's own (server/resident/notices.ts), delivered when due by its ticker.
 * Each reminder sends the person to the incident, so someone who can no longer read incidents (their role changed,
 * or they were removed) is sent none; the page says so. A reminder that cannot be set (the person already has the
 * most reminders waiting) is kept in the list as failed, shown on the page and written in the incident's timeline;
 * the next time the reminders are set, it is tried again.
 */
export function planReminders(inc: IncidentRow, at = new Date()) {
  const kept: PlannedReminder[] = [];
  for (const r of inc.reminders || []) {
    if (!r.id) continue; // could not be set: tried again below
    const cur = getReminder(r.id);
    if (cur?.status === 'pending') setReminder(r.id, { status: 'cancelled' });
    else if (cur && cur.status !== 'cancelled') kept.push(r); // sent or done: it happened
  }
  const out = [...kept];
  const failed: (PlannedReminder & { why: string })[] = [];
  const withheld: string[] = [];
  if (inc.status === 'open') {
    const start = Date.parse(inc.aware_at);
    const total = Date.parse(inc.deadline_at) - start;
    const people: string[] = [];
    for (const id of new Set([inc.owner_id, inc.second_id].filter(Boolean) as string[])) (mayRead(getUserById(id)) ? people : withheld).push(id);
    const passed = REMIND_AT.filter((p) => start + (total * p) / 100 <= at.getTime());
    const latest = passed[passed.length - 1];
    const add = (userId: string, pct: number, dueAt: string) => {
      try {
        const r = insertReminder({ userId, text: reminderText(inc, pct, userId), dueAt, source: 'manual' });
        out.push({ id: r.id, userId, pct, dueAt });
      } catch (e) {
        const f: PlannedReminder = { id: '', userId, pct, dueAt, failed: e instanceof ReminderError ? 'full' : 'error' };
        out.push(f);
        failed.push({ ...f, why: (e as Error).message });
      }
    };
    for (const userId of people) {
      if (latest && !kept.some((r) => r.userId === userId && r.pct >= latest)) add(userId, latest, at.toISOString());
      for (const pct of REMIND_AT) {
        const due = start + (total * pct) / 100;
        if (due > at.getTime()) add(userId, pct, new Date(due).toISOString());
      }
    }
  }
  run('UPDATE incidents SET reminders_json = ? WHERE id = ?', J(out), inc.id);
  const name = (id: string) => getUserById(id)?.name || id;
  if (withheld.length)
    systemLine(inc, 'incident.reminder_withheld', `No reminders were set for ${withheld.map(name).join(' and ')}, who can no longer read incidents. Choose someone who can.`, { people: withheld });
  if (failed.length)
    systemLine(
      inc,
      'incident.reminder_failed',
      `${failed.length === 1 ? 'A reminder' : `${failed.length} reminders`} could not be set: ${failed.map((f) => `${name(f.userId)} at ${f.pct} percent (${f.why})`).join('; ')}.`,
      { failed: failed.map((f) => ({ userId: f.userId, pct: f.pct, dueAt: f.dueAt, failed: f.failed })) },
    );
  return out;
}

/** The person was sent the incident's reminders and can no longer read incidents: the one that is due is not sent. */
whenDue((r) => {
  if (r.source !== 'manual') return false;
  const row = get<any>("SELECT * FROM incidents WHERE status = 'open' AND EXISTS (SELECT 1 FROM json_each(reminders_json) WHERE json_extract(value, '$.id') = ?)", r.id);
  if (!row || mayRead(getUserById(r.user_id))) return false;
  const inc = hydrate<IncidentRow>(row);
  const pct = inc.reminders?.find((x) => x.id === r.id)?.pct;
  systemLine(inc, 'incident.reminder_withheld', `The reminder${pct ? ` at ${pct} percent` : ''} for ${getUserById(r.user_id)?.name || r.user_id} was not sent: they can no longer read incidents. Choose someone who can.`, { people: [r.user_id], reminder: r.id, pct: pct ?? null });
  return true;
});

// ---- the record ------------------------------------------------------------------------------------------------------
function ledgerLine(me: User, inc: Pick<IncidentRow, 'id' | 'ref'>, action: string, summary: string, data: any = {}) {
  return record({ actor: me.id, actorType: 'user', action, subject: inc.id, summary: `${me.name}: ${inc.ref}: ${summary}`, data: { incident: inc.id, ref: inc.ref, ...data } });
}
/** What Sullam itself found about the incident's reminders, in its timeline. */
function systemLine(inc: Pick<IncidentRow, 'id' | 'ref'>, action: string, summary: string, data: any = {}) {
  return record({ actor: 'system', actorType: 'system', action, subject: inc.id, summary: `${inc.ref}: ${summary}`, data: { incident: inc.id, ref: inc.ref, ...data } });
}
/** The reminders the incident set that exist: one that could not be set has no id. */
const reminderIds = (inc: IncidentRow) => (inc.reminders || []).map((r) => r.id).filter(Boolean);

/** The incident's timeline: its own ledger lines, and the lines of the reminders it set. */
export function timelineOf(inc: IncidentRow) {
  const ids = reminderIds(inc);
  const rows = all<any>(
    `SELECT * FROM ledger WHERE (subject = ? AND action LIKE 'incident.%')${ids.length ? ` OR (action = 'reminder.sent' AND subject IN (${ids.map(() => '?').join(',')}))` : ''} ORDER BY seq`,
    inc.id,
    ...ids,
  );
  return rows.map((r) => {
    const h = hydrate<any>(r);
    return { seq: h.seq, at: h.at, actor: h.actor, actorName: personOf(h.actor)?.name || null, action: h.action, summary: h.summary, data: h.data };
  });
}

const personOf = (id: string | null | undefined) => {
  const u = id ? getUserById(id) : undefined;
  return u ? { id: u.id, name: u.name, name_ar: u.name_ar || null } : null;
};

export function viewOf(inc: IncidentRow, at = new Date()) {
  return {
    id: inc.id,
    ref: inc.ref,
    title: inc.title,
    kind: inc.kind,
    status: inc.status,
    awareAt: inc.aware_at,
    regime: inc.regime,
    deadlineAt: inc.deadline_at,
    owner: personOf(inc.owner_id),
    second: personOf(inc.second_id),
    // Whether each can still do what they were chosen for: the page asks for someone else when not.
    access: { ownerCanAct: mayManage(getUserById(inc.owner_id)), secondCanRead: !inc.second_id || mayRead(getUserById(inc.second_id)) },
    supplier: inc.supplier,
    notice: inc.notice || {},
    checklist: inc.checklist || {},
    reminders: (inc.reminders || []).map((r) => ({ ...r, status: r.failed ? 'failed' : getReminder(r.id)?.status || 'gone', person: personOf(r.userId) })),
    scoping: inc.scoping || [],
    createdBy: personOf(inc.created_by),
    createdAt: inc.created_at,
    closedAt: inc.closed_at,
    closedBy: personOf(inc.closed_by),
    clock: clockOf(inc, at),
  };
}

// ---- opening and changing --------------------------------------------------------------------------------------------
export function openIncident(me: User, body: any, at = new Date()) {
  const kind = body.kind as IncidentKind;
  if (!KINDS[kind]) throw new IncidentError('Choose what kind of incident this is.', 'اختاروا نوع الحادثة.');
  let supplier: Supplier | null = null;
  if (kind === 'supplier') {
    const s = body.supplier || {};
    supplier = { who: str(s.who, 200), when: s.when ? readTime(s.when, { en: 'when the supplier told you', ar: 'وقت إبلاغ المورّد' }, at) : '', what: str(s.what, 4000) };
    if (!supplier.who || !supplier.when || !supplier.what) throw new IncidentError('Record the supplier’s notice: who told you, when, and what they said.', 'سجّلوا إشعار المورّد: من أبلغكم، ومتى، وماذا قال.');
  }
  const title = str(body.title, 160) || (supplier ? `${supplier.who}: ${supplier.what}`.slice(0, 160) : '');
  if (!title) throw new IncidentError('Give the incident a short title.', 'اكتبوا عنوانًا قصيرًا للحادثة.');
  // The clock starts when the organisation became aware: for a supplier's notice, when it arrived, unless told otherwise.
  const awareAt = readTime(body.awareAt || supplier?.when, AWARE, at);
  notAfterSupplier(supplier, awareAt);
  const regime = readRegime(body.regime);
  const { owner, second } = readPeople(body);
  const n = (get<{ n: number }>('SELECT COUNT(*) AS n FROM incidents')?.n || 0) + 1;
  const inc: IncidentRow = {
    id: uid('inc_'),
    ref: `INC-${String(n).padStart(4, '0')}`,
    title,
    kind,
    status: 'open',
    aware_at: awareAt,
    regime,
    deadline_at: deadlineOf(awareAt, regime.hours),
    owner_id: owner.id,
    second_id: second.id,
    supplier,
    notice: {},
    checklist: {},
    reminders: [],
    scoping: [],
    created_by: me.id,
    created_at: at.toISOString(),
    updated_at: at.toISOString(),
    closed_at: null,
    closed_by: null,
  };
  run(
    'INSERT INTO incidents (id, ref, title, kind, status, aware_at, regime_json, deadline_at, owner_id, second_id, supplier_json, notice_json, checklist_json, reminders_json, scoping_json, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    inc.id, inc.ref, inc.title, inc.kind, inc.status, inc.aware_at, J(inc.regime), inc.deadline_at, inc.owner_id, inc.second_id, J(supplier), J({}), J({}), J([]), J([]), me.id, inc.created_at, inc.updated_at,
  );
  ledgerLine(me, inc, 'incident.opened', `opened "${title}" (${KINDS[kind].en}). Aware ${awareAt}; ${REGIMES[regime.id].name.en}${regime.name ? ` (${regime.name})` : ''}, ${hoursText(regime.hours)} hours, due ${inc.deadline_at}. Owner ${owner.name}; second person ${second.name}.`, {
    kind,
    title,
    awareAt,
    regime,
    deadlineAt: inc.deadline_at,
    owner: owner.id,
    second: second.id,
    supplier,
  });
  planReminders(inc, at);
  for (const u of [owner, second]) {
    const ar = u.locale === 'ar';
    notify(u.id, {
      kind: 'info',
      // The reference only: like the reminders, this reaches pushes and the morning brief.
      title: ar ? `فُتحت الحادثة ${inc.ref}` : `Incident ${inc.ref} opened`,
      body: ar
        ? `فتحها ${me.name_ar || me.name}. ستُذكَّرون عند 50 و80 و100 بالمئة من مهلة ${hoursText(regime.hours)} ساعة، وموعدها ${when(inc.deadline_at, true)}.`
        : `${me.name} opened it. You will be reminded at 50, 80 and 100 percent of the ${hoursText(regime.hours)}-hour clock, due ${when(inc.deadline_at, false)}.`,
      href: `#/settings/incidents?id=${inc.id}`,
      push: true,
      data: { incident: inc.id },
    });
  }
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

const mustBeOpen = (inc: IncidentRow) => {
  if (inc.status !== 'open') throw new IncidentError('This incident is closed.', 'هذه الحادثة مغلقة.', 409);
};

/** Title, owner, second person, the rule and its deadline, and the facts for the notice. Not the awareness time. */
export function changeIncident(me: User, inc: IncidentRow, body: any, at = new Date()) {
  mustBeOpen(inc);
  if (body.awareAt !== undefined) throw new IncidentError('Change the time you became aware on its own, with a reason.', 'غيّروا وقت العلم وحده، مع ذكر السبب.');
  const next = { ...inc };
  const parts: string[] = [];
  if (body.title !== undefined) {
    const t = str(body.title, 160);
    if (!t) throw new IncidentError('Give the incident a short title.', 'اكتبوا عنوانًا قصيرًا للحادثة.');
    if (t !== inc.title) (next.title = t), parts.push(`title "${t}"`);
  }
  if (body.owner !== undefined || body.second !== undefined) {
    const { owner, second } = readPeople(body, inc);
    if (owner.id !== inc.owner_id) (next.owner_id = owner.id), parts.push(`owner ${owner.name}`);
    if (second.id !== inc.second_id) (next.second_id = second.id), parts.push(`second person ${second.name}`);
  }
  if (body.regime !== undefined) {
    const regime = readRegime(body.regime, inc.regime);
    if (JSON.stringify(regime) !== JSON.stringify(inc.regime)) {
      next.regime = regime;
      next.deadline_at = deadlineOf(inc.aware_at, regime.hours);
      parts.push(`${REGIMES[regime.id].name.en}${regime.name ? ` (${regime.name})` : ''}, ${hoursText(regime.hours)} hours, due ${next.deadline_at}`);
    }
  }
  const noticeChanged: string[] = [];
  if (body.notice && typeof body.notice === 'object') {
    const notice = { ...(inc.notice || {}) };
    for (const [k, v] of Object.entries(body.notice)) {
      if (!NOTICE_IDS.has(k)) continue;
      const t = str(v, 4000);
      if ((notice[k] || '') !== t) (notice[k] = t), noticeChanged.push(k);
    }
    if (noticeChanged.length) (next.notice = notice), parts.push(`the notice's ${noticeChanged.join(', ')}`);
  }
  if (!parts.length) return inc;
  next.updated_at = at.toISOString();
  run(
    'UPDATE incidents SET title = ?, owner_id = ?, second_id = ?, regime_json = ?, deadline_at = ?, notice_json = ?, updated_at = ? WHERE id = ?',
    next.title, next.owner_id, next.second_id, J(next.regime), next.deadline_at, J(next.notice), next.updated_at, inc.id,
  );
  ledgerLine(me, inc, 'incident.changed', `changed ${parts.join('; ')}.`, {
    before: { title: inc.title, owner: inc.owner_id, second: inc.second_id, regime: inc.regime, deadlineAt: inc.deadline_at },
    after: { title: next.title, owner: next.owner_id, second: next.second_id, regime: next.regime, deadlineAt: next.deadline_at },
    notice: noticeChanged.length ? Object.fromEntries(noticeChanged.map((k) => [k, next.notice![k]])) : undefined,
  });
  // The people and the clock decide the reminders. The title is not in their words.
  const fresh = getIncident(inc.id)!;
  if (next.owner_id !== inc.owner_id || next.second_id !== inc.second_id || next.deadline_at !== inc.deadline_at) planReminders(fresh, at);
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

/** The awareness time starts the clock, so a change needs a reason, and both times are kept in the ledger. */
export function changeAwareness(me: User, inc: IncidentRow, body: any, at = new Date()) {
  mustBeOpen(inc);
  const reason = str(body.reason, 500);
  const awareAt = readTime(body.awareAt, AWARE, at);
  if (awareAt === inc.aware_at) return inc;
  notAfterSupplier(inc.supplier, awareAt);
  if (!reason) throw new IncidentError('Say why the time you became aware changes. It moves the deadline, so the reason is kept with the incident.', 'اذكروا سبب تغيير وقت العلم. فهو يغيّر المهلة، لذلك يُحفظ السبب مع الحادثة.');
  const deadline = deadlineOf(awareAt, inc.regime.hours);
  run('UPDATE incidents SET aware_at = ?, deadline_at = ?, updated_at = ? WHERE id = ?', awareAt, deadline, at.toISOString(), inc.id);
  ledgerLine(me, inc, 'incident.aware_changed', `moved the time the organisation became aware from ${inc.aware_at} to ${awareAt}, so the notice is now due ${deadline}. Reason: ${reason}`, {
    before: { awareAt: inc.aware_at, deadlineAt: inc.deadline_at },
    after: { awareAt, deadlineAt: deadline },
    reason,
  });
  const fresh = getIncident(inc.id)!;
  planReminders(fresh, at);
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

export function tick(me: User, inc: IncidentRow, body: any, at = new Date()) {
  mustBeOpen(inc);
  const item = String(body.item || '');
  if (!ITEM_IDS.has(item)) throw new IncidentError('There is no such step on the checklist.', 'لا توجد خطوة بهذا الاسم في قائمة التحقق.');
  const done = body.done !== false;
  const list = { ...(inc.checklist || {}) };
  if (!!list[item]?.done === done) return inc;
  list[item] = { done, by: me.id, byName: me.name, at: at.toISOString() };
  run('UPDATE incidents SET checklist_json = ?, updated_at = ? WHERE id = ?', J(list), at.toISOString(), inc.id);
  const text = STAGES.flatMap((s) => s.items).find((i) => i.id === item)!.text.en;
  ledgerLine(me, inc, 'incident.checked', `${done ? 'ticked' : 'unticked'} "${text}"`, { item, done });
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

/** An action taken or a fact learned, in the incident's timeline. */
export function addNote(me: User, inc: IncidentRow, body: any) {
  mustBeOpen(inc);
  const text = str(body.text, 2000);
  if (!text) throw new IncidentError('Write what was done or learned.', 'اكتبوا ما تم أو ما عُرف.');
  ledgerLine(me, inc, 'incident.noted', text, { text });
  run('UPDATE incidents SET updated_at = ? WHERE id = ?', now(), inc.id);
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

export function closeIncident(me: User, inc: IncidentRow, body: any, at = new Date()) {
  mustBeOpen(inc);
  if (!inc.checklist?.[CLOSE_NEEDS]?.done)
    throw new IncidentError('Tick the documentation step before closing: keep a copy of every notice and report you sent, and write down the corrective actions.', 'علّموا خطوة التوثيق قبل الإغلاق: احتفظوا بنسخة من كل إشعار وتقرير أُرسل، ودوّنوا الإجراءات التصحيحية.', 409);
  const note = str(body.note, 2000);
  const clock = clockOf(inc, at);
  run("UPDATE incidents SET status = 'closed', closed_at = ?, closed_by = ?, updated_at = ? WHERE id = ?", at.toISOString(), me.id, at.toISOString(), inc.id);
  ledgerLine(me, inc, 'incident.closed', `closed it${clock.overdue ? ', after the deadline had passed' : ''}${note ? `: ${note}` : '.'}`, { note, overdue: clock.overdue, deadlineAt: inc.deadline_at });
  const closed = getIncident(inc.id)!;
  planReminders(closed, at); // cancels what was still to come
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

/** Sets the reminders again, after one could not be set and the person has since made room for it. */
export function remindAgain(me: User, inc: IncidentRow, at = new Date()) {
  mustBeOpen(inc);
  const missing = (inc.reminders || []).filter((r) => r.failed).length;
  ledgerLine(me, inc, 'incident.reminders_set', `set the reminders again${missing ? `; ${missing} could not be set before` : ''}.`, { missing });
  run('UPDATE incidents SET updated_at = ? WHERE id = ?', at.toISOString(), inc.id);
  planReminders(inc, at);
  publish('global', 'incidents.changed', { id: inc.id });
  return getIncident(inc.id)!;
}

// ---- scoping -----------------------------------------------------------------------------------------------------------
export interface ScopeInput {
  connectionId?: string | null;
  connectorId?: string | null;
  userId?: string | null;
  from: string;
  to: string;
}
export interface ScopeResult {
  at: string;
  by: string;
  filter: { connectionId: string | null; connection: string | null; connectorId: string | null; connector: string | null; userId: string | null; from: string; to: string };
  counts: { people: number; conversations: number; jobs: number; answers: number; records: number; calls: number };
  people: { id: string; name: string | null; name_ar: string | null; from: string[] }[];
  conversations: { id: string; userId: string | null; jobs: number; answers: number; first: string; last: string }[];
  dataClasses: Record<string, number>;
  models: { model: string; kind: string; jobs: number; answers: number }[];
  /** Day-level only: requests per day, person and model (usage_days). */
  usage: { day: string; userId: string; model: string; requests: number }[];
  records: string[];
  truncated: boolean;
  notes: Bi[];
}
const SCOPE_MAX = 5000;
const SCOPE_DAYS = 400;
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');
const chunks = <T,>(list: T[], n = 500) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

function readWindow(v: ScopeInput) {
  const parse = (s: any, end: boolean) => {
    if (typeof s !== 'string' || !s) return NaN;
    // A day on its own is the whole day, on this computer's clock.
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T${end ? '23:59:59.999' : '00:00:00.000'}`).getTime();
    return Date.parse(s);
  };
  const from = parse(v.from, false);
  const to = parse(v.to, true);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new IncidentError('Choose the first and the last day to look at.', 'اختاروا اليوم الأول واليوم الأخير للبحث.');
  if (to < from) throw new IncidentError('The last day comes before the first.', 'اليوم الأخير يسبق اليوم الأول.');
  if (to - from > SCOPE_DAYS * 86_400_000) throw new IncidentError(`Look at ${SCOPE_DAYS} days at most.`, `ابحثوا في ${SCOPE_DAYS} يومًا على الأكثر.`);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * Who and what a connection, a connected system, a person or a time window touched, as counts and ids. It reads
 * jobs (person, conversation, data class, model), the model each answer recorded (messages.model_json: never the
 * message's own text, nor a conversation's title, which is often its first words), the ledger's calls to connected
 * systems, and the day-level usage counts. Nothing it returns says what anyone wrote.
 */
export function scope(input: ScopeInput, by: string): ScopeResult {
  const { from, to } = readWindow(input);
  const connectionId = str(input.connectionId, 80) || null;
  const connectorId = str(input.connectorId, 120) || null;
  const userId = str(input.userId, 80) || null;
  const conn = connectionId ? listConnections(false, 'all').find((c) => c.id === connectionId) : null;
  if (connectionId && !conn) throw new IncidentError('That model connection was not found.', 'لم يُعثر على ارتباط النموذج هذا.', 404);
  const connector = connectorId ? listConnectors().find((c) => c.id === connectorId) : null;
  if (connectorId && !connector) throw new IncidentError('That connected system was not found.', 'لم يُعثر على النظام المرتبط هذا.', 404);
  if (userId && !getUserById(userId)) throw new IncidentError('That person was not found.', 'لم يُعثر على هذا الشخص.', 404);
  let truncated = false;

  // The model names that send to the connection, as it is set up now.
  const aliasIds = connectionId ? all<{ id: string }>('SELECT id FROM aliases WHERE connection_id = ?', connectionId).map((r) => r.id) : [];

  // 1. Jobs in the window.
  const jw = ['j.created_at >= ?', 'j.created_at <= ?'];
  const jp: any[] = [from, to];
  if (connectionId) {
    jw.push(aliasIds.length ? `json_extract(j.alias_json, '$.id') IN (${placeholders(aliasIds.length)})` : '0');
    jp.push(...aliasIds);
  }
  if (connectorId) {
    jw.push("j.id IN (SELECT job_id FROM ledger WHERE action IN ('system.called', 'system.failed') AND job_id IS NOT NULL AND json_extract(data_json, '$.connector') = ? AND at >= ? AND at <= ?)");
    jp.push(connectorId, from, to);
  }
  if (userId) (jw.push('j.user_id = ?'), jp.push(userId));
  const jobs = all<{ id: string; thread_id: string | null; user_id: string; data_class: string | null; model: string | null; kind: string | null; created_at: string }>(
    `SELECT j.id, j.thread_id, j.user_id, j.data_class, json_extract(j.alias_json, '$.model') AS model, json_extract(j.alias_json, '$.kind') AS kind, j.created_at FROM jobs j WHERE ${jw.join(' AND ')} ORDER BY j.created_at LIMIT ?`,
    ...jp,
    SCOPE_MAX + 1,
  );
  if (jobs.length > SCOPE_MAX) (truncated = true), jobs.pop();

  // 2. Answers in the window, by the model each recorded. Only the columns named here are read.
  let answers: { thread_id: string; job_id: string | null; user_id: string | null; model: string | null; kind: string | null; created_at: string }[] = [];
  if (!connectorId && (!connectionId || aliasIds.length)) {
    const mw = ["m.role = 'assistant'", 'm.created_at >= ?', 'm.created_at <= ?', 'm.model_json IS NOT NULL'];
    const mp: any[] = [from, to];
    if (connectionId) (mw.push(`json_extract(m.model_json, '$.id') IN (${placeholders(aliasIds.length)})`), mp.push(...aliasIds));
    if (userId) (mw.push('t.user_id = ?'), mp.push(userId));
    answers = all(
      `SELECT m.thread_id, m.job_id, t.user_id, json_extract(m.model_json, '$.model') AS model, json_extract(m.model_json, '$.kind') AS kind, m.created_at FROM messages m LEFT JOIN threads t ON t.id = m.thread_id WHERE ${mw.join(' AND ')} ORDER BY m.created_at LIMIT ?`,
      ...mp,
      SCOPE_MAX + 1,
    );
    if (answers.length > SCOPE_MAX) (truncated = true), answers.pop();
  }

  // 3. Calls to a connected system: records it touched, and the people who made them.
  let calls: { by: string; by_type: string; record_id: string | null }[] = [];
  if (connectorId) {
    calls = all('SELECT by, by_type, record_id FROM connector_calls WHERE connector = ? AND at >= ? AND at <= ? LIMIT ?', connectorId, from, to, SCOPE_MAX + 1);
    if (calls.length > SCOPE_MAX) (truncated = true), calls.pop();
    if (userId) calls = calls.filter((c) => c.by === userId);
  }

  // 4. Day-level usage: requests per day, person and model, for the connection or the person.
  let usage: ScopeResult['usage'] = [];
  if (!connectorId) {
    const uw = ['day >= ?', 'day <= ?'];
    const up: any[] = [dayOf(new Date(from)), dayOf(new Date(to))];
    if (connectionId) (uw.push('account = ?'), up.push(connectionId));
    if (userId) (uw.push('user_id = ?'), up.push(userId));
    usage = all<any>(`SELECT day, user_id AS userId, model, SUM(requests) AS requests FROM usage_days WHERE ${uw.join(' AND ')} GROUP BY day, user_id, model ORDER BY day, user_id LIMIT ?`, ...up, SCOPE_MAX + 1);
    if (usage.length > SCOPE_MAX) (truncated = true), usage.pop();
  }

  // People, conversations, data classes, models.
  const people = new Map<string, Set<string>>();
  const seen = (id: string | null | undefined, how: string) => id && (people.get(id) || people.set(id, new Set()).get(id)!).add(how);
  const threads = new Map<string, ScopeResult['conversations'][number]>();
  const thread = (id: string | null, userId: string | null, at: string) => {
    if (!id) return null;
    let t = threads.get(id);
    if (!t) threads.set(id, (t = { id, userId, jobs: 0, answers: 0, first: at, last: at }));
    if (at < t.first) t.first = at;
    if (at > t.last) t.last = at;
    t.userId ||= userId;
    return t;
  };
  const models = new Map<string, ScopeResult['models'][number]>();
  const model = (name: string | null, kind: string | null) => {
    const key = `${kind || ''}\u0000${name || ''}`;
    let m = models.get(key);
    if (!m) models.set(key, (m = { model: name || 'unknown', kind: kind || 'unknown', jobs: 0, answers: 0 }));
    return m;
  };
  const jobIds = new Set<string>();
  for (const j of jobs) {
    jobIds.add(j.id);
    seen(j.user_id, 'work');
    const t = thread(j.thread_id, j.user_id, j.created_at);
    if (t) t.jobs++;
    model(j.model, j.kind).jobs++;
  }
  for (const m of answers) {
    if (m.job_id) jobIds.add(m.job_id);
    seen(m.user_id, 'answers');
    const t = thread(m.thread_id, m.user_id, m.created_at);
    if (t) t.answers++;
    model(m.model, m.kind).answers++;
  }
  for (const c of calls) if (c.by_type === 'user') seen(c.by, 'calls');
  for (const u of usage) seen(u.userId, 'usage');
  const dataClasses: Record<string, number> = {};
  for (const part of chunks([...jobIds]))
    for (const r of all<{ c: string | null; n: number }>(`SELECT data_class AS c, COUNT(*) AS n FROM jobs WHERE id IN (${placeholders(part.length)}) GROUP BY data_class`, ...part))
      dataClasses[r.c || 'unknown'] = (dataClasses[r.c || 'unknown'] || 0) + r.n;
  const records = [...new Set(calls.map((c) => c.record_id).filter(Boolean) as string[])];

  const notes: Bi[] = [
    { en: 'Counts and ids only: no message text, conversation titles or file contents.', ar: 'أعداد ومعرّفات فقط: لا نص لأي رسالة ولا عناوين محادثات ولا محتوى ملفات.' },
  ];
  if (connectionId)
    notes.push({
      en: 'Conversations are matched by the model name each answer and each piece of work recorded, and the connection that name sends to now. A model name moved to another connection since then is not followed. Sullam keeps no record of each request sent to a connection, so whole conversations are listed.',
      ar: 'تُطابَق المحادثات باسم النموذج الذي سجّلته كل إجابة وكل عمل، والارتباط الذي يُرسل إليه ذلك الاسم الآن. ولا يُتتبَّع اسم نموذج نُقل إلى ارتباط آخر بعد ذلك. ولا يحتفظ سُلّم بسجل لكل طلب أُرسل إلى ارتباط، لذلك تُدرج المحادثات كاملة.',
    });
  if (usage.length)
    notes.push({
      en: 'Usage counts are kept per day, person and model only. Someone listed from them used it at some time on that day, not necessarily inside the window’s hours.',
      ar: 'تُحفظ أعداد الاستخدام لكل يوم وشخص ونموذج فقط. فمن يظهر منها استخدمه في وقت ما من ذلك اليوم، وليس بالضرورة ضمن ساعات النطاق.',
    });
  if (connectorId)
    notes.push({
      en: 'Calls to a connected system are matched from the activity record. A call made by a workflow, outside a conversation, lists the record it touched rather than a person.',
      ar: 'تُطابَق الطلبات إلى النظام المرتبط من سجل النشاط. والطلب الذي يقوم به مسار عمل خارج أي محادثة يُدرج السجل الذي تناوله بدلًا من شخص.',
    });
  if (truncated) notes.push({ en: `More than ${SCOPE_MAX} rows matched; narrow the window to see them all.`, ar: `تطابق أكثر من ${SCOPE_MAX} صف؛ ضيّقوا النطاق لرؤيتها كلها.` });

  const peopleList = [...people.entries()].map(([id, how]) => {
    const p = personOf(id);
    return { id, name: p?.name || null, name_ar: p?.name_ar || null, from: [...how] };
  });
  const conversations = [...threads.values()].sort((a, b) => a.first.localeCompare(b.first));
  return {
    at: now(),
    by,
    filter: { connectionId, connection: conn?.name || null, connectorId, connector: connector?.name.en || null, userId, from, to },
    counts: { people: peopleList.length, conversations: conversations.length, jobs: jobIds.size, answers: answers.length, records: records.length, calls: calls.length },
    people: peopleList,
    conversations,
    dataClasses,
    models: [...models.values()],
    usage,
    records,
    truncated,
    notes,
  };
}

const KEEP_SCOPES = 10;
export function saveScope(me: User, inc: IncidentRow, input: ScopeInput) {
  const result = scope(input, me.id);
  const list = [result, ...(inc.scoping || [])].slice(0, KEEP_SCOPES);
  run('UPDATE incidents SET scoping_json = ?, updated_at = ? WHERE id = ?', J(list), now(), inc.id);
  const f = result.filter;
  const what = [f.connection && `connection ${f.connection}`, f.connector && `connected system ${f.connector}`, f.userId && `person ${personOf(f.userId)?.name || f.userId}`].filter(Boolean).join(', ') || 'everything';
  ledgerLine(me, inc, 'incident.scoped', `looked at ${what} from ${f.from} to ${f.to}: ${result.counts.people} people, ${result.counts.conversations} conversations, ${result.counts.jobs} pieces of work.`, { filter: f, counts: result.counts, dataClasses: result.dataClasses, truncated: result.truncated });
  publish('global', 'incidents.changed', { id: inc.id });
  return result;
}

// ---- the notice template ---------------------------------------------------------------------------------------------
export function noticeTemplate(inc: IncidentRow): Bi {
  const b = getSetting<{ orgName?: string; orgName_ar?: string }>('branding', {}) || {};
  const org = { en: b.orgName || config.tenant.name, ar: b.orgName_ar || config.tenant.name_ar || b.orgName || config.tenant.name };
  const regime = REGIMES[inc.regime.id];
  const regimeName = (l: 'en' | 'ar') => `${regime.name[l]}${inc.regime.name ? ` (${inc.regime.name})` : ''}`;
  const notice = inc.notice || {};
  const field = (id: string, l: 'en' | 'ar') => {
    const f = NOTICE_FIELDS.find((x) => x.id === id)!;
    return notice[id]?.trim() || (l === 'en' ? `[To be completed: ${f.blank.en}]` : `[يُستكمل: ${f.blank.ar}]`);
  };
  const last = inc.scoping?.[0];
  const scoped = (l: 'en' | 'ar') => {
    if (!last) return '';
    const classes = Object.entries(last.dataClasses).map(([c, n]) => `${c} ${n}`).join(', ');
    const day = last.at.slice(0, 10);
    return l === 'en'
      ? `\n\nFrom Sullam's own records (worked out on ${day}): ${last.counts.people} people and ${last.counts.conversations} conversations${classes ? `; data classes: ${classes}` : ''}.`
      : `\n\nمن سجلات سُلّم نفسه (حُسبت في ${day}): ${last.counts.people} شخصًا و${last.counts.conversations} محادثة${classes ? `؛ تصنيفات البيانات: ${classes}` : ''}.`;
  };
  const s = inc.supplier;
  const en = `# Notice of a personal data incident (draft)

- Organisation: ${org.en}
- Our reference: ${inc.ref}
- Made under: ${regimeName('en')}
- Kind of incident: ${KINDS[inc.kind].en}
- We became aware: ${when(inc.aware_at, false)}
- Notice due by: ${when(inc.deadline_at, false)}${s ? `\n- Reported to us by: ${s.who}, ${when(s.when, false)}` : ''}

## What happened
${field('description', 'en')}

## Personal data and people involved
${field('data', 'en')}${scoped('en')}

## Likely effects
${field('effects', 'en')}

## What we have done and will do
${field('measures', 'en')}

## Telling the people affected
${field('people', 'en')}

## Contact
${field('contact', 'en')}

Facts not yet known will be sent as soon as we have them, with the reason for the delay.`;
  const ar = `# إشعار بحادثة تمس البيانات الشخصية (مسودة)

- الجهة: ${org.ar}
- مرجعنا: ${inc.ref}
- بموجب: ${regimeName('ar')}
- نوع الحادثة: ${KINDS[inc.kind].ar}
- وقت علمنا بها: ${when(inc.aware_at, true)}
- آخر موعد للإشعار: ${when(inc.deadline_at, true)}${s ? `\n- أبلغنا بها: ${s.who}، ${when(s.when, true)}` : ''}

## ما حدث
${field('description', 'ar')}

## البيانات الشخصية والأشخاص المعنيون
${field('data', 'ar')}${scoped('ar')}

## الآثار المحتملة
${field('effects', 'ar')}

## ما اتخذناه وما سنتخذه
${field('measures', 'ar')}

## إبلاغ الأشخاص المتأثرين
${field('people', 'ar')}

## جهة التواصل
${field('contact', 'ar')}

سنرسل ما لم يُعرف بعد فور معرفته، مع ذكر سبب التأخير.`;
  return { en, ar };
}

// ---- the evidence file ---------------------------------------------------------------------------------------------------
export const EVIDENCE_KIND = 'sullam.incident-evidence';
/** The existing controls whose use during an incident belongs in its evidence. */
const CONTROL_ACTIONS = [
  "action LIKE 'emergency.%'",
  "action LIKE 'models.connection.%'",
  // Moving a model name sends its work to another connection; the model rules decide whether personal accounts may be used.
  "action LIKE 'models.alias.%'",
  "action = 'models.policy.changed'",
  "action IN ('system.connected', 'system.reconnected', 'system.changed', 'system.disconnected')",
];
const LEDGER_COLUMNS = 'seq, at, actor, actor_type, action, subject, desk_id, job_id, summary, data_json, prev_hash, hash';

/** The ledger lines that belong in the incident's evidence, whole, so each can be checked on its own. */
function ledgerExtract(inc: IncidentRow, headSeq: number) {
  const ids = reminderIds(inc);
  const until = inc.closed_at || now();
  return all<any>(
    `SELECT ${LEDGER_COLUMNS} FROM ledger WHERE seq <= ? AND ((subject = ? AND action LIKE 'incident.%')${ids.length ? ` OR (action = 'reminder.sent' AND subject IN (${placeholders(ids.length)}))` : ''} OR (at >= ? AND at <= ? AND (${CONTROL_ACTIONS.join(' OR ')}))) ORDER BY seq`,
    headSeq,
    inc.id,
    ...ids,
    inc.aware_at,
    until,
  );
}

/**
 * The evidence file: the incident, its timeline, the checklist, the scoping results and the notice template, with
 * the ledger lines behind them and the ledger's head when it was made. The chain up to that head is checked as it
 * is made; verifyEvidence checks the file against the ledger later.
 */
export function exportEvidence(me: User, inc: IncidentRow) {
  const head = get<{ seq: number; hash: string }>('SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1') || { seq: 0, hash: '0'.repeat(64) };
  const chain = verifyRows(all<any>(`SELECT ${LEDGER_COLUMNS} FROM ledger WHERE seq <= ? ORDER BY seq`, head.seq));
  const lines = ledgerExtract(inc, head.seq);
  const file = {
    kind: EVIDENCE_KIND,
    version: 1,
    generatedAt: now(),
    generatedBy: { id: me.id, name: me.name },
    note: {
      en: 'Made by Sullam for the organisation’s own records. Sullam files nothing with a regulator.',
      ar: 'أعدّه سُلّم لسجلات الجهة نفسها. لا يرفع سُلّم شيئًا إلى أي جهة رقابية.',
    },
    incident: viewOf(inc),
    checklist: STAGES.map((s) => ({ stage: s.id, name: s.name, items: s.items.map((i) => ({ id: i.id, text: i.text, ...(inc.checklist?.[i.id] || { done: false }) })) })),
    timeline: timelineOf(inc),
    scoping: inc.scoping || [],
    noticeTemplate: noticeTemplate(inc),
    ledger: { head: { seq: head.seq, hash: head.hash }, chain: { ok: chain.ok, checked: chain.checked, brokenAt: chain.brokenAt ?? null }, lines },
  };
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(file)).digest('hex');
  ledgerLine(me, inc, 'incident.exported', `exported the evidence file (${lines.length} ledger lines, up to entry ${head.seq}).`, { head, lines: lines.length, chainOk: chain.ok, sha256 });
  return file;
}

export interface EvidenceCheck {
  ok: boolean;
  incident: string | null;
  head: { seq: number; hash: string } | null;
  lines: number;
  problems: Bi[];
}
/**
 * Checks an evidence file against this ledger: the head it names is still there with the same hash, the chain up to
 * it holds, every line in the file is the line the ledger holds at that place, unchanged (each line's own hash
 * is checked from the hash before it, with server/ledger.ts verifyRows), and the whole file is one this incident
 * exported (its sha256 matches an incident.exported line written after that head).
 */
export function verifyEvidence(file: any): EvidenceCheck {
  const problems: Bi[] = [];
  const out = (incident: string | null, head: EvidenceCheck['head'], lines: number): EvidenceCheck => ({ ok: !problems.length, incident, head, lines, problems });
  if (!file || file.kind !== EVIDENCE_KIND || !file.ledger?.head || !Array.isArray(file.ledger.lines)) {
    problems.push({ en: 'This is not an incident evidence file from Sullam.', ar: 'هذا ليس ملف أدلة حادثة من سُلّم.' });
    return out(null, null, 0);
  }
  const incident = typeof file.incident?.id === 'string' ? file.incident.id : null;
  const head = { seq: Number(file.ledger.head.seq), hash: String(file.ledger.head.hash || '') };
  const lines: any[] = file.ledger.lines;
  const atHead = get<{ hash: string }>('SELECT hash FROM ledger WHERE seq = ?', head.seq);
  if (!atHead) problems.push({ en: `The activity record has no entry ${head.seq}, the head this file names.`, ar: `لا يحتوي سجل النشاط على القيد ${head.seq} الذي يسمّيه هذا الملف رأسًا له.` });
  else if (atHead.hash !== head.hash) problems.push({ en: `Entry ${head.seq} in the activity record is not the head this file names.`, ar: `القيد ${head.seq} في سجل النشاط ليس الرأس الذي يسمّيه هذا الملف.` });
  else {
    const chain = verifyRows(all<any>(`SELECT ${LEDGER_COLUMNS} FROM ledger WHERE seq <= ? ORDER BY seq`, head.seq));
    if (!chain.ok || chain.head !== head.hash) problems.push({ en: `The activity record up to entry ${head.seq} does not hold together${chain.brokenAt ? `: it breaks at entry ${chain.brokenAt}` : ''}.`, ar: `سجل النشاط حتى القيد ${head.seq} غير متماسك${chain.brokenAt ? `: ينقطع عند القيد ${chain.brokenAt}` : ''}.` });
  }
  for (const l of lines) {
    const seq = Number(l?.seq);
    if (!Number.isFinite(seq) || seq > head.seq) {
      problems.push({ en: `Line ${l?.seq} comes after the head the file names.`, ar: `السطر ${l?.seq} يأتي بعد الرأس الذي يسمّيه الملف.` });
      continue;
    }
    // The line's own fingerprint, from the one before it.
    if (!verifyRows([l], String(l.prev_hash || '')).ok) {
      problems.push({ en: `Line ${seq} was changed after it was written.`, ar: `السطر ${seq} تغيّر بعد كتابته.` });
      continue;
    }
    const held = get<{ hash: string }>('SELECT hash FROM ledger WHERE seq = ?', seq);
    if (!held || held.hash !== l.hash) problems.push({ en: `Line ${seq} is not the entry the activity record holds at that place.`, ar: `السطر ${seq} ليس القيد الذي يحتفظ به سجل النشاط في ذلك الموضع.` });
  }
  // The whole file, not only its ledger lines: the timeline, the times, the checklist, the scoping, the template and
  // the list of lines are what a reader relies on. Exporting kept the file's fingerprint in the ledger; a file that
  // was changed or had lines dropped after export has another one.
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(file)).digest('hex');
  const made = incident
    ? get<{ seq: number }>("SELECT seq FROM ledger WHERE subject = ? AND action = 'incident.exported' AND json_extract(data_json, '$.sha256') = ? AND seq > ?", incident, sha256, Number.isFinite(head.seq) ? head.seq : 0)
    : undefined;
  if (!made) problems.push({ en: 'This is not a file Sullam exported for this incident: its contents were changed after export.', ar: 'هذا ليس ملفًا صدّره سُلّم لهذه الحادثة: تغيّر محتواه بعد التصدير.' });
  return out(incident, head, lines.length);
}

// ---- routes ---------------------------------------------------------------------------------------------------------------
const json = (c: Context) => c.req.json().catch(() => ({}) as any);
function fail(c: Context, e: unknown) {
  if (e instanceof IncidentError) return c.json({ error: e.en, error_ar: e.ar }, e.status);
  return c.json({ error: plainError(e, undefined, `${c.req.method} ${c.req.path}`) }, 500);
}

/** What the page needs to open or edit an incident: the lists, the rules, and who may be chosen. */
function meta(me: User) {
  const people = listPeople().map((u: any) => {
    const user = getUserById(u.id);
    return { id: u.id, name: u.name, name_ar: u.name_ar || null, canOwn: mayManage(user), canRead: mayRead(user) };
  });
  return {
    kinds: KINDS,
    regimes: REGIMES,
    counsel: COUNSEL,
    stages: STAGES,
    closeNeeds: CLOSE_NEEDS,
    noticeFields: NOTICE_FIELDS.map(({ id, label }) => ({ id, label })),
    remindAt: REMIND_AT,
    people,
    connections: listConnections(false, 'all').map((c) => ({ id: c.id, name: c.name, kind: c.kind, personal: !!c.owner, enabled: !!c.enabled })),
    connectors: listConnectors().map((d) => ({ id: d.id, name: d.name })),
    canManage: mayManage(me),
  };
}

function detail(inc: IncidentRow, me: User) {
  return { incident: viewOf(inc), timeline: timelineOf(inc), template: noticeTemplate(inc), meta: meta(me) };
}

/** Open incidents past their deadline, for ⌘K's "Needs attention". */
export const overdueCount = (at = new Date()) => get<{ n: number }>("SELECT COUNT(*) AS n FROM incidents WHERE status = 'open' AND deadline_at <= ?", at.toISOString())?.n || 0;

/** Mounted at /api/admin/incidents. Reading needs incident.read (auditors too); every change needs incident.manage. */
export function incidentRoutes() {
  const r = new Hono<AppEnv>();
  const read = requirePerm('incident.read');
  const manage = requirePerm('incident.manage');
  const load = (c: Context) => {
    const inc = getIncident(c.req.param('id') || '');
    if (!inc) throw new IncidentError('There is no such incident.', 'لا توجد حادثة بهذا المعرّف.', 404);
    return inc;
  };

  r.get('/', read, (c) => {
    const at = new Date();
    // The list leaves out the scoping results, which can be long; one incident's page has them.
    return c.json({ incidents: listRows().map((i) => ({ ...viewOf(i, at), scoping: [] })), meta: meta(c.get('user')) });
  });

  r.post('/', manage, async (c) => {
    try {
      const inc = openIncident(c.get('user'), await json(c));
      return c.json(detail(inc, c.get('user')), 201);
    } catch (e) {
      return fail(c, e);
    }
  });

  // Checks an evidence file against the ledger. Reading it changes nothing but the line that says it was checked.
  r.post('/verify', read, async (c) => {
    try {
      const me = c.get('user');
      const result = verifyEvidence(await json(c));
      const inc = result.incident ? getIncident(result.incident) : undefined;
      if (inc) ledgerLine(me, inc, 'incident.verified', `checked an evidence file against the activity record: ${result.ok ? 'it holds' : `${result.problems.length} problem(s)`}.`, { ok: result.ok, head: result.head, lines: result.lines });
      return c.json(result);
    } catch (e) {
      return fail(c, e);
    }
  });

  r.get('/:id', read, (c) => {
    try {
      return c.json(detail(load(c), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.patch('/:id', manage, async (c) => {
    try {
      return c.json(detail(changeIncident(c.get('user'), load(c), await json(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/aware', manage, async (c) => {
    try {
      return c.json(detail(changeAwareness(c.get('user'), load(c), await json(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/checklist', manage, async (c) => {
    try {
      return c.json(detail(tick(c.get('user'), load(c), await json(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/notes', manage, async (c) => {
    try {
      return c.json(detail(addNote(c.get('user'), load(c), await json(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/scope', manage, async (c) => {
    try {
      const inc = load(c);
      mustBeOpen(inc);
      const result = saveScope(c.get('user'), inc, await json(c));
      return c.json({ result, ...detail(getIncident(inc.id)!, c.get('user')) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/reminders', manage, (c) => {
    try {
      return c.json(detail(remindAgain(c.get('user'), load(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/close', manage, async (c) => {
    try {
      return c.json(detail(closeIncident(c.get('user'), load(c), await json(c)), c.get('user')));
    } catch (e) {
      return fail(c, e);
    }
  });

  // The evidence file. It writes the line that says it was made, so it is a POST.
  r.post('/:id/evidence', read, (c) => {
    try {
      const inc = load(c);
      const file = exportEvidence(c.get('user'), inc);
      c.header('content-disposition', `attachment; filename="sullam-incident-${inc.ref}-evidence.json"`);
      return c.json(file);
    } catch (e) {
      return fail(c, e);
    }
  });

  return r;
}
