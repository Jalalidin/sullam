// Standing goals: what the agent does on its own, on a clock or when something it watches changes. Each
// goal says when it runs next and how its last run went; a goal can be switched off, run now, changed or
// archived. New goals start from a blank form or from one of the starters.
import { ApiError, errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { cx, Dropdown, Field, Icon, Modal, RelTime, Seg, Switch, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { useAgentName, type AgentInfo } from './agents.tsx';
import { useSession } from '../../lib/session.tsx';
import { setRoutineStatus, useRoutineList, type Brief } from '../routines/shared.tsx';

export type Bi = { en: string; ar: string };
export type WhenKind = 'manual' | 'every' | 'daily' | 'weekdays' | 'weekly' | 'watch';
export interface When {
  kind: WhenKind;
  hours?: number;
  at?: string;
  day?: number;
}
export type Watch = { kind: 'folder'; grantId: string; sub?: string; minutes?: number } | { kind: 'tool'; tool: string; minutes?: number; label?: string };

export interface Ticket {
  id: string;
  goal_id: string | null;
  agent: { id: string; name: string } | null;
  source: 'goal' | 'watch' | 'phone' | 'manual';
  title: string;
  status: 'queued' | 'running' | 'waiting' | 'done' | 'quiet' | 'failed' | 'stopped' | 'skipped';
  why: string;
  attempt: number;
  job_id: string | null;
  thread_id: string | null;
  report: string | null;
  note: Bi | null;
  settled: boolean;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  plan: { done: number; total: number } | null;
}

export interface Goal {
  id: string;
  title: string;
  brief: string;
  when: When;
  watch: Watch | null;
  max_minutes: number;
  quiet: boolean;
  /** What its watch finds is sorted first: only what matters starts work. */
  sorted?: boolean;
  status: 'on' | 'off' | 'archived';
  whenText: Bi;
  next: string | null;
  open: { id: string; status: string; thread_id: string | null } | null;
  last: Ticket | null;
  watching: { checked_at: string | null; error: string | null } | null;
  watchName: string | null;
  agent_id: string | null;
  agentName: string | null;
}

export interface Template {
  id: string;
  title: Bi;
  brief: Bi;
  when: When;
  watch?: 'folder' | 'mail' | 'calendar';
  quiet: boolean;
}

interface Sources {
  folders: { id: string; name: string }[];
  tools: { name: string; title: Bi; kind: 'mail' | 'calendar' | 'other' }[];
}

const DAYS: Bi[] = [
  { en: 'Sunday', ar: 'الأحد' },
  { en: 'Monday', ar: 'الاثنين' },
  { en: 'Tuesday', ar: 'الثلاثاء' },
  { en: 'Wednesday', ar: 'الأربعاء' },
  { en: 'Thursday', ar: 'الخميس' },
  { en: 'Friday', ar: 'الجمعة' },
  { en: 'Saturday', ar: 'السبت' },
];
const HOURS = [1, 2, 3, 4, 6, 12];

/**
 * What runs by itself. For one person (stage 8B) the goals and the workflows are one list, each row saying
 * which it is, and Workflows leaves the sidebar; a team keeps the two apart.
 */
/** owner: listed in one agent's details, a new goal is that assistant's. */
/**
 * "Run now". A goal whose assistant is paused does not run as Sullam unless the person says so; run
 * that way, it keeps the paused assistant's tools.
 */
async function runGoal(id: string, t: (en: string, ar: string) => string) {
  try {
    return await api(`resident/goals/${id}/run`, { body: {} });
  } catch (e) {
    const paused = e instanceof ApiError && e.status === 409 ? (e.data?.paused as { name: string } | undefined) : undefined;
    if (!paused) throw e;
    const ok = await confirmDialog({
      title: t(`${paused.name} is paused`, `${paused.name} متوقف مؤقتًا`),
      body: t(
        `Run this goal as Sullam this once? It keeps ${paused.name}’s tools, but follows Sullam’s instructions, not ${paused.name}’s. To run it as ${paused.name}, turn ${paused.name} on again.`,
        `تشغيل هذا الهدف باسم سُلّم هذه المرة؟ يبقى محصورًا في أدوات ${paused.name}، لكنه يتبع تعليمات سُلّم لا تعليمات ${paused.name}. لتشغيله باسم ${paused.name}، شغّل ${paused.name} مجددًا.`,
      ),
      confirm: t('Run as Sullam', 'تشغيل باسم سُلّم'),
    });
    if (ok) return api(`resident/goals/${id}/run`, { body: { asSullam: true } });
  }
}

export function GoalList({ goals, templates, agents, onChange, owner }: { goals: Goal[]; templates: Template[]; agents: AgentInfo[]; onChange: () => void; owner?: string }) {
  const { t, tx } = useI18n();
  const { me } = useSession();
  const one = me?.workspace?.kind === 'personal';
  const flows = useRoutineList();
  const [editing, setEditing] = useState<{ goal?: Goal; template?: Template } | null>(null);
  const live = goals.filter((g) => g.status !== 'archived');
  const workflows = one ? (flows.data?.routines || []) : [];
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{one ? t('What runs by itself', 'ما يعمل وحده') : t('Standing goals', 'أهداف دائمة')}</h2>
        <div className="row gap-8">
          {one && flows.data?.canCreate && (
            <Link className="btn sm ghost" to="/routines?new=1">
              <Icon name="workflow" />
              {t('New workflow', 'سير عمل جديد')}
            </Link>
          )}
          <button className="btn sm" onClick={() => setEditing({})}>
            <Icon name="plus" />
            {t('Add a goal', 'إضافة هدف')}
          </button>
        </div>
      </div>
      {live.length || workflows.length ? (
        <div className="ag2-list">
          {live.map((g) => (
            <GoalRow key={g.id} g={g} onEdit={() => setEditing({ goal: g })} onChange={onChange} />
          ))}
          {workflows.map((r) => (
            <WorkflowRow key={r.id} r={r} />
          ))}
        </div>
      ) : (
        <p className="ag2-lead">{t('Goals are what the assistant does without being asked: a brief every morning, a look at new mail, news on a topic. Start from one of these:', 'الأهداف هي ما يفعله المساعد دون أن يُطلب منه: موجز كل صباح، أو نظرة على البريد الجديد، أو أخبار عن موضوع. ابدأ بأحدها:')}</p>
      )}
      {live.length < 3 && (
        <div className="ag2-starters">
          {templates
            .filter((tp) => !live.some((g) => g.title === tp.title.en || g.title === tp.title.ar))
            .map((tp) => (
              <button key={tp.id} className="ag2-starter" onClick={() => setEditing({ template: tp })}>
                <Icon name={tp.watch === 'mail' ? 'mail' : tp.watch === 'folder' ? 'folder-open' : tp.id === 'news' ? 'newspaper' : tp.id === 'week' ? 'calendar-check' : 'sunrise'} size={16} />
                <span>
                  <b>{tx(tp.title)}</b>
                  <span className="tiny muted">{whenLabel(tp.when, t, tx)}</span>
                </span>
              </button>
            ))}
        </div>
      )}
      {editing && <GoalForm goal={editing.goal} template={editing.template} agents={agents} owner={owner} onClose={() => setEditing(null)} onSaved={onChange} />}
    </section>
  );
}

export function whenLabel(w: When, t: (en: string, ar: string) => string, tx: (b: Bi) => string) {
  switch (w.kind) {
    case 'manual':
      return t('When you run it', 'عندما تشغّله');
    case 'every':
      return w.hours === 1 ? t('Every hour', 'كل ساعة') : t(`Every ${w.hours} hours`, `كل ${w.hours} ساعات`);
    case 'daily':
      return t(`Every day at ${w.at}`, `كل يوم الساعة ${w.at}`);
    case 'weekdays':
      return t(`Weekdays at ${w.at}`, `أيام العمل الساعة ${w.at}`);
    case 'weekly':
      return t(`${tx(DAYS[w.day ?? 1])}s at ${w.at}`, `كل ${tx(DAYS[w.day ?? 1])} الساعة ${w.at}`);
    case 'watch':
      return t('When something new arrives', 'عند وصول شيء جديد');
  }
}

/** A workflow in the one list (stage 8B): the same shape as a goal, opening on its own page. */
function WorkflowRow({ r }: { r: Brief }) {
  const { t, tx, lang, dateTime } = useI18n();
  const [busy, setBusy] = useState(false);
  const on = r.status === 'live';
  const last = r.stats.last;
  const failed = !!last && ['failed', 'stopped'].includes(last.status);
  const canToggle = on ? r.canEdit : r.canPublish;
  return (
    <div className={cx('ag2-goal', !on && 'off')}>
      <Switch
        on={on}
        disabled={busy || !canToggle}
        label={on ? t('Pause', 'إيقاف مؤقت') : r.status === 'draft' ? t('Publish', 'نشر') : t('Turn on', 'تشغيل')}
        onChange={async (v) => {
          setBusy(true);
          await setRoutineStatus(r, v ? 'live' : 'paused', { t, tx, lang });
          setBusy(false);
        }}
      />
      <div className="ag2-goal-txt">
        <b className="ellipsis" dir="auto">
          {tx(r.name)}
        </b>
        <span className="tiny muted">
          <span className="ag2-kind">
            <Icon name="workflow" size={11} />
            {t('Workflow', 'سير عمل')}
          </span>
          {' · '}
          {tx(r.triggerText)}
          {r.status === 'draft' && ` · ${t('draft', 'مسودة')}`}
          {on && r.nextRun && !last && (
            <>
              {' · '}
              {t('next', 'التالي')} {dateTime(r.nextRun)}
            </>
          )}
        </span>
        {last && (
          <span className={cx('tiny ag2-last', failed ? 'ag2-err' : 'muted')}>
            {failed && <Icon name="triangle-alert" size={12} />}
            {t('Last run', 'آخر تشغيل')} <RelTime at={last.started_at} />
            {failed && ` · ${t('it did not finish', 'لم يكتمل')}`}
          </span>
        )}
      </div>
      <div className="ag2-goal-acts">
        <Link className="btn sm ghost" to={`/routines/${r.id}`}>
          {r.stats.waiting > 0 ? t('Waiting', 'بانتظار') : t('Open', 'فتح')}
          <Icon name="chevron-right" size={14} />
        </Link>
      </div>
    </div>
  );
}

function GoalRow({ g, onEdit, onChange }: { g: Goal; onEdit: () => void; onChange: () => void }) {
  const { t, tx } = useI18n();
  const [busy, setBusy] = useState('');
  const on = g.status === 'on';
  const act = async (what: string, fn: () => Promise<any>) => {
    setBusy(what);
    try {
      await fn();
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  const archive = async () => {
    const ok = await confirmDialog({ title: t('Archive this goal?', 'أرشفة هذا الهدف؟'), body: t('It stops running. Its past reports stay in your conversations.', 'يتوقف عن العمل، وتبقى تقاريره السابقة في محادثاتك.'), confirm: t('Archive', 'أرشفة') });
    if (ok) await act('archive', () => api(`resident/goals/${g.id}/archive`, { body: {} }));
  };
  const last = g.last;
  return (
    <div className={cx('ag2-goal', !on && 'off')}>
      <Switch on={on} onChange={(v) => act('switch', () => api(`resident/goals/${g.id}`, { method: 'PATCH', body: { status: v ? 'on' : 'off' } }))} label={t('Goal on', 'الهدف مفعّل')} disabled={!!busy} />
      <div className="ag2-goal-txt">
        <b className="ellipsis" dir="auto">
          {g.title}
        </b>
        <span className="tiny muted">
          {g.agentName && (
            <>
              <bdi>{g.agentName}</bdi>
              {' · '}
            </>
          )}
          {tx(g.whenText)}
          {g.watchName && (
            <>
              {' · '}
              <bdi>{g.watchName}</bdi>
            </>
          )}
          {on && g.next && (
            <>
              {' · '}
              {t('next', 'التالي')} <RelTime at={g.next} />
            </>
          )}
          {g.quiet && ` · ${t('speaks only when there is news', 'لا يتكلم إلا إذا جدّ شيء')}`}
        </span>
        {g.watching?.error && (
          <span className="tiny ag2-err">
            <Icon name="triangle-alert" size={12} />
            {errorText(g.watching.error)}
          </span>
        )}
        {last && (
          <span className="tiny muted ag2-last">
            {t('Last run', 'آخر تشغيل')} <RelTime at={last.ended_at || last.created_at} />
            {' · '}
            {last.status === 'quiet' ? t('nothing new', 'لا جديد') : last.thread_id ? <Link to={`/chat/${last.thread_id}`}>{t('read the report', 'اقرأ التقرير')}</Link> : statusText(last.status, t)}
          </span>
        )}
      </div>
      <div className="ag2-goal-acts">
        {g.open ? (
          <Link className="btn sm ghost" to={g.open.thread_id ? `/chat/${g.open.thread_id}` : '/agent'}>
            <span className="ag2-pulse" aria-hidden />
            {g.open.status === 'waiting' ? t('Needs you', 'يحتاجك') : g.open.status === 'queued' ? t('In line', 'في الانتظار') : t('Working', 'يعمل')}
          </Link>
        ) : (
          <button className="btn sm" disabled={!!busy} onClick={() => act('run', () => runGoal(g.id, t))}>
            <Icon name="play" />
            {t('Run now', 'شغّل الآن')}
          </button>
        )}
        {/* One action in view; changing and archiving are in the row's menu. */}
        <Dropdown
          trigger={(open, toggle) => (
            <button className={cx('btn sm ghost icon', open && 'on')} onClick={toggle} title={t('More', 'المزيد')} aria-label={t(`Options for ${g.title}`, `خيارات ${g.title}`)} aria-expanded={open}>
              <Icon name="ellipsis" />
            </button>
          )}
          items={[
            { icon: <Icon name="pencil" />, label: t('Change', 'تعديل'), onClick: onEdit },
            { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: archive, disabled: !!busy },
          ]}
        />
      </div>
    </div>
  );
}

export function statusText(s: Ticket['status'], t: (en: string, ar: string) => string) {
  const m: Record<Ticket['status'], [string, string]> = {
    queued: ['In line', 'في الانتظار'],
    running: ['Working', 'يعمل'],
    waiting: ['Needs you', 'يحتاجك'],
    done: ['Done', 'تمّ'],
    quiet: ['Nothing new', 'لا جديد'],
    failed: ['Did not finish', 'لم يكتمل'],
    stopped: ['Stopped', 'أُوقف'],
    skipped: ['Skipped', 'تُخطّي'],
  };
  return t(...m[s]);
}

/** Add or change a goal. A starter fills it in; watching picks from what this person has shared or connected. */
function GoalForm({ goal, template, agents, owner, onClose, onSaved }: { goal?: Goal; template?: Template; agents: AgentInfo[]; owner?: string; onClose: () => void; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const nameOf = useAgentName();
  const [agentId, setAgentId] = useState(goal?.agent_id ?? (owner && !agents.find((a) => a.id === owner)?.is_default ? owner : ''));
  const src = useApi<Sources>('resident/sources');
  const [title, setTitle] = useState(goal?.title ?? (template ? tx(template.title) : ''));
  const [brief, setBrief] = useState(goal?.brief ?? (template ? tx(template.brief) : ''));
  const [when, setWhen] = useState<When>(goal?.when ?? template?.when ?? { kind: 'weekdays', at: '07:30' });
  const [watch, setWatch] = useState<Watch | null>(goal?.watch ?? null);
  const [quiet, setQuiet] = useState(goal?.quiet ?? template?.quiet ?? false);
  // New goals that watch something sort what they find; older ones keep working on every item until switched.
  const [sorted, setSorted] = useState(goal?.sorted ?? true);
  const [minutes, setMinutes] = useState(goal?.max_minutes ?? 20);
  const [busy, setBusy] = useState(false);
  const want = template?.watch;

  // What can be watched, as one list: folders first, then mail, calendars and other reading tools.
  const options = useMemo(() => {
    const d = src.data;
    if (!d) return [];
    const order = { mail: 0, calendar: 1, other: 2 };
    return [
      ...d.folders.map((f) => ({ key: `f:${f.id}`, kind: 'folder' as const, icon: 'folder-open', label: f.name, watch: { kind: 'folder', grantId: f.id } as Watch })),
      ...[...d.tools].sort((a, b) => order[a.kind] - order[b.kind]).map((x) => ({ key: `t:${x.name}`, kind: x.kind, icon: x.kind === 'mail' ? 'mail' : x.kind === 'calendar' ? 'calendar' : 'plug-zap', label: tx(x.title), watch: { kind: 'tool', tool: x.name, label: tx(x.title) } as Watch })),
    ];
  }, [src.data, tx]);
  const keyOf = (w: Watch | null) => (!w ? '' : w.kind === 'folder' ? `f:${w.grantId}` : `t:${w.tool}`);
  // A starter that watches mail or a folder picks the first one it finds.
  useEffect(() => {
    if (when.kind !== 'watch' || watch || !want) return;
    const first = options.find((o) => o.kind === want);
    if (first) setWatch(first.watch);
  }, [options, when.kind, watch, want]);

  const save = async () => {
    setBusy(true);
    try {
      const body = { title, brief, when, watch: when.kind === 'watch' ? watch : null, quiet, ...(when.kind === 'watch' ? { sorted } : {}), maxMinutes: minutes, ...(agents.length > 1 ? { agentId: agentId || null } : {}) };
      if (goal) await api(`resident/goals/${goal.id}`, { method: 'PATCH', body });
      else await api('resident/goals', { body });
      toast(goal ? t('Goal changed', 'تم تعديل الهدف') : t('Goal added', 'تمت إضافة الهدف'), { tone: 'ok' });
      onSaved();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const kinds: { id: WhenKind; label: string }[] = [
    { id: 'weekdays', label: t('Weekdays', 'أيام العمل') },
    { id: 'daily', label: t('Every day', 'كل يوم') },
    { id: 'weekly', label: t('Weekly', 'أسبوعيًا') },
    { id: 'every', label: t('Every few hours', 'كل بضع ساعات') },
    { id: 'watch', label: t('When something changes', 'عند حدوث تغيير') },
    { id: 'manual', label: t('Only when I run it', 'عندما أشغّله فقط') },
  ];
  const setKind = (k: WhenKind) => setWhen(k === 'every' ? { kind: k, hours: when.hours || 3 } : k === 'weekly' ? { kind: k, day: when.day ?? 5, at: when.at || '16:00' } : k === 'daily' || k === 'weekdays' ? { kind: k, at: when.at || '07:30' } : { kind: k });
  const ready = title.trim() && brief.trim() && (when.kind !== 'watch' || watch);

  return (
    <Modal
      open
      onClose={onClose}
      icon={<Icon name="target" />}
      title={goal ? t('Change the goal', 'تعديل الهدف') : t('A new goal', 'هدف جديد')}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" disabled={!ready || busy} onClick={save}>
            {goal ? t('Save', 'حفظ') : t('Add the goal', 'إضافة الهدف')}
          </button>
        </>
      }
    >
      <div className="ag2-form">
        <Field label={t('Name', 'الاسم')}>
          <input className="input" dir="auto" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={t('Morning brief', 'موجز الصباح')} autoFocus />
        </Field>
        <Field label={t('What should it do?', 'ماذا يفعل؟')} hint={t('Say what you want to know or have done, and how short the answer should be.', 'قل ما تريد معرفته أو إنجازه، وكم يكون الرد قصيرًا.')}>
          <textarea className="textarea" dir="auto" rows={4} value={brief} maxLength={4000} onChange={(e) => setBrief(e.target.value)} />
        </Field>
        {agents.length > 1 && (
          <Field label={t('Assistant', 'المساعد')}>
            <select className="select" value={agentId || agents.find((a) => a.is_default)?.id || ''} onChange={(e) => setAgentId(agents.find((a) => a.id === e.target.value)?.is_default ? '' : e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {nameOf(a)}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t('When', 'متى')}>
          <select className="select" value={when.kind} onChange={(e) => setKind(e.target.value as WhenKind)}>
            {kinds.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
        {(when.kind === 'daily' || when.kind === 'weekdays' || when.kind === 'weekly') && (
          <div className="ag2-form-row">
            {when.kind === 'weekly' && (
              <Field label={t('Day', 'اليوم')}>
                <select className="select" value={when.day ?? 5} onChange={(e) => setWhen({ ...when, day: Number(e.target.value) })}>
                  {DAYS.map((d, i) => (
                    <option key={i} value={i}>
                      {tx(d)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={t('Time', 'الوقت')}>
              <input className="input" type="time" dir="ltr" value={when.at || '07:30'} onChange={(e) => setWhen({ ...when, at: e.target.value })} />
            </Field>
          </div>
        )}
        {when.kind === 'every' && (
          <Field label={t('How often', 'كم مرة')}>
            <Seg options={HOURS.map((h) => ({ id: String(h), label: h === 1 ? t('1 hour', 'ساعة') : t(`${h} hours`, `${h} ساعات`) }))} value={String(when.hours || 3)} onChange={(v) => setWhen({ kind: 'every', hours: Number(v) })} />
          </Field>
        )}
        {when.kind === 'watch' && (
          <Field
            label={t('Watch', 'راقب')}
            hint={
              <>
                {t('Checked every few minutes. The first look only notes what is there now.', 'يُفحص كل بضع دقائق. النظرة الأولى تسجّل ما هو موجود الآن فقط.')}{' '}
                <Link to="/settings/tools">{t('Share a folder', 'شارك مجلدًا')}</Link>
                {' · '}
                <Link to="/settings/integrations">{t('Connect mail or a calendar', 'اربط البريد أو التقويم')}</Link>
              </>
            }
          >
            <select className="select" value={keyOf(watch)} onChange={(e) => setWatch(options.find((o) => o.key === e.target.value)?.watch ?? null)} disabled={!options.length}>
              <option value="">{src.data && !options.length ? t('Nothing shared or connected yet', 'لا شيء مشارك أو مرتبط بعد') : t('Pick one…', 'اختر…')}</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.kind === 'folder' ? t(`Folder: ${o.label}`, `مجلد: ${o.label}`) : o.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <label className="ag2-check">
          <Switch on={quiet} onChange={setQuiet} label={t('Only tell me when there is something new', 'لا تخبرني إلا إذا جدّ شيء')} />
          <span>
            <b>{t('Only tell me when there is something new', 'لا تخبرني إلا إذا جدّ شيء')}</b>
            <span className="tiny muted">{t('Runs with nothing new end quietly, with no notice.', 'المرات التي لا جديد فيها تنتهي بهدوء دون تنبيه.')}</span>
          </span>
        </label>
        {when.kind === 'watch' && (
          <label className="ag2-check">
            <Switch on={sorted} onChange={setSorted} label={t('Sort what it finds first', 'افرز ما يجده أولًا')} />
            <span>
              <b>{t('Sort what it finds first', 'افرز ما يجده أولًا')}</b>
              <span className="tiny muted">{t('Only what needs you today starts work. What can wait goes in the morning brief; the rest is set aside and counted.', 'لا يبدأ العمل إلا على ما يحتاجك اليوم. ما يحتمل الانتظار يذهب إلى موجز الصباح، والباقي يُترك جانبًا ويُعدّ.')}</span>
            </span>
          </label>
        )}
        <Field label={t('Time limit', 'المهلة')} hint={t('The assistant is stopped if one run takes longer.', 'يُوقَف المساعد إذا استغرق تشغيل واحد وقتًا أطول.')}>
          <select className="select" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {[5, 10, 20, 30, 60, 120].map((m) => (
              <option key={m} value={m}>
                {t(`${m} minutes`, `${m} دقيقة`)}
              </option>
            ))}
          </select>
        </Field>
        <p className="tiny muted ag2-form-note">
          <Icon name="shield-check" size={12} />
          {t('It can read and draft on its own. Anything it would send or change waits for your OK.', 'يستطيع القراءة والصياغة وحده. وكل ما قد يرسله أو يغيّره ينتظر موافقتك.')}
        </p>
      </div>
    </Modal>
  );
}
