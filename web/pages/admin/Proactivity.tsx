// Settings → Proactivity: what Sullam watches without being asked. How much initiative it takes (Off,
// Suggest or Autonomous, inside the installation's ceiling), whether it learns, desk by desk; the
// client's cap (fixed at installation), the daily push budget and briefing time (quiet hours are each
// person's own, on Settings → Reaching you); each watch
// with its mode, autonomy and thresholds, a dry run that says what it would raise and what it
// would keep quiet; "Always do this" grants people gave; and thresholds Sullam suggests raising.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { Rung } from '../../lib/types.ts';
import { INITIATIVE, INITIATIVES, initLine, Orb, type Initiative, type OrbState } from '../../shell/Presence.tsx';
import { Empty, ErrorNote, Icon, Loading, RelTime, Seg, Spinner, Switch, confirmDialog, cx, rungLabel, toast, toastError } from '../../ui/index.tsx';
import { Callout, CardHead, Head, RISK_TEXT, Tile, useLive, type Bi2 } from './shared.tsx';

/** One person's own assistant: no installation, config file, desks or ledger in the words here. */
const usePersonal = () => useSession().me?.workspace?.kind === 'personal';
/** What Sullam may never do on its own, in one person's words (a team reads the installation's note). */
const SOLO_CAP: Bi2 = { en: 'Sullam never sends anything on its own; you do', ar: 'لا يرسل سُلّم شيئًا وحده؛ أنت من يرسل' };

type Mode = 'notify' | 'ask' | 'do';
interface Settings {
  enabled: boolean;
  mode: Initiative;
  cap: 'suggest' | 'draft';
  capNote: Bi2;
  budget: number;
  briefing: string;
}
interface InitiativeView {
  mode: Initiative;
  chosen: Initiative;
  ceiling: Initiative;
  selfImprove: boolean;
  selfImproveChosen: boolean;
  selfImproveAllowed: boolean;
  desksOff: string[];
}
interface SettingsView {
  settings: Settings;
  initiative: InitiativeView;
  desks: { id: string; name: Bi2 }[];
}
interface CheckView {
  id: string;
  desk: { id: string; name: Bi2 };
  def: { id: string; name: Bi2; kind: string; every: string; mode: Mode; autonomy: Rung; severity: string; params: Record<string, any>; action?: { type: string; label: Bi2 }; tune?: { param: string; step: number; max: number }; cite?: Bi2 };
  enabled: boolean;
  updated_at: string;
  updatedByName: Bi2 | null;
  last: { at: string; looked: number; found: number; quiet: unknown[]; error?: string; cut?: Cut } | null;
  open: number;
  waiting: number;
}
interface Grant {
  id: string;
  check_id: string;
  user_id: string;
  risk: string;
  created_at: string;
  checkName: Bi2;
  userName: Bi2;
}
interface Suggestion {
  checkId: string;
  name: Bi2;
  desk: string;
  param: string;
  from: number;
  to: number;
  count: number;
  because: Bi2;
  note: Bi2;
}
/** A round that stopped at its limit: it read this many records of the list's whole number (issue 394). */
interface Cut {
  read: number;
  of: number;
}
interface DryRun {
  dry: boolean;
  ran: boolean;
  skipped: string | null;
  error: string | null;
  created: number;
  looked: number;
  cut: Cut | null;
  found: { subject: string; title: Bi2; severity: string; recordId: string | null }[];
  quiet: { subject: string; recordId?: string; reason: Bi2 }[];
  check: CheckView;
}

const KIND: Record<string, { icon: string; label: Bi2 }> = {
  deadline: { icon: 'hourglass', label: { en: 'Deadline', ar: 'مهلة' } },
  sla: { icon: 'timer', label: { en: 'Service limit', ar: 'مهلة الخدمة' } },
  missing_field: { icon: 'file-question', label: { en: 'Missing item', ar: 'نقص في الطلب' } },
  stale_review: { icon: 'stamp', label: { en: 'Waiting sign-off', ar: 'اعتماد متأخر' } },
  expiring: { icon: 'calendar-clock', label: { en: 'Expiring', ar: 'انتهاء صلاحية' } },
  volume: { icon: 'trending-up', label: { en: 'Unusual volume', ar: 'حجم غير معتاد' } },
  new_items: { icon: 'inbox', label: { en: 'New arrivals', ar: 'وارد جديد' } },
};
const PARAM: Record<string, { label: Bi2; unit?: Bi2; step?: number }> = {
  working_days: { label: { en: 'Limit', ar: 'المهلة' }, unit: { en: 'working days', ar: 'أيام عمل' } },
  warn_within: { label: { en: 'Warn within', ar: 'التنبيه قبل' }, unit: { en: 'working days', ar: 'أيام عمل' } },
  pending_days: { label: { en: 'Waiting more than', ar: 'انتظار أكثر من' }, unit: { en: 'days', ar: 'أيام' } },
  urgent_within: { label: { en: 'Urgent if due within', ar: 'عاجل إذا استحق خلال' }, unit: { en: 'days', ar: 'أيام' } },
  within_days: { label: { en: 'Look ahead', ar: 'النظر قُدمًا' }, unit: { en: 'days', ar: 'أيام' } },
  weeks: { label: { en: 'Compare with the last', ar: 'المقارنة مع آخر' }, unit: { en: 'weeks', ar: 'أسابيع' } },
  threshold: { label: { en: 'Speak up at', ar: 'التنبيه عند' }, unit: { en: '× the usual', ar: '× المعتاد' }, step: 0.5 },
  min_count: { label: { en: 'At least', ar: 'على الأقل' }, unit: { en: 'items', ar: 'عناصر' } },
};
const MODE_TEXT: Record<Mode, Bi2> = {
  notify: { en: 'Tells people; never acts.', ar: 'يُبلغ الأشخاص ولا ينفّذ.' },
  ask: { en: 'Prepares one next step and waits for a yes.', ar: 'يجهّز خطوة واحدة وينتظر الموافقة.' },
  do: { en: 'Acts up to its autonomy, then reports. Sending still needs a person.', ar: 'ينفّذ ضمن صلاحيته ثم يُبلغ. ويبقى الإرسال بيد شخص.' },
};
const RUNGS: Rung[] = ['watch', 'suggest', 'draft', 'act'];
const EVERY = (e: string, t: (en: string, ar: string) => string) => {
  const m = /^(\d+)([mhd])$/.exec(e);
  if (!m) return e;
  const n = Number(m[1]);
  if (m[2] === 'm') return t(`every ${n} min`, `كل ${n} دقيقة`);
  if (m[2] === 'h') return n === 1 ? t('every hour', 'كل ساعة') : t(`every ${n} hours`, `كل ${n} ساعات`);
  return n === 1 ? t('every day', 'كل يوم') : t(`every ${n} days`, `كل ${n} أيام`);
};
/** A round cut short says so, with how many it read of how many (SULLAM_CHECK_MAX_RECORDS), so nobody takes a partial round for a whole one. */
function CutPill({ cut }: { cut: Cut }) {
  const { t, num } = useI18n();
  return (
    <span className="pro-pill attention">
      <Icon name="triangle-alert" size={12} /> {t(`stopped at ${num(cut.read)} of ${num(cut.of)}`, `توقف عند ${num(cut.read)} من ${num(cut.of)}`)}
    </span>
  );
}

const numericParams = (p: Record<string, any>) => Object.entries(p).filter(([, v]) => typeof v === 'number') as [string, number][];

export function Proactivity() {
  const { t, tx, num } = useI18n();
  const settings = useApi<SettingsView>('proactive/settings');
  const checks = useApi<{ checks: CheckView[] }>('proactive/checks');
  const grants = useApi<{ grants: Grant[] }>('proactive/grants');
  const tuning = useApi<{ suggestions: Suggestion[] }>('proactive/tuning');
  const [runningAll, setRunningAll] = useState(false);
  const reloadAll = () => {
    settings.reload(true);
    checks.reload(true);
    grants.reload(true);
    tuning.reload(true);
  };
  useLive(['proactive.changed', 'emergency.changed'], reloadAll);

  const runAll = async () => {
    setRunningAll(true);
    try {
      const r = await api<{ runs: { ran: boolean; created: number; error: string | null }[] }>('proactive/checks/run', { body: {} });
      const created = r.runs.reduce((a, x) => a + x.created, 0);
      const failed = r.runs.filter((x) => x.error).length;
      toast(
        failed
          ? t(`Ran every watch; ${failed} had a problem.`, `شُغّلت كل المراقبات؛ وواجهت ${num(failed)} منها مشكلة.`)
          : created
            ? t(`Ran every watch. ${created} new ${created === 1 ? 'finding' : 'findings'}.`, `شُغّلت كل المراقبات. ${num(created)} ملاحظات جديدة.`)
            : t('Ran every watch. Nothing new to raise.', 'شُغّلت كل المراقبات. لا جديد يستحق التنبيه.'),
        { tone: failed ? 'danger' : 'ok' },
      );
      reloadAll();
    } catch (e) {
      toastError(e);
    } finally {
      setRunningAll(false);
    }
  };

  const personal = usePersonal();
  const s = settings.data?.settings;
  const list = checks.data?.checks || [];
  const desks = [...new Map(list.map((c) => [c.desk.id, c.desk])).values()];
  const totals = list.reduce((a, c) => ({ looked: a.looked + (c.last?.looked || 0), open: a.open + c.open, waiting: a.waiting + c.waiting, on: a.on + (c.enabled ? 1 : 0) }), { looked: 0, open: 0, waiting: 0, on: 0 });

  return (
    <div className="admin-stack">
      <Head
        id="proactive"
        actions={
          (!personal || list.length > 0) && (
            <button className="btn" onClick={runAll} disabled={runningAll || !list.length} title={list.length ? undefined : t('There are no watches to run yet', 'لا توجد مراقبات لتشغيلها بعد')}>
              {runningAll ? <Spinner /> : <Icon name="radar" />}
              {t('Run every watch now', 'تشغيل كل المراقبات الآن')}
            </button>
          )
        }
      />
      <ErrorNote error={settings.error || checks.error} onRetry={reloadAll} />
      {!s || !checks.data ? (
        !settings.error && !checks.error && (
          <div className="card pad">
            <Loading lines={5} />
          </div>
        )
      ) : (
        <>
          {/* The counts show once there is something to count. */}
          {(list.length > 0 || totals.open > 0 || totals.waiting > 0) && (
          <div className="pro-strip stagger">
            <div className="pro-stat">
              <b>{num(totals.on)}</b>
              <span>{t(`of ${num(list.length)} watches on`, `من ${num(list.length)} مراقبات مفعّلة`)}</span>
            </div>
            <div className="pro-stat">
              <b>{num(totals.looked)}</b>
              <span>{t('items looked at last round', 'عنصرًا في آخر جولة')}</span>
            </div>
            <div className="pro-stat">
              <b>{num(totals.open)}</b>
              <span>{t('open findings', 'ملاحظات مفتوحة')}</span>
            </div>
            <div className={cx('pro-stat', totals.waiting > 0 && 'attention')}>
              <b>{num(totals.waiting)}</b>
              <span>{t('waiting for a person', 'بانتظار شخص')}</span>
            </div>
          </div>
          )}

          <InitiativeCard v={settings.data!} onSaved={reloadAll} />

          {(tuning.data?.suggestions || []).map((sg) => (
            <TuningCard key={sg.checkId} sg={sg} onDone={reloadAll} />
          ))}

          <SettingsCard s={s} onSaved={reloadAll} />

          {(!personal || list.length > 0) && (
          <section className="card">
            <CardHead
              icon="radar"
              tone="accent"
              title={t('What Sullam watches', 'ما يراقبه سُلّم')}
              sub={personal ? t('Changes here take effect on the next round.', 'تسري التغييرات هنا في الجولة التالية.') : t('Each watch comes from the desk’s pack. Changes here take effect on the next round and are written to the ledger.', 'تأتي كل مراقبة من حزمة المكتب. تسري التغييرات هنا في الجولة التالية وتُسجَّل في السجل.')}
            />
            {list.length ? (
              desks.map((d) => (
                <div key={d.id} className="pro-desk">
                  <div className="pro-desk-head caps">
                    <Icon name="briefcase-business" size={13} />
                    <Link to={`/desk/${d.id}`}>{tx(d.name)}</Link>
                  </div>
                  {list
                    .filter((c) => c.desk.id === d.id)
                    .map((c) => (
                      <CheckRow key={c.id} c={c} cap={s.cap} onChanged={reloadAll} />
                    ))}
                </div>
              ))
            ) : (
              <Empty icon="radar" title={t('No watches in this pack', 'لا توجد مراقبات في هذه الحزمة')}>
                {t('Add a watch/<desk>.yaml file to the pack to have Sullam keep an eye on a desk.', 'أضيفوا ملف watch/<desk>.yaml إلى الحزمة ليراقب سُلّم المكتب.')}
              </Empty>
            )}
          </section>
          )}

          <GrantsCard grants={grants.data?.grants || []} onChanged={reloadAll} />
        </>
      )}
    </div>
  );
}

// What each level gives people, shown on its tile. The orb shows the state it puts Sullam in.
// solo: the points as one person reads them, where the team points speak of people and desks.
const INIT_TILE: Record<Initiative, { orb: OrbState; points: Bi2[]; solo?: Bi2[] }> = {
  off: {
    orb: 'off',
    points: [
      { en: 'Answers when asked, like a plain assistant', ar: 'يجيب عند سؤاله كمساعد عادي' },
      { en: 'No watching, no briefing, no pings', ar: 'لا مراقبة ولا موجز ولا تنبيهات' },
    ],
  },
  suggest: {
    orb: 'waiting',
    points: [
      { en: 'Watches desks; morning briefing and urgent pings', ar: 'يراقب المكاتب؛ موجز صباحي وتنبيهات عاجلة' },
      { en: 'Prepares the next step; a person says yes to each', ar: 'يجهّز الخطوة التالية؛ ويوافق شخص على كلٍّ منها' },
    ],
    solo: [
      { en: 'Watches what you ask it to; morning briefing and urgent pings', ar: 'يراقب ما تطلبه منه؛ موجز صباحي وتنبيهات عاجلة' },
      { en: 'Prepares the next step; you say yes to each', ar: 'يجهّز الخطوة التالية؛ وتوافق أنت على كلٍّ منها' },
    ],
  },
  autonomous: {
    orb: 'watching',
    points: [
      { en: 'Drafts and starts work on its own, up to each watch’s limit', ar: 'يصوغ ويبدأ العمل وحده، ضمن حد كل مراقبة' },
      { en: 'Reports what it did; sending still needs a person', ar: 'يُبلغ بما فعل؛ ويبقى الإرسال بيد شخص' },
    ],
    solo: [
      { en: 'Drafts and starts work on its own, up to each watch’s limit', ar: 'يصوغ ويبدأ العمل وحده، ضمن حد كل مراقبة' },
      { en: 'Reports what it did; sending still needs you', ar: 'يُبلغ بما فعل؛ ويبقى الإرسال بيدك' },
    ],
  },
};

function InitiativeCard({ v, onSaved }: { v: SettingsView; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const personal = usePersonal();
  const ini = v.initiative;
  const [busy, setBusy] = useState<string | null>(null);
  const rank = (m: Initiative) => INITIATIVES.indexOf(m);
  const off = new Set(ini.desksOff);

  const save = async (body: Record<string, unknown>, what: string, done: string) => {
    setBusy(what);
    try {
      await api('proactive/settings', { method: 'PATCH', body });
      toast(done, { tone: 'ok' });
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const choose = async (mode: Initiative) => {
    if (mode === ini.chosen || busy) return;
    if (mode === 'off') {
      const ok = await confirmDialog({
        title: t('Turn proactive help off?', 'إيقاف المساعدة الاستباقية؟'),
        body: personal
          ? t('Sullam stops watching and sending briefings. It still answers when asked, nothing it learned is lost, and you can turn it back on at any time.', 'يتوقف سُلّم عن المراقبة وإرسال الموجز، ويواصل الإجابة عند سؤاله، ولا يضيع شيء مما تعلّمه، ويمكنك إعادة تشغيله في أي وقت.')
          : t('Sullam stops watching desks and sending briefings for everyone in this installation. It still answers when asked, and nothing it learned is lost. You can turn it back on at any time.', 'يتوقف سُلّم عن مراقبة المكاتب وإرسال الموجز للجميع في هذا التثبيت، ويواصل الإجابة عند سؤاله، ولا يضيع شيء مما تعلّمه. ويمكن إعادة تشغيله في أي وقت.'),
        confirm: t('Turn off', 'إيقاف'),
      });
      if (!ok) return;
    }
    save({ mode }, `mode:${mode}`, personal ? t(`Initiative set to ${INITIATIVE[mode].label.en}.`, `ضُبطت المبادرة على «${INITIATIVE[mode].label.ar}».`) : t(`Initiative set to ${INITIATIVE[mode].label.en}. Recorded in the ledger.`, `ضُبطت المبادرة على «${INITIATIVE[mode].label.ar}». وسُجّل ذلك في السجل.`));
  };

  return (
    <section className="card pro-init">
      <CardHead
        icon="sparkles"
        tone="accent"
        title={t('How much initiative Sullam takes', 'مقدار مبادرة سُلّم')}
        sub={
          personal
            ? t('Choose how much Sullam does without being asked.', 'اختر مقدار ما يفعله سُلّم دون أن تطلب.')
            : t(
                `This installation allows up to ${INITIATIVE[ini.ceiling].label.en}; whoever runs the server sets that in sullam.config.yaml. Inside it, you choose.`,
                `يسمح هذا التثبيت حتى «${INITIATIVE[ini.ceiling].label.ar}»، ويضبط ذلك من يشغّل الخادم في sullam.config.yaml. وضمن ذلك، القرار لكم.`,
              )
        }
      />
      <div className="pro-init-tiles" role="radiogroup" aria-label={t('Initiative', 'المبادرة')}>
        {INITIATIVES.map((m) => {
          const locked = rank(m) > rank(ini.ceiling);
          const on = ini.chosen === m;
          const tile = INIT_TILE[m];
          return (
            <button
              key={m}
              role="radio"
              aria-checked={on}
              className={cx('pro-init-tile', m, on && 'on', locked && 'locked')}
              disabled={locked || !!busy}
              onClick={() => choose(m)}
              title={locked ? (personal ? t('Not available on this computer', 'غير متاح على هذا الحاسوب') : t('Not allowed by this installation (sullam.config.yaml)', 'غير مسموح في هذا التثبيت (sullam.config.yaml)')) : undefined}
            >
              <span className="pro-init-top">
                <Orb state={locked ? 'off' : tile.orb} size={38} />
                <span className="pro-init-name">
                  <b>{tx(INITIATIVE[m].label)}</b>
                  <span className="tiny muted">{tx(initLine(m, personal))}</span>
                </span>
                {busy === `mode:${m}` ? <Spinner /> : <span className="pro-init-radio" aria-hidden>{on && <Icon name="check" size={12} />}</span>}
              </span>
              <ul className="pro-init-points">
                {((personal && tile.solo) || tile.points).map((pt, i) => (
                  <li key={i}>
                    <Icon name={m === 'off' ? 'minus' : 'check'} size={12} />
                    {tx(pt)}
                  </li>
                ))}
              </ul>
              {locked && (
                <span className="pro-init-lock">
                  <Icon name="lock" size={12} />
                  {personal ? t('Not available on this computer', 'غير متاح على هذا الحاسوب') : t('Not allowed by this installation', 'غير مسموح في هذا التثبيت')}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="pro-init-rows">
        <div className={cx('admin-switch-row', !ini.selfImproveAllowed && 'muted-row')}>
          <Switch
            on={ini.selfImprove}
            disabled={!ini.selfImproveAllowed || !!busy}
            onChange={(on) =>
              save(
                { selfImprove: on },
                'learn',
                personal
                  ? on
                    ? t('Sullam learns again.', 'عاد سُلّم إلى التعلّم.')
                    : t('Learning paused. Lessons already in use stay.', 'أُوقف التعلّم مؤقتًا، وتبقى الدروس المستخدمة.')
                  : on
                    ? t('Sullam learns again. Recorded in the ledger.', 'عاد سُلّم إلى التعلّم. وسُجّل ذلك في السجل.')
                    : t('Learning paused. Lessons already in use stay. Recorded in the ledger.', 'أُوقف التعلّم مؤقتًا، وتبقى الدروس المعتمدة. وسُجّل ذلك في السجل.'),
              )
            }
            label={t('Self-improvement', 'التحسين الذاتي')}
          />
          <div className="grow">
            <b>{personal ? t('Learns from your edits and answers', 'يتعلّم من تعديلاتك وإجاباتك') : t('Learns from people’s edits and answers', 'يتعلّم من تعديلات الأشخاص وإجاباتهم')}</b>
            <div className="small muted">
              {personal
                ? ini.selfImproveAllowed
                  ? t('Each lesson is tested on past cases, and you say yes before Sullam uses it.', 'يُختبر كل درس على حالات سابقة، وتوافق عليه قبل أن يستخدمه سُلّم.')
                  : t('Switched off on this computer.', 'متوقف على هذا الحاسوب.')
                : ini.selfImproveAllowed
                  ? t('Each lesson is tested on past cases and a desk owner approves it before Sullam uses it. Thresholds people keep dismissing are suggested for raising.', 'يُختبر كل درس على حالات سابقة ويعتمده مالك المكتب قبل أن يستخدمه سُلّم. وتُقترح زيادة الحدود التي يتجاهلها الأشخاص مرارًا.')
                  : t('Switched off for this installation in sullam.config.yaml (proactivity.selfImprove).', 'متوقف في هذا التثبيت من sullam.config.yaml (proactivity.selfImprove).')}
            </div>
          </div>
        </div>
        {v.desks.length > 0 && (
          <div className="pro-init-desks-wrap">
            <div className="small">
              <b>{t('Desk by desk', 'مكتبًا مكتبًا')}</b>
              <span className="muted"> · {t('A desk switched off is not watched and sends nothing; people there can still ask.', 'المكتب الموقوف لا يُراقَب ولا يُرسل شيئًا، ويبقى بإمكان موظفيه السؤال.')}</span>
            </div>
            <div className={cx('pro-init-desks', ini.mode === 'off' && 'dim')}>
              {v.desks.map((d) => {
                const isOn = !off.has(d.id);
                return (
                  <label key={d.id} className={cx('pro-init-desk', isOn && ini.mode !== 'off' && 'on')}>
                    <Icon name="briefcase-business" size={14} />
                    <span className="grow ellipsis" dir="auto">
                      {tx(d.name)}
                    </span>
                    <Switch
                      on={isOn}
                      disabled={ini.mode === 'off' || !!busy}
                      onChange={(on) => save({ desks: { [d.id]: on } }, `desk:${d.id}`, on ? t(`Proactive help on for ${d.name.en}.`, `شُغّلت المساعدة الاستباقية في ${d.name.ar}.`) : t(`Proactive help off for ${d.name.en}.`, `أُوقفت المساعدة الاستباقية في ${d.name.ar}.`))}
                      label={tx(d.name)}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <div className="pro-init-foot tiny">
        <Icon name="scroll-text" size={13} />
        {personal
          ? t('Every change is kept in the activity record.', 'يُحفظ كل تغيير في سجل النشاط.')
          : t('Every change is recorded in the ledger. People choose for themselves how much reaches them, and the emergency stop overrides all of this.', 'يُسجَّل كل تغيير في السجل. ويختار كل شخص ما يصله، ويتقدّم إيقاف الطوارئ على كل ذلك.')}
      </div>
    </section>
  );
}

function SettingsCard({ s, onSaved }: { s: Settings; onSaved: () => void }) {
  const { t, tx, num, lang } = useI18n();
  const personal = usePersonal();
  const [form, setForm] = useState(s);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(s), [s]);
  const dirty = form.budget !== s.budget || form.briefing !== s.briefing;

  const save = async (patch: Partial<Settings>) => {
    setBusy(true);
    try {
      await api('proactive/settings', { method: 'PATCH', body: patch });
      toast(personal ? t('Saved.', 'حُفظ.') : t('Saved. Recorded in the ledger.', 'حُفظ وسُجّل في السجل.'), { tone: 'ok' });
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <CardHead icon="sliders-horizontal" title={t('Limits and timing', 'الحدود والتوقيت')} sub={t('These apply to every watch, whatever its own setting.', 'تنطبق على كل المراقبات، أيًّا كانت إعداداتها.')} />
      <div className="card-body pt-0">
        <div className="admin-switch-row pro-cap">
          <Tile icon="lock" tone="ink" size="sm" />
          <div className="grow">
            <b>
              {t('The most it may do on its own', 'أقصى ما ينفّذه تلقائيًا')}: {rungLabel(s.cap, lang)}
            </b>
            <div className="small muted">
              {personal ? `${tx(SOLO_CAP)}.` : <>{tx(s.capNote)}. {t('Set when Sullam was installed; it cannot be raised from this screen.', 'يُضبط عند التثبيت وفق سياسة الجهة، ولا يمكن رفعه من هذه الشاشة.')}</>}
            </div>
          </div>
        </div>
        <div className="admin-form pt-12">
          <label className="field">
            <span className="label">{personal ? t('Urgent pings per day', 'التنبيهات العاجلة يوميًا') : t('Urgent pings per person per day', 'التنبيهات العاجلة لكل شخص يوميًا')}</span>
            <input className="input" type="number" min={0} max={10} step={1} value={form.budget} onChange={(e) => setForm({ ...form, budget: Number(e.target.value) })} dir="ltr" />
            <span className="hint">{t(`Only urgent findings ping. The rest wait for the briefing. 0 means the briefing only.`, `لا يُنبَّه إلا للعاجل، وينتظر الباقي الموجز. 0 تعني الموجز فقط.`)}</span>
          </label>
          <label className="field">
            <span className="label">{t('Morning briefing (weekdays)', 'موجز الصباح (أيام العمل)')}</span>
            <input className="input" type="time" value={form.briefing} onChange={(e) => setForm({ ...form, briefing: e.target.value })} dir="ltr" />
            <span className="hint">{t('Gulf Standard Time. Everything quiet overnight arrives here.', 'بتوقيت الخليج. يصل هنا كل ما بقي هادئًا خلال الليل.')}</span>
          </label>
          <div className="field span2">
            <span className="label">{t('Quiet hours', 'ساعات الهدوء')}</span>
            <span className="hint">
              {t('Each person sets their own, in Settings → Reaching you. Pings wait until they end.', 'يحدد كل شخص ساعاته بنفسه من الإعدادات ← طرق الوصول إليك. وتنتظر التنبيهات حتى تنتهي.')}{' '}
              <Link to="/settings/reach">{t('Open', 'فتح')}</Link>
            </span>
          </div>
        </div>
      </div>
      {dirty && (
        <div className="card-foot">
          <button className="btn primary" disabled={busy} onClick={() => save({ budget: form.budget, briefing: form.briefing })}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {t('Save', 'حفظ')}
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => setForm(s)}>
            {t('Undo', 'تراجع')}
          </button>
          <span className="small muted">{t(`Budget ${num(form.budget)} a day`, `${num(form.budget)} تنبيهات يوميًا`)}</span>
        </div>
      )}
    </section>
  );
}

function CheckRow({ c, cap, onChanged }: { c: CheckView; cap: Settings['cap']; onChanged: () => void }) {
  const { t, tx, num, lang } = useI18n();
  const params = numericParams(c.def.params);
  const [p, setP] = useState<Record<string, number>>(Object.fromEntries(params));
  const [busy, setBusy] = useState<string | null>(null);
  const [dry, setDry] = useState<DryRun | null>(null);
  useEffect(() => setP(Object.fromEntries(numericParams(c.def.params))), [c.def.params]);
  const k = KIND[c.def.kind] || { icon: 'circle-dot', label: { en: c.def.kind, ar: c.def.kind } };
  const dirty = params.some(([key, v]) => p[key] !== v);
  const capped = c.def.mode === 'do' && RUNGS.indexOf(c.def.autonomy) > RUNGS.indexOf(cap);

  const patch = async (body: any, what: string) => {
    setBusy(what);
    try {
      await api(`proactive/checks/${c.id}`, { method: 'PATCH', body });
      toast(t('Saved. Takes effect on the next round.', 'حُفظ. يسري في الجولة التالية.'), { tone: 'ok' });
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const run = async (isDry: boolean) => {
    setBusy(isDry ? 'dry' : 'run');
    try {
      const r = await api<DryRun>(`proactive/checks/${c.id}/run${isDry ? '?dry=1' : ''}`, { body: {} });
      if (r.error) toast(r.error, { tone: 'danger' });
      else if (isDry) setDry(r);
      else {
        setDry(null);
        toast(r.created ? t(`${r.created} new ${r.created === 1 ? 'finding' : 'findings'} raised.`, `أُثيرت ${num(r.created)} ملاحظات جديدة.`) : t('Ran. Nothing new to raise.', 'شُغّلت. لا جديد.'), { tone: 'ok' });
        onChanged();
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={cx('pro-check', !c.enabled && 'off')}>
      <div className="pro-check-top">
        <span className={cx('pro-kind', c.def.kind)}>
          <Icon name={k.icon} size={16} />
        </span>
        <div className="grow">
          <b className="pro-check-name" dir="auto">
            {tx(c.def.name)}
          </b>
          <div className="tiny muted pro-check-meta">
            <span>{tx(k.label)}</span>
            <span>·</span>
            <span>{EVERY(c.def.every, t)}</span>
            {c.def.action && (
              <>
                <span>·</span>
                <span dir="auto">{t('Next step', 'الخطوة التالية')}: {tx(c.def.action.label)}</span>
              </>
            )}
          </div>
          <div className="tiny pro-check-last">
            {c.last ? (
              c.last.error ? (
                <span className="danger-text">
                  <Icon name="triangle-alert" size={12} /> {errorText(c.last.error)}
                </span>
              ) : (
                <>
                  <span>
                    {t('Last round', 'آخر جولة')} <RelTime at={c.last.at} />
                  </span>
                  <span>{t(`looked at ${num(c.last.looked)}`, `اطّلع على ${num(c.last.looked)}`)}</span>
                  {c.last.cut && <CutPill cut={c.last.cut} />}
                  <span>{t(`raised ${num(c.last.found)}`, `أثار ${num(c.last.found)}`)}</span>
                  <span>{t(`kept ${num(c.last.quiet.length)} quiet`, `أبقى ${num(c.last.quiet.length)} دون تنبيه`)}</span>
                  {c.open > 0 && <span className="pro-pill">{t(`${num(c.open)} open`, `${num(c.open)} مفتوحة`)}</span>}
                  {c.waiting > 0 && <span className="pro-pill attention">{t(`${num(c.waiting)} waiting`, `${num(c.waiting)} بالانتظار`)}</span>}
                </>
              )
            ) : (
              <span className="muted">{t('Has not run yet', 'لم تُشغَّل بعد')}</span>
            )}
          </div>
        </div>
        <Switch on={c.enabled} onChange={(on) => patch({ enabled: on }, 'enabled')} disabled={!!busy} label={t('On', 'مفعّل')} />
      </div>

      <div className="pro-controls">
        <div className="pro-control">
          <span className="label tiny">{t('Mode', 'الوضع')}</span>
          <Seg<Mode>
            className="sm"
            value={c.def.mode}
            onChange={(m) => m !== c.def.mode && patch({ mode: m }, 'mode')}
            options={[
              { id: 'notify', label: t('Tell', 'إبلاغ'), icon: 'bell' },
              { id: 'ask', label: t('Ask first', 'استئذان'), icon: 'hand' },
              { id: 'do', label: t('Do, then report', 'تنفيذ ثم إبلاغ'), icon: 'wand-sparkles' },
            ]}
          />
          <span className="tiny muted">{tx(MODE_TEXT[c.def.mode])}</span>
        </div>
        <label className="pro-control">
          <span className="label tiny">{t('Autonomy', 'الصلاحية')}</span>
          <select className="select pro-select" value={c.def.autonomy} onChange={(e) => patch({ autonomy: e.target.value }, 'autonomy')} disabled={!!busy}>
            {RUNGS.map((r) => (
              <option key={r} value={r}>
                {rungLabel(r, lang)}
                {RUNGS.indexOf(r) > RUNGS.indexOf(cap) ? ` (${t('capped', 'محدود')})` : ''}
              </option>
            ))}
          </select>
          {capped ? (
            <span className="tiny pro-capped">
              <Icon name="lock" size={11} /> {t(`Held at ${rungLabel(cap, 'en')} by the client’s cap`, `محدود عند ${rungLabel(cap, 'ar')} بسقف الجهة`)}
            </span>
          ) : (
            <span className="tiny muted">{t('The highest Trust Ladder rung it may use alone.', 'أعلى درجة في سلّم الثقة يستخدمها منفردًا.')}</span>
          )}
        </label>
        {params.map(([key]) => {
          const info = PARAM[key] || { label: { en: key, ar: key } };
          const tuned = c.def.tune?.param === key;
          return (
            <label key={key} className="pro-control pro-param">
              <span className="label tiny">
                {tx(info.label)}
                {tuned && <Icon name="sparkles" size={11} className="pro-tuned" aria-label={t('Sullam can suggest this', 'يستطيع سُلّم اقتراح هذا')} />}
              </span>
              <span className="row gap-4">
                <input className="input pro-num" type="number" min={0} step={info.step || (tuned ? c.def.tune!.step : 1)} value={p[key] ?? ''} onChange={(e) => setP({ ...p, [key]: Number(e.target.value) })} dir="ltr" />
                {info.unit && <span className="tiny muted">{tx(info.unit)}</span>}
              </span>
            </label>
          );
        })}
      </div>

      <div className="pro-actions">
        {dirty && (
          <>
            <button className="btn sm primary" disabled={!!busy} onClick={() => patch({ params: p }, 'params')}>
              {busy === 'params' ? <Spinner /> : <Icon name="check" />}
              {t('Save thresholds', 'حفظ الحدود')}
            </button>
            <button className="btn sm ghost" onClick={() => setP(Object.fromEntries(params))}>
              {t('Undo', 'تراجع')}
            </button>
          </>
        )}
        <button className="btn sm" disabled={!!busy} onClick={() => run(true)}>
          {busy === 'dry' ? <Spinner /> : <Icon name="flask-conical" />}
          {t('Dry run', 'تجربة دون أثر')}
        </button>
        <button className="btn sm ghost" disabled={!!busy || !c.enabled} onClick={() => run(false)}>
          {busy === 'run' ? <Spinner /> : <Icon name="play" />}
          {t('Run now', 'تشغيل الآن')}
        </button>
        {c.updatedByName && (
          <span className="tiny muted grow pro-changed">
            {t('Changed by', 'غيّره')} {tx(c.updatedByName)} · <RelTime at={c.updated_at} />
          </span>
        )}
      </div>

      {dry && (
        <div className="pro-dry">
          <div className="pro-dry-head">
            <Icon name="flask-conical" size={14} />
            <b className="grow">
              {t(`Dry run: looked at ${num(dry.looked)}, would raise ${num(dry.found.length)}, would keep ${num(dry.quiet.length)} quiet`, `تجربة: اطّلع على ${num(dry.looked)}، وسيثير ${num(dry.found.length)}، وسيُبقي ${num(dry.quiet.length)} دون تنبيه`)}
            </b>
            {dry.cut && <CutPill cut={dry.cut} />}
            <span className="tiny muted">{t('Nothing was saved or sent.', 'لم يُحفظ أو يُرسل شيء.')}</span>
            <button className="btn icon sm ghost" onClick={() => setDry(null)} aria-label={t('Close', 'إغلاق')}>
              <Icon name="x" />
            </button>
          </div>
          <div className="pro-dry-cols">
            <div>
              <div className="caps">{t('Would raise', 'سيثير')}</div>
              {dry.found.length ? (
                <ul>
                  {dry.found.map((f, i) => (
                    <li key={i} className={cx('sev', f.severity)}>
                      <Icon name="radar" size={12} />
                      <span dir="auto">
                        {f.recordId ? <Link to={`/record/${f.recordId}`}>{tx(f.title)}</Link> : tx(f.title)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="tiny muted">{t('Nothing.', 'لا شيء.')}</p>
              )}
            </div>
            <div>
              <div className="caps">{t('Would keep quiet, and why', 'سيُبقيه دون تنبيه، ولماذا')}</div>
              {dry.quiet.length ? (
                <ul>
                  {dry.quiet.slice(0, 12).map((q, i) => (
                    <li key={i}>
                      <Icon name="bell-off" size={12} />
                      <span dir="auto">
                        {q.recordId ? <Link to={`/record/${q.recordId}`}>{q.subject}</Link> : <b>{q.subject}</b>}: {tx(q.reason)}
                      </span>
                    </li>
                  ))}
                  {dry.quiet.length > 12 && <li className="muted">{t(`and ${num(dry.quiet.length - 12)} more`, `و${num(dry.quiet.length - 12)} غيرها`)}</li>}
                </ul>
              ) : (
                <p className="tiny muted">{t('Nothing.', 'لا شيء.')}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TuningCard({ sg, onDone }: { sg: Suggestion; onDone: () => void }) {
  const { t, tx } = useI18n();
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    try {
      await api(`proactive/tuning/${sg.checkId}/apply`, { body: {} });
      toast(t(`Raised to ${sg.to}×. Recorded in the ledger.`, `رُفع إلى ${sg.to}×. وسُجّل في السجل.`), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const label = PARAM[sg.param]?.label;
  return (
    <section className="card pro-tune">
      <div className="pro-tune-body">
        <Tile icon="sparkles" tone="accent" />
        <div className="grow">
          <div className="caps pro-tune-kicker">{t('Sullam suggests', 'يقترح سُلّم')}</div>
          <h3 dir="auto">
            {t(`Speak up less often on “${tx(sg.name)}”`, `تقليل التنبيه في «${tx(sg.name)}»`)}
          </h3>
          <p className="small" dir="auto">
            {tx(sg.because)}. {tx(sg.note)}
          </p>
          <div className="pro-tune-change">
            <span className="tiny muted">{label ? tx(label) : sg.param}</span>
            <span className="pro-tune-from">{sg.from}×</span>
            <Icon name="arrow-right" size={14} />
            <span className="pro-tune-to">{sg.to}×</span>
          </div>
        </div>
        <div className="pro-tune-btns">
          <button className="btn primary" onClick={apply} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {t(`Raise to ${sg.to}×`, `رفع إلى ${sg.to}×`)}
          </button>
          <span className="tiny muted">{t('You can change it back below.', 'يمكنكم إعادته أدناه.')}</span>
        </div>
      </div>
    </section>
  );
}

function GrantsCard({ grants, onChanged }: { grants: Grant[]; onChanged: () => void }) {
  const { t, tx } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const revoke = async (g: Grant) => {
    const ok = await confirmDialog({
      title: t('Take back “Always do this”?', 'سحب «افعل ذلك دائمًا»؟'),
      body: t(`Sullam will ask ${tx(g.userName)} again before it acts on “${tx(g.checkName)}”.`, `سيستأذن سُلّم ${tx(g.userName)} مجددًا قبل التنفيذ في «${tx(g.checkName)}».`),
      confirm: t('Take back', 'سحب'),
      danger: true,
    });
    if (!ok) return;
    setBusy(g.id);
    try {
      await api(`proactive/grants/${g.id}`, { method: 'DELETE' });
      toast(t('Taken back. Sullam asks again from now on.', 'سُحبت. سيستأذن سُلّم من الآن.'), { tone: 'ok' });
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card">
      <CardHead icon="repeat" title={t('“Always do this”', '«افعل ذلك دائمًا»')} sub={t('When someone approves a suggestion with “Always do this”, Sullam may do that step on its own next time, never past the client’s cap.', 'عندما يوافق شخص على اقتراح بـ«افعل ذلك دائمًا»، يجوز لسُلّم تنفيذ تلك الخطوة بنفسه لاحقًا، دون تجاوز سقف الجهة.')} />
      {grants.length ? (
        <div className="admin-feed">
          {grants.map((g) => (
            <div key={g.id} className="admin-feed-item">
              <Tile icon="repeat" tone="accent" size="sm" />
              <div className="grow">
                <div className="small" dir="auto">
                  <b>{tx(g.userName)}</b> · {tx(g.checkName)}
                </div>
                <div className="tiny muted">
                  {t('Up to', 'حتى')} {RISK_TEXT[g.risk] ? tx(RISK_TEXT[g.risk].label) : g.risk} · <RelTime at={g.created_at} />
                </div>
              </div>
              <button className="btn sm danger" disabled={busy === g.id} onClick={() => revoke(g)}>
                {busy === g.id ? <Spinner /> : <Icon name="undo-2" />}
                {t('Take back', 'سحب')}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <Callout tone="info" icon="hand">
          {t('No one has chosen “Always do this” yet, so every proposal waits for a yes.', 'لم يختر أحد «افعل ذلك دائمًا» بعد، لذا ينتظر كل اقتراح موافقة.')}
        </Callout>
      )}
    </section>
  );
}
