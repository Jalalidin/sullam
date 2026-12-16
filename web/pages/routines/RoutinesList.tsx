// Workflows list (/routines). Laid out like the Agent page: one line of help, one box to describe a
// workflow in a sentence, a few ways to start, then the person's workflows grouped by what they need
// (Needs a look, On, Off), each with its switch.
import { errorText } from '../../lib/errors.ts';
import '../agent/agent.css';
import '../../agent/agent.css';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setQuery, useRoute, type Route } from '../../lib/router.tsx';
import { useExamples, useSession, type RoutineExample } from '../../lib/session.tsx';
import { Empty, ErrorNote, Icon, RelTime, Spinner, Switch, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { ClassPick } from '../../ui/class-pick.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Flow } from './Flow.tsx';
import { RUN_STATUS, StatusBadge, refreshRoutines, routineIcon, setRoutineStatus, useRoutineList, type Bi, type Brief, type Condition, type Step, type Trigger } from './shared.tsx';

export { setRoutineStatus };

// ---- describe a workflow ----------------------------------------------------------------------
interface Draft {
  def: { name: Bi; description: Bi; desk_id: string | null; trigger: Trigger; check: Condition[]; steps: Step[] };
  sentences: { trigger: Bi; check: Bi | null; steps: Bi[] };
  model: { kind: 'model' | 'demo' | 'rules'; name: string; reason?: string };
  notes: Bi[];
}

function ModelLine({ model }: { model: Draft['model'] }) {
  const { t } = useI18n();
  const text =
    model.kind === 'model'
      ? t(`Drafted by ${model.name}`, `صاغه ${model.name}`)
      : model.kind === 'demo'
        ? t(`Drafted by built-in rules · the demo model (${model.name}) is connected`, `صاغته القواعد المدمجة · النموذج التجريبي (${model.name}) هو المتصل`)
        : t('Drafted by built-in rules · no model available for drafting', 'صاغته القواعد المدمجة · لا يتوفر نموذج للصياغة');
  return (
    <p className="tiny muted rt-model" title={model.reason}>
      <Icon name={model.kind === 'model' ? 'sparkles' : 'cpu'} size={12} />
      {text}
    </p>
  );
}

// Ready templates (pack examples with a schedule and a prompt) get these marks, in order.
const TEMPLATE_ICONS = ['calendar-check', 'sunrise', 'brain', 'calendar-clock', 'list-checks', 'sparkles'];
// On a phone Enter makes a new line, as in the chat box.
const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** The top of the page: a heading, the box, up to four ways to start, and the drafted steps once
 *  there are some. `canCreate` is null while the list loads. */
function Describer({ canCreate, have, onOpen }: { canCreate: boolean | null; have: Set<string>; onOpen: (open: boolean) => void }) {
  const { t, tx, lang } = useI18n();
  const { me } = useSession();
  const personal = me?.workspace?.kind === 'personal';
  const examples = useExamples();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  // How sensitive the description is: only a model allowed that class drafts it.
  const [cls, setCls] = useState<DataClass>('internal');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState({ en: '', ar: '' });
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => onOpen(!!draft), [draft, onOpen]);

  // Grow with the text, up to a limit, as the chat box does.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const run = async (input = text) => {
    if (input.trim().length < 6) return;
    setBusy(true);
    setError(undefined);
    setDraft(null);
    try {
      const d = await api<Draft>('routines/draft', { body: { text: input, dataClass: cls } });
      setDraft(d);
      setName({ en: d.def.name.en, ar: d.def.name.ar || '' });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // "Make it a routine" in the chat box hands over its text as ?describe=…
  const route = useRoute();
  const handed = route.query.get('describe');
  // "New workflow" on the Agent page (stage 8B): straight to the sentence box.
  const fresh = route.query.get('new') === '1';
  useEffect(() => {
    if (!fresh) return;
    setQuery('new', null);
    requestAnimationFrame(() => {
      document.getElementById('describe')?.scrollIntoView({ block: 'center' });
      box.current?.focus();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  useEffect(() => {
    if (!handed || !canCreate) return;
    setText(handed);
    setQuery('describe', null);
    document.getElementById('describe')?.scrollIntoView({ block: 'start' });
    run(handed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed, canCreate]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const r = await api<{ routine: Brief }>('routines', { body: { ...draft.def, name: { en: name.en.trim() || draft.def.name.en, ar: name.ar.trim() || draft.def.name.ar }, drafted: true } });
      toast(t('Saved as a draft. Try a dry run, then publish it.', 'حُفظ مسودةً. جرّب التشغيل التجريبي ثم انشره.'), { tone: 'ok' });
      refreshRoutines();
      navigate(`/routines/${r.routine.id}?new=1`);
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };

  // A ready template is saved at once as a draft that asks Sullam on its schedule and sends you the
  // answer; nothing runs until it is published.
  const addTemplate = async (x: RoutineExample) => {
    setAdding(x.en);
    try {
      const r = await api<{ routine: Brief }>('routines', {
        body: {
          name: x.short,
          description: { en: x.en, ar: x.ar },
          trigger: { type: 'schedule', cron: x.cron },
          steps: [
            { type: 'run_agent', prompt: x.prompt, output: 'digest' },
            { type: 'notify', to: 'owner', title: x.short, content: 'digest' },
          ],
        },
      });
      toast(t('Saved as a draft. Try a dry run, then publish it.', 'حُفظ مسودةً. جرّب التشغيل التجريبي ثم انشره.'), { tone: 'ok' });
      refreshRoutines();
      navigate(`/routines/${r.routine.id}?new=1`);
    } catch (e) {
      toastError(e);
    } finally {
      setAdding(null);
    }
  };

  // Templates not added yet come first, then sentences to draft; four at most.
  const starters = [
    ...examples.routines.filter((x) => x.cron && x.prompt && !have.has(x.short.en.toLowerCase())).map((x, i) => ({ x, ready: true, icon: TEMPLATE_ICONS[i % TEMPLATE_ICONS.length] })),
    ...examples.routines.filter((x) => !x.cron).map((x) => ({ x, ready: false, icon: 'corner-down-right' })),
  ].slice(0, 4);

  return (
    <>
      <section className="agent-hero rt-hero">
        <span className="agent-mark" aria-hidden>
          <Icon name="workflow" size={22} />
        </span>
        <h1>{canCreate === false ? t('Workflows', 'مسارات العمل') : t('What should run by itself?', 'ما الذي تريده أن يعمل وحده؟')}</h1>
        <p className="agent-sub">
          {canCreate === false
            ? t('Work that runs itself when something happens or at a set time. Your role can read workflows but not create them.', 'أعمال تُنجز نفسها عند وقوع أمر ما أو في موعد محدد. يتيح لك دورك قراءة مسارات العمل دون إنشائها.')
            : personal
              ? t('Say it in a sentence. Sullam writes the steps, and nothing runs until you turn it on.', 'اكتبه في جملة، فيكتب سُلّم الخطوات، ولا يعمل شيء حتى تشغّله.')
              : t('Say it in a sentence. Sullam writes the steps, and nothing runs until it is published.', 'اكتبه في جملة، فيكتب سُلّم الخطوات، ولا يعمل شيء حتى يُنشر.')}
        </p>
        {canCreate !== false && (
          <form
            id="describe"
            className="ag-composer rt-box"
            aria-busy={busy}
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <textarea
              ref={box}
              rows={1}
              dir="auto"
              value={text}
              disabled={!canCreate}
              placeholder={tx(examples.routineHint)}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey || (!e.shiftKey && !touch))) {
                  e.preventDefault();
                  if (!busy) void run();
                }
              }}
              enterKeyHint={touch ? 'enter' : 'send'}
              aria-label={t('Describe a workflow', 'صِف سير عمل')}
            />
            <div className="ag-composer-bar">
              <ClassPick value={cls} onChange={setCls} disabled={!canCreate || busy} />
              <span className="grow" />
              <button type="submit" className="btn primary icon ag-send" disabled={!canCreate || busy || text.trim().length < 6} aria-label={t('Write the steps', 'اكتب الخطوات')} title={t('Write the steps', 'اكتب الخطوات')}>
                {busy ? <Spinner /> : <Icon name="arrow-up" />}
              </button>
            </div>
          </form>
        )}
        {busy && (
          <p className="tiny muted rt-busy" aria-live="polite">
            {t('Writing the steps…', 'جارٍ كتابة الخطوات…')}
          </p>
        )}
        {canCreate && !busy && !draft && starters.length > 0 && (
          <div className="agent-reach rt-start">
            <span className="tiny muted">{t('Start with', 'ابدأ بـ')}</span>
            {starters.map(({ x, ready, icon }) => (
              <button
                key={x.en}
                type="button"
                className="agent-chip"
                disabled={!!adding}
                title={lang === 'ar' ? x.ar : x.en}
                onClick={() => {
                  if (ready) return void addTemplate(x);
                  const v = lang === 'ar' ? x.ar : x.en;
                  setText(v);
                  void run(v);
                }}
              >
                {adding === x.en ? <Spinner /> : <Icon name={icon} size={13} />}
                {tx(x.short)}
              </button>
            ))}
          </div>
        )}
        <ErrorNote error={error} onRetry={() => run()} />
      </section>

      {draft && (
        <section className="rt-draft rise" aria-label={t('The drafted workflow', 'سير العمل المصاغ')}>
          <div className="rt-draft-head">
            <input className="input rt-draft-name" value={name[lang]} onChange={(e) => setName((n) => ({ ...n, [lang]: e.target.value }))} aria-label={t('Name', 'الاسم')} dir="auto" />
            <ModelLine model={draft.model} />
          </div>
          {draft.notes.length > 0 && (
            <ul className="rt-notes">
              {draft.notes.map((n, i) => (
                <li key={i}>
                  <Icon name="info" size={14} />
                  {tx(n)}
                </li>
              ))}
            </ul>
          )}
          <Flow className="stagger" trigger={draft.def.trigger} when={tx(draft.sentences.trigger)} check={draft.sentences.check ? tx(draft.sentences.check) : null} steps={draft.def.steps.map((s, i) => ({ type: s.type, text: tx(draft.sentences.steps[i]) }))} />
          <div className="rt-draft-foot">
            <p className="tiny muted grow">
              <Icon name="shield-check" size={13} />
              {personal ? t('It is saved as a draft, and nothing runs until you turn it on.', 'يُحفظ مسودةً، ولا يعمل شيء حتى تشغّله.') : t('It is saved as a draft, and nothing runs until a desk owner publishes it.', 'يُحفظ مسودةً، ولا يعمل شيء حتى ينشره مالك المكتب.')}
            </p>
            <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
              {t('Discard', 'تجاهل')}
            </button>
            <button type="button" className="btn primary" onClick={save} disabled={saving}>
              {saving ? <Spinner /> : <Icon name="check" />}
              {t('Save as draft', 'حفظ كمسودة')}
            </button>
          </div>
        </section>
      )}
    </>
  );
}

// ---- one workflow in the list -------------------------------------------------------------------
const stalled = (r: Brief) => r.stats.waiting > 0 || ['failed', 'stopped'].includes(r.stats.last?.status || '');

function RoutineRow({ r }: { r: Brief }) {
  const { t, tx, num, dateTime, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const last = r.stats.last;
  const rate = r.stats.successRate;
  const on = r.status === 'live';
  const canToggle = on ? r.canEdit : r.canPublish;
  const failed = !!last && ['failed', 'stopped'].includes(last.status);
  return (
    <article className={cx('rt-row', r.status)}>
      <Link to={`/routines/${r.id}`} className="rt-row-link" aria-label={tx(r.name)} />
      <span className="rt-tile" aria-hidden>
        <Icon name={routineIcon(r.trigger)} size={16} />
      </span>
      <div className="rt-row-main">
        <div className="rt-row-title">
          <b className="ellipsis" dir="auto">
            {tx(r.name)}
          </b>
          {r.status === 'draft' && <StatusBadge status="draft" />}
        </div>
        <p className="rt-row-line">
          <span>{tx(r.triggerText)}</span>
          {r.stats.waiting > 0 && (
            <span className="waiting">
              <Icon name="hourglass" size={12} />
              {t(`${r.stats.waiting} waiting to continue`, `${num(r.stats.waiting)} بانتظار المتابعة`)}
            </span>
          )}
          {failed ? (
            <span className="failed">
              <Icon name={RUN_STATUS[last!.status].icon} size={12} />
              {t(`Last run ${RUN_STATUS[last!.status].en.toLowerCase()}`, `آخر تشغيل ${RUN_STATUS[last!.status].ar}`)} <RelTime at={last!.started_at} />
            </span>
          ) : last ? (
            <span>
              {t('Ran', 'شُغّل')} <RelTime at={last.started_at} />
            </span>
          ) : on && r.nextRun ? (
            <span>
              {t('Next', 'التالي')} {dateTime(r.nextRun)}
            </span>
          ) : null}
          {rate != null && <span className="rt-tnum">{t(`${num(Math.round(rate * 100))}% succeeded`, `نسبة النجاح ${num(Math.round(rate * 100))}%`)}</span>}
          {r.desk && <span>{tx(r.desk)}</span>}
        </p>
      </div>
      <div className="rt-row-side" title={canToggle ? undefined : on ? t('Only the owner or a desk owner can pause it', 'لا يوقفه إلا مالكه أو مالك المكتب') : t('Only a desk owner can publish it', 'لا ينشره إلا مالك المكتب')}>
        {busy ? (
          <Spinner />
        ) : (
          <Switch
            on={on}
            disabled={!canToggle}
            label={on ? t('Pause', 'إيقاف مؤقت') : r.status === 'draft' ? t('Publish', 'نشر') : t('Turn on', 'تشغيل')}
            onChange={async (v) => {
              setBusy(true);
              await setRoutineStatus(r, v ? 'live' : 'paused', { t, tx, lang });
              setBusy(false);
            }}
          />
        )}
      </div>
    </article>
  );
}

// One person holding two duties on a payment (issue 436). Hidden when the report is empty or refused.
function Duties() {
  const { t, tx } = useI18n();
  const [data, setData] = useState<{ runs: { id: string; record: string; person: string; name: Bi }[]; people: { id: string; href: string; name: Bi }[] } | null>(null);
  useEffect(() => {
    api<{ runs: { id: string; record: string; person: string; name: Bi }[]; people: { id: string; href: string; name: Bi }[] }>('routines/conflicts')
      .then(setData)
      .catch(() => setData(null));
  }, []);
  if (!data || (!data.runs.length && !data.people.length)) return null;
  return (
    <section className="rt-duties" aria-label={t('One person, two duties', 'شخص واحد وواجبان')}>
      <div className="caps">{t('One person, two duties', 'شخص واحد وواجبان')}</div>
      <p className="tiny muted">{t('A payment sign-off keeps these apart. These are the places they were not.', 'اعتماد المبلغ يفصل بين هذه الواجبات. هذه المواضع التي اجتمعت فيها.')}</p>
      <ul>
        {data.runs.map((r) => (
          <li key={`${r.id}:${r.person}`}>
            <Link to={r.record.replace(/^#/, '')}>{tx(r.name)}</Link>
          </li>
        ))}
        {data.people.map((p) => (
          <li key={p.id}>
            <Link to={p.href.replace(/^#/, '')}>{tx(p.name)}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- page -----------------------------------------------------------------------------------------
export function RoutinesList({ route }: { route: Route }) {
  const { t, tx, num } = useI18n();
  const s = useRoutineList();
  const d = s.data;
  const [open, setOpen] = useState(false);
  const q = route.query;
  const status = q.get('status');
  const desk = q.get('desk');
  const failing = q.get('failing') === '1';
  const waiting = q.get('waiting') === '1';
  const all = d?.routines || [];
  const list = all.filter((r) => (!status || r.status === status) && (!desk || r.desk_id === desk) && (!failing || ['failed', 'stopped'].includes(r.stats.last?.status || '')) && (!waiting || r.stats.waiting > 0));
  const runs = all.reduce((n, r) => n + r.stats.total - r.stats.notApplicable, 0);
  const finished = all.reduce((n, r) => n + r.stats.done + r.stats.failed + r.stats.stopped, 0);
  const done = all.reduce((n, r) => n + r.stats.done, 0);
  const desks = [...new Map(all.filter((r) => r.desk_id).map((r) => [r.desk_id!, r.desk])).entries()];
  const deskName = desk ? all.find((r) => r.desk_id === desk)?.desk : null;
  const statusName: Record<string, string> = { live: t('On', 'تعمل'), paused: t('Paused', 'متوقفة'), draft: t('Drafts', 'مسودات') };
  const filterText = failing ? t('Last run failed', 'تعثّر آخر تشغيل') : waiting ? t('Waiting mid-way', 'متوقفة في منتصف التنفيذ') : deskName ? tx(deskName) : status ? statusName[status] || status : null;
  const groups = [
    { id: 'look', label: t('Needs a look', 'تحتاج إلى مراجعة'), items: list.filter(stalled) },
    { id: 'on', label: t('On', 'تعمل'), items: list.filter((r) => !stalled(r) && r.status === 'live') },
    { id: 'off', label: t('Off', 'متوقفة'), items: list.filter((r) => !stalled(r) && r.status !== 'live') },
  ].filter((g) => g.items.length);
  const idle = !!d && !all.length && !!d.canCreate && !open;
  const bar = runs > 0 || (desks.length > 1 && !desk) || !!filterText;

  return (
    <div className={cx('page agent-page rt-page', idle && 'idle')}>
      {d?.emergency?.active && (
        <div className="rt-banner danger" role="alert">
          <Icon name="octagon-x" size={18} />
          <div className="grow">
            <b>{t('Emergency stop is on.', 'إيقاف الطوارئ مفعّل.')}</b> {t('Live workflows skip every step that would change something, and the Ledger records why.', 'تتخطى مسارات العمل المفعّلة كل خطوة قد تُحدث تغييرًا، ويسجّل السجل الموثّق السبب.')}
            {d.emergency.reason && <span className="muted"> · {d.emergency.reason}</span>}
          </div>
        </div>
      )}

      <Describer canCreate={d ? !!d.canCreate : null} have={new Set(all.map((r) => r.name.en.toLowerCase()))} onOpen={setOpen} />

      {d && <Duties />}

      <ErrorNote error={s.error && !d ? s.error : undefined} onRetry={() => s.reload()} />
      {!d && !s.error && (
        <div className="rt-rows">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton rt-row-skel" />
          ))}
        </div>
      )}

      {d && (all.length > 0 || !d.canCreate) && (
        <section className="rt-list" aria-label={t('Your workflows', 'مسارات عملك')}>
          {bar && (
            <div className="rt-list-bar">
              <span className="tiny muted rt-tnum">{runs > 0 && [t(`${num(runs)} ${runs === 1 ? 'run' : 'runs'}`, `${num(runs)} عملية تشغيل`), finished > 0 ? t(`${num(Math.round((done / finished) * 100))}% finished cleanly`, `${num(Math.round((done / finished) * 100))}% اكتملت دون تعثّر`) : ''].filter(Boolean).join(' · ')}</span>
              <div className="row gap-8">
                {desks.length > 1 && !desk && (
                  <select className="select" value="" onChange={(e) => setQuery('desk', e.target.value || null)} aria-label={t('Desk', 'المكتب')}>
                    <option value="">{t('All desks', 'كل المكاتب')}</option>
                    {desks.map(([id, name]) => (
                      <option key={id} value={id}>
                        {tx(name)}
                      </option>
                    ))}
                  </select>
                )}
                {filterText && (
                  <button
                    type="button"
                    className="rt-chip on"
                    onClick={() => {
                      for (const k of ['failing', 'waiting', 'desk', 'status']) setQuery(k, null);
                    }}
                    aria-label={t(`Clear the filter: ${filterText}`, `إزالة التصفية: ${filterText}`)}
                  >
                    {filterText}
                    <Icon name="x" size={13} />
                  </button>
                )}
              </div>
            </div>
          )}
          {!list.length && <Empty icon="workflow" title={all.length ? t('No workflows match this filter', 'لا توجد مسارات عمل تطابق هذه التصفية') : t('No workflows yet', 'لا توجد مسارات عمل بعد')} />}
          {groups.map((g) => (
            <div key={g.id} className="agent-group">
              <div className="caps">
                {g.label} · {num(g.items.length)}
              </div>
              <div className="agent-list">
                {g.items.map((r) => (
                  <RoutineRow key={r.id} r={r} />
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
