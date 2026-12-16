// Building blocks for showing agent work: the step log, plan, approval and question cards and the
// sources sheet. Used by the live job panel, the conversation view and Activity.
import { useState, type ReactNode } from 'react';
import { api, ApiError, onPhone, useApi } from '../lib/api.ts';
import { errorText } from '../lib/errors.ts';
import { showHidden } from '../../server/invisible.ts';
import { useI18n } from '../lib/i18n.tsx';
import { refreshSummary } from '../lib/summary.ts';
import { useSession } from '../lib/session.tsx';
import type { Citation } from '../lib/types.ts';
import { cx, Icon, Badge, Cls, Spinner, toast, toastError } from '../ui/index.tsx';
import { BrowserView } from './BrowserView.tsx';
import { useJob, type Approval, type JobBrief, type Question, type Step } from './useJob.ts';
import { openCitations } from './SourceReader.tsx';
import { DraftLetter, useDraftEdit } from './DraftLetter.tsx';
import { FileChange } from './FileChange.tsx';
import { SECTIONS, sectionText } from '../pages/admin/shared.tsx';

const VERB_ICON: Record<string, string> = {
  read: 'book-open',
  search: 'search',
  draft: 'pen-line',
  change: 'square-pen',
  send: 'send',
  plan: 'list-checks',
  ask: 'message-circle-question',
  model: 'cpu',
  class: 'shield-half',
  note: 'message-square-text',
  error: 'triangle-alert',
  check: 'list-check',
  resume: 'history',
  stop: 'octagon-x',
  retry: 'refresh-cw',
  approval: 'shield-check',
  skill: 'wand-sparkles',
  remember: 'notebook-pen',
  loop: 'repeat',
  steer: 'message-square-plus',
  compact: 'layers',
  limit: 'timer',
  helper: 'users',
  browse: 'globe',
  act: 'mouse-pointer-click',
};

export const stepIcon = (s: Pick<Step, 'verb' | 'kind'>) => VERB_ICON[s.verb || ''] || VERB_ICON[s.kind] || 'dot';

/** Bilingual step text: Arabic titles and summaries when the step has them. */
export function useStepText() {
  const { lang, tx } = useI18n();
  return (s: Step) => {
    const title = lang === 'ar' && s.title_ar ? s.title_ar : s.title;
    const sum = s.result?.summary;
    const detail = lang === 'ar' && sum && typeof sum === 'object' ? tx(sum) : s.detail;
    return { title, detail };
  };
}

export function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  if (status === 'running' || status === 'queued') return <Spinner className="ag-spin" />;
  const map: Record<string, [string, string]> = {
    done: ['check', 'ok'],
    waiting: ['hourglass', 'attention'],
    error: ['x', 'danger'],
    failed: ['x', 'danger'],
    denied: ['ban', 'danger'],
    skipped: ['minus', 'muted'],
    stopped: ['octagon-x', 'danger'],
  };
  const [name, tone] = map[status] || ['circle', 'muted'];
  return <Icon name={name} size={size} className={`ag-st ${tone}`} />;
}

export function jobStatusLabel(status: string, t: (en: string, ar?: string) => string) {
  return (
    {
      queued: t('Queued', 'في الانتظار'),
      running: t('Working', 'قيد العمل'),
      waiting: t('Waiting for a person', 'بانتظار شخص'),
      done: t('Done', 'اكتمل'),
      failed: t('Failed', 'تعذّر'),
      stopped: t('Stopped', 'أُوقف'),
    } as Record<string, string>
  )[status] || status;
}

export function JobStatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const tone = status === 'done' ? 'ok' : status === 'waiting' ? 'attention' : status === 'failed' || status === 'stopped' ? 'danger' : 'accent';
  return (
    <Badge tone={tone as any} className="ag-status">
      {status === 'running' || status === 'queued' ? <span className="dot live" /> : null}
      {jobStatusLabel(status, t)}
    </Badge>
  );
}

// ---- citations -----------------------------------------------------------------------------------
// The reader (full document at the cited passage) and the list live in SourceReader.tsx.
export { openCitations, CitationList } from './SourceReader.tsx';

export function CiteChips({ ns, citations }: { ns?: number[] | null; citations: (Citation & { n: number })[] }) {
  if (!ns?.length) return null;
  return (
    <span className="ag-chips">
      {ns.map((n) => (
        <button key={n} className="ag-chip" onClick={(e) => (e.stopPropagation(), openCitations(citations, n))} title={citations.find((c) => c.n === n)?.title}>
          {n}
        </button>
      ))}
    </span>
  );
}

// ---- plan and steps ------------------------------------------------------------------------------
export function PlanList({ plan }: { plan: JobBrief['plan'] }) {
  if (!plan?.steps?.length) return null;
  return (
    <>
      <ol className="ag-plan">
        {plan.steps.map((s, i) => (
          <li key={i} className={s.status}>
            <span className="ag-plan-box">{s.status === 'done' ? <Icon name="check" size={12} /> : s.status === 'active' ? <span className="dot live" /> : null}</span>
            <span dir="auto">{s.text}</span>
          </li>
        ))}
      </ol>
      <DoneWhen plan={plan} />
    </>
  );
}

/** The finish line the agent set, and once it has checked its work, which points were met. */
export function DoneWhen({ plan }: { plan: JobBrief['plan'] }) {
  const { t } = useI18n();
  const points = plan?.check?.points?.length ? plan.check.points : (plan?.doneWhen || []).map((text) => ({ text, met: undefined as boolean | undefined, why: undefined as string | undefined }));
  if (!points.length) return null;
  return (
    <div className="ag-done-when">
      <div className="tiny muted ag-done-when-head">
        <Icon name="flag" size={12} />
        {plan?.check ? t('Checked before reporting done', 'تم التحقق قبل إعلان الاكتمال') : t('Done when', 'يكتمل عندما')}
      </div>
      <ul>
        {points.map((p, i) => (
          <li key={i} className={p.met === true ? 'met' : p.met === false ? 'unmet' : undefined} title={p.why || undefined}>
            <Icon name={p.met === true ? 'circle-check' : p.met === false ? 'circle-x' : 'circle'} size={13} className={p.met === true ? 'ag-st ok' : p.met === false ? 'ag-st danger' : 'ag-st muted'} />
            <span dir="auto">
              {p.text}
              {p.met === false && p.why ? <span className="muted"> · {p.why}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A step the second check decided, not a person (server/agent/toolrun.ts writes these words on the step):
 * 'refused' or 'allowed'. Null for every other step.
 */
const secondCheck = (s: Step): 'refused' | 'allowed' | null => (s.status === 'denied' && /^Refused by the second check/.test(s.detail || '') ? 'refused' : /^Allowed by the second check/.test(s.detail || '') ? 'allowed' : null);

/**
 * `ownerId`: whose work these steps are. Only that person is offered "Do it anyway" on a step the second check refused.
 * `jobId`: the work itself, so a refusal the person already set aside says so instead of offering the button again.
 */
export function StepLog({ steps, citations, compact, hideModel, hideOutcomes, ownerId, jobId }: { steps: Step[]; citations: (Citation & { n: number })[]; compact?: boolean; hideModel?: boolean; /** The turn shows "Undo" and "Stop" under its answer already (TurnOutcomes). */ hideOutcomes?: boolean; ownerId?: string; jobId?: string }) {
  const text = useStepText();
  const { t, duration } = useI18n();
  const { me } = useSession();
  const [open, setOpen] = useState<string | null>(null);
  const list = hideModel ? steps.filter((s) => s.kind !== 'model') : steps;
  const mine = !ownerId || ownerId === me?.user?.id;
  // Read only when a step here was refused by the second check: which of those refusals were set aside before.
  const refusedHere = mine && list.some((s) => secondCheck(s) === 'refused' && typeof s.result?.data?.review === 'string');
  const reviews = useApi<{ reviews: { id: string; overruled_at: string | null }[] }>(refusedHere && jobId ? `reviews?job=${jobId}` : null);
  const setAside = new Set((reviews.data?.reviews || []).filter((r) => r.overruled_at).map((r) => r.id));
  return (
    <ol className={cx('ag-steps', compact && 'compact')}>
      {list.map((s) => {
        const { title, detail } = text(s);
        const ms = s.ended_at ? new Date(s.ended_at).getTime() - new Date(s.started_at).getTime() : 0;
        const hasArgs = s.args && Object.keys(s.args).length > 0 && s.kind === 'tool';
        const undoable = s.status === 'done' && ((s.tool === 'write_file' && !!s.result?.data?.kept) || (s.tool === 'move_file' && !!s.result?.data?.from) || (s.tool === 'copy_file' && !!s.result?.data?.copied) || (s.tool === 'trash_file' && !!s.result?.data?.trashed));
        // A helper's line (stage 3C) opens the helper's own steps under it.
        const helperJob: string | undefined = s.verb === 'helper' ? s.result?.data?.helperJob : undefined;
        // A mission Sullam started from this chat: the person can stop it from here.
        const mission: string | undefined = !hideOutcomes && s.status === 'done' && s.tool === 'start_mission' && mine && typeof s.result?.data?.missionId === 'string' ? s.result.data.missionId : undefined;
        const checked = secondCheck(s);
        // The refusal the person may set aside once, for this step only.
        const review: string | undefined = checked === 'refused' && mine && typeof s.result?.data?.review === 'string' ? s.result.data.review : undefined;
        return (
          <li key={s.id} className={cx('ag-step', s.status, `k-${s.kind}`, s.verb === 'helper' && 'v-helper')}>
            <span className="ag-step-ico">{s.status === 'running' ? <Spinner className="ag-spin" /> : <Icon name={stepIcon(s)} size={13} />}</span>
            <div className="ag-step-body">
              <div className="ag-step-title">
                <span className="grow" dir="auto">
                  {title}
                </span>
                {s.status === 'waiting' && <Badge tone="attention">{t('Waiting', 'بانتظار')}</Badge>}
                {/* The eye marks what the second check decided, so it is not taken for a person's decision. */}
                {checked === 'refused' ? (
                  <Badge tone="danger" icon="scan-eye" title={t('Decided by the second check', 'قرار الفحص الثاني')}>
                    {t('Refused', 'مرفوضة')}
                  </Badge>
                ) : (
                  s.status === 'denied' && <Badge tone="danger">{t('Not allowed', 'غير مسموح')}</Badge>
                )}
                {checked === 'allowed' && (
                  <Badge tone="outline" icon="scan-eye" title={t('Decided by the second check', 'قرار الفحص الثاني')}>
                    {t('Allowed', 'مسموح')}
                  </Badge>
                )}
                {s.status === 'error' && <Badge tone="danger">{t('Error', 'خطأ')}</Badge>}
                {!compact && ms > 900 && <span className="tiny muted mono">{duration(ms)}</span>}
              </div>
              {detail && (
                <div className="ag-step-detail" dir="auto">
                  {detail}
                </div>
              )}
              {typeof s.result?.data?.shot === 'string' && s.result.data.shot.startsWith('/api/browser/shots/') && (
                <a className="ag-shot" href={s.result.data.shot} target="_blank" rel="noreferrer">
                  <img src={s.result.data.shot} alt={t('Picture of the page', 'صورة الصفحة')} loading="lazy" />
                </a>
              )}
              {(s.citations?.length || (hasArgs && !compact) || undoable || helperJob || review || mission) && (
                <div className="row gap-4 ag-step-meta">
                  <CiteChips ns={s.citations} citations={citations} />
                  {undoable && <PutBack s={s} />}
                  {mission && <StopMission id={mission} />}
                  {review && <DoAnyway reviewId={review} already={setAside.has(review)} />}
                  {helperJob && (
                    <button className="ag-link" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                      <Icon name="list" size={12} /> {open === s.id ? t('Hide its steps', 'إخفاء خطواته') : t('Show its steps', 'عرض خطواته')}
                    </button>
                  )}
                  {hasArgs && !compact && (
                    <button className="ag-link" onClick={() => setOpen(open === s.id ? null : s.id)}>
                      <Icon name="braces" size={12} /> {open === s.id ? t('Hide input', 'إخفاء المدخلات') : t('Show input', 'عرض المدخلات')}
                    </button>
                  )}
                </div>
              )}
              {open === s.id && helperJob && <HelperSteps jobId={helperJob} />}
              {open === s.id && !helperJob && (
                <pre className="ag-args" dir="ltr">
                  <span className="muted">{s.tool}</span>
                  {'\n'}
                  {JSON.stringify(s.args, null, 2)}
                </pre>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** A helper's own steps, live while it works, shown under its line in the step log of the work that asked for it. */
function HelperSteps({ jobId }: { jobId: string }) {
  const { t } = useI18n();
  const { data, error } = useJob(jobId);
  if (error) return <div className="tiny muted ag-sub">{t('Its steps could not be loaded.', 'تعذّر تحميل خطواته.')}</div>;
  if (!data)
    return (
      <div className="ag-sub">
        <Spinner />
      </div>
    );
  const steps = data.steps.filter((x) => x.kind !== 'model');
  return (
    <div className="ag-sub">
      {steps.length ? <StepLog steps={steps} citations={data.citations} compact ownerId={data.job.user_id} jobId={jobId} /> : <div className="tiny muted">{t('No steps yet.', 'لا خطوات بعد.')}</div>}
    </div>
  );
}

/** What a finished turn left running, as the server reads it from the steps (GET threads/:id, `outcomes`): a mission. */
export interface TurnOutcome {
  kind: 'mission';
  id: string;
  name: string;
  /** A mission: whether it still runs. */
  live?: boolean;
}

/** Under an answer: what the turn left running, so the person can take it back without opening the steps. */
export function TurnOutcomes({ items }: { items: TurnOutcome[] }) {
  return (
    <div className="chat-decided">
      {items.map((o) => (
        <StopMission key={o.id} id={o.id} name={o.name} ended={o.live === false} />
      ))}
    </div>
  );
}

/** "Follow it · Stop": a mission runs on by itself, and the person can stop it from the chat. */
function StopMission({ id, name, ended }: { id: string; /** Given when the line stands on its own under the answer. */ name?: string; ended?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'busy' | 'stopped'>('idle');
  const title = name ? (
    <>
      <Icon name="target" size={12} />
      <b dir="auto">{name}</b>
      <span>·</span>
    </>
  ) : null;
  if (state === 'stopped' || ended)
    return (
      <span className="tiny muted row gap-4" role="status">
        {title}
        {state === 'stopped' ? t('Mission stopped', 'أُوقفت المهمة') : t('Mission ended', 'انتهت المهمة')}
      </span>
    );
  const stop = async () => {
    setState('busy');
    try {
      await api(`resident/long/${id}/stop`, { body: {} });
      setState('stopped');
    } catch (e) {
      toastError(e);
      setState('idle');
    }
  };
  return (
    <span className="tiny muted row gap-4">
      {title}
      {name && (
        <>
          <span>{t('a mission working by itself', 'مهمة تعمل وحدها')}</span>
          <span>·</span>
        </>
      )}
      <a className="ag-link" href="#/agent?tab=long">
        <Icon name="hourglass" size={12} /> {t('Follow it', 'تابعها')}
      </a>
      ·
      <button type="button" className="ag-link" disabled={state === 'busy'} onClick={stop}>
        <Icon name="square" size={12} /> {t('Stop', 'أوقف')}
      </button>
    </span>
  );
}

/**
 * A question Sullam did not wait for: at "Act and report" it goes on with the suggested answer and says so.
 * One line, "Assumed: …", and for the person whose work it is, "Change": their answer then reaches the work
 * as a message from them (POST questions/:id/answer).
 */
export function AssumedAnswer({ q, onDone, withQuestion }: { q: Question; onDone?: () => void; withQuestion?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const change = async (body: { optionId?: string; answer?: string }, key: string) => {
    setBusy(key);
    try {
      const r = await api<{ told?: boolean }>(`questions/${q.id}/answer`, { body });
      toast(r.told ? t('Sullam was told, and will adjust the work.', 'أُبلغ سُلّم وسيعدّل العمل.') : t('Your answer is kept.', 'حُفظت إجابتك.'), { tone: 'ok' });
      setOpen(false);
      refreshSummary(0);
      onDone?.();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const others = q.options.filter((o) => o.label !== q.answer);
  return (
    <span className="ag-assumed tiny">
      <span>
        <Icon name="message-circle-question" size={12} />{' '}
        {withQuestion && (
          <>
            <span dir="auto">{q.question}</span> →{' '}
          </>
        )}
        {t('Assumed:', 'افتُرض:')} <b dir="auto">{q.answer}</b>
        {q.canChange && (
          <>
            {' · '}
            <button type="button" className="ag-link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {t('Change', 'تغيير')}
            </button>
          </>
        )}
      </span>
      {open && (
        <span className="ag-assumed-pick">
          <span className="ag-options">
            {others.map((o) => (
              <button key={o.id} type="button" className="btn sm" disabled={!!busy} onClick={() => change({ optionId: o.id }, o.id)}>
                {busy === o.id ? <Spinner /> : null}
                <span dir="auto">{o.label}</span>
              </button>
            ))}
          </span>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) change({ answer: text.trim() }, 'text');
            }}
          >
            <input className="input" placeholder={t('Or type your answer', 'أو اكتب إجابتك')} value={text} onChange={(e) => setText(e.target.value)} />
            <button className="btn sm" disabled={!text.trim() || !!busy}>
              {t('Answer', 'إجابة')}
            </button>
          </form>
        </span>
      )}
    </span>
  );
}

/**
 * "Do it anyway" on a step the second check refused: the person allows that one step, once, and Sullam is told
 * in the conversation to do it (POST reviews/:id/overrule). Raised at the computer only, so a phone is shown the
 * server's own sentence. Someone else's work is answered "not found": the button goes away without a word.
 * `already`: the person set this refusal aside before, so there is nothing left to press.
 */
function DoAnyway({ reviewId, already }: { reviewId: string; already?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'busy' | 'told' | 'allowed' | 'already' | 'gone'>('idle');
  // The failure itself is kept and worded when shown, so it follows a change of language.
  const [failure, setFailure] = useState<unknown>(undefined);
  if (state === 'gone') return null;
  if (state === 'told' || state === 'allowed')
    return (
      <span className="tiny muted row gap-4" role="status">
        <Icon name="check" size={12} /> {state === 'told' ? t('Allowed once. Sullam will try it again.', 'سُمح بها مرة واحدة. سيحاول سُلّم تنفيذها من جديد.') : t('Allowed once. Ask Sullam to try it again.', 'سُمح بها مرة واحدة. اطلب من سُلّم أن يحاول من جديد.')}
      </span>
    );
  if (state === 'already' || (already && state === 'idle'))
    return (
      <span className="tiny muted" role="status">
        {t('Already allowed.', 'سُمح بها من قبل.')}
      </span>
    );
  const go = async () => {
    setState('busy');
    setFailure(undefined);
    try {
      const r = await api<{ told: boolean }>(`reviews/${reviewId}/overrule`, { method: 'POST' });
      setState(r.told ? 'told' : 'allowed');
    } catch (e) {
      const status = e instanceof ApiError ? e.status : -1;
      if (status === 409) return setState('already');
      if (status === 404) return setState('gone');
      setFailure(e ?? new Error());
      setState('idle');
    }
  };
  return (
    <>
      <button type="button" className="btn sm" disabled={state === 'busy'} onClick={go}>
        {state === 'busy' ? <Spinner /> : null}
        {t('Do it anyway', 'نفّذها على أي حال')}
      </button>
      {failure !== undefined && (
        <span className="tiny ag-st danger" role="alert" dir="auto">
          {errorText(failure)}
        </span>
      )}
    </>
  );
}

/** "Put it back" on a finished change to a file in a shared folder: the earlier version, or the old place. */
function PutBack({ s }: { s: Step }) {
  const { t } = useI18n();
  const [undone, setUndone] = useState<string | null>(s.result?.undone || null);
  const [busy, setBusy] = useState(false);
  if (undone)
    return (
      <span className="tiny muted row gap-4">
        <Icon name="undo-2" size={12} /> {t('Put back', 'أُعيد')}
      </span>
    );
  const go = async () => {
    setBusy(true);
    try {
      const r = await api<{ shown: string; undone: string }>('folders/undo', { body: { stepId: s.id } });
      setUndone(r.undone);
      const done: Record<string, string> = {
        move_file: t(`Moved back to ${r.shown}`, `أُعيد إلى ${r.shown}`),
        copy_file: t(`Took away the copy ${r.shown}`, `أُزيلت النسخة ${r.shown}`),
        trash_file: t(`Brought ${r.shown} back from the Trash`, `أُعيد ${r.shown} من سلة المهملات`),
      };
      toast(done[s.tool || ''] || t(`Put back the earlier ${r.shown}`, `أُعيدت النسخة السابقة من ${r.shown}`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="ag-link" disabled={busy} onClick={go}>
      {busy ? <Spinner /> : <Icon name="undo-2" size={12} />} {s.tool === 'move_file' ? t('Move it back', 'أعده إلى مكانه') : s.tool === 'copy_file' ? t('Take the copy away', 'أزل النسخة') : s.tool === 'trash_file' ? t('Bring it back', 'أعده من السلة') : t('Put it back', 'استرجع النسخة السابقة')}
    </button>
  );
}

// ---- approvals and questions ---------------------------------------------------------------------
/** The Settings page that holds "Always allow", named as the person's own Settings name it (#57). */
function toolsPage(personal: boolean): { en: string; ar: string } {
  const s = SECTIONS.find((x) => x.id === 'tools');
  const l = s ? sectionText(s, personal).label : { en: 'Tools and access', ar: 'الأدوات والصلاحيات' };
  return { en: `Settings → ${l.en}`, ar: `الإعدادات ← ${l.ar}` };
}

export function ApprovalCard({ a, onDone }: { a: Approval; onDone?: () => void }) {
  const { t, rel, num, lang } = useI18n();
  const when = (iso: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const [details, setDetails] = useState(false);
  const [similar, setSimilar] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // What "Also allow" covers: this tool, later in this job.
  const tool = a.toolTitle || { en: a.tool, ar: a.tool };
  const edit = useDraftEdit(a.draft);
  const editedFields = Object.keys(a.edited || {});
  const decide = async (decision: 'approve' | 'reject' | 'takeover', always: boolean | 'place' = false) => {
    setBusy(always ? 'always' : decision);
    try {
      const edits = decision === 'approve' && edit.changed ? edit.edits : undefined;
      await api(`approvals/${a.id}`, { body: { decision, note: note.trim() || undefined, applySimilar: similar, edits, always: always || undefined } });
      edit.cancel();
      toast(
        always === 'place' && a.place
          ? t(`Allowed. Sullam will not ask again for this ${a.place.en}; elsewhere it still asks. Change this under ${page.en}.`, `تم السماح. لن يسأل سُلّم مجددًا عن هذا ${a.place.ar}، ويسأل في غيره. يمكنك تغيير ذلك من ${page.ar}.`)
          : always
          ? a.tool === 'run_code'
            ? t(`Allowed. Sullam will not ask again before running code. Change this under ${page.en}.`, `تم السماح. لن يسأل سُلّم مجددًا قبل تشغيل الشيفرة. يمكنك تغيير ذلك من ${page.ar}.`)
            : t(`Allowed. Sullam will not ask again before this tool. Change this under ${page.en}.`, `تم السماح. لن يسأل سُلّم مجددًا قبل هذه الأداة. يمكنك تغيير ذلك من ${page.ar}.`)
          : decision === 'takeover'
          ? t('Sullam’s browser window is open for you. Do the step there, then press Done.', 'نافذة متصفح سُلّم مفتوحة لك. نفّذ الخطوة فيها، ثم اضغط «تم».')
          : decision === 'approve'
          ? edits
            ? t('Approved with your edits. Sullam is sending exactly what you approved.', 'تمت الموافقة مع تعديلاتك. يرسل سُلّم ما اعتمدته كما هو.')
            : t('Approved. Sullam is continuing.', 'تمت الموافقة. يواصل سُلّم العمل.')
          : t('Declined. Nothing was done.', 'تم الرفض. لم يُنفَّذ شيء.'),
        { tone: decision === 'approve' ? 'ok' : undefined },
      );
      refreshSummary(0);
      onDone?.();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const pending = a.status === 'pending';
  const mine = pending && !!a.canDecide;
  // Without a letter to read, what was prepared can still be opened as it will be carried out.
  // A change to a file on this computer shows the text before and after instead of the raw input.
  const fileEdit = a.tool === 'write_file' && !!a.args && typeof a.args === 'object';
  // A program is shown as the program, with what the box allows it, not as raw input.
  const codeRun = a.tool === 'run_code' && !!a.args && typeof a.args === 'object' && typeof a.args.code === 'string';
  const hasArgs = !a.draft && !fileEdit && !codeRun && a.args && typeof a.args === 'object' && Object.keys(a.args).length > 0;
  // A short, flat set of values reads better as rows (what, which, how much) than as text in brackets.
  const flat = hasArgs ? argRows(a.args, num) : null;
  // What will happen, with every character nobody sees written out as a mark (server/invisible.ts), so the
  // card shows what is stored, in the order it is stored.
  const shownPreview = a.preview_ar ? t(String(a.preview || ''), a.preview_ar) : String(a.preview || '');
  const sentence = showHidden(flat ? shownPreview.replace(/\s*\([^()]*:[^()]*\)(\.?)$/, '$1') : shownPreview);
  // A value the sentence already states in full is not repeated under it.
  const rows = flat?.filter(([, v]) => v.length < 12 || !sentence.includes(v)) || [];
  const head: Record<string, [string, string, string]> = {
    pending: ['stamp', mine ? t('Ready for your approval', 'جاهز لموافقتك') : t('Waiting for approval', 'بانتظار الموافقة'), 'attention'],
    approved: ['circle-check', editedFields.length ? t(`Edited and approved by ${a.decidedByName || a.decided_by}`, `عدّله ووافق عليه ${a.decidedByName || a.decided_by}`) : t(`Approved by ${a.decidedByName || a.decided_by}`, `وافق عليه ${a.decidedByName || a.decided_by}`), 'ok'],
    rejected: ['circle-x', t(`Declined by ${a.decidedByName || a.decided_by}`, `رفضه ${a.decidedByName || a.decided_by}`), 'danger'],
    taken: ['hand', t(`Done by ${a.decidedByName || a.decided_by} themself`, `نفّذه ${a.decidedByName || a.decided_by} بنفسه`), 'ok'],
    expired: ['clock-alert', a.note && /^Nobody answered/.test(a.note) ? t('Not done: nobody answered in time', 'لم يُنفَّذ: لم يجب أحد في الوقت') : t('No longer needed (the job ended)', 'لم يعد مطلوبًا (انتهت المهمة)'), 'muted'],
  };
  const [icon, label, tone] = head[a.status] || head.pending;
  const { me } = useSession();
  // While the emergency stop is on nothing can be approved; declining and doing it oneself still work.
  const stopped = !!me?.emergency?.active;
  const personal = me?.workspace?.kind === 'personal';
  // The Settings page "Always allow" is changed on, as this person's Settings names it.
  const page = toolsPage(personal);
  // In a personal workspace the reason is plain; a team keeps the policy's own words for its record.
  // A tool's own reason, given in both languages (why this step in particular), is shown to both.
  const why = a.reason_ar ? t(a.reason, a.reason_ar) : personal ? personalReason(a.risk, t, a.tool) : a.reason;
  // Under the plain reason, the specific one when it says more (round 19): it was hidden in a personal workspace.
  const specific = !a.reason_ar && personal && a.reason && a.reason !== why ? a.reason : '';
  const undo = a.undo === 'no' ? t('Cannot be undone', 'لا يمكن التراجع عنه') : a.undo === 'partly' ? t('Can be partly undone', 'يمكن التراجع عن جزء منه') : a.undo === 'yes' ? t('You can put it back', 'يمكنك إرجاعه') : '';
  const now = a.why?.now ? t(a.why.now.en, a.why.now.ar) : '';
  const read = a.why?.read?.length ? a.why.read.slice(0, 4).join(t(', ', '، ')) + (a.why.read.length > 4 ? t(` and ${a.why.read.length - 4} more`, ` و${a.why.read.length - 4} غيرها`) : '') : '';
  return (
    <div className={cx('ag-card ag-approval', pending && 'pending', tone)}>
      <div className="ag-card-head">
        <Icon name={icon} size={16} />
        <b className="grow">{label}</b>
        <Badge tone={a.risk === 'external' ? 'danger' : 'outline'}>{riskLabel(a.risk, t, a.tool, personal)}</Badge>
      </div>
      {/* One sentence: what will happen if this is approved, whether it can be undone, and the class of what it is about. */}
      <div className="ag-preview" dir="auto">
        {sentence}
        {undo && (
          <span className={cx('tiny', a.undo === 'no' ? 'ag-undo-no' : 'muted')}>
            {' · '}
            {undo}
          </span>
        )}
        {a.data_class && (
          <>
            {' '}
            <Cls c={a.data_class} />
          </>
        )}
      </div>
      {/* Why this is asked now, and what the work read before it (round 19). */}
      {(now || read) && (
        <div className="ag-context tiny muted col gap-4">
          {now && (
            <span dir="auto">
              <b>{t('Why now', 'لماذا الآن')}:</b> {now}
            </span>
          )}
          {now && !!a.why?.items?.length && (
            <ul className="col gap-4">
              {a.why.items.map((x, i) => (
                <li key={i} dir="auto">
                  {x}
                </li>
              ))}
            </ul>
          )}
          {read && (
            <span dir="auto">
              <b>{t('After reading', 'بعد قراءة')}:</b> {read}
            </span>
          )}
        </div>
      )}
      {pending && a.lapses_at && (
        <div className="ag-lapse tiny muted">
          <Icon name="hourglass" size={12} />
          {t(`Waits until ${when(a.lapses_at)}; not done if nobody answers by then.`, `ينتظر حتى ${when(a.lapses_at)}؛ ولا يُنفَّذ إن لم يجب أحد.`)}
        </div>
      )}
      {rows.length > 0 && (
        <dl className="ag-rows">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt dir="auto">{k}</dt>
              <dd dir="auto">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {a.draft && (
        <DraftLetter
          className="ag-letter"
          draft={a.status === 'approved' && a.edited ? { ...a.draft, ...a.edited } : a.draft}
          edit={mine ? edit : undefined}
          edited={a.status === 'approved' && editedFields.length ? { byName: a.decidedByName || a.decided_by, at: a.decided_at, fields: editedFields } : null}
          lines={pending ? 4 : 2}
        />
      )}
      {fileEdit && <FileChange args={a.args} live={pending} />}
      {/* A step in Sullam's browser: the page it is about to act on (stage 9A). */}
      {pending && a.tool.startsWith('browser_') && a.job_id && <BrowserView jobId={a.job_id} live compact />}
      {codeRun && <CodeToRun args={a.args} lines={pending ? 14 : 6} />}
      {hasArgs && !flat && details && (
        <pre className="ag-args" dir="ltr">
          {JSON.stringify(a.args, null, 2)}
        </pre>
      )}
      <div className="ag-why tiny muted">
        <span dir="auto">{why}</span>
        {specific && (
          <span className="ag-why-specific" dir="auto">
            {specific}
          </span>
        )}
        {hasArgs && !flat && (
          <button type="button" className="ag-link" onClick={() => setDetails(!details)} aria-expanded={details}>
            <Icon name="braces" size={12} /> {details ? t('Hide details', 'إخفاء التفاصيل') : t('Show details', 'عرض التفاصيل')}
          </button>
        )}
      </div>
      {a.note && (
        <div className="small">
          <Icon name="quote" size={12} /> {a.note}
        </div>
      )}
      {pending && !a.canDecide && (
        <div className="ag-waiting">
          <Icon name={a.below ? 'shield' : 'user-round-check'} size={14} />
          {a.below ? t(a.below.en, a.below.ar) : t(`Waiting for ${a.assigneeName || a.assignee}`, `بانتظار ${a.assigneeName || a.assignee}`)} · {rel(a.created_at)}
        </div>
      )}
      {mine && (
        <>
          {stopped && !a.personDoes && (
            <div className="tiny muted" role="note">
              <Icon name="octagon-x" size={12} />{' '}
              {t('The emergency stop is on, so this waits. Once the stop is released you can say yes here. You can still decline.', 'إيقاف الطوارئ مفعّل، لذا ينتظر هذا. بعد رفع الإيقاف يمكنك الموافقة هنا. ما زال بإمكانك الرفض.')}
            </div>
          )}
          {noting && <input className="input" autoFocus placeholder={t('A note for the record (optional)', 'ملاحظة للسجل (اختياري)')} value={note} onChange={(e) => setNote(e.target.value)} />}
          <div className="ag-decide">
            {!noting && (
              <button type="button" className="ag-link" onClick={() => setNoting(true)}>
                <Icon name="message-square-text" size={12} /> {t('Add a note', 'أضف ملاحظة')}
              </button>
            )}
            <span className="grow" />
            {edit.editing ? (
              <button type="button" className="btn sm ghost" disabled={!!busy} onClick={edit.cancel}>
                {t('Cancel edit', 'إلغاء التعديل')}
              </button>
            ) : (
              <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => decide('reject')}>
                {busy === 'reject' ? <Spinner /> : <Icon name="x" />}
                {t('Decline', 'رفض')}
              </button>
            )}
            {!!a.draft?.editable.length && !edit.editing && (
              <button type="button" className="btn sm" disabled={!!busy} onClick={edit.start}>
                <Icon name="pencil" />
                {t('Edit first', 'عدّل أولًا')}
              </button>
            )}
            {a.place && !a.personDoes && !onPhone() && !edit.editing && (
              <button type="button" className="btn sm" disabled={!!busy || stopped} onClick={() => decide('approve', 'place')} title={t(`Do not ask again for this ${a.place.en}. Anywhere else Sullam still asks.`, `لا تسأل مجددًا عن هذا ${a.place.ar}. ويسأل سُلّم في أي مكان آخر.`)}>
                {busy === 'always' ? <Spinner /> : <Icon name="check-check" />}
                {t(`Always allow ${a.place.en}`, `اسمح دائمًا ${a.place.ar}`)}
              </button>
            )}
            {a.remember && !a.place && !a.personDoes && !onPhone() && !edit.editing && (
              <button type="button" className="btn sm" disabled={!!busy || stopped} onClick={() => decide('approve', true)} title={a.tool === 'run_code' ? t(`Do not ask again before running code. You can change this in ${page.en}.`, `لا تسأل مجددًا قبل تشغيل الشيفرة. يمكنك تغيير ذلك من ${page.ar}.`) : /^(write|move|save)_file$/.test(a.tool) ? t(`Do not ask again before changing files in folders you shared. You can change this in ${page.en}.`, `لا تسأل مجددًا قبل تغيير الملفات في المجلدات التي شاركتها. يمكنك تغيير ذلك من ${page.ar}.`) : t(`Do not ask again before this tool. You can change this in ${page.en}.`, `لا تسأل مجددًا قبل هذه الأداة. يمكنك تغيير ذلك من ${page.ar}.`)}>
                {busy === 'always' ? <Spinner /> : <Icon name="check-check" />}
                {t('Always allow this', 'اسمح بهذا دائمًا')}
              </button>
            )}
            {a.canTakeOver && !edit.editing && (
              <button type="button" className={a.personDoes ? 'btn sm primary' : 'btn sm'} disabled={!!busy} onClick={() => decide('takeover')} title={t('Sullam’s browser window opens for you to do this step yourself. Sullam does not see what you type.', 'تُفتح لك نافذة متصفح سُلّم لتنفّذ هذه الخطوة بنفسك، ولا يرى سُلّم ما تكتبه.')}>
                {busy === 'takeover' ? <Spinner /> : <Icon name="hand" />}
                {t('I’ll do it myself', 'سأفعلها بنفسي')}
              </button>
            )}
            {/* Paying is the person's own click (round 19): there is no Approve, only "I'll do it myself" or Decline. */}
            {!a.personDoes && (
              <button type="button" className="btn sm primary" disabled={!!busy || edit.empty || stopped} onClick={() => decide('approve')}>
                {busy === 'approve' ? <Spinner /> : <Icon name="check" />}
                {edit.changed ? t('Approve edited version', 'اعتماد النسخة المعدّلة') : (a.remember || a.place) && !onPhone() ? t('Allow once', 'السماح مرة واحدة') : t('Approve', 'موافقة')}
              </button>
            )}
          </div>
          {/* What the yes covers, said plainly. */}
          <div className="ag-scope tiny">
            <span className="muted">
              <Icon name="shield-check" size={12} />
              {a.personDoes
                ? t('This last step is yours. Sullam never presses it, even with your OK.', 'هذه الخطوة الأخيرة لك. لا يضغطها سُلّم أبدًا، حتى بموافقتك.')
                : similar
                  ? t(`This approval also covers any later “${tool.en}” in this job, until it reads something from outside.`, `تشمل هذه الموافقة أيضًا أي «${tool.ar}» لاحق في هذه المهمة، إلى أن تقرأ شيئًا من الخارج.`)
                  : t('This approval covers only what is shown here.', 'تشمل هذه الموافقة ما يظهر هنا فقط.')}
            </span>
            {/* Adding or changing an agent, and every send or step that reaches outside, is asked each time: one yes never covers the next one. */}
            {a.similar !== false && !a.personDoes && !EACH_TIME.has(a.tool) && (
              <label className="check">
                <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} />
                {t(`Also allow any later “${tool.en}” in this job`, `السماح أيضًا بأي «${tool.ar}» لاحق في هذه المهمة`)}
              </label>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** A program the agent wants to run: the code itself, folded when long, and what the box lets it do. */
function CodeToRun({ args, lines }: { args: any; lines: number }) {
  const { t, num } = useI18n();
  const [open, setOpen] = useState(false);
  const code = String(args.code || '');
  const all = code.split('\n');
  const long = all.length > lines;
  const lang = args.language === 'javascript' ? 'JavaScript' : args.language === 'python' ? 'Python' : String(args.language || '');
  const secs = Math.min(300, Math.max(1, Number(args.timeout_s) || 60));
  const files: string[] = Array.isArray(args.files) ? args.files.map(String) : [];
  // A script that comes with a skill (stage 4C): which skill and file, and the words passed to it.
  const skill = args.skill_run && typeof args.skill_run === 'object' ? (args.skill_run as { skill: string; path: string }) : null;
  const words: string[] = skill && Array.isArray(args.script_args) ? args.script_args.map(String) : [];
  return (
    <div className="ag-code">
      <div className="ag-code-head tiny">
        <Icon name="square-terminal" size={12} />
        <b>{lang}</b>
        <span className="muted">{t(`${num(all.length)} lines`, `${num(all.length)} سطرًا`)}</span>
        {files.length > 0 && (
          <span className="muted" dir="auto">
            · {t('uses', 'يستخدم')} {files.join(t(', ', '، '))}
          </span>
        )}
      </div>
      {skill && (
        <div className="ag-code-skill tiny">
          <Icon name="wand-sparkles" size={12} />
          <span>{t('From the skill', 'من المهارة')}</span>
          <code dir="ltr">
            {skill.skill}/{skill.path}
            {words.length ? ` ${words.join(' ')}` : ''}
          </code>
        </div>
      )}
      <pre className="ag-code-body" dir="ltr">
        {open || !long ? code : all.slice(0, lines).join('\n')}
      </pre>
      {long && (
        <button type="button" className="ag-link" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} /> {open ? t('Show less', 'عرض أقل') : t(`Show all ${num(all.length)} lines`, `عرض كل الأسطر (${num(all.length)})`)}
        </button>
      )}
      <div className="ag-code-box tiny muted">
        <Icon name="shield-check" size={12} />
        {t(`No internet · sees only its own folder · stops after ${num(secs)} s`, `بلا إنترنت · لا يرى إلا مجلده · يتوقف بعد ${num(secs)} ث`)}
      </div>
    </div>
  );
}

/**
 * The values of an action as label and value pairs, when they are few and simple enough to read at
 * a glance. Anything nested or long stays behind "Show details" as it is.
 */
function argRows(args: Record<string, unknown>, num: (n: number) => string): [string, string][] | null {
  const entries = Object.entries(args).filter(([, v]) => v != null && v !== '');
  if (!entries.length || entries.length > 8) return null;
  const out: [string, string][] = [];
  for (const [k, v] of entries) {
    if (typeof v === 'object') return null;
    const text = typeof v === 'number' ? (Math.abs(v) >= 10000 ? num(v) : String(v)) : typeof v === 'boolean' ? (v ? '✓' : '✗') : String(v);
    if (text.length > 120) return null;
    const label = k.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
    out.push([label.charAt(0).toUpperCase() + label.slice(1), text]);
  }
  return out;
}

const FILE_TOOLS = new Set(['write_file', 'move_file', 'create_file', 'save_file']);
/** Tools whose approval is for that one call only (server: ToolDef.asks). */
const EACH_TIME = new Set(['create_agent', 'change_agent']);
function riskLabel(r: string, t: (en: string, ar?: string) => string, tool?: string, personal?: boolean) {
  if (r === 'write' && tool && FILE_TOOLS.has(tool)) return t('Changes a file', 'يغيّر ملفًا');
  if (tool === 'run_code') return t('Runs a program', 'يشغّل برنامجًا');
  if (personal) return ({ external: t('Sends outside', 'يُرسل إلى الخارج'), write: t('Makes a change', 'يُجري تغييرًا'), draft: t('Draft', 'مسودة'), own: t('Saves in Sullam', 'يحفظ في سُلّم'), read: t('Read only', 'قراءة فقط') } as Record<string, string>)[r] || r;
  return ({ external: t('Leaves the organisation', 'يخرج خارج الجهة'), write: t('Changes a record', 'يعدّل سجلًا'), draft: t('Draft', 'مسودة'), own: t('Saves in Sullam', 'يحفظ في سُلّم'), read: t('Read only', 'قراءة فقط') } as Record<string, string>)[r] || r;
}

function personalReason(r: string, t: (en: string, ar?: string) => string, tool?: string) {
  if (tool === 'run_code') return (onPhone() ? t("Sullam asks you before it runs a program on your Mac.", "يسألك سُلّم قبل أن يشغّل برنامجًا على الماك.") : t('Sullam asks you before it runs a program on this computer.', 'يسألك سُلّم قبل أن يشغّل برنامجًا على هذا الجهاز.'));
  if (r === 'external') return (onPhone() ? t("This goes outside your Mac, so Sullam asks you first.", "هذا يخرج من الماك، لذا يسألك سُلّم أولًا.") : t('This goes outside this computer, so Sullam asks you first.', 'هذا يخرج من هذا الجهاز، لذا يسألك سُلّم أولًا.'));
  if (r === 'draft') return t('Sullam asks you before it prepares this.', 'يسألك سُلّم قبل أن يُعدّ هذا.');
  return t('Sullam asks you before it changes anything.', 'يسألك سُلّم قبل أن يغيّر أي شيء.');
}

export function QuestionCard({ q, onDone }: { q: Question; onDone?: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (body: { optionId?: string; answer?: string }, key: string) => {
    setBusy(key);
    try {
      await api(`questions/${q.id}/answer`, { body });
      refreshSummary(0);
      onDone?.();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const pending = q.status === 'pending';
  return (
    <div className={cx('ag-card ag-question', pending ? 'pending attention' : 'muted')}>
      <div className="ag-card-head">
        <Icon name="message-circle-question" size={16} />
        <b className="grow" dir="auto">
          {q.question}
        </b>
      </div>
      {q.why && (
        <div className="tiny muted" dir="auto">
          {q.why}
        </div>
      )}
      {pending && q.canAnswer !== false ? (
        <>
          <div className="ag-options">
            {q.options.map((o) => (
              <button key={o.id} className={cx('btn sm', o.recommended && 'primary')} disabled={!!busy} onClick={() => answer({ optionId: o.id }, o.id)}>
                {busy === o.id ? <Spinner /> : null}
                <span dir="auto">{o.label}</span>
                {o.recommended && <span className="ag-rec">{t('suggested', 'مقترح')}</span>}
              </button>
            ))}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) answer({ answer: text.trim() }, 'text');
            }}
          >
            <input className="input" placeholder={t('Or type your answer', 'أو اكتب إجابتك')} value={text} onChange={(e) => setText(e.target.value)} />
            <button className="btn sm" disabled={!text.trim() || !!busy}>
              {t('Answer', 'إجابة')}
            </button>
          </form>
        </>
      ) : pending ? (
        <div className="ag-waiting">{t('Waiting for the person who started this job.', 'بانتظار الشخص الذي بدأ هذه المهمة.')}</div>
      ) : (
        <div className="small">
          {q.status === 'answered' ? (
            <>
              <Icon name="corner-down-right" size={13} /> <span dir="auto">{q.answer}</span>
            </>
          ) : q.status === 'assumed' ? (
            <AssumedAnswer q={q} onDone={onDone} />
          ) : (
            <span className="muted">{t('No longer needed.', 'لم يعد مطلوبًا.')}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Small key/value strip under a job: model, rung, data class. */
export function JobFacts({ job, children }: { job: JobBrief; children?: ReactNode }) {
  const { t, tx, me } = useFacts();
  return (
    <div className="ag-facts">
      {job.alias && (
        <span title={job.alias.reason}>
          <Icon name="cpu" size={12} /> {job.alias.name === 'Auto' ? t('Auto', 'تلقائي') : job.alias.name}
          {job.alias.kind === 'demo' && <span className="muted"> · {me?.demo ? t('offline demo', 'تجريبي دون اتصال') : t('built-in, offline', 'مدمج، دون اتصال')}</span>}
        </span>
      )}
      {job.rung && (
        <span>
          <Icon name="chevrons-up" size={12} /> {tx(me?.rungs?.[job.rung as keyof NonNullable<typeof me>['rungs']] as any, job.rung)}
        </span>
      )}
      {job.data_class && <Cls c={job.data_class} />}
      {children}
    </div>
  );
}

function useFacts() {
  const i = useI18n();
  const { me } = useSession();
  return { ...i, me };
}
