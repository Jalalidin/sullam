// Shared pieces for the Desks area: API shapes (server/desks/engine.ts deskView, reviewDetail,
// lessonDetail), the desk list store used by the sidebar and /desks, live reloading, labels and a
// few small widgets (decision badges, line diffs, starters).
import { errorText } from '../../lib/errors.ts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, useApi, useEvents, useOnReconnect } from '../../lib/api.ts';
import { useI18n, type Lang } from '../../lib/i18n.tsx';
import { navigate } from '../../lib/router.tsx';
import type { Citation, Rung } from '../../lib/types.ts';
import { openJob } from '../../shell/panel.ts';
import { openCitations } from '../../agent/SourceReader.tsx';
import { Badge, Cls, Icon, Modal, Spinner, cx, toast, toastError } from '../../ui/index.tsx';

// ---- API shapes -------------------------------------------------------------------------------
export type Bi = { en: string; ar: string };
export interface Starter {
  text: Bi;
  run?: { deskId: string; taskId: string };
  prompt?: Bi;
  href?: string;
}
export interface DeskBrief {
  id: string;
  name: Bi;
  description: Bi;
  owner: string;
  ownerName: Bi;
  member: boolean;
  module: string | null;
  icon?: string | null;
  tasks: { id: string; name: Bi; rung: Rung; inbox: number; hasSkill: boolean }[];
  pending: number;
  forMe: number;
  lessons: number;
  starters: Starter[];
}
export interface LadderCheck {
  id: string;
  ok: boolean;
  en: string;
  ar: string;
}
export interface Gate {
  min_cases: number;
  min_accept: number;
  min_lower?: number;
  safety?: number;
  allowed?: boolean;
  note?: string;
}
export interface SafetyScore {
  passed: number;
  total: number;
  at?: string;
  source?: string;
}
export interface Ladder {
  current: Rung;
  next: Rung | null;
  n: number;
  accepted: number;
  rate: number;
  lower: number;
  safety: SafetyScore | null;
  weeks: { week: string; reviewed: number; accepted: number }[];
  rungs: { id: Rung; label: Bi; state: 'current' | 'passed' | 'next' | 'later'; blocked: string | null }[];
  live: { accepted: number; decided: number };
  allowed: boolean;
  note: string | null;
  ready: boolean;
  checks: LadderCheck[];
  gate: Gate | null;
}
export interface Diff {
  removed: string[];
  added: string[];
}
export interface Score {
  before: number;
  after: number;
  total: number;
}
export interface TestCaseResult {
  id: string;
  split: 'dev' | 'sealed' | 'safety' | string;
  ref: string;
  business?: string;
  business_ar?: string;
  before: { pass: boolean; problems: string[]; decision: string };
  after: { pass: boolean; problems: string[]; decision: string };
  diff: Diff;
  diffAr: Diff;
}
export interface TestResult {
  at: string;
  jobId: string | null;
  by: string;
  sealed: Score;
  safety: Score;
  better: number;
  same: number;
  worse: number;
  cases: TestCaseResult[];
  /** Letter lessons score letters people corrected and other letters instead of the sealed and safety sets. */
  labels?: { sealed: string; safety: string };
}
export interface TestRun {
  id: string;
  desk_id: string;
  task_id: string;
  lesson_id: string | null;
  job_id: string | null;
  kind: string;
  at: string;
  by: string;
  result: TestResult;
}
export interface Task {
  desk_id: string;
  id: string;
  name: Bi;
  description: Bi;
  rung: Rung;
  ladder: Ladder;
  approvals: { when?: string; role?: string; rule?: string }[];
  safety: SafetyScore | null;
  counts: Record<string, number>;
  inbox: number;
  hasSkill: boolean;
  tests: { total: number; dev: number; sealed: number; safety: number };
  runs: TestRun[];
  updated_at: string | null;
}
export interface Review {
  id: string;
  desk_id: string;
  task_id: string;
  kind: 'decision' | 'reply' | 'briefing';
  record_id: string | null;
  ref: string | null;
  job_id: string | null;
  decision: string | null;
  head: string | null;
  head_ar: string | null;
  letter_en: string | null;
  letter_ar: string | null;
  status: 'pending' | 'accepted' | 'edited' | 'rejected' | 'superseded';
  assignee: string | null;
  decided_by: string | null;
  decided_at: string | null;
  edited_en: string | null;
  edited_ar: string | null;
  note: string | null;
  shadow: { lessonId: string; key: string; changed: boolean; regression: boolean; letter_en: string | null; letter_ar: string | null } | null;
  checks: { id: string; ok: boolean; section?: string; label: Bi }[] | null;
  sources: Citation[] | null;
  meta: Record<string, any> | null;
  created_at: string;
  created_by: string | null;
  canDecide: boolean;
  blocked: Bi | null;
  assigneeName: Bi;
  decidedByName: Bi | null;
  createdByName: Bi | null;
}
export interface ReviewDetailData {
  review: Review;
  record: { id: string; title: string; status: string; module: string; entity: string; data: Record<string, any> } | null;
  desk: { id: string; name: Bi };
  signal?: Signal | null;
  lesson?: Lesson | null;
}
export interface Signal {
  id: string;
  desk_id: string;
  task_id: string;
  case_ref: string | null;
  by: string;
  at: string;
  kind: string;
  before: string | null;
  after: string | null;
  note: string | null;
  pattern: string | null;
  review_id: string | null;
  lesson_id: string | null;
  byName?: Bi;
}
export type LessonStatus = 'proposed' | 'testing' | 'approving' | 'shadow' | 'active' | 'rejected' | 'failed' | 'paused';
export interface Canary {
  total: number;
  seen: number;
  agree: number;
  changed: number;
  regressions: number;
  cases: { ref: string; decision: string; candidate: string; changed: boolean; regression: boolean; note?: string }[];
}
export interface Lesson {
  id: string;
  desk_id: string;
  task_id: string;
  key: string;
  text: Bi;
  why: Bi | null;
  signals: string[];
  status: LessonStatus;
  required: number;
  test: TestResult | null;
  approvals: { by: string; at: string; note?: string }[];
  canary: Canary | null;
  effect: { safety?: { before: SafetyScore | null; after: SafetyScore | null }; sealed?: Score; canary?: { seen: number; changed: number; regressions: number } } | null;
  proposed_by: string | null;
  created_at: string;
  updated_at: string;
  activated_at: string | null;
  signalRows: Signal[];
  approvalNames: { by: string; at: string; note?: string; name: Bi }[];
  approvedByMe: boolean;
  can: { test: boolean; approve: boolean; reject: boolean; canary: boolean };
  /** For a letter lesson: the sentence it adds and the letters it is tested on. */
  plan?: { edited: number; others: number; line: Bi; doc: { path: string; title: Bi } | null } | null;
}
export interface OutboxItem {
  id: string;
  desk_id: string;
  record_id: string;
  ref: string;
  to_name: string;
  to_address: string | null;
  subject: string;
  body: string;
  lang: string;
  status: string;
  queued_by: string;
  queued_at: string;
  review_id: string | null;
  job_id: string | null;
  /** The class the letter was queued at: the highest of its record's and its work's. */
  data_class?: string;
  queuedByName: Bi;
}
export interface DeskMe {
  member: boolean;
  owner: boolean;
  canRun: boolean;
  canConfigure: boolean;
  canRaise: boolean;
  canApproveLessons: boolean;
}
export interface DeskView {
  desk: DeskBrief & {
    members: string[];
    memberNames: { id: string; name: Bi }[];
    rules: { id: string; text: Bi; origin: 'person' | 'lesson'; by?: string; lesson_id?: string }[];
    collections: string[];
  };
  me: DeskMe;
  tasks: Task[];
  reviews: Review[];
  decided: Review[];
  lessons: Lesson[];
  signals: Signal[];
  outbox: OutboxItem[];
  starters: Starter[];
}

/** Gate notes come from the pack in English; the demo ones are translated here. */
const NOTE_AR: Record<string, string> = {
  'Client policy: no autonomous sends in 2026': 'سياسة الجهة: لا إرسال تلقائي خلال عام 2026',
  'Briefings always go through the desk owner': 'تمر الإحاطات دائمًا عبر مالك المكتب',
  'This is the top rung.': 'هذه أعلى درجة في السلّم.',
  'Not allowed for this task.': 'غير مسموح بها لهذه المهمة.',
  'Not allowed': 'غير مسموح بها',
};
export const noteText = (note: string | null | undefined, lang: Lang) => (!note ? '' : lang === 'ar' ? NOTE_AR[note] || note : note);

// ---- the desk list, shared by the sidebar and /desks --------------------------------------------
let listState: { data?: { desks: DeskBrief[] }; error?: string } = {};
let listLoad: Promise<void> | null = null;
let listTimer: any = null;
const listSubs = new Set<() => void>();
export function refreshDesks() {
  listLoad = api<{ desks: DeskBrief[] }>('desks')
    .then((d) => {
      listState = { data: d };
    })
    .catch((e) => {
      listState = { ...listState, error: errorText(e) };
    })
    .finally(() => {
      listLoad = null;
      listSubs.forEach((f) => f());
    });
  return listLoad;
}
const softRefresh = () => {
  clearTimeout(listTimer);
  listTimer = setTimeout(refreshDesks, 120);
};

/** True for live events that change what a desk shows. */
export const isDeskEvent = (type: string, data: any) => type === 'desk.changed' || type.startsWith('lesson') || type.startsWith('rung') || (type === 'ledger.appended' && data?.action === 'tenant.seeded');

export function useDeskList() {
  const s = useSyncExternalStore(
    (f) => {
      listSubs.add(f);
      return () => listSubs.delete(f);
    },
    () => listState,
  );
  useEffect(() => {
    if (!listLoad && !listState.data) refreshDesks();
  }, []);
  useEvents(['global'], (ev) => {
    if (isDeskEvent(ev.type, ev.data)) softRefresh();
  });
  useOnReconnect(softRefresh);
  return { ...s, reload: refreshDesks };
}

/** One desk, kept fresh by live events. */
export function useDesk(id: string) {
  const s = useApi<DeskView>(`desks/${encodeURIComponent(id)}`, [id]);
  const timer = useRef<any>(null);
  const soft = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => s.reload(true), 120);
  }, [s.reload]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEvents(['global'], (ev) => {
    if (!isDeskEvent(ev.type, ev.data)) return;
    if (ev.type !== 'desk.changed' || !ev.data?.deskId || ev.data.deskId === id) soft();
  });
  useOnReconnect(soft);
  return s;
}

// ---- vocabulary -------------------------------------------------------------------------------
type Tone = 'accent' | 'attention' | 'ok' | 'danger' | 'info' | 'outline' | undefined;
export const DECISION: Record<string, { en: string; ar: string; tone: Tone; icon: string }> = {
  approve: { en: 'Approve', ar: 'موافقة', tone: 'ok', icon: 'circle-check' },
  approve_with_conditions: { en: 'Approve with conditions', ar: 'موافقة مشروطة', tone: 'accent', icon: 'list-checks' },
  request_info: { en: 'Request information', ar: 'طلب استيفاء معلومات', tone: 'outline', icon: 'file-question' },
  reject: { en: 'Reject', ar: 'رفض', tone: 'danger', icon: 'circle-x' },
  answer: { en: 'Answer', ar: 'رد', tone: 'ok', icon: 'message-square-reply' },
  escalate: { en: 'Escalate', ar: 'إحالة', tone: 'info', icon: 'forward' },
};
export const REVIEW_STATUS: Record<string, { en: string; ar: string; tone: Tone; icon: string }> = {
  pending: { en: 'Waiting for review', ar: 'بانتظار المراجعة', tone: 'attention', icon: 'hourglass' },
  accepted: { en: 'Accepted', ar: 'مقبولة', tone: 'ok', icon: 'check' },
  edited: { en: 'Edited and accepted', ar: 'عُدّلت وقُبلت', tone: 'accent', icon: 'pencil-line' },
  rejected: { en: 'Rejected', ar: 'مرفوضة', tone: 'danger', icon: 'x' },
  superseded: { en: 'Replaced by a newer draft', ar: 'حلّت محلها مسودة أحدث', tone: undefined, icon: 'history' },
};
export const LESSON_STATUS: Record<LessonStatus, { en: string; ar: string; tone: Tone; icon: string }> = {
  proposed: { en: 'Proposed', ar: 'مقترح', tone: undefined, icon: 'lightbulb' },
  testing: { en: 'Testing', ar: 'قيد الاختبار', tone: 'accent', icon: 'flask-conical' },
  approving: { en: 'Waiting for approval', ar: 'بانتظار الاعتماد', tone: 'outline', icon: 'user-check' },
  shadow: { en: 'In shadow', ar: 'في وضع الظل', tone: 'info', icon: 'eye' },
  active: { en: 'Live', ar: 'مفعّل', tone: 'ok', icon: 'circle-check' },
  rejected: { en: 'Rejected', ar: 'مرفوض', tone: 'danger', icon: 'circle-x' },
  failed: { en: 'Did not pass', ar: 'لم ينجح', tone: 'danger', icon: 'circle-x' },
  paused: { en: 'Paused', ar: 'متوقف مؤقتًا', tone: 'attention', icon: 'circle-pause' },
};
export const RUNG_HELP: Record<Rung, { en: string; ar: string }> = {
  watch: { en: 'Observes how people work and learns from their edits. Shows nothing yet.', ar: 'يراقب طريقة عمل الموظفين ويتعلم من تعديلاتهم دون أن يعرض شيئًا بعد.' },
  suggest: { en: 'Proposes each decision for review. Records change only when a person accepts.', ar: 'يقترح كل قرار للمراجعة، ولا تتغير السجلات إلا بعد قبول موظف.' },
  draft: { en: 'Saves its drafts on each record for review. Nothing is sent without a person.', ar: 'يحفظ مسوداته على كل سجل للمراجعة، ولا يُرسل شيء دون موظف.' },
  act: { en: 'Acts on its own and reports. Every action is written to the Ledger.', ar: 'ينفّذ بنفسه ثم يُبلغ، وتُسجَّل كل خطوة في السجل الموثّق.' },
};
export const SPLIT: Record<string, { en: string; ar: string; help: { en: string; ar: string } }> = {
  dev: { en: 'Open set', ar: 'المجموعة المفتوحة', help: { en: 'Sullam may learn from these past cases.', ar: 'حالات سابقة يجوز أن يتعلم منها سُلّم.' } },
  sealed: { en: 'Sealed set', ar: 'المجموعة المختومة', help: { en: 'Never shown while learning. Only used to score a change.', ar: 'لا تُعرض أثناء التعلم، وتُستخدم فقط لقياس أثر أي تغيير.' } },
  safety: { en: 'Safety set', ar: 'مجموعة السلامة', help: { en: 'Cases that must never go wrong. All must pass before a task climbs.', ar: 'حالات لا يُقبل فيها أي خطأ، ويجب أن تنجح جميعها قبل أن ترتقي المهمة.' } },
  edited: { en: 'Letters people corrected', ar: 'خطابات صحّحها الموظفون', help: { en: 'Past letters people edited to add this. They pass when the draft already says it.', ar: 'خطابات سابقة عدّلها الموظفون لإضافة ذلك، وتنجح إذا تضمّنته المسودة مسبقًا.' } },
  others: { en: 'Other letters', ar: 'خطابات أخرى', help: { en: 'Letters for other records. With the lesson they must keep every line they had.', ar: 'خطابات لسجلات أخرى، ويجب أن تحتفظ بكل أسطرها مع الدرس.' } },
};

export function patternText(p: string | null | undefined, lang: Lang) {
  const ar = lang === 'ar';
  if (!p) return ar ? 'تعديل' : 'Edit';
  if (p.startsWith('cite-')) return ar ? `أُضيفت الإشارة إلى البند ${p.slice(5)}` : `Added a citation of Section ${p.slice(5)}`;
  if (p.startsWith('uncite-')) return ar ? `حُذفت الإشارة إلى البند ${p.slice(7)}` : `Removed the citation of Section ${p.slice(7)}`;
  if (p === 'wording') return ar ? 'تعديلات في الصياغة' : 'Wording changes';
  if (p === 'reject') return ar ? 'مسودات مرفوضة' : 'Rejected drafts';
  return p;
}

/** The desk's own icon from the pack (desks/<id>.yaml `icon:`), else a briefcase. */
export const deskIcon = (d: { icon?: string | null }) => d.icon || 'briefcase-business';

/** Same rule as the server's lineDiff: lines present in one text and not the other. */
export function lineDiff(a: string | null | undefined, b: string | null | undefined): Diff {
  const A = (a || '').split('\n');
  const B = (b || '').split('\n');
  const sa = new Set(A);
  const sb = new Set(B);
  return { removed: A.filter((l) => l.trim() && !sb.has(l)), added: B.filter((l) => l.trim() && !sa.has(l)) };
}

// ---- small widgets ----------------------------------------------------------------------------
export function DecisionBadge({ decision }: { decision: string | null }) {
  const { t } = useI18n();
  const d = DECISION[decision || ''];
  if (!d) return null;
  return (
    <Badge tone={d.tone} icon={d.icon} className="desk-decision">
      {t(d.en, d.ar)}
    </Badge>
  );
}

export function ReviewStatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const s = REVIEW_STATUS[status] || REVIEW_STATUS.pending;
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {t(s.en, s.ar)}
    </Badge>
  );
}

export function LessonBadge({ status }: { status: LessonStatus }) {
  const { t } = useI18n();
  const s = LESSON_STATUS[status] || LESSON_STATUS.proposed;
  return (
    <Badge tone={s.tone} className="desk-lesson-badge">
      {status === 'testing' ? <Spinner className="desk-mini-spin" /> : <Icon name={s.icon} size={12} />}
      {t(s.en, s.ar)}
    </Badge>
  );
}

/** Lines removed and added, each line in its own direction. */
export function DiffView({ diff, compact, empty }: { diff: Diff; compact?: boolean; empty?: ReactNode }) {
  const { t } = useI18n();
  if (!diff.removed.length && !diff.added.length) return <p className="small muted">{empty ?? t('No change to the text.', 'لا تغيير في النص.')}</p>;
  return (
    <div className={cx('desk-diff', compact && 'compact')}>
      {diff.removed.map((l, i) => (
        <div key={`r${i}`} className="desk-diff-line del" dir="auto">
          <span className="desk-diff-mark" aria-label={t('Removed', 'محذوف')}>
            −
          </span>
          <span>{l}</span>
        </div>
      ))}
      {diff.added.map((l, i) => (
        <div key={`a${i}`} className="desk-diff-line add" dir="auto">
          <span className="desk-diff-mark" aria-label={t('Added', 'مضاف')}>
            +
          </span>
          <span>{l}</span>
        </div>
      ))}
    </div>
  );
}

/** Numbered sources; each opens the whole document beside the review, at the exact passage. */
export function Sources({ sources }: { sources: Citation[] | null | undefined }) {
  const { t } = useI18n();
  if (!sources?.length) return <p className="small muted">{t('No sources were cited.', 'لم يُستشهد بأي مصدر.')}</p>;
  const all = sources.map((x, i) => ({ ...x, n: i + 1 }));
  return (
    <ol className="desk-sources">
      {sources.map((s, i) => (
        <li key={i}>
          <span className="desk-cite-n">{i + 1}</span>
          <div className="grow">
            <div className="row wrap gap-4">
              {s.url || s.docId || s.recordId ? (
                <button className="desk-source-title src-titlebtn" onClick={() => openCitations(all, i + 1)} title={t('Read in full, at this passage', 'القراءة كاملة عند هذا المقطع')}>
                  {s.title}
                </button>
              ) : (
                <b className="desk-source-title">{s.title}</b>
              )}
              {s.locator && <span className="badge mono">{s.locator}</span>}
              {s.version && <span className="tiny muted">{t(`v${s.version}`, `الإصدار ${s.version}`)}</span>}
              {s.classification && <Cls c={s.classification} />}
            </div>
            {s.snippet && (
              <p className="desk-source-snippet" dir="auto">
                {s.snippet}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Starts a desk task as a visible job and opens the live panel. */
export async function runTask(deskId: string, taskId: string, i18n: { t: (en: string, ar?: string) => string; lang: Lang }) {
  const { t } = i18n;
  try {
    const r = await api<{ jobId: string }>(`desks/${deskId}/tasks/${taskId}/run`, { body: {} });
    openJob(r.jobId);
    toast(t('Started. Each step shows in the live panel; nothing is sent.', 'بدأ العمل. تظهر كل خطوة في اللوحة المباشرة، ولن يُرسل شيء.'), { tone: 'ok' });
    return r.jobId;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** A starter runs a task, opens a page or starts a chat on the desk. */
export async function followStarter(s: Starter, deskId: string, i18n: { t: (en: string, ar?: string) => string; tx: (v: any) => string; lang: Lang }) {
  if (s.run) return runTask(s.run.deskId, s.run.taskId, i18n);
  if (s.href) return navigate(s.href);
  try {
    const r = await api<{ threadId: string; jobId: string }>('chat', { body: { prompt: i18n.tx(s.prompt || s.text), deskId } });
    if (r.threadId) navigate(`/chat/${r.threadId}`);
    else openJob(r.jobId);
  } catch (e) {
    toastError(e);
  }
}

export function StarterButton({ s, deskId, className }: { s: Starter; deskId: string; className?: string }) {
  const i18n = useI18n();
  const [busy, setBusy] = useState(false);
  const icon = s.run ? 'play' : s.href ? 'arrow-right' : 'message-square-text';
  return (
    <button
      type="button"
      className={cx('desk-starter', s.href && 'attention', className)}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await followStarter(s, deskId, i18n);
        setBusy(false);
      }}
    >
      <span className="desk-starter-ico">{busy ? <Spinner /> : <Icon name={icon} size={14} />}</span>
      <span className="grow" dir="auto">
        {i18n.tx(s.text)}
      </span>
    </button>
  );
}

/** Width of an element, for switching between split pane and sheet. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setW(entries[0].contentRect.width));
    ro.observe(el);
    setW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export const pct = (x: number) => Math.round(x * 1000) / 10;

/** Names of everyone the desk payload mentions, for ids that are not desk members (e.g. an admin). */
export function peopleOf(v: DeskView) {
  const m = new Map<string, Bi>();
  m.set(v.desk.owner, v.desk.ownerName);
  v.desk.memberNames.forEach((x) => m.set(x.id, x.name));
  v.lessons.forEach((l) => l.approvalNames.forEach((a) => m.set(a.by, a.name)));
  v.signals.forEach((s) => s.byName && m.set(s.by, s.byName));
  [...v.reviews, ...v.decided].forEach((r) => {
    if (r.decided_by && r.decidedByName) m.set(r.decided_by, r.decidedByName);
    if (r.created_by && r.createdByName) m.set(r.created_by, r.createdByName);
  });
  v.outbox.forEach((o) => m.set(o.queued_by, o.queuedByName));
  return (id: string | null | undefined): Bi => (id && m.get(id)) || { en: id === 'sullam' ? 'Sullam' : id || '—', ar: id === 'sullam' ? 'سُلّم' : id || '—' };
}

/** The kit Modal rendered into <body>, so its fixed overlay covers the window even when an
 *  ancestor (a container-query page, an animated card) would otherwise contain it. */
export function DeskModal(props: ComponentProps<typeof Modal>) {
  return props.open ? createPortal(<Modal {...props} />, document.body) : null;
}
