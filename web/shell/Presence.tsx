// Sullam's presence: its name and orb at the top of the sidebar and the panel they open. Shaped like the agent profiles in
// personal agents (an avatar with a live status line; Today with the current step and a stop button;
// what comes next; what it may do here; what it has learned) but built for a client install:
// admins choose the initiative inside the installation's ceiling, and each person chooses how much
// of it reaches them.
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, useApi, useEvents } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Link, navigate } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { cx, Icon, LoadError, Mark, RelTime, Seg, Spinner, Switch, confirmDialog, tabArrows, toast, useLayer, toastError } from '../ui/index.tsx';
import { openJob, setPresence, usePresence } from './panel.ts';

type Bi = { en: string; ar: string };
export type OrbState = 'watching' | 'working' | 'waiting' | 'off' | 'stopped';
export type Initiative = 'off' | 'suggest' | 'autonomous';
export type Level = 'all' | 'briefing' | 'off';
type Tab = 'today' | 'next' | 'access' | 'memory';

export interface PresenceData {
  initiative: { mode: Initiative; chosen: Initiative; ceiling: Initiative; selfImprove: boolean; selfImproveAllowed: boolean; canChange: boolean };
  stop: boolean;
  status: { state: OrbState; line: Bi };
  counts: { watching: number; needsOk: number; doneToday: number; quiet: number; running: number; lastRun: string | null };
  today: { id: string; kind: 'job' | 'acted' | 'waiting' | 'noticed' | 'round'; title: Bi; step: Bi; at: string; href: string | null; jobId?: string; canStop?: boolean }[];
  upcoming: { id: string; kind: 'briefing' | 'watch' | 'routine'; title: Bi; detail: Bi; at: string }[];
  access: {
    cap: string;
    capNote: Bi;
    desks: { id: string; name: Bi; on: boolean; watches: { id: string; name: Bi; mode: 'notify' | 'ask' | 'do'; autonomy: string; rung: Bi; enabled: boolean }[]; tasks: { id: string; name: Bi; rung: string; label: Bi }[] }[];
    grants: { id: string; checkName: Bi; risk: string; userId: string; at: string }[];
  };
  memory: {
    lessons: { id: string; text: Bi; why: Bi | null; status: string; desk: { id: string; name: Bi }; href: string; at: string }[];
    tuning: { checkId: string; name: Bi; param: string; from: number; to: number; count: number; because: Bi }[];
    selfImprove: boolean;
  };
  me: { level: Level };
}

export const INITIATIVES: Initiative[] = ['off', 'suggest', 'autonomous'];
/** solo: the line as one person reads it, where the team line speaks of people and desks. */
export const INITIATIVE: Record<Initiative, { icon: string; label: Bi; line: Bi; solo?: Bi }> = {
  off: { icon: 'power', label: { en: 'Off', ar: 'متوقف' }, line: { en: 'Answers when asked. No watching, no briefing.', ar: 'يجيب عند سؤاله فقط. لا مراقبة ولا موجز.' } },
  suggest: { icon: 'hand', label: { en: 'Suggest', ar: 'يقترح' }, line: { en: 'Watches and proposes. A person says yes to every step.', ar: 'يراقب ويقترح، ويوافق شخص على كل خطوة.' }, solo: { en: 'Watches and proposes. You say yes to every step.', ar: 'يراقب ويقترح، وتوافق أنت على كل خطوة.' } },
  autonomous: { icon: 'sparkles', label: { en: 'Autonomous', ar: 'مستقل' }, line: { en: 'Acts on its own up to each watch’s limit, then reports.', ar: 'ينفّذ وحده ضمن حد كل مراقبة، ثم يُبلغ.' } },
};
/** The line for a level, worded for one person or for a team. */
export const initLine = (m: Initiative, personal: boolean): Bi => (personal && INITIATIVE[m].solo) || INITIATIVE[m].line;
export const LEVELS: { id: Level; label: Bi }[] = [
  { id: 'all', label: { en: 'Everything', ar: 'كل شيء' } },
  { id: 'briefing', label: { en: 'Briefing only', ar: 'الموجز فقط' } },
  { id: 'off', label: { en: 'Off', ar: 'إيقاف' } },
];
const rank = (m: Initiative) => INITIATIVES.indexOf(m);

/** The presence orb: Sullam's mark in a ring that sweeps while watching, breathes while working,
 *  carries a violet dot while waiting for someone, and goes grey (off) or red (stopped). */
export function Orb({ state, size = 40, className }: { state: OrbState; size?: number; className?: string }) {
  return (
    <span className={cx('orb', state, className)} style={{ width: size, height: size }} aria-hidden>
      <span className="orb-sweep" />
      <span className="orb-core">
        <Mark size={Math.round(size * 0.48)} mono={state === 'off' || state === 'stopped'} />
      </span>
      {state === 'waiting' && <span className="orb-dot" />}
    </span>
  );
}

/** Presence for the signed-in person, refreshed whenever proactive work, jobs or the stop change. */
export function usePresenceData() {
  const { me } = useSession();
  const p = useApi<PresenceData>('proactive/presence');
  useEvents(['global', `user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'proactive.changed' || ev.type === 'emergency.changed' || ev.type.startsWith('job.')) p.reload(true);
  });
  return p;
}

/** Sidebar header: Sullam's orb and name, with a count of things waiting for this person. Opens the presence panel. */
export function PresenceButton() {
  const { t, tx } = useI18n();
  const { me } = useSession();
  const open = usePresence();
  const p = usePresenceData();
  const d = p.data;
  const state: OrbState = d?.status.state || 'watching';
  const product = tx({ en: me?.branding?.productName, ar: me?.branding?.productName_ar }) || t('Sullam', 'سُلّم');
  return (
    <>
      <button className={cx('side-brand', open && 'on')} onClick={() => setPresence(!open)} title={d ? tx(d.status.line) : product} aria-haspopup="dialog" aria-expanded={open}>
        <Orb state={state} size={26} />
        <b className="ellipsis">{product}</b>
        {!!d?.counts.needsOk && <span className="side-count attn">{d.counts.needsOk}</span>}
      </button>
      {/* Portalled so the panel is not trapped in the sidebar's stacking context (or hidden with it on phones). */}
      {open && d && createPortal(<PresencePanel p={d} setP={p.setData} onClose={() => setPresence(false)} />, document.body)}
      {open && !d && p.error && createPortal(<PresenceError error={p.error} onRetry={() => p.reload()} onClose={() => setPresence(false)} />, document.body)}
    </>
  );
}

/** The panel could not load: say so in its place instead of a button that does nothing. */
function PresenceError({ error, onRetry, onClose }: { error: string; onRetry: () => unknown; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useLayer(ref, true, onClose);
  return (
    <>
      <div className="prs-scrim" onMouseDown={onClose} />
      <div ref={ref} className="popover prs-pop" role="dialog" aria-modal="true" aria-label={t('Sullam', 'سُلّم')} tabIndex={-1}>
        <button className="btn icon sm ghost prs-close" onClick={onClose} aria-label={t('Close', 'إغلاق')}>
          <Icon name="x" />
        </button>
        <LoadError error={error} onRetry={onRetry} />
      </div>
    </>
  );
}

function PresencePanel({ p, setP, onClose }: { p: PresenceData; setP: (d: PresenceData) => void; onClose: () => void }) {
  const { t, tx, num } = useI18n();
  const { me } = useSession();
  const personal = me?.workspace?.kind === 'personal';
  // One person with nothing watched, waiting, done, scheduled or learned: one line instead of zeros and tabs.
  const c = p.counts;
  const quiet = personal && !c.watching && !c.needsOk && !c.doneToday && !c.running && !p.today.length && !p.upcoming.length && !p.memory.lessons.length && !p.memory.tuning.length && !p.access.grants.length && !p.access.desks.length;
  // One person sees counters only once one of them is above zero.
  const zeros = personal && !c.watching && !c.needsOk && !c.doneToday;
  const [tab, setTab] = useState<Tab>(p.counts.running || p.today.length ? 'today' : 'next');
  const [busy, setBusy] = useState<string | null>(null);
  // Escape closes, Tab stays inside and focus returns to the orb afterwards.
  const ref = useRef<HTMLDivElement>(null);
  useLayer(ref, true, onClose);
  const go = (href: string | null) => {
    if (!href) return;
    onClose();
    navigate(href.replace(/^#/, ''));
  };

  const setMode = async (mode: Initiative) => {
    if (mode === p.initiative.mode) return;
    if (mode === 'off') {
      const ok = await confirmDialog({
        title: t('Turn proactive help off?', 'إيقاف المساعدة الاستباقية؟'),
        body: personal
          ? t('Sullam stops watching and sending briefings. It still answers when asked, and you can turn it back on at any time.', 'يتوقف سُلّم عن المراقبة وإرسال الموجز، ويواصل الإجابة عند سؤاله. ويمكنك إعادة تشغيله في أي وقت.')
          : t('Sullam stops watching desks and sending briefings for everyone in this installation. It still answers when asked. You can turn it back on at any time.', 'يتوقف سُلّم عن مراقبة المكاتب وإرسال الموجز للجميع في هذا التثبيت، ويواصل الإجابة عند سؤاله. ويمكن إعادة تشغيله في أي وقت.'),
        confirm: t('Turn off', 'إيقاف'),
      });
      if (!ok) return;
    }
    setBusy('mode');
    try {
      await api('proactive/settings', { method: 'PATCH', body: { mode } });
      toast(personal ? t(`Initiative set to ${INITIATIVE[mode].label.en}.`, `ضُبطت المبادرة على «${INITIATIVE[mode].label.ar}».`) : t(`Initiative set to ${INITIATIVE[mode].label.en}. Recorded in the ledger.`, `ضُبطت المبادرة على «${INITIATIVE[mode].label.ar}». وسُجّل ذلك في السجل.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const setLevel = async (level: Level) => {
    setBusy('level');
    try {
      const next = await api<PresenceData>('proactive/me', { method: 'PATCH', body: { level } });
      setP(next);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  // One person sees Today, Access and Memory only once there is something in them.
  const tabs: { id: Tab; icon: string; label: string; n?: number }[] = [
    { id: 'today' as Tab, icon: 'list', label: t('Today', 'اليوم'), n: p.today.length },
    { id: 'next' as Tab, icon: 'clock-3', label: t('Next', 'التالي') },
    { id: 'access' as Tab, icon: 'shield-check', label: t('Access', 'الصلاحيات') },
    { id: 'memory' as Tab, icon: 'brain', label: t('Memory', 'الذاكرة') },
  ].filter((x) => !personal || (x.id === 'today' ? p.today.length > 0 || c.running > 0 : x.id === 'access' ? p.access.desks.length + p.access.grants.length > 0 : x.id === 'memory' ? p.memory.lessons.length + p.memory.tuning.length > 0 : true));
  // With a single tab left, its content shows without the tab bar.
  const shown = tabs.some((x) => x.id === tab) ? tab : tabs[0]?.id;
  const ini = p.initiative;

  return (
    <>
      <div className="prs-scrim" onMouseDown={onClose} />
      <div ref={ref} className="popover prs-pop" role="dialog" aria-modal="true" aria-label={t('Sullam', 'سُلّم')} tabIndex={-1}>
        <button className="btn icon sm ghost prs-close" onClick={onClose} aria-label={t('Close', 'إغلاق')}>
          <Icon name="x" />
        </button>
        <div className="prs-head">
          <Orb state={p.status.state} size={64} />
          <h3 className="prs-name">{t('Sullam', 'سُلّم')}</h3>
          <p className={cx('prs-line', p.status.state)} dir="auto">
            <StateIcon state={p.status.state} />
            {tx(p.status.line)}
          </p>
          {ini.mode !== 'off' && !p.stop && !quiet && !zeros && (
            <div className="prs-counts tiny">
              <span>
                <b>{num(p.counts.watching)}</b> {t('watching', 'مراقبة')}
              </span>
              <span className={cx(p.counts.needsOk > 0 && 'attn')}>
                <b>{num(p.counts.needsOk)}</b> {t('need your OK', 'بانتظار موافقتك')}
              </span>
              <span>
                <b>{num(p.counts.doneToday)}</b> {t('done today', 'أُنجز اليوم')}
              </span>
            </div>
          )}
          {ini.canChange ? (
            <div className="prs-init" role="radiogroup" aria-label={t('Initiative', 'المبادرة')}>
              {INITIATIVES.map((m) => {
                const locked = rank(m) > rank(ini.ceiling);
                return (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={ini.mode === m}
                    className={cx(ini.mode === m && 'on', m)}
                    disabled={locked || busy === 'mode'}
                    onClick={() => setMode(m)}
                    title={locked ? (personal ? t('Not available on this computer', 'غير متاح على هذا الحاسوب') : t('Not allowed by this installation (sullam.config.yaml)', 'غير مسموح في هذا التثبيت (sullam.config.yaml)')) : tx(initLine(m, personal))}
                  >
                    <Icon name={locked ? 'lock' : INITIATIVE[m].icon} size={13} />
                    {tx(INITIATIVE[m].label)}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className={cx('prs-init-ro', ini.mode)} title={tx(initLine(ini.mode, personal))}>
              <Icon name={INITIATIVE[ini.mode].icon} size={12} />
              {t('Initiative', 'المبادرة')}: {tx(INITIATIVE[ini.mode].label)}
            </span>
          )}
        </div>

        {quiet ? (
          <p className="prs-quiet tiny muted">
            {ini.mode === 'off'
              ? t('Turn on Suggest and Sullam starts watching for things you would want to know.', 'شغّل «يقترح» ليبدأ سُلّم بمراقبة ما قد يهمّك.')
              : t('Work you hand over with + → Work on it in the background shows here.', 'يظهر هنا العمل الذي تسلّمه من ‎+‎ ← اعمل عليها في الخلفية.')}
          </p>
        ) : (
          <>
            {tabs.length > 1 && (
              <div className="prs-tabs" role="tablist" onKeyDown={tabArrows(tabs.map((x) => x.id), shown, setTab)}>
                {tabs.map((x) => (
                  <button key={x.id} role="tab" aria-selected={shown === x.id} tabIndex={shown === x.id ? 0 : -1} className={cx(shown === x.id && 'on')} onClick={() => setTab(x.id)} title={x.label}>
                    <Icon name={x.icon} size={15} />
                    <span>{x.label}</span>
                  </button>
                ))}
              </div>
            )}

            <div className={cx('prs-body', tabs.length < 2 && 'prs-body-solo')}>
              {shown === 'today' && <TodayTab p={p} go={go} onClose={onClose} />}
              {shown === 'next' && <NextTab p={p} />}
              {shown === 'access' && <AccessTab p={p} />}
              {shown === 'memory' && <MemoryTab p={p} go={go} />}
            </div>
          </>
        )}

        <div className="prs-foot">
          <span className="tiny muted">{t('What reaches me', 'ما يصلني')}</span>
          <Seg options={LEVELS.map((l) => ({ id: l.id, label: tx(l.label) }))} value={p.me.level} onChange={setLevel} className="sm" />
        </div>
      </div>
    </>
  );
}

function StateIcon({ state }: { state: OrbState }) {
  if (state === 'working') return <Spinner className="prs-spin" />;
  const icon = { watching: 'radar', waiting: 'hand', off: 'power', stopped: 'octagon-x' }[state];
  return <Icon name={icon} size={14} />;
}

const ROW_ICON: Record<string, string> = { acted: 'sparkles', waiting: 'hand', noticed: 'eye', round: 'radar', briefing: 'sunrise', watch: 'radar', routine: 'workflow' };

function TodayTab({ p, go, onClose }: { p: PresenceData; go: (h: string | null) => void; onClose: () => void }) {
  const { t, tx } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const [stopping, setStopping] = useState<string | null>(null);
  const stop = async (jobId: string) => {
    const ok = await confirmDialog({
      title: t('Stop this work?', 'إيقاف هذا العمل؟'),
      body: personal ? t('Sullam stops at once. Anything already done stays done; nothing further happens.', 'يتوقف سُلّم فورًا. يبقى ما أُنجز كما هو، ولن يحدث شيء بعد ذلك.') : t('Sullam stops at once. Anything already done stays in the ledger; nothing further happens.', 'يتوقف سُلّم فورًا. يبقى ما تم تنفيذه مسجلًا في السجل، ولن يحدث شيء بعد ذلك.'),
      confirm: t('Stop', 'إيقاف'),
      danger: true,
    });
    if (!ok) return;
    setStopping(jobId);
    try {
      await api(`jobs/${jobId}/stop`, { method: 'POST' });
      toast(t('Stopped.', 'أُوقف.'));
    } catch (e) {
      toastError(e);
    } finally {
      setStopping(null);
    }
  };
  if (!p.today.length)
    return (
      <div className="prs-empty">
        <Icon name="sun" size={18} />
        <span>{p.initiative.mode === 'off' ? t('Proactive help is off. Ask Sullam anything from Home.', 'المساعدة الاستباقية متوقفة. اسأل سُلّم عن أي شيء من الصفحة الرئيسية.') : t('Nothing yet today. The next watch round is on the Next tab.', 'لا شيء بعد اليوم. جولة المراقبة التالية في تبويب «التالي».')}</span>
      </div>
    );
  return (
    <>
      <div className="prs-sec caps">{t('Today', 'اليوم')}</div>
      <ul className="prs-list stagger">
        {p.today.map((r) => (
          <li key={r.id} className={cx('prs-row', r.kind, (r.href || r.jobId) && 'link')}>
            <button
              className="prs-row-main"
              disabled={!r.href && !r.jobId}
              onClick={() => {
                if (r.jobId) {
                  openJob(r.jobId);
                  onClose();
                } else go(r.href);
              }}
            >
              <span className="prs-ico">{r.kind === 'job' ? <Spinner /> : <Icon name={ROW_ICON[r.kind]} size={15} />}</span>
              <span className="grow prs-txt">
                <b dir="auto">{tx(r.title)}</b>
                <span className="prs-step" dir="auto">
                  {tx(r.step)}
                </span>
                <RelTime at={r.at} className="prs-time" />
              </span>
            </button>
            {r.canStop && r.jobId && (
              <button className="prs-stop" onClick={() => stop(r.jobId!)} disabled={stopping === r.jobId} title={t('Stop', 'إيقاف')} aria-label={t('Stop', 'إيقاف')}>
                <span />
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function NextTab({ p }: { p: PresenceData }) {
  const { t, tx, date } = useI18n();
  if (!p.upcoming.length)
    return (
      <div className="prs-empty">
        <Icon name="calendar-off" size={18} />
        <span>{t('Nothing scheduled. Sullam only answers when asked.', 'لا شيء مجدول. يجيب سُلّم عند سؤاله فقط.')}</span>
      </div>
    );
  return (
    <>
      <div className="prs-sec caps">{t('Coming up', 'القادم')}</div>
      <ul className="prs-list stagger">
        {p.upcoming.map((u) => (
          <li key={u.id} className={cx('prs-row', u.kind)}>
            <div className="prs-row-main">
              <span className="prs-ico">
                <Icon name={ROW_ICON[u.kind]} size={15} />
              </span>
              <span className="grow prs-txt">
                <b dir="auto">{tx(u.title)}</b>
                <span className="prs-step" dir="auto">
                  {tx(u.detail)}
                </span>
                <span className="prs-time">
                  {date(u.at, { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · <RelTime at={u.at} />
                </span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

const MODE_SAY: Record<string, Bi> = {
  notify: { en: 'Tells you', ar: 'يُبلغك' },
  ask: { en: 'Asks first', ar: 'يستأذن أولًا' },
  do: { en: 'Acts, then reports', ar: 'ينفّذ ثم يُبلغ' },
};

function AccessTab({ p }: { p: PresenceData }) {
  const { t, tx } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const [busy, setBusy] = useState<string | null>(null);
  const a = p.access;
  const flip = async (id: string, on: boolean) => {
    setBusy(id);
    try {
      await api('proactive/settings', { method: 'PATCH', body: { desks: { [id]: on } } });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="prs-cap">
        <Icon name="lock" size={14} />
        <span dir="auto">
          <b>
            {t('The most it may do on its own', 'أقصى ما ينفّذه تلقائيًا')}: {t(a.cap === 'draft' ? 'Draft' : 'Suggest', a.cap === 'draft' ? 'مسودة' : 'اقتراح')}
          </b>
          {' · '}
          {personal ? t('Sullam never sends anything on its own; you do', 'لا يرسل سُلّم شيئًا وحده؛ أنت من يرسل') : tx(a.capNote)}
        </span>
      </div>
      {p.initiative.mode === 'suggest' && (
        <div className="prs-note tiny">
          <Icon name="hand" size={13} />
          {t('Suggest mode: every step waits for a person, whatever a watch allows.', 'وضع الاقتراح: كل خطوة تنتظر شخصًا، أيًّا كان ما تسمح به المراقبة.')}
        </div>
      )}
      {a.desks.map((d) => (
        <section key={d.id} className={cx('prs-desk', !d.on && 'off')}>
          <div className="prs-desk-head">
            <Icon name="briefcase-business" size={14} />
            <Link to={`/desk/${d.id}`} className="grow ellipsis">
              {tx(d.name)}
            </Link>
            {p.initiative.canChange ? (
              <Switch on={d.on} onChange={(v) => flip(d.id, v)} disabled={busy === d.id} label={t('Proactive help on this desk', 'المساعدة الاستباقية في هذا المكتب')} />
            ) : (
              <span className={cx('prs-onoff', d.on && 'on')}>{d.on ? t('On', 'مفعّل') : t('Off', 'متوقف')}</span>
            )}
          </div>
          {d.watches.length > 0 && (
            <ul className="prs-mini">
              {d.watches.map((w) => (
                <li key={w.id} className={cx(!w.enabled && 'muted')}>
                  <Icon name="radar" size={12} />
                  <span className="grow ellipsis" dir="auto">
                    {tx(w.name)}
                  </span>
                  <span className={cx('prs-mode', w.mode)}>{tx(MODE_SAY[w.mode])}</span>
                  {w.mode === 'do' && <span className="prs-rung">{tx(w.rung)}</span>}
                </li>
              ))}
            </ul>
          )}
          {d.tasks.length > 0 && (
            <ul className="prs-mini tasks">
              {d.tasks.map((x) => (
                <li key={x.id}>
                  <Icon name="list-checks" size={12} />
                  <span className="grow ellipsis" dir="auto">
                    {tx(x.name)}
                  </span>
                  <span className="prs-rung">{tx(x.label) || x.rung}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {a.grants.length > 0 && (
        <>
          <div className="prs-sec caps">{t('Standing permissions', 'أذونات دائمة')}</div>
          <ul className="prs-mini">
            {a.grants.map((g) => (
              <li key={g.id}>
                <Icon name="repeat" size={12} />
                <span className="grow ellipsis" dir="auto">
                  {tx(g.checkName)}
                </span>
                <RelTime at={g.at} className="tiny muted" />
              </li>
            ))}
          </ul>
        </>
      )}
      {p.initiative.canChange && (
        <Link to="/settings/proactive" className="prs-more tiny" onClick={() => setPresence(false)}>
          {t('More in Settings → Proactivity', 'المزيد في الإعدادات ← المبادرة')}
          <Icon name="arrow-right" size={12} className="flip-rtl" />
        </Link>
      )}
    </>
  );
}

const LESSON_STATUS: Record<string, Bi> = {
  proposed: { en: 'Proposed', ar: 'مقترح' },
  testing: { en: 'Testing', ar: 'قيد الاختبار' },
  approving: { en: 'Awaiting sign-off', ar: 'بانتظار الاعتماد' },
  shadow: { en: 'Shadow run', ar: 'تشغيل تجريبي' },
  active: { en: 'In use', ar: 'مُطبّق' },
  paused: { en: 'Paused', ar: 'متوقف مؤقتًا' },
};

function MemoryTab({ p, go }: { p: PresenceData; go: (h: string | null) => void }) {
  const { t, tx, num } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const m = p.memory;
  return (
    <>
      {!m.selfImprove && (
        <div className="prs-note tiny">
          <Icon name="pause" size={13} />
          {p.initiative.selfImproveAllowed
            ? t('Self-improvement is paused. Sullam keeps what it has learned but proposes nothing new.', 'التعلّم الذاتي متوقف مؤقتًا. يحتفظ سُلّم بما تعلّمه ولا يقترح جديدًا.')
            : personal
              ? t('Self-improvement is off on this computer.', 'التعلّم الذاتي غير مفعّل على هذا الحاسوب.')
              : t('Self-improvement is off for this installation (sullam.config.yaml).', 'التعلّم الذاتي غير مفعّل في هذا التثبيت (sullam.config.yaml).')}
        </div>
      )}
      {m.tuning.length > 0 && (
        <>
          <div className="prs-sec caps">{t('Tuning itself', 'يضبط نفسه')}</div>
          <ul className="prs-list">
            {m.tuning.map((x) => (
              <li key={x.checkId} className="prs-row tune">
                <button className="prs-row-main" onClick={() => go('#/settings/proactive')}>
                  <span className="prs-ico">
                    <Icon name="sliders-horizontal" size={15} />
                  </span>
                  <span className="grow prs-txt">
                    <b dir="auto">{tx(x.name)}</b>
                    <span className="prs-step" dir="auto">
                      {tx(x.because)}
                    </span>
                    <span className="prs-change">
                      <s>{num(x.from)}</s>
                      <Icon name="arrow-right" size={11} className="flip-rtl" />
                      <b>{num(x.to)}</b>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="prs-sec caps">{personal ? t('Lessons', 'الدروس') : t('Lessons on your desks', 'دروس في مكاتبك')}</div>
      {m.lessons.length ? (
        <ul className="prs-list">
          {m.lessons.map((l) => (
            <li key={l.id} className="prs-row lesson">
              <button className="prs-row-main" onClick={() => go(l.href)}>
                <span className="prs-ico">
                  <Icon name="graduation-cap" size={15} />
                </span>
                <span className="grow prs-txt">
                  <b dir="auto">{tx(l.text)}</b>
                  {l.why && (
                    <span className="prs-step" dir="auto">
                      {tx(l.why)}
                    </span>
                  )}
                  <span className="prs-time">
                    <span className={cx('prs-ls', l.status)}>{tx(LESSON_STATUS[l.status] || { en: l.status, ar: l.status })}</span> · {tx(l.desk.name)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="prs-empty">
          <Icon name="brain" size={18} />
          <span>{t('Nothing learned yet. When people correct the same thing a few times, Sullam proposes a lesson here.', 'لم يتعلّم شيئًا بعد. عندما يصحّح الناس الأمر نفسه عدة مرات، يقترح سُلّم درسًا هنا.')}</span>
        </div>
      )}
      <button className="prs-more tiny" onClick={() => go('#/memory')}>
        {t('What Sullam remembers about you is under Memory', 'ما يتذكّره سُلّم عنك موجود في الذاكرة')}
        <Icon name="arrow-right" size={12} className="flip-rtl" />
      </button>
    </>
  );
}
