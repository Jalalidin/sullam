// One routine (/routines/:id): When / Check / Do in plain sentences, an editor for each part, dry
// runs that reveal step by step, live runs followed in real time, run history and the web address.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useExamples } from '../../lib/session.tsx';
import { Link, navigate, type Route } from '../../lib/router.tsx';
import { scrollBehavior } from '../../lib/viewport.ts';
import { CopyButton, Dropdown, Empty, ErrorNote, Field, Icon, Loading, LoadError, Meter, PageHead, RelTime, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { arCount, cronValid } from '../../../server/routines/describe.ts';
import { ConditionsEditor, StepsEditor, TriggerEditor } from './Editor.tsx';
import { Flow, FlowLabel } from './Flow.tsx';
import { RunLine, RunSteps, openRunHistory } from './RunView.tsx';
import { setRoutineStatus } from './RoutinesList.tsx';
import { StatusBadge, findEntity, refreshRoutines, useDescribe, useMeta, useRoutineList, type Bi, type Condition, type Detail, type RunView, type Step, type Trigger } from './shared.tsx';

interface EditState {
  name: Bi;
  desk_id: string | null;
  trigger: Trigger;
  check: Condition[];
  steps: Step[];
}

const SOURCE: Record<string, { en: string; ar: string }> = {
  pack: { en: 'Client pack', ar: 'حزمة الجهة' },
  user: { en: 'Made here', ar: 'أُنشئ هنا' },
  draft: { en: 'Drafted from a description', ar: 'صيغ من وصف' },
};
const FACES: Record<string, { en: string; ar: string; icon: string }> = {
  chat: { en: 'Chat', ar: 'محادثة', icon: 'message-square' },
  table: { en: 'Table', ar: 'جدول', icon: 'table-2' },
  form: { en: 'Form', ar: 'نموذج', icon: 'file-input' },
  api: { en: 'API', ar: 'واجهة برمجية', icon: 'plug' },
};
const RECORD_STEPS = new Set(['set_field', 'add_note', 'draft_message', 'remind', 'check']);

// ---- records to try a routine on --------------------------------------------------------------
function RecordPicker({ module, entity, value, onChange, meta }: { module: string; entity: string; value: string; onChange: (id: string) => void; meta: ReturnType<typeof useMeta> }) {
  const { t, tx } = useI18n();
  const s = useApi<{ records: { id: string; title: string; status: string | null }[] }>(`modules/${module}/${entity}/records?order=updated&limit=300`);
  const ent = findEntity(meta, module, entity);
  const sf = ent?.fields.find((f) => f.id === ent.statusField);
  const label = (st: string | null) => {
    const o = sf?.options?.find((x) => x.id === st);
    return o ? tx(o) : '';
  };
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} disabled={!s.data} aria-label={t('Record to try it on', 'السجل المراد التجربة عليه')}>
      <option value="">{t('Best match (newest record that passes the check)', 'أفضل تطابق (أحدث سجل يستوفي الشروط)')}</option>
      {s.data?.records.map((r) => (
        <option key={r.id} value={r.id}>
          {r.title}
          {r.status ? ` · ${label(r.status)}` : ''}
        </option>
      ))}
    </select>
  );
}

// ---- side cards -------------------------------------------------------------------------------
function Health({ d, onOpen }: { d: Detail; onOpen: (runId?: string) => void }) {
  const { t, num } = useI18n();
  const st = d.routine.stats;
  const rate = st.successRate;
  const recent = d.runs.filter((r) => !r.notApplicable).slice(0, 5);
  return (
    <section className="card rt-side-card">
      <div className="card-head">
        <Icon name="activity" />
        <h3 className="grow">{t('How it is doing', 'أداء سير العمل')}</h3>
        <button type="button" className="btn sm ghost" onClick={() => onOpen()}>
          {t('All runs', 'كل عمليات التشغيل')}
        </button>
      </div>
      <div className="card-body">
        <div className="rt-health">
          <div>
            <span className="rt-big">{rate == null ? '—' : `${num(Math.round(rate * 100))}%`}</span>
            <span className="tiny muted">{t('finished cleanly', 'اكتملت دون تعثّر')}</span>
          </div>
          <div>
            <span className="rt-big">{num(st.total - st.notApplicable)}</span>
            <span className="tiny muted">{t('live runs', 'تشغيل فعلي')}</span>
          </div>
        </div>
        {rate != null && <Meter value={rate} tone={rate < 0.8 ? 'attention' : undefined} label={t('Success rate', 'نسبة النجاح')} />}
        <ul className="rt-counts">
          <li>
            <i className="dot ok" />
            {t('Done', 'اكتملت')} <b>{num(st.done)}</b>
          </li>
          <li>
            <i className="dot danger" />
            {t('Failed or stopped', 'تعثّرت أو أُوقفت')} <b>{num(st.failed + st.stopped)}</b>
          </li>
          <li>
            <i className="dot attention" />
            {t('Waiting', 'بالانتظار')} <b>{num(st.waiting)}</b>
          </li>
          <li title={t('The check did not match, so nothing happened', 'لم تتحقق الشروط، فلم يحدث شيء')}>
            <i className="dot" />
            {t('Did not apply', 'لم ينطبق')} <b>{num(st.notApplicable)}</b>
          </li>
        </ul>
        {recent.length > 0 ? (
          <ul className="rt-recent">
            {recent.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onOpen(r.id)}>
                  <RunLine run={r} compact />
                </button>
              </li>
            ))}
          </ul>
        ) : st.total > 0 ? (
          <p className="small muted rt-empty-note">{t('Nothing has acted yet: every run so far found that the check did not match.', 'لم يُنفَّذ شيء بعد، إذ لم تتحقق الشروط في أيٍّ من عمليات التشغيل حتى الآن.')}</p>
        ) : (
          <p className="small muted rt-empty-note">{t('No runs yet. Try a dry run first: it changes nothing.', 'لا توجد عمليات تشغيل بعد. جرّب التشغيل التجريبي أولًا، فهو لا يغيّر شيئًا.')}</p>
        )}
      </div>
    </section>
  );
}

function Waiting({ runs, canEdit, onChanged, onOpen }: { runs: RunView[]; canEdit: boolean; onChanged: () => void; onOpen: (id: string) => void }) {
  const { t, tx } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  if (!runs.length) return null;
  return (
    <section className="card rt-side-card attention">
      <div className="card-head">
        <Icon name="hourglass" />
        <h3 className="grow">{t('Waiting to continue', 'بانتظار المتابعة')}</h3>
      </div>
      <ul className="rt-wait-list">
        {runs.map((r) => (
          <li key={r.id}>
            <button type="button" className="grow rt-wait-main" onClick={() => onOpen(r.id)}>
              <b>{r.record?.title || t('Whole list', 'القائمة كاملة')}</b>
              {r.approval ? (
                <span className="tiny muted">
                  <Icon name="stamp" size={11} /> {t('Sign-off from', 'اعتماد من')} {r.approval.waitingFor.map((p) => tx(p.name)).join(t(' or ', ' أو '))}
                  {r.approval.dueAt && (
                    <>
                      {' · '}
                      {t('due', 'الموعد')} <RelTime at={r.approval.dueAt} />
                    </>
                  )}
                </span>
              ) : (
                <span className="tiny muted">
                  {t('Carries on', 'يتابع')} <RelTime at={r.resume_at} />
                </span>
              )}
            </button>
            {r.approval?.canDecide && r.record?.id && (
              <Link to={`/record/${r.record.id}`} className="btn sm primary">
                <Icon name="stamp" />
                {t('Answer', 'الرد')}
              </Link>
            )}
            {canEdit && !r.approval && (
              <button
                type="button"
                className="btn sm"
                disabled={busy === r.id}
                onClick={async () => {
                  setBusy(r.id);
                  try {
                    await api(`routines/runs/${r.id}/skip-wait`, { method: 'POST' });
                    toast(t('The wait was skipped; the workflow carries on now.', 'تُخطّي الانتظار، ويتابع سير العمل الآن.'), { tone: 'ok' });
                    onChanged();
                  } catch (e) {
                    toastError(e);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {busy === r.id ? <Spinner /> : <Icon name="fast-forward" className="flip-rtl" />}
                {t('Continue now', 'المتابعة الآن')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function WebAddress({ id, hook, isWebhook, entityLabel }: { id: string; hook: NonNullable<Detail['hook']>; isWebhook: boolean; entityLabel?: string }) {
  const { t } = useI18n();
  const [token, setToken] = useState(hook.token);
  const [show, setShow] = useState(false);
  const ref = useExamples().reference || 'REF-0001';
  useEffect(() => setToken(hook.token), [hook.token]);
  const url = `${location.origin}${hook.url}`;
  const curl = `curl -X POST '${url}' \\\n  -H 'x-sullam-token: ${show ? token : '<token>'}' \\\n  -H 'content-type: application/json' \\\n  -d '{"ref": "${ref}"}'`;
  return (
    <section className="card rt-side-card">
      <div className="card-head">
        <Icon name="webhook" />
        <h3 className="grow">{t('Web address', 'عنوان الويب')}</h3>
      </div>
      <div className="card-body col gap-12">
        <p className="small muted">
          {isWebhook
            ? t(`Another system starts this workflow by calling this address with the secret token${entityLabel ? ` and a ${entityLabel.toLowerCase()} reference` : ''}. It only works while the workflow is live.`, `يبدأ نظام آخر سير العمل هذا باستدعاء هذا العنوان مع الرمز السري${entityLabel ? ` ومرجع ${entityLabel}` : ''}. ولا يعمل إلا وسير العمل مفعّل.`)
            : t('This workflow also accepts web calls (API face).', 'يقبل سير العمل هذا الاستدعاءات عبر الويب أيضًا (واجهة برمجية).')}
        </p>
        <div className="rt-secret">
          <code className="rt-ltr">{url}</code>
          <CopyButton icon text={url} />
        </div>
        <div className="rt-secret">
          <code className="rt-ltr">{show ? token : '•'.repeat(18)}</code>
          <button type="button" className="btn sm ghost icon" onClick={() => setShow(!show)} aria-label={show ? t('Hide token', 'إخفاء الرمز') : t('Show token', 'إظهار الرمز')} title={show ? t('Hide token', 'إخفاء الرمز') : t('Show token', 'إظهار الرمز')}>
            <Icon name={show ? 'eye-off' : 'eye'} />
          </button>
          <CopyButton icon text={token} />
        </div>
        <pre className="rt-code" dir="ltr">
          {curl}
        </pre>
        <button
          type="button"
          className="btn sm"
          onClick={async () => {
            const ok = await confirmDialog({ title: t('Issue a new token?', 'إصدار رمز جديد؟'), body: <p>{t('The old token stops working at once. Systems that use it need the new one.', 'يتوقف الرمز القديم عن العمل فورًا، وتحتاج الأنظمة التي تستخدمه إلى الرمز الجديد.')}</p>, confirm: t('Issue new token', 'إصدار رمز جديد'), danger: true });
            if (!ok) return;
            try {
              const r = await api<{ token: string }>(`routines/${id}/token`, { method: 'POST' });
              setToken(r.token);
              setShow(true);
              toast(t('New token issued. The change is in the Ledger.', 'صدر رمز جديد، وسُجّل التغيير في السجل الموثّق.'), { tone: 'ok' });
            } catch (e) {
              toastError(e);
            }
          }}
        >
          <Icon name="rotate-ccw-key" />
          {t('Issue a new token', 'إصدار رمز جديد')}
        </button>
      </div>
    </section>
  );
}

// ---- page -------------------------------------------------------------------------------------
export function RoutineDetail({ id, route }: { id: string; route: Route }) {
  const { t, tx, lang, dateTime, date } = useI18n();
  const meta = useMeta();
  const desc = useDescribe(meta);
  const s = useApi<Detail>(`routines/${id}`);
  const list = useRoutineList();
  const emergency = list.data?.emergency;
  const [edit, setEdit] = useState<EditState | null>(null);
  const [saveIssues, setSaveIssues] = useState<Bi[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [pick, setPick] = useState('');
  const [dry, setDry] = useState<RunView | null>(null);
  const [dryBusy, setDryBusy] = useState(false);
  const [dryErr, setDryErr] = useState<string | undefined>();
  const [liveRun, setLiveRun] = useState<RunView | null>(null);
  const [runBusy, setRunBusy] = useState(false);
  const fresh = route.query.get('new') === '1';

  const followLive = async (runId: string) => {
    try {
      const r = await api<{ run: RunView }>(`routines/runs/${runId}`);
      setLiveRun(r.run);
    } catch {
      /* the history drawer still has it */
    }
  };
  useEvents([`routine:${id}`], (ev) => {
    if (ev.type === 'run.finished' || ev.type === 'run.waiting' || ev.type === 'run.resumed') s.reload(true);
    if (liveRun && ev.data?.runId === liveRun.id) followLive(liveRun.id);
  });
  useEvents(['global'], (ev) => {
    if (ev.type === 'routines.changed' && ev.data?.id === id && !edit) s.reload(true);
  });

  const d = s.data;
  const r = d?.routine;
  const history = (focus?: string) => r && openRunHistory({ routineId: id, title: tx(r.name), focus, canEdit: r.canEdit, upcoming: r.sentences.steps, t });

  // ?run=<id> opens the history drawer on that run (links from records and notifications).
  const runParam = route.query.get('run');
  useEffect(() => {
    if (runParam && r) history(runParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runParam, !!r]);

  const ent = r ? findEntity(meta, r.trigger.module, r.trigger.entity) : undefined;
  const needsRecord = !!r && !!r.trigger.module && (r.trigger.type === 'event' || r.check.length > 0 || r.steps.some((x) => RECORD_STEPS.has(x.type)));
  const orig = useMemo<EditState | null>(() => (r ? { name: r.name, desk_id: r.desk_id, trigger: r.trigger, check: r.check, steps: r.steps } : null), [r]);
  const dirty = !!edit && JSON.stringify(edit) !== JSON.stringify(orig);

  // Only a 404 means the workflow is gone; anything else is a failed load.
  if (s.error && !d && !/not found/i.test(s.error))
    return (
      <div className="page narrow">
        <LoadError error={s.error} onRetry={s.reload} />
      </div>
    );
  if (s.error && !d)
    return (
      <div className="page narrow">
        <Empty icon="workflow" title={t('Workflow not found', 'لم يُعثر على سير العمل')} action={<Link to="/routines" className="btn">{t('All workflows', 'كل مسارات العمل')}</Link>}>
          {t('It may have been deleted, or it belongs to a desk you are not part of.', 'ربما حُذف، أو يتبع مكتبًا لست عضوًا فيه.')}
        </Empty>
      </div>
    );
  if (!d || !r)
    return (
      <div className="page rt-page">
        <Loading lines={6} />
      </div>
    );

  const i18n = { t, tx, lang };
  const startEdit = () => {
    setSaveIssues(null);
    setEdit(orig && JSON.parse(JSON.stringify(orig)));
  };
  const save = async () => {
    if (!edit) return;
    setSaving(true);
    setSaveIssues(null);
    try {
      const res = await api<{ routine: { version: number; status: string }; demoted: boolean; issues: Bi[] }>(`routines/${id}`, { method: 'PUT', body: edit });
      setEdit(null);
      await s.reload(true);
      refreshRoutines();
      setDry(null);
      toast(res.demoted ? t('Saved. It went back to draft until a desk owner publishes it.', 'حُفظ، وعاد إلى المسودة حتى ينشره مالك المكتب.') : t(`Saved as version ${res.routine.version}.`, `حُفظ بالإصدار ${res.routine.version}.`), { tone: 'ok' });
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.data?.issues)) setSaveIssues(e.data.issues);
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  const runDry = async () => {
    setDryBusy(true);
    setDryErr(undefined);
    setDry(null);
    try {
      const res = await api<{ run: RunView }>(`routines/${id}/run`, { body: { dry: true, recordId: pick || undefined } });
      setDry(res.run);
    } catch (e) {
      setDryErr(errorText(e));
    } finally {
      setDryBusy(false);
    }
  };
  const runLive = async () => {
    const recTitle = pick ? undefined : d.sample?.title;
    const ok = await confirmDialog({
      title: t(`Run “${tx(r.name)}” now?`, `تشغيل «${tx(r.name)}» الآن؟`),
      body: (
        <ul className="rt-confirm-list">
          {needsRecord && (
            <li>
              <Icon name="file-text" size={15} />
              {pick ? t('On the record you picked.', 'على السجل الذي اخترته.') : recTitle ? t(`On ${recTitle}, the newest record that passes the check.`, `على ${recTitle}، أحدث سجل يستوفي الشروط.`) : t('On the newest record that passes the check.', 'على أحدث سجل يستوفي الشروط.')}
            </li>
          )}
          <li>
            <Icon name="user-round-check" size={15} />
            {t(`It acts under ${tx(r.owner.name)}'s authority, as when it runs by itself.`, `يعمل بصلاحيات ${tx(r.owner.name)}، كما يعمل تلقائيًا.`)}
          </li>
          <li>
            <Icon name="scroll-text" size={15} />
            {t('Every change is recorded. Drafted letters are saved, not sent.', 'تُسجَّل كل التغييرات، وتُحفظ الخطابات المصاغة دون إرسالها.')}
          </li>
        </ul>
      ),
      confirm: t('Run now', 'تشغيل الآن'),
    });
    if (!ok) return;
    setRunBusy(true);
    try {
      const res = await api<{ run: RunView }>(`routines/${id}/run`, { body: { dry: false, recordId: pick || undefined } });
      setLiveRun(res.run);
      setTimeout(() => document.getElementById('rt-live-run')?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }), 80);
    } catch (e) {
      toastError(e);
    } finally {
      setRunBusy(false);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: t(`Delete “${tx(r.name)}”?`, `حذف «${tx(r.name)}»؟`),
      body: <p>{t('The workflow and its settings are removed. Its past runs stay on record.', 'يُحذف سير العمل وإعداداته، وتبقى عمليات تشغيله السابقة مسجّلة.')}</p>,
      confirm: t('Delete', 'حذف'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`routines/${id}`, { method: 'DELETE' });
      toast(t('Workflow deleted.', 'حُذف سير العمل.'), { tone: 'ok' });
      refreshRoutines();
      navigate('/routines');
    } catch (e) {
      toastError(e);
    }
  };

  // Header actions: dry run is always there; the next step depends on the state.
  const primary =
    r.status === 'draft' ? (
      <button type="button" className="btn primary" disabled={!r.canPublish || d.issues.length > 0} title={!r.canPublish ? t('Only a desk owner can publish', 'لا ينشره إلا مالك المكتب') : undefined} onClick={() => setRoutineStatus(r, 'live', i18n).then((ok) => { if (ok) void s.reload(true); })}>
        <Icon name="circle-play" />
        {t('Publish', 'نشر')}
      </button>
    ) : r.status === 'paused' ? (
      <button type="button" className="btn primary" disabled={!r.canPublish} onClick={() => setRoutineStatus(r, 'live', i18n).then((ok) => { if (ok) void s.reload(true); })}>
        <Icon name="circle-play" />
        {t('Turn on', 'تشغيل')}
      </button>
    ) : (
      <button type="button" className="btn" disabled={!r.canEdit} onClick={() => setRoutineStatus(r, 'paused', i18n).then((ok) => { if (ok) void s.reload(true); })}>
        <Icon name="circle-pause" />
        {t('Pause', 'إيقاف مؤقت')}
      </button>
    );

  const ownerLine = r.status === 'live' ? t(`Acts under ${tx(r.owner.name)}'s authority`, `يعمل بصلاحيات ${tx(r.owner.name)}`) : t(`Owner: ${tx(r.owner.name)}`, `المالك: ${tx(r.owner.name)}`);
  const hasWait = r.steps.some((x) => x.type === 'wait');
  const editIssues = edit
    ? [
        ...(edit.trigger.type === 'event' && !edit.trigger.entity ? [{ en: 'Choose the list that starts the workflow.', ar: 'اختر القائمة التي تبدأ سير العمل.' }] : []),
        ...(edit.trigger.type === 'schedule' && !cronValid(edit.trigger.cron) ? [{ en: 'The schedule needs five parts.', ar: 'يحتاج الجدول إلى خمسة أجزاء.' }] : []),
        ...(!edit.steps.length ? [{ en: 'Add at least one step.', ar: 'أضف خطوة واحدة على الأقل.' }] : []),
      ]
    : [];

  return (
    <div className={cx('page rt-page rt-detail', edit && 'editing')}>
      <PageHead
        eyebrow={
          <span className="rt-crumb">
            <Link to="/routines">{t('Workflows', 'مسارات العمل')}</Link>
            {r.desk && (
              <>
                <Icon name="chevron-right" size={12} />
                <Link to={`/routines?desk=${r.desk_id}`}>{tx(r.desk)}</Link>
              </>
            )}
          </span>
        }
        title={
          edit ? (
            <span className="rt-name-edit big">
              <input className="input" value={edit.name.en} onChange={(e) => setEdit({ ...edit, name: { ...edit.name, en: e.target.value } })} dir="ltr" lang="en" aria-label={t('Name in English', 'الاسم بالإنجليزية')} />
              <input className="input" value={edit.name.ar || ''} onChange={(e) => setEdit({ ...edit, name: { ...edit.name, ar: e.target.value } })} dir="rtl" lang="ar" aria-label={t('Name in Arabic', 'الاسم بالعربية')} />
            </span>
          ) : (
            tx(r.name)
          )
        }
        actions={
          edit ? null : (
            <>
              {r.canEdit && (
                <button type="button" className="btn icon ghost" onClick={startEdit} aria-label={t('Edit', 'تعديل')} title={t('Edit', 'تعديل')}>
                  <Icon name="pencil" />
                </button>
              )}
              <button
                type="button"
                className="btn icon ghost"
                onClick={() => document.getElementById('test')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })}
                aria-label={t('Dry run', 'تشغيل تجريبي')}
                title={t('Dry run: see what each step would do', 'تشغيل تجريبي: اطّلع على ما ستفعله كل خطوة')}
              >
                <Icon name="flask-conical" />
              </button>
              {runBusy && <Spinner />}
              {primary}
              <Dropdown
                trigger={(_, toggle) => (
                  <button type="button" className="btn icon ghost" onClick={toggle} aria-label={t('More', 'المزيد')}>
                    <Icon name="ellipsis" />
                  </button>
                )}
                items={[
                  ...(r.status === 'live' && r.canEdit ? [{ icon: <Icon name="play" />, label: t('Run now', 'تشغيل الآن'), disabled: runBusy, onClick: runLive }] : []),
                  { icon: <Icon name="history" />, label: t('Run history', 'سجل التشغيل'), onClick: () => history() },
                  ...(r.canEdit && r.status !== 'draft' ? [{ icon: <Icon name="pencil-ruler" />, label: t('Move back to draft', 'إعادة إلى المسودة'), onClick: () => setRoutineStatus(r, 'draft', i18n).then((ok) => { if (ok) void s.reload(true); }) }] : []),
                  ...(r.canEdit ? [{ divider: true }, { icon: <Icon name="trash-2" />, label: r.status === 'live' ? t('Pause it before deleting', 'أوقفه مؤقتًا قبل الحذف') : t('Delete', 'حذف'), danger: true, disabled: r.status === 'live', onClick: remove }] : []),
                ]}
              />
            </>
          )
        }
      >
        <div className="rt-meta-line">
          <StatusBadge status={r.status} />
          <span className="rt-meta">
            <Icon name="user-round-check" size={13} />
            {ownerLine}
          </span>
          <span className="rt-meta rt-ltr-num">
            <Icon name="layers" size={13} />
            {t(`Version ${r.version}`, `الإصدار ${r.version}`)}
          </span>
          {r.nextRun && (
            <span className="rt-meta">
              <Icon name="calendar-clock" size={13} />
              {t('Next run', 'التشغيل التالي')} {dateTime(r.nextRun)}
            </span>
          )}
        </div>
        {!edit && r.description && tx(r.description) !== tx(r.name) && <p className="rt-desc">{tx(r.description)}</p>}
      </PageHead>

      {emergency?.active && r.status === 'live' && (
        <div className="rt-banner danger" role="alert">
          <Icon name="octagon-x" size={18} />
          <div className="grow">
            <b>{t('Emergency stop is on.', 'إيقاف الطوارئ مفعّل.')}</b> {t('This workflow skips every step that would change something until it is lifted.', 'يتخطى سير العمل هذا كل خطوة قد تُحدث تغييرًا إلى أن يُرفع الإيقاف.')}
          </div>
        </div>
      )}
      {fresh && r.status === 'draft' && !edit && (
        <div className="rt-banner accent rise">
          <Icon name="sparkles" size={18} />
          <div className="grow">
            <b>{t('Draft saved.', 'حُفظت المسودة.')}</b> {r.trigger.entity ? t('Check the sentences below, try a dry run on a real record, then publish.', 'راجع الجمل أدناه، وجرّب تشغيلًا تجريبيًا على سجل حقيقي، ثم انشره.') : t('Check the sentences below, try a dry run, then publish.', 'راجع الجمل أدناه، وجرّب تشغيلًا تجريبيًا، ثم انشره.')}
          </div>
        </div>
      )}
      {!edit && d.issues.length > 0 && (
        <div className="rt-banner attention">
          <Icon name="triangle-alert" size={18} />
          <div className="grow">
            <b>{t('Before it can go live:', 'قبل أن يُفعَّل:')}</b>
            <ul>
              {d.issues.map((x, i) => (
                <li key={i}>{tx(x)}</li>
              ))}
            </ul>
          </div>
          {r.canEdit && (
            <button type="button" className="btn sm" onClick={startEdit}>
              {t('Fix it', 'إصلاح')}
            </button>
          )}
        </div>
      )}

      <div className="rt-detail-grid">
        <div className="rt-detail-main">
          {edit && meta ? (
            <div className="rt-flow editing">
              <section className="rt-card when">
                <FlowLabel kind="when" icon="zap" />
                <p className="rt-sentence live">{desc.trigger(edit.trigger)}</p>
                <TriggerEditor value={edit.trigger} meta={meta} onChange={(trigger) => setEdit({ ...edit, trigger, check: trigger.entity === edit.trigger.entity ? edit.check : [] })} />
              </section>
              <section className="rt-card cond">
                <FlowLabel kind="check" icon="list-checks" />
                <p className={cx('rt-sentence live', !edit.check.length && 'none')}>{edit.check.length ? desc.check(edit.check, edit.trigger) : t('No conditions: it acts on every matching record.', 'بلا شروط: يعمل على كل سجل مطابق.')}</p>
                <ConditionsEditor list={edit.check} onChange={(check) => setEdit({ ...edit, check })} entity={findEntity(meta, edit.trigger.module, edit.trigger.entity)} meta={meta} />
              </section>
              <section className="rt-card do">
                <FlowLabel kind="do" icon="play" />
                <StepsEditor steps={edit.steps} onChange={(steps) => setEdit({ ...edit, steps })} trigger={edit.trigger} meta={meta} />
              </section>
              <section className="rt-card plain">
                <div className="rt-form-grid">
                  <Field label={t('Desk', 'المكتب')} hint={t('Desk owners can publish and pause it; desk members can see its runs.', 'يستطيع مالكو المكتب نشره وإيقافه، ويطّلع أعضاء المكتب على عمليات تشغيله.')}>
                    <select className="select" value={edit.desk_id || ''} onChange={(e) => setEdit({ ...edit, desk_id: e.target.value || null })}>
                      <option value="">{t('No desk (only you)', 'دون مكتب (لك وحدك)')}</option>
                      {meta.desks.map((x) => (
                        <option key={x.id} value={x.id}>
                          {tx(x.name)}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
              </section>
            </div>
          ) : (
            <Flow
              className="stagger"
              trigger={r.trigger}
              when={tx(r.sentences.trigger)}
              check={r.sentences.check ? tx(r.sentences.check) : null}
              steps={r.steps.map((x, i) => ({ type: x.type, text: tx(r.sentences.steps[i]) }))}
              whenExtra={
                ent ? (
                  <div className="rt-card-meta">
                    <Link to={`/apps/${r.trigger.module}/${r.trigger.entity}`}>
                      <Icon name="table-2" size={13} />
                      {tx(ent.moduleName)} · {tx(ent.plural)}
                    </Link>
                  </div>
                ) : null
              }
              checkExtra={
                d.impact && d.impact.of > 0 && (r.trigger.type === 'event' || r.check.length > 0) ? (
                  <div className="rt-card-meta">
                    <Icon name="history" size={13} />
                    {t(`Would have acted on ${d.impact.matched} of the last ${d.impact.of} ${ent ? tx(ent.plural).toLowerCase() : 'records'}`, `كان سيعمل على ${d.impact.matched} من آخر ${arCount(d.impact.of, 'record')}`)}
                  </div>
                ) : null
              }
            />
          )}

          {edit && (
            <div className="rt-savebar">
              <div className="grow small">
                {saveIssues?.length || editIssues.length ? (
                  <span className="rt-err">
                    <Icon name="triangle-alert" size={14} />
                    {tx((saveIssues || editIssues)[0])}
                    {(saveIssues || editIssues).length > 1 && ` (+${(saveIssues || editIssues).length - 1})`}
                  </span>
                ) : dirty ? (
                  <span>
                    {r.status === 'live' ? t('Saving makes a new version. The live workflow keeps running the old one until then.', 'يُنشئ الحفظ إصدارًا جديدًا، ويواصل سير العمل المفعّل العمل بالإصدار الحالي حتى ذلك الحين.') : t('Unsaved changes', 'تغييرات غير محفوظة')}
                  </span>
                ) : (
                  <span className="muted">{t('No changes yet', 'لا توجد تغييرات بعد')}</span>
                )}
              </div>
              <button type="button" className="btn ghost" onClick={() => (setEdit(null), setSaveIssues(null))}>
                {t('Cancel', 'إلغاء')}
              </button>
              <button type="button" className="btn primary" onClick={save} disabled={!dirty || saving || editIssues.length > 0}>
                {saving ? <Spinner /> : <Icon name="check" />}
                {t('Save', 'حفظ')}
              </button>
            </div>
          )}

          {liveRun && !edit && (
            <section className="card rt-run-card rise" id="rt-live-run">
              <div className="card-head">
                <Icon name="play" />
                <h3 className="grow">{t('This run', 'هذا التشغيل')}</h3>
                <button type="button" className="btn sm ghost" onClick={() => history(liveRun.id)}>
                  {t('In history', 'في السجل')}
                </button>
                <button type="button" className="btn icon sm ghost" onClick={() => setLiveRun(null)} aria-label={t('Close', 'إغلاق')}>
                  <Icon name="x" />
                </button>
              </div>
              <div className="card-body">
                <RunLine run={liveRun} listed={!!r.trigger.entity} />
                <RunSteps run={liveRun} upcoming={r.sentences.steps} />
              </div>
            </section>
          )}

          {!edit && (
            <section className="card rt-test" id="test">
              <div className="card-head">
                <Icon name="flask-conical" />
                <h3 className="grow">{t('Dry run', 'تشغيل تجريبي')}</h3>
                <span className="tiny muted rt-test-note">{t('Shows what each step would do. Nothing is changed, saved or sent.', 'يعرض ما ستفعله كل خطوة، دون تغيير أي شيء أو حفظه أو إرساله.')}</span>
              </div>
              <div className="card-body col gap-12">
                <div className="rt-test-bar">
                  {needsRecord && r.trigger.module && r.trigger.entity && (
                    <Field label={t('Try it on', 'جرّبه على')} className="grow">
                      <RecordPicker module={r.trigger.module} entity={r.trigger.entity} value={pick} onChange={(v) => (setPick(v), setDry(null))} meta={meta} />
                    </Field>
                  )}
                  <button type="button" className="btn" onClick={runDry} disabled={dryBusy}>
                    {dryBusy ? <Spinner /> : <Icon name="flask-conical" />}
                    {dry ? t('Run it again', 'إعادة التجربة') : t('Start the dry run', 'بدء التشغيل التجريبي')}
                  </button>
                </div>
                <ErrorNote error={dryErr} />
                {dry && (
                  <div className="rt-dry-result">
                    <RunLine run={dry} listed={!!r.trigger.entity} />
                    <RunSteps run={dry} reveal />
                  </div>
                )}
                {!dry && !dryErr && (
                  <p className="small muted">
                    {needsRecord
                      ? d.sample
                        ? t(`Without a pick, it uses ${d.sample.title}, the newest record that passes the check.`, `دون اختيار، يُستخدم ${d.sample.title}، وهو أحدث سجل يستوفي الشروط.`)
                        : t('No record passes the check right now. Pick one to see where it would stop.', 'لا يوجد سجل يستوفي الشروط حاليًا. اختر سجلًا لترى أين سيتوقف.')
                      : r.trigger.entity
                        ? t('It runs on the whole list, as it would on schedule.', 'يعمل على القائمة كلها، كما يعمل وفق الجدول.')
                        : t('It runs as it would on schedule.', 'يعمل كما يعمل وفق الجدول.')}
                  </p>
                )}
              </div>
            </section>
          )}
        </div>

        <aside className="rt-detail-side">
          <Waiting runs={d.waiting} canEdit={r.canEdit} onChanged={() => s.reload(true)} onOpen={(rid) => history(rid)} />
          <Health d={d} onOpen={(rid) => history(rid)} />
          {(r.trigger.type === 'schedule' || hasWait) && (
            <section className="card rt-side-card">
              <div className="card-head">
                <Icon name="clock" />
                <h3 className="grow">{t('Timing', 'التوقيت')}</h3>
              </div>
              <div className="card-body col gap-12 small">
                {r.trigger.type === 'schedule' && (
                  <p>
                    {r.nextRun ? (
                      <>
                        {t('Next run', 'التشغيل التالي')}: <b>{date(r.nextRun, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</b>
                      </>
                    ) : (
                      t('It is not scheduled while it is not live.', 'لا يُجدوَل ما دام غير مفعّل.')
                    )}
                  </p>
                )}
                <p className="rt-honest">
                  <Icon name="info" size={14} />
                  <span>
                    {r.trigger.type === 'schedule' && t('Schedules run while the Sullam server is on. A run missed while it was off is not made up later. ', 'تعمل الجداول ما دام خادم سُلّم يعمل، ولا تُعوَّض عملية التشغيل الفائتة أثناء توقفه. ')}
                    {hasWait && t('Waits are saved, so a waiting run carries on after a restart. Days are calendar days.', 'تُحفظ فترات الانتظار، فيتابع التشغيل المنتظر عمله بعد إعادة التشغيل. وتُحسب الأيام تقويميًا.')}
                  </span>
                </p>
              </div>
            </section>
          )}
          {d.hook && (d.hook.accepts || r.trigger.type === 'webhook') && <WebAddress id={id} hook={d.hook} isWebhook={r.trigger.type === 'webhook'} entityLabel={ent ? tx(ent.label) : undefined} />}
          <section className="card rt-side-card">
            <div className="card-head">
              <Icon name="info" />
              <h3 className="grow">{t('Details', 'التفاصيل')}</h3>
            </div>
            <dl className="kv card-body">
              <dt>{t('Authority', 'الصلاحية')}</dt>
              <dd>{tx(r.owner.name)}</dd>
              {r.published_by && (
                <>
                  <dt>{t('Published', 'النشر')}</dt>
                  <dd>
                    {tx(r.published_by.name)} · <RelTime at={r.published_at} />
                  </dd>
                </>
              )}
              <dt>{t('Desk', 'المكتب')}</dt>
              <dd>{r.desk ? tx(r.desk) : t('None', 'لا يوجد')}</dd>
              <dt>{t('Source', 'المصدر')}</dt>
              <dd>{t(SOURCE[r.source]?.en || r.source, SOURCE[r.source]?.ar)}</dd>
              <dt>{t('Runs as', 'يعمل عبر')}</dt>
              <dd className="rt-faces">
                {r.faces.map((f) => (
                  <span key={f} className="rt-face">
                    <Icon name={FACES[f]?.icon || 'circle'} size={12} />
                    {t(FACES[f]?.en || f, FACES[f]?.ar)}
                  </span>
                ))}
              </dd>
              <dt>{t('Last change', 'آخر تعديل')}</dt>
              <dd>
                <RelTime at={r.updated_at} />
              </dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
