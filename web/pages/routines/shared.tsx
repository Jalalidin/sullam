// Shared pieces for the Routines area: API shapes, editor metadata (lists, templates, people) and
// plain-language sentences. Sentences come from server/routines/describe.ts, so the editor preview
// reads exactly like what the server stores and the Ledger records.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Badge, Icon, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { describeConditions, describeCron, describeStep, describeTarget, describeTrigger, PSEUDO_FIELDS, type DescribeCtx, type DEntity } from '../../../server/routines/describe.ts';
import type { ApprovalMode, Bi, CheckResult, Condition, RoutineStatus, Step, StepResult, StepType, Trigger, TriggerType } from '../../../server/routines/types.ts';
import type { ApprovalView } from '../../../server/routines/approval.ts';

export type { ApprovalMode, ApprovalView, Bi, Condition, Step, StepResult, StepType, Trigger, TriggerType };

// ---- API shapes -------------------------------------------------------------------------------
export interface RunStats {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  notApplicable: number;
  waiting: number;
  running: number;
  stopped: number;
  successRate: number | null;
  last: { id: string; status: string; started_at: string; finished_at: string | null; error: Bi | null } | null;
}
export interface Brief {
  id: string;
  name: Bi;
  description: Bi | null;
  status: RoutineStatus;
  desk_id: string | null;
  desk: Bi | null;
  owner: { id: string; name: Bi };
  trigger: Trigger;
  triggerText: Bi;
  checkText: Bi | null;
  chain: Bi;
  stepCount: number;
  stats: RunStats;
  nextRun: string | null;
  source: 'pack' | 'user' | 'draft';
  version: number;
  faces: string[];
  published_by: { id: string; name: Bi } | null;
  published_at: string | null;
  updated_at: string;
  canEdit: boolean;
  canPublish: boolean;
}
export interface RoutineFull extends Brief {
  check: Condition[];
  steps: Step[];
  sentences: { trigger: Bi; check: Bi | null; steps: Bi[] };
}
export interface RunView {
  id: string;
  routine_id: string;
  version: number;
  mode: 'live' | 'dry';
  status: 'running' | 'waiting' | 'done' | 'failed' | 'skipped' | 'stopped';
  trigger: { type: string; event?: string; by?: string; dry?: boolean; cron?: string; caller?: string } | null;
  record: { id: string | null; title: string; module?: string; entity?: string; hidden?: boolean } | null;
  check: CheckResult | null;
  steps: StepResult[];
  cursor: number;
  resume_at: string | null;
  error: Bi | null;
  started_at: string;
  finished_at: string | null;
  by: { id: string; name: Bi } | null;
  notApplicable: boolean;
  approval?: ApprovalView | null;
}
export interface Detail {
  routine: RoutineFull;
  issues: Bi[];
  runs: RunView[];
  waiting: RunView[];
  hook: { url: string; token: string; accepts: boolean } | null;
  sample: { id: string; title: string } | null;
  impact: { matched: number; of: number } | null;
}
export interface MetaField {
  id: string;
  type: string;
  label: Bi;
  options?: { id: string; en: string; ar?: string }[];
  module?: string;
  entity?: string;
}
export interface MetaSystem {
  id: string;
  name: Bi;
  mode: 'simulate' | 'live';
  icon: string;
  operations: { id: string; name: Bi; risk: 'read' | 'write' | 'external'; input: { module: string; entity: string } | null }[];
}
export interface MetaEntity {
  module: string;
  moduleName: Bi;
  entity: string;
  label: Bi;
  plural: Bi;
  statusField: string | null;
  fields: MetaField[];
}
export interface Meta {
  entities: MetaEntity[];
  templates: { id: string; title: Bi }[];
  roles: { id: string; label: Bi }[];
  desks: { id: string; name: Bi; module: string | null; entity: string | null }[];
  people: { id: string; name: Bi }[];
  egressAllowed: boolean;
  systems?: MetaSystem[];
  groups?: Record<string, Bi>;
  weekend?: number[]; // the working calendar's weekend (0 = Sunday), so "every working day" names the right days
}
export interface RoutineList {
  routines: Brief[];
  canCreate: boolean;
  emergency: { active: boolean; reason?: string; by?: string; at?: string };
}

// ---- the routine list, shared by the sidebar and the list page ----------------------------------
let listState: { data?: RoutineList; error?: string } = {};
let listLoad: Promise<void> | null = null;
const listSubs = new Set<() => void>();
export function refreshRoutines() {
  listLoad = api<RoutineList>('routines')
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
export function useRoutineList() {
  const s = useSyncExternalStore(
    (f) => {
      listSubs.add(f);
      return () => listSubs.delete(f);
    },
    () => listState,
  );
  useEffect(() => {
    if (!listLoad) refreshRoutines();
  }, []);
  useEvents(['global'], (ev) => {
    // A demo reset reseeds the pack; core announces it only through the 'tenant.seeded' ledger entry.
    const reseeded = ev.type === 'ledger.appended' && (ev.data as any)?.action === 'tenant.seeded';
    if (reseeded || ev.type === 'routines.changed' || ev.type === 'routine.run.finished' || ev.type === 'routine.run.waiting' || ev.type === 'modules.changed' || ev.type.startsWith('emergency')) refreshRoutines();
  });
  return { ...s, reload: refreshRoutines };
}

// ---- editor metadata ----------------------------------------------------------------------------
let metaCache: Meta | null = null;
let metaLoad: Promise<Meta> | null = null;
const metaSubs = new Set<(m: Meta) => void>();
function loadMeta(force = false) {
  if (force) metaLoad = null;
  metaLoad ||= api<Meta>('routines/meta').then((m) => {
    metaCache = m;
    metaSubs.forEach((f) => f(m));
    return m;
  });
  metaLoad.catch(() => (metaLoad = null));
  return metaLoad;
}
export function useMeta() {
  const [m, setM] = useState<Meta | null>(metaCache);
  useEffect(() => {
    metaSubs.add(setM);
    if (!metaCache) loadMeta().catch(() => {});
    return () => {
      metaSubs.delete(setM);
    };
  }, []);
  useEvents(['global'], (ev) => {
    if (ev.type === 'modules.changed') loadMeta(true).catch(() => {});
  });
  return m;
}

export const entKey = (m?: string, e?: string) => (m && e ? `${m}/${e}` : '');
export function findEntity(meta: Meta | null, module?: string, entity?: string) {
  return meta?.entities.find((x) => x.module === module && x.entity === entity);
}

export function ctxFrom(meta: Meta | null): DescribeCtx {
  const entity = (m?: string, e?: string): DEntity | undefined => {
    const x = findEntity(meta, m, e);
    if (!x) return undefined;
    // Conditions may name a field on a linked record ("contract.returned_cheque_fine").
    const link = (id: string) => {
      const f = x.fields.find((y: any) => y.id === id && y.type === 'ref') as any;
      return f?.entity ? entity(f.module || m, f.entity) : undefined;
    };
    return { label: x.label, plural: x.plural, statusField: x.statusField, fields: x.fields, link } as DEntity;
  };
  return {
    entity,
    person: (id) => meta?.people.find((p) => p.id === id)?.name,
    template: (id) => meta?.templates.find((t) => t.id === id)?.title,
    system: (c, op) => {
      const d = meta?.systems?.find((x) => x.id === c);
      const o = d?.operations.find((x) => x.id === op);
      return d && o ? { system: d.name, operation: o.name, mode: d.mode } : undefined;
    },
    group: (id) => meta?.groups?.[id],
    weekend: meta?.weekend,
  };
}

/** Sentence builders bound to the current language. */
export function useDescribe(meta: Meta | null) {
  const { lang, money } = useI18n();
  return useMemo(() => {
    const ctx = ctxFrom(meta);
    const fmt = { money: (n: number) => money(n) };
    return {
      ctx,
      trigger: (t: Trigger) => describeTrigger(t, ctx, lang),
      check: (list: Condition[], t: Trigger) => describeConditions(list, ctx.entity(t.module, t.entity), lang, fmt),
      step: (s: Step, t: Trigger) => describeStep(s, ctx, t, lang, fmt),
      cron: (c?: string) => describeCron(c, lang, ctx.weekend),
      target: (to: string | undefined, fallback: 'assignee' | 'owner' = 'assignee') => describeTarget(to, ctx, lang, fallback),
    };
  }, [meta, lang, money]);
}

/** Fields a check can read: the list's own fields plus "date added" and "last change". */
export const readableFields = (e: MetaEntity | undefined): MetaField[] => (e ? [...e.fields, ...PSEUDO_FIELDS.map((f) => ({ ...f }) as MetaField)] : []);

// ---- vocabulary -----------------------------------------------------------------------------------
export const TRIGGER_TEXT: Record<TriggerType, { en: string; ar: string; icon: string; help: { en: string; ar: string } }> = {
  event: { en: 'A record changes', ar: 'عند تغيّر سجل', icon: 'zap', help: { en: 'Added, updated or moved to a new state', ar: 'عند الإضافة أو التعديل أو تغيّر الحالة' } },
  schedule: { en: 'On a schedule', ar: 'وفق جدول زمني', icon: 'calendar-clock', help: { en: 'Daily, weekly or monthly', ar: 'يوميًا أو أسبوعيًا أو شهريًا' } },
  webhook: { en: 'Another system calls', ar: 'استدعاء من نظام آخر', icon: 'webhook', help: { en: 'A secure web address', ar: 'عبر عنوان ويب آمن' } },
  manual: { en: 'Someone runs it', ar: 'تشغيل يدوي', icon: 'hand', help: { en: 'From this page or a chat', ar: 'من هذه الصفحة أو من المحادثة' } },
};

export const STEP_TEXT: Record<StepType, { en: string; ar: string; icon: string; help: { en: string; ar: string } }> = {
  check: { en: 'Check', ar: 'تحقّق', icon: 'list-checks', help: { en: 'Stop here unless the record still matches', ar: 'يتوقف هنا ما لم يظل السجل مطابقًا للشروط' } },
  approval: { en: 'Sign-off', ar: 'اعتماد', icon: 'stamp', help: { en: 'A person approves or declines. Late answers escalate, never auto-approve', ar: 'يعتمد شخص أو يرفض. التأخر يُصعَّد ولا يُعتمد تلقائيًا' } },
  set_field: { en: 'Set a field', ar: 'تعيين حقل', icon: 'pencil-line', help: { en: 'Change one field on the record', ar: 'يغيّر حقلًا واحدًا في السجل' } },
  add_note: { en: 'Add a note', ar: 'إضافة ملاحظة', icon: 'sticky-note', help: { en: 'Leave a note on the record for the team', ar: 'يضيف ملاحظة إلى السجل ليطّلع عليها الفريق' } },
  draft_message: { en: 'Draft a message', ar: 'صياغة رسالة', icon: 'mail', help: { en: 'Prepare a letter from a template. Saved, never sent', ar: 'يُعدّ خطابًا من نموذج ويحفظه دون إرسال' } },
  wait: { en: 'Wait', ar: 'انتظار', icon: 'hourglass', help: { en: 'Pause, then carry on. Survives restarts', ar: 'يتوقف مؤقتًا ثم يتابع، حتى بعد إعادة التشغيل' } },
  remind: { en: 'Remind', ar: 'تذكير', icon: 'bell-ring', help: { en: 'Nudge someone if it still applies', ar: 'ينبّه شخصًا إن ظل الأمر قائمًا' } },
  notify: { en: 'Notify', ar: 'إشعار', icon: 'bell', help: { en: 'Send a notification inside Sullam', ar: 'يرسل إشعارًا داخل سُلّم' } },
  run_agent: { en: 'Ask Sullam', ar: 'تكليف سُلّم', icon: 'sparkles', help: { en: 'Start a background job with an instruction', ar: 'يبدأ مهمة في الخلفية بتكليف محدد' } },
  create_record: { en: 'Create a record', ar: 'إنشاء سجل', icon: 'file-plus', help: { en: 'Add a new record to a list', ar: 'يضيف سجلًا جديدًا إلى قائمة' } },
  create_series: { en: 'Create a schedule', ar: 'إنشاء جدول', icon: 'calendar-range', help: { en: 'One linked record per period, e.g. instalments', ar: 'سجل مرتبط لكل فترة، مثل الأقساط' } },
  update_related: { en: 'Update linked records', ar: 'تحديث السجلات المرتبطة', icon: 'list-checks', help: { en: 'Change every linked record that matches, e.g. invite tied bidders to re-bid', ar: 'يغيّر كل سجل مرتبط مطابق، مثل دعوة المتعادلين لإعادة العطاء' } },
  call_system: { en: 'Call a connected system', ar: 'استدعاء نظام مرتبط', icon: 'cable', help: { en: 'Ask the ledger, a portal or a gateway. Logged, simulated until live', ar: 'يستدعي دفتر الأستاذ أو بوابة. يُسجَّل، ومحاكاة حتى الربط الفعلي' } },
  webhook: { en: 'Send to another system', ar: 'إرسال إلى نظام آخر', icon: 'webhook', help: { en: 'Leaves the organisation, so it is held unless allowed', ar: 'يغادر الجهة، لذا يُحتجز ما لم يُسمح به' } },
};

type Tone = 'ok' | 'attention' | 'danger' | 'accent' | 'info' | undefined;
export const ROUTINE_STATUS: Record<RoutineStatus, { en: string; ar: string; tone: Tone; icon: string }> = {
  live: { en: 'Live', ar: 'مفعّل', tone: 'ok', icon: 'circle-play' },
  paused: { en: 'Paused', ar: 'متوقف مؤقتًا', tone: 'attention', icon: 'circle-pause' },
  draft: { en: 'Draft', ar: 'مسودة', tone: undefined, icon: 'pencil-ruler' },
};
export const RUN_STATUS: Record<string, { en: string; ar: string; tone: Tone; icon: string }> = {
  done: { en: 'Done', ar: 'اكتمل', tone: 'ok', icon: 'circle-check' },
  failed: { en: 'Failed', ar: 'تعثّر', tone: 'danger', icon: 'circle-x' },
  skipped: { en: 'Skipped', ar: 'تُخطّي', tone: undefined, icon: 'circle-minus' },
  waiting: { en: 'Waiting', ar: 'بالانتظار', tone: 'attention', icon: 'hourglass' },
  running: { en: 'Running', ar: 'قيد التشغيل', tone: 'accent', icon: 'loader' },
  stopped: { en: 'Stopped', ar: 'أُوقف', tone: 'danger', icon: 'octagon-x' },
  na: { en: 'Did not apply', ar: 'لم ينطبق', tone: undefined, icon: 'circle-dashed' },
};
export const STEP_STATUS: Record<string, { en: string; ar: string; icon: string; cls: string }> = {
  done: { en: 'Done', ar: 'تم', icon: 'check', cls: 'ok' },
  would: { en: 'Would do', ar: 'سيُنفَّذ', icon: 'eye', cls: 'would' },
  skipped: { en: 'Skipped', ar: 'تُخطّيت', icon: 'minus', cls: 'skip' },
  failed: { en: 'Failed', ar: 'تعثّرت', icon: 'x', cls: 'danger' },
  waiting: { en: 'Waiting', ar: 'بالانتظار', icon: 'hourglass', cls: 'wait' },
  stopped: { en: 'Stopped', ar: 'أُوقفت', icon: 'octagon-x', cls: 'danger' },
  not_run: { en: 'Not run', ar: 'لم تُنفَّذ', icon: 'circle-dashed', cls: 'skip' },
  rejected: { en: 'Declined', ar: 'مرفوض', icon: 'circle-x', cls: 'danger' },
};

export function StatusBadge({ status }: { status: RoutineStatus }) {
  const { t } = useI18n();
  const s = ROUTINE_STATUS[status];
  return (
    <Badge tone={s.tone} className={cx('rt-status', status)}>
      {status === 'live' ? <span className="dot live" /> : <Icon name={s.icon} size={12} />}
      {t(s.en, s.ar)}
    </Badge>
  );
}

export function RunBadge({ run, status }: { run?: Pick<RunView, 'status' | 'notApplicable'>; status?: string }) {
  const { t } = useI18n();
  const key = run?.notApplicable ? 'na' : status || run?.status || 'done';
  const s = RUN_STATUS[key] || RUN_STATUS.done;
  return (
    <Badge tone={s.tone} className="rt-run-badge">
      {key === 'running' ? <span className="spinner rt-mini-spin" /> : <Icon name={s.icon} size={12} />}
      {t(s.en, s.ar)}
    </Badge>
  );
}

/** "Started by Aisha", "Record added", "Schedule", "Web call" for a run. */
export function useRunCause() {
  const { t, tx } = useI18n();
  return (r: RunView) => {
    const tr = r.trigger;
    if (!tr) return '';
    if (tr.type === 'manual') return r.by ? t(`${tr.dry ? 'Dry run' : 'Run'} by ${tx(r.by.name)}`, `${tr.dry ? 'تشغيل تجريبي' : 'تشغيل'} بواسطة ${tx(r.by.name)}`) : t('Run by hand', 'تشغيل يدوي');
    if (tr.type === 'schedule') return t('On schedule', 'وفق الجدول');
    if (tr.type === 'webhook') return t('Web call', 'استدعاء ويب');
    const ev = tr.event || '';
    if (/status/.test(ev)) return t('State changed', 'تغيّرت الحالة');
    if (/created/.test(ev)) return t('Record added', 'أُضيف سجل');
    if (/updated/.test(ev)) return t('Record updated', 'عُدّل سجل');
    return t('Record event', 'حدث على سجل');
  };
}

export const routineIcon = (t: Trigger) => TRIGGER_TEXT[t.type]?.icon || 'workflow';

// ---- turning a routine on and off (the list, its page and the Agent page's list, stage 8B) -------------------------------------------------------------
export async function setRoutineStatus(r: Pick<Brief, 'id' | 'name' | 'status'>, status: 'live' | 'paused' | 'draft', i18n: { t: (en: string, ar?: string) => string; tx: (v: any) => string; lang: 'en' | 'ar' }) {
  const { t, tx } = i18n;
  if (status === 'live') {
    const ok = await confirmDialog({
      title: r.status === 'draft' ? t(`Publish “${tx(r.name)}”?`, `نشر «${tx(r.name)}»؟`) : t(`Turn “${tx(r.name)}” back on?`, `إعادة تشغيل «${tx(r.name)}»؟`),
      body: (
        <ul className="rt-confirm-list">
          <li>
            <Icon name="user-round-check" size={15} />
            {t('It will act under your authority from now on.', 'سيعمل من الآن فصاعدًا بصلاحياتك.')}
          </li>
          <li>
            <Icon name="scroll-text" size={15} />
            {t('Every change it makes is recorded.', 'تُسجَّل كل تغييراته.')}
          </li>
          <li>
            <Icon name="octagon-x" size={15} />
            {t('Emergency stop halts it at once.', 'يوقفه إيقاف الطوارئ فورًا.')}
          </li>
        </ul>
      ),
      confirm: r.status === 'draft' ? t('Publish', 'نشر') : t('Turn on', 'تشغيل'),
    });
    if (!ok) return false;
  }
  try {
    await api(`routines/${r.id}/status`, { body: { status } });
    toast(
      status === 'live' ? t(`“${tx(r.name)}” is live.`, `«${tx(r.name)}» مفعّل الآن.`) : status === 'paused' ? t(`“${tx(r.name)}” is paused. Waiting runs stay where they are.`, `أُوقف «${tx(r.name)}» مؤقتًا، وتبقى عمليات التشغيل المنتظرة في مكانها.`) : t(`“${tx(r.name)}” is back to draft.`, `أُعيد «${tx(r.name)}» إلى المسودة.`),
      { tone: 'ok' },
    );
    refreshRoutines();
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

