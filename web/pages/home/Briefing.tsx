// Sullam's briefing, at the top of the Activity page. Shaped like the approval cards and goal lists of personal agents:
// what needs a yes comes first, as cards with the evidence and the exact next step; what Sullam is
// tracking follows as quiet rows; what it already did today closes the list. The heartbeat line says
// what it looked at and what it kept quiet, and every answer (approve, always, not now, never) teaches it.
import './briefing.css';
import { useEffect, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate } from '../../lib/router.tsx';
import { refreshSummary } from '../../lib/summary.ts';
import { useSession } from '../../lib/session.tsx';
import { scrollBehavior } from '../../lib/viewport.ts';
import { openJob, setPresence } from '../../shell/panel.ts';
import { INITIATIVE, LEVELS, Orb, type Initiative, type Level, type OrbState } from '../../shell/Presence.tsx';
import { cx, Icon, Badge, Dropdown, Kbd, RelTime, LoadError, Spinner, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { DraftLetter, useDraftEdit, type DraftField } from '../../agent/DraftLetter.tsx';
import { openSourceHref } from '../../agent/SourceReader.tsx';
import { APPROVAL_ATTR, isApproveChord, shortcutCard } from './approve-shortcut.ts';

type Bi = { en: string; ar: string };
interface Guard {
  decision: 'allow' | 'approve' | 'deny';
  reason: Bi;
  step: 'act' | 'send';
  risk: string;
  by?: string;
  next?: Guard;
}
export interface FindingCard {
  id: string;
  checkId: string;
  checkName: Bi;
  kind: string;
  desk: { id: string; name: Bi };
  severity: 'low' | 'normal' | 'high';
  stage: string;
  status: string;
  title: Bi;
  why: Bi;
  evidence: { label: Bi; href?: string; recordId?: string; highlight?: boolean }[];
  cite: (Bi & { href: string | null }) | null;
  basis: 'rule' | 'pattern';
  action: { type: string; label: Bi; href: string | null } | null;
  guard: Guard | null;
  actions: { at: string; by: string; what: Bi; outboxId?: string; jobId?: string; byName: Bi }[];
  draft: {
    id: string;
    to: string;
    subject: string;
    subject_ar: string | null;
    body: string;
    body_ar: string | null;
    status: string;
    canEdit?: boolean;
    editable?: DraftField[];
    edited?: { by: string; byName: Bi; at: string; fields: string[] } | null;
  } | null;
  href: string | null;
  canApprove: boolean;
  canAlways: boolean;
  canAnswer: boolean;
  seen: boolean;
  created_at: string;
  resolved_at: string | null;
}
interface Briefing {
  ask: FindingCard[];
  done: FindingCard[];
  notify: FindingCard[];
  heartbeat: { checks: number; looked: number; lastRun: string | null; worth: number; quiet: number; quietReasons: { check: Bi; kind: string; subject: string; recordId?: string; reason: Bi }[] };
  settings: {
    mode: Initiative;
    chosen: Initiative;
    ceiling: Initiative;
    selfImprove: boolean;
    level: Level;
    canChange: boolean;
    cap: string;
    capNote: Bi;
    budget: number;
    quiet: { from: string; to: string };
    briefing: string;
    pushesToday: number;
    stop: boolean;
  };
}
type Answer = 'approve' | 'always' | 'not_now' | 'never' | 'save' | 'discard';
type Edits = Partial<Record<DraftField, string>>;

export const KIND_ICON: Record<string, string> = {
  deadline: 'hourglass',
  sla: 'timer',
  missing_field: 'file-question',
  stale_review: 'stamp',
  expiring: 'calendar-clock',
  volume: 'trending-up',
  new_items: 'inbox',
};
const VERB: Record<string, Bi> = {
  draft_message: { en: 'Draft', ar: 'مسودة' },
  run_task: { en: 'Start work', ar: 'بدء عمل' },
  close_record: { en: 'Close', ar: 'إغلاق' },
  open_review: { en: 'Review', ar: 'مراجعة' },
};
const strip = (h: string) => h.replace(/^#/, '');
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const needsOk = (f: FindingCard) => f.status === 'open' && (f.stage === 'proposed' || f.stage === 'drafted');

export function Briefing({ compact }: { compact?: boolean } = {}) {
  const { t, tx, num, lang } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const b = useApi<Briefing>('proactive/briefing');
  const [busy, setBusy] = useState<string | null>(null);
  const [showQuiet, setShowQuiet] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [editOn, setEditOn] = useState<string | null>(null);
  useEvents(['global'], (ev) => {
    if (ev.type === 'proactive.changed' || ev.type === 'emergency.changed') b.reload(true);
  });

  // ⌘↵ / Ctrl+↵ approves the approval card that holds the keyboard focus, and only that card: never the one
  // under the pointer, never the first one by default, never while typing. With focus anywhere else on the page
  // (and in the short view, which shows no full cards) it does nothing.
  const keys = useRef<{ list: FindingCard[]; act: (f: FindingCard, w: Answer) => void } | null>(null);
  // Cards whose letter is open for editing: the shortcut never approves them, so edits can't be skipped by accident.
  const editingIds = useRef(new Set<string>());
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!isApproveChord(e) || !keys.current) return;
      const el = e.target as HTMLElement | null;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '') || el?.isContentEditable) return;
      const focusedId = el?.closest?.(`[${APPROVAL_ATTR}]`)?.getAttribute(APPROVAL_ATTR);
      const f = shortcutCard(keys.current.list, focusedId, editingIds.current);
      if (!f) return;
      e.preventDefault();
      keys.current.act(f, 'approve');
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const d = b.data;
  if (!d) return b.error ? <section className="brief brief-loading"><LoadError compact error={b.error} onRetry={b.reload} /></section> : b.loading ? <section className="brief brief-loading"><Spinner /></section> : null;
  const s = d.settings;
  const hb = d.heartbeat;

  const setLevel = async (level: Level) => {
    try {
      await api('proactive/me', { method: 'PATCH', body: { level } });
      b.reload(true);
    } catch (e) {
      toastError(e);
    }
  };

  // Proactive help switched off: admins get a way back; everyone else just sees Home as before.
  if (s.mode === 'off' && !s.stop)
    return s.canChange ? (
      <section className="brief-off rise">
        <Orb state="off" size={34} />
        <span className="grow" dir="auto">
          {personal ? (
            <>
              <b>{t('Proactive help is off.', 'المساعدة الاستباقية متوقفة.')}</b> {t('Sullam answers when asked but does not watch or send briefings.', 'يجيب سُلّم عند سؤاله، لكنه لا يراقب ولا يرسل الموجز.')}
            </>
          ) : (
            <>
              <b>{t('Proactive help is off for this installation.', 'المساعدة الاستباقية متوقفة في هذا التثبيت.')}</b> {t('Sullam answers when asked but does not watch desks or send briefings.', 'يجيب سُلّم عند سؤاله، لكنه لا يراقب المكاتب ولا يرسل الموجز.')}
            </>
          )}
        </span>
        <Link to="/settings/proactive" className="btn sm">
          <Icon name="power" />
          {t('Turn on', 'تشغيل')}
        </Link>
      </section>
    ) : null;
  if (s.level === 'off')
    return (
      <section className="brief-off rise">
        <Orb state="off" size={34} />
        <span className="grow" dir="auto">
          <b>{t('You turned the briefing off.', 'أوقفتَ الموجز.')}</b> {t('Sullam still watches your desks; nothing reaches you until you turn it back on.', 'يواصل سُلّم مراقبة مكاتبك، ولن يصلك شيء حتى تعيد تشغيله.')}
        </span>
        <button className="btn sm" onClick={() => setLevel('all')}>
          <Icon name="bell-ring" />
          {t('Turn back on', 'إعادة التشغيل')}
        </button>
      </section>
    );

  const approvals = [...d.ask, ...d.done.filter((f) => needsOk(f) && f.stage === 'drafted')];
  const total = d.ask.length + d.done.length + d.notify.length;
  if (!hb.checks && !total) return null;

  const act = async (f: FindingCard, what: Answer, edits?: Edits) => {
    if (busy) return;
    const hasEdits = !!edits && Object.keys(edits).length > 0;
    if (what === 'discard') {
      const ok = await confirmDialog({
        title: t('Discard this letter?', 'تجاهل هذه الرسالة؟'),
        body: <p className="subtle">{t('Nothing has been sent. The draft is cancelled and noted on the record; Sullam won’t raise it again today.', 'لم يُرسل شيء. تُلغى المسودة وتُسجَّل في السجل، ولن يثيرها سُلّم مجددًا اليوم.')}</p>,
        confirm: t('Discard', 'تجاهل'),
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(`${f.id}:${what}`);
    try {
      if (what === 'save') {
        await api(`proactive/findings/${f.id}/draft`, { method: 'PATCH', body: { edits: edits || {} } });
        toast(t('Saved. The letter is still waiting for approval; nothing was sent.', 'حُفظت. ما زالت الرسالة بانتظار الاعتماد؛ لم يُرسل شيء.'), { tone: 'ok' });
      } else if (what === 'discard') {
        await api(`proactive/findings/${f.id}/discard`, { body: {} });
        toast(t('Discarded. Nothing was sent.', 'تم التجاهل. لم يُرسل شيء.'));
      } else if (what === 'approve' || what === 'always') {
        const r = await api<{ finding: FindingCard | null; granted: boolean }>(`proactive/findings/${f.id}/approve`, { body: { always: what === 'always', ...(hasEdits ? { edits } : {}) } });
        const last = r.finding?.actions[r.finding.actions.length - 1];
        if (last?.jobId) openJob(last.jobId);
        toast(
          r.granted
            ? t('Done. Sullam will do this on its own from now on, inside the client’s limits. Admins can take it back.', 'تم. سيقوم سُلّم بهذا تلقائيًا من الآن، ضمن حدود الجهة. ويمكن للمشرف التراجع عنه.')
            : last
              ? tx(last.what)
              : t('Approved.', 'تمت الموافقة.'),
          { tone: 'ok' },
        );
      } else {
        await api(`proactive/findings/${f.id}/feedback`, { body: { kind: what } });
        toast(
          what === 'not_now'
            ? t('Hidden until tomorrow’s briefing. Sullam notes how often this happens.', 'أُخفي حتى موجز الغد. ويلاحظ سُلّم تكرار ذلك.')
            : t('Sullam won’t raise this again for you.', 'لن يعيد سُلّم إثارة هذا معك.'),
        );
      }
      refreshSummary();
      b.reload(true);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(null);
    }
  };
  keys.current = { list: approvals, act };
  const onEditing = (id: string, on: boolean) => (on ? editingIds.current.add(id) : editingIds.current.delete(id));

  const discuss = (f: FindingCard) => {
    const ev = f.evidence.map((e) => tx(e.label)).join(', ');
    const text = lang === 'ar' ? `لاحظ سُلّم: ${tx(f.title)}. ${tx(f.why)}${ev ? ` (${ev})` : ''}. ما الذي تقترحه؟` : `Sullam noticed: ${tx(f.title)}. ${tx(f.why)}${ev ? ` (${ev})` : ''}. What do you suggest?`;
    navigate(`/?prompt=${encodeURIComponent(text)}&send=1`);
  };
  // Takes the person to a card and moves the focus into it (to its Approve button, when that can be pressed),
  // so the card that looks selected is the one ⌘↵ acts on. Focus already inside the card (a letter being
  // edited) stays where it is.
  const jump = (id: string) => {
    const card = document.getElementById(`ap-${id}`);
    if (!card) return;
    card.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
    if (!card.contains(document.activeElement)) card.querySelector<HTMLButtonElement>('.ap-btns .btn.primary:not(:disabled)')?.focus({ preventScroll: true });
  };

  const orb: OrbState = s.stop ? 'stopped' : approvals.length ? 'waiting' : 'watching';
  const things = lang === 'ar' ? (total === 1 ? 'أمرًا واحدًا' : total === 2 ? 'أمرين' : total <= 10 ? `${num(total)} أمور` : `${num(total)} أمرًا`) : total === 1 ? 'one thing' : `${num(total)} things`;
  const level = LEVELS.find((l) => l.id === s.level) || LEVELS[0];

  // Home shows a short version: the two most important approvals and a count of the rest.
  if (compact && !expanded) {
    const top = approvals.slice(0, 2);
    const more = [
      approvals.length > top.length && t(`${num(approvals.length - top.length)} more to approve`, `${num(approvals.length - top.length)} أخرى للموافقة`),
      d.notify.length > 0 && t(`${num(d.notify.length)} tracking`, `${num(d.notify.length)} قيد المتابعة`),
      d.done.filter((f) => !approvals.includes(f)).length > 0 && t(`${num(d.done.filter((f) => !approvals.includes(f)).length)} done for you`, `${num(d.done.filter((f) => !approvals.includes(f)).length)} أُنجز عنك`),
    ].filter(Boolean);
    return (
      <section className="brief mini" aria-label={t('Sullam noticed', 'لاحظ سُلّم')}>
        <header className="bm-head">
          <button className="brief-orb" onClick={() => setPresence(true)} title={t('Open Sullam', 'فتح سُلّم')} aria-label={t('Open Sullam', 'فتح سُلّم')}>
            <Orb state={orb} size={38} />
          </button>
          <div className="brief-title-col">
            <h2 className="bm-h">
              {total ? (
                <>
                  {t('Sullam noticed ', 'لاحظ سُلّم ')}
                  <em>{things}</em>
                </>
              ) : (
                t('All quiet on your desks', 'لا جديد في مكاتبك')
              )}
            </h2>
            <p className="brief-beat">
              <span>
                <Icon name="radar" size={13} />
                {t(`Watching ${num(hb.checks)}`, `يراقب ${num(hb.checks)}`)}
              </span>
              {hb.lastRun && (
                <span>
                  <RelTime at={hb.lastRun} />
                </span>
              )}
              {hb.quiet > 0 && <span>{t(`kept ${num(hb.quiet)} quiet`, `أبقى ${num(hb.quiet)} دون تنبيه`)}</span>}
            </p>
          </div>
          {s.stop ? (
            <Badge tone="danger" icon="octagon-x">{t('Stopped', 'متوقف')}</Badge>
          ) : (
            <button className={cx('brief-ini', s.mode)} onClick={() => setPresence(true)} title={tx(INITIATIVE[s.mode].line)}>
              <Icon name={INITIATIVE[s.mode].icon} size={13} />
              {tx(INITIATIVE[s.mode].label)}
            </button>
          )}
        </header>
        {top.length > 0 && (
          <div className="bm-list stagger">
            {top.map((f) => (
              <MiniApproval
                key={f.id}
                f={f}
                busy={busy}
                onAct={act}
                onEdit={() => {
                  setEditOn(f.id);
                  setExpanded(true);
                  setTimeout(() => jump(f.id), 80);
                }}
              />
            ))}
          </div>
        )}
        {total === 0 && (
          <div className="brief-empty">
            <Icon name="circle-check-big" size={18} />
            <span>{t('Nothing worth your time right now. Sullam keeps watching.', 'لا شيء يستحق وقتك الآن. يواصل سُلّم المراقبة.')}</span>
          </div>
        )}
        {total > 0 && (
          <footer className="bm-foot">
            <span className="grow small muted">{more.length ? more.join(' · ') : t('Nothing else waiting.', 'لا شيء آخر بالانتظار.')}</span>
            <button className="btn sm ghost" onClick={() => setExpanded(true)}>
              {t('See all', 'عرض الكل')}
              <Icon name="chevron-down" />
            </button>
          </footer>
        )}
      </section>
    );
  }

  return (
    <section className={cx('brief', compact && 'open')} aria-label={t('Sullam noticed', 'لاحظ سُلّم')}>
      <header className="brief-head">
        <button className="brief-orb" onClick={() => setPresence(true)} title={t('Open Sullam', 'فتح سُلّم')} aria-label={t('Open Sullam', 'فتح سُلّم')}>
          <Orb state={orb} size={52} />
        </button>
        <div className="brief-title-col">
          <div className="brief-kicker caps">{t('Morning briefing', 'موجز الصباح')}</div>
          <h2 className="brief-h">
            {total ? (
              <>
                {t('Sullam noticed ', 'لاحظ سُلّم ')}
                <em>{things}</em>
              </>
            ) : (
              t('All quiet on your desks', 'لا جديد في مكاتبك')
            )}
          </h2>
          <p className="brief-beat">
            <span>
              <Icon name="radar" size={13} />
              {t(`Watching ${num(hb.checks)}`, `يراقب ${num(hb.checks)}`)}
            </span>
            {hb.lastRun && (
              <span>
                {t('last round ', 'آخر جولة ')}
                <RelTime at={hb.lastRun} />
              </span>
            )}
            <span>{t(`looked at ${num(hb.looked)} items`, `اطّلع على ${num(hb.looked)} عنصرًا`)}</span>
            {hb.quiet > 0 && (
              <button className="brief-quiet-toggle" onClick={() => setShowQuiet((v) => !v)} aria-expanded={showQuiet}>
                {t(`kept ${num(hb.quiet)} quiet`, `أبقى ${num(hb.quiet)} دون تنبيه`)}
                <Icon name={showQuiet ? 'chevron-up' : 'chevron-down'} size={12} />
              </button>
            )}
          </p>
        </div>
        <div className="brief-tools">
          {s.stop ? (
            <Badge tone="danger" icon="octagon-x">{t('Emergency stop: reading only', 'إيقاف الطوارئ: قراءة فقط')}</Badge>
          ) : (
            <button className={cx('brief-ini', s.mode)} onClick={() => setPresence(true)} title={tx(INITIATIVE[s.mode].line)}>
              <Icon name={INITIATIVE[s.mode].icon} size={13} />
              {tx(INITIATIVE[s.mode].label)}
            </button>
          )}
          {compact ? (
            <button className="btn sm" onClick={() => setExpanded(false)}>
              <Icon name="chevron-up" />
              {t('Show less', 'عرض أقل')}
            </button>
          ) : (
            <button className="btn sm" onClick={() => setPresence(true)}>
              <Icon name="activity" />
              {t('Activity', 'النشاط')}
            </button>
          )}
        </div>
      </header>

      {showQuiet && hb.quietReasons.length > 0 && (
        <ul className="brief-quiet stagger">
          {hb.quietReasons.map((q, i) => (
            <li key={i}>
              <Icon name="bell-off" size={13} />
              <span className="grow" dir="auto">
                <b>{tx(q.check)}</b>
                {q.recordId ? (
                  <>
                    {' · '}
                    <Link to={`/record/${q.recordId}`}>{q.subject}</Link>
                  </>
                ) : null}
                {': '}
                {tx(q.reason)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {total === 0 && (
        <div className="brief-empty">
          <Icon name="circle-check-big" size={18} />
          <span>{t('Nothing worth your time right now. Sullam keeps watching and will speak up when something changes.', 'لا شيء يستحق وقتك الآن. يواصل سُلّم المراقبة وسينبّهك عند أي تغيير.')}</span>
        </div>
      )}

      {approvals.length > 0 && (
        <>
          <div className="brief-sec">
            <Icon name="hand" size={15} />
            <b>{t('Needs your OK', 'يحتاج موافقتك')}</b>
            <span className="brief-n attn">{num(approvals.length)}</span>
            <span className="brief-sec-sub">{t('The next step is ready. Nothing leaves the building without a yes.', 'الخطوة التالية جاهزة، ولا يخرج شيء دون موافقة.')}</span>
          </div>
          <div className="ap-grid stagger">
            {approvals.map((f) => (
              <ApprovalCard key={f.id} f={f} busy={busy} armed={armed === f.id} onArm={() => setArmed(f.id)} onDisarm={() => setArmed((a) => (a === f.id ? null : a))} onAct={act} onDiscuss={discuss} onEditing={onEditing} editNow={editOn === f.id} />
            ))}
          </div>
        </>
      )}

      {(d.notify.length > 0 || d.done.length > 0) && (
        <div className={cx('brief-lists', (!d.notify.length || !d.done.length) && 'one')}>
          {d.notify.length > 0 && (
            <section className="brief-list">
              <div className="brief-list-h">
                <span className="trk-led" />
                <b>{t('Tracking', 'قيد المتابعة')}</b>
                <span className="brief-n">{num(d.notify.length)}</span>
                <span className="grow" />
                <span className="tiny muted">{t('Worth knowing; nothing to approve', 'للعلم؛ لا شيء للموافقة')}</span>
              </div>
              <ul className="trk-list stagger">
                {d.notify.map((f) => (
                  <TrackRow key={f.id} f={f} busy={busy} onAct={act} onDiscuss={discuss} />
                ))}
              </ul>
            </section>
          )}
          {d.done.length > 0 && (
            <section className="brief-list">
              <div className="brief-list-h">
                <Icon name="sparkles" size={14} className="done-ico" />
                <b>{t('Done for you today', 'أُنجز عنك اليوم')}</b>
                <span className="brief-n">{num(d.done.length)}</span>
                <span className="grow" />
                <span className="tiny muted">{t('Within its limits', 'ضمن حدوده')}</span>
              </div>
              <ul className="done-list stagger">
                {d.done.map((f) => (
                  <DoneRow key={f.id} f={f} onJump={jump} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      <footer className="brief-foot">
        <span className="brief-chip-f" title={t('Urgent pings between briefings, per person per day', 'التنبيهات العاجلة بين الموجزين، لكل شخص يوميًا')}>
          <Icon name="bell" size={12} />
          {t(`${num(s.pushesToday)} of ${num(s.budget)} urgent pings today`, `${num(s.pushesToday)} من ${num(s.budget)} تنبيهات عاجلة اليوم`)}
        </span>
        <span className="brief-chip-f">
          <Icon name="moon" size={12} />
          {t(`Quiet ${s.quiet.from}–${s.quiet.to} · briefing ${s.briefing}`, `هدوء ${s.quiet.from}–${s.quiet.to} · الموجز ${s.briefing}`)}
        </span>
        <span className="brief-chip-f cap" title={tx(s.capNote)}>
          <Icon name="shield-check" size={12} />
          <span className="ellipsis">{tx(s.capNote)}</span>
        </span>
        <span className="grow" />
        <Dropdown
          up
          items={[
            { heading: t('What reaches me', 'ما يصلني') },
            ...LEVELS.map((l) => ({ label: tx(l.label), icon: <Icon name={l.id === s.level ? 'check' : 'dot'} />, onClick: () => setLevel(l.id) })),
          ]}
          trigger={(_, toggle) => (
            <button className="brief-chip-f btn-like" onClick={toggle}>
              <Icon name="user-round" size={12} />
              {t('For me', 'لي')}: <b>{tx(level.label)}</b>
              <Icon name="chevron-down" size={12} />
            </button>
          )}
        />
      </footer>
    </section>
  );
}

/** One approval as a row with its two answers, for the short briefing on Home. */
function MiniApproval({ f, busy, onAct, onEdit }: { f: FindingCard; busy: string | null; onAct: Act; onEdit?: () => void }) {
  const { t, tx } = useI18n();
  const isBusy = !!busy && busy.startsWith(`${f.id}:`);
  const drafted = f.stage === 'drafted';
  const guard = drafted ? f.guard?.next || f.guard : f.guard;
  const label = drafted ? t('Approve and queue', 'اعتماد ووضع في قائمة الإرسال') : f.action?.label ? tx(f.action.label) : t('Approve', 'موافقة');
  return (
    <div className={cx('bm-row', f.severity === 'high' && 'high', isBusy && 'busy')}>
      <span className={cx('ap-ico', f.kind, drafted && 'drafted')}>
        <Icon name={drafted ? 'mail' : KIND_ICON[f.kind] || 'circle-dot'} size={15} />
      </span>
      <div className="bm-txt">
        <b dir="auto">{drafted ? t(`Letter ready: ${tx(f.title)}`, `رسالة جاهزة: ${tx(f.title)}`) : tx(f.title)}</b>
        <span dir="auto">
          {tx(f.desk.name)}
          {f.severity === 'high' && <span className="brief-urgent">{t('Urgent', 'عاجل')}</span>}
          {' · '}
          {tx(f.why)}
        </span>
      </div>
      <div className="bm-acts">
        {drafted && f.draft?.canEdit && onEdit && (
          <button className="btn sm icon ghost" disabled={isBusy} onClick={onEdit} title={t('Read and edit the letter', 'قراءة الرسالة وتعديلها')} aria-label={t('Edit letter', 'تعديل الرسالة')}>
            <Icon name="pencil" />
          </button>
        )}
        <button className="btn sm primary" disabled={!f.canApprove || isBusy} onClick={() => onAct(f, 'approve')} title={!f.canApprove && guard ? tx(guard.reason) : undefined}>
          {busy === `${f.id}:approve` ? <Spinner /> : <Icon name={drafted ? 'send' : 'check'} />}
          <span className="ellipsis">{label}</span>
        </button>
        {f.canAnswer && (
          <button className="btn sm ghost" disabled={isBusy} onClick={() => onAct(f, 'not_now')}>
            {t('Not now', 'ليس الآن')}
          </button>
        )}
      </div>
    </div>
  );
}

type Act = (f: FindingCard, w: Answer, edits?: Edits) => Promise<boolean | undefined> | void;

function ApprovalCard({ f, busy, armed, onArm, onDisarm, onAct, onDiscuss, onEditing, editNow }: { f: FindingCard; busy: string | null; armed: boolean; onArm: () => void; onDisarm: () => void; onAct: Act; onDiscuss: (f: FindingCard) => void; onEditing?: (id: string, on: boolean) => void; editNow?: boolean }) {
  const { t, tx } = useI18n();
  // Whether the keyboard focus is inside this card: the ⌘↵ hint shows only then, because only then does it act here.
  const [within, setWithin] = useState(false);
  const edit = useDraftEdit(f.draft ? { ...f.draft, editable: f.draft.editable || [] } : null);
  const isBusy = !!busy && busy.startsWith(`${f.id}:`);
  const canEdit = !!f.draft?.canEdit && f.stage === 'drafted';
  useEffect(() => {
    onEditing?.(f.id, edit.editing);
    return () => onEditing?.(f.id, false);
  }, [edit.editing]);
  useEffect(() => {
    if (editNow && canEdit && !edit.editing) edit.start();
  }, [editNow]);
  const finish = async (w: Answer) => {
    const ok = await onAct(f, w, edit.edits);
    if (ok) edit.cancel();
  };
  const drafted = f.stage === 'drafted';
  const guard = drafted ? f.guard?.next || f.guard : f.guard;
  const verb = drafted ? { en: 'Send', ar: 'إرسال' } : VERB[f.action?.type || ''] || { en: 'Next step', ar: 'الخطوة التالية' };
  const label = f.action?.label;
  const headline = drafted ? t('Sullam drafted a letter. Queue it to send?', 'صاغ سُلّم رسالة. هل تضعها في قائمة الإرسال؟') : label ? t(`Sullam wants to ${lowerFirst(label.en)}`, `يقترح سُلّم ${label.ar}`) : tx(f.title);
  const openHref = f.action?.type === 'open_review' ? f.action.href : f.href;

  return (
    <article
      id={`ap-${f.id}`}
      {...{ [APPROVAL_ATTR]: f.id } /* the ⌘↵ shortcut finds the card that holds focus by this attribute */}
      className={cx('ap', `sev-${f.severity}`, drafted && 'drafted', armed && 'armed', isBusy && 'busy', edit.editing && 'editing')}
      onFocusCapture={() => {
        setWithin(true);
        onArm();
      }}
      onBlurCapture={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setWithin(false);
        onDisarm();
      }}
    >
      <header className="ap-top">
        <span className={cx('ap-ico', f.kind, drafted && 'drafted', f.severity === 'high' && 'high')}>
          <Icon name={drafted ? 'mail' : KIND_ICON[f.kind] || 'circle-dot'} size={16} />
        </span>
        <span className="ap-kicker">
          <b>{tx(verb)}</b>
          <span className="muted">·</span>
          <Link to={`/desk/${f.desk.id}`} className="ellipsis">
            {tx(f.desk.name)}
          </Link>
          {f.severity === 'high' && <span className="brief-urgent">{t('Urgent', 'عاجل')}</span>}
        </span>
        <RelTime at={f.created_at} className="ap-time" />
      </header>
      <h3 className="ap-h" dir="auto">
        {headline}
      </h3>
      <p className="ap-sub" dir="auto">
        {tx(f.title)}
      </p>

      <div className={cx('ap-preview', drafted && 'mail')}>
        {drafted && f.draft ? (
          <DraftLetter
            draft={{ ...f.draft, editable: f.draft.editable || [] }}
            edit={edit}
            edited={f.draft.edited}
            status={
              <>
                {canEdit && !edit.editing && (
                  <button className="ap-edit" onClick={edit.start} disabled={isBusy}>
                    <Icon name="pencil" size={12} />
                    {t('Edit', 'تعديل')}
                  </button>
                )}
                <span className={cx('ap-sent', f.draft.status)}>{f.draft.status === 'queued' ? t('Queued', 'في قائمة الإرسال') : t('Not sent', 'لم يُرسل')}</span>
              </>
            }
          />
        ) : (
          <>
            <p className="ap-why" dir="auto">
              {tx(f.why)}
            </p>
            {f.evidence.length > 0 && (
              <div className="brief-ev">
                {f.evidence.slice(0, 6).map((e, i) =>
                  e.href ? (
                    <Link key={i} to={strip(e.href)} className={cx('brief-chip', e.highlight && 'hi')} dir="auto">
                      {tx(e.label)}
                    </Link>
                  ) : (
                    <span key={i} className={cx('brief-chip', e.highlight && 'hi')} dir="auto">
                      {tx(e.label)}
                    </span>
                  ),
                )}
                {f.evidence.length > 6 && <span className="brief-chip more">+{f.evidence.length - 6}</span>}
              </div>
            )}
          </>
        )}
      </div>

      {(f.cite || guard) && (
        <div className="ap-facts">
          {f.cite &&
            (f.cite.href ? (
              <button className="brief-cite btn-like" onClick={() => openSourceHref(f.cite!.href!, tx(f.cite!))} title={t('Read the rule in full, at this section', 'قراءة القاعدة كاملة عند هذا القسم')}>
                <Icon name="book-open" size={12} />
                <span dir="auto">{tx(f.cite)}</span>
              </button>
            ) : (
              <span className="brief-cite">
                <Icon name="book-open" size={12} />
                <span dir="auto">{tx(f.cite)}</span>
              </span>
            ))}
          {guard && (
            <span className={cx('brief-guard', guard.decision)}>
              <Icon name={guard.decision === 'deny' ? 'shield-alert' : 'shield'} size={12} />
              <span dir="auto">{drafted ? t('Sending held: ', 'الإرسال معلّق: ') + tx(guard.reason) : tx(guard.reason)}</span>
            </span>
          )}
        </div>
      )}

      {edit.editing ? (
        <div className="ap-btns ap-btns-edit">
          <button className="btn primary" disabled={!f.canApprove || isBusy || edit.empty} onClick={() => finish('approve')} title={!f.canApprove && guard ? tx(guard.reason) : undefined}>
            {busy === `${f.id}:approve` ? <Spinner /> : <Icon name="send" />}
            <span className="ellipsis">{edit.changed ? t('Approve edited letter', 'اعتماد الرسالة المعدّلة') : t('Approve and queue', 'اعتماد ووضع في قائمة الإرسال')}</span>
          </button>
          <button className="btn" disabled={!edit.changed || isBusy || edit.empty} onClick={() => finish('save')}>
            {busy === `${f.id}:save` ? <Spinner /> : <Icon name="save" />}
            {t('Save draft', 'حفظ المسودة')}
          </button>
          <button className="btn ghost" disabled={isBusy} onClick={edit.cancel}>
            {t('Cancel', 'إلغاء')}
          </button>
        </div>
      ) : (
      <div className={cx('ap-btns', !f.canAnswer && 'one')}>
        <button
          className="btn primary"
          disabled={!f.canApprove || isBusy}
          onClick={() => onAct(f, 'approve')}
          title={!f.canApprove && guard ? tx(guard.reason) : undefined}
          aria-keyshortcuts={f.canApprove ? (isMac ? 'Meta+Enter' : 'Control+Enter') : undefined}
        >
          {busy === `${f.id}:approve` ? <Spinner /> : <Icon name={drafted ? 'send' : 'check'} />}
          <span className="ellipsis">{drafted ? t('Approve and queue', 'اعتماد ووضع في قائمة الإرسال') : label ? tx(label) : t('Approve', 'موافقة')}</span>
          {within && f.canApprove && (
            <span className="ap-kbd" aria-hidden>
              <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
              <Kbd>↵</Kbd>
            </span>
          )}
        </button>
        {f.canAnswer && (
          <button className="btn" disabled={isBusy} onClick={() => onAct(f, 'not_now')}>
            {busy === `${f.id}:not_now` ? <Spinner /> : null}
            {t('Not now', 'ليس الآن')}
          </button>
        )}
      </div>
      )}

      <div className="ap-tert">
        {f.canAlways && !edit.editing && (
          <button disabled={isBusy} onClick={() => onAct(f, 'always')} title={t('Sullam will do this on its own next time, within the client’s limits. Admins can take it back.', 'سيقوم سُلّم بهذا تلقائيًا في المرة القادمة، ضمن حدود الجهة. ويمكن للمشرف التراجع عنه.')}>
            <Icon name="repeat" size={13} />
            {t('Always allow', 'اسمح دائمًا')}
          </button>
        )}
        <button onClick={() => onDiscuss(f)}>
          <Icon name="messages-square" size={13} />
          {t('Discuss', 'ناقش')}
        </button>
        {openHref && (
          <Link to={strip(openHref)}>
            <Icon name="arrow-up-right" size={13} />
            {t('Open', 'فتح')}
          </Link>
        )}
        <span className="grow" />
        <span className={cx('brief-basis', f.basis)} title={f.basis === 'rule' ? t('A written rule decided this', 'قاعدة مكتوبة حددت ذلك') : t('Sullam spotted a pattern; it may be wrong', 'رصد سُلّم نمطًا؛ وقد يخطئ')}>
          {f.basis === 'rule' ? t('Rule', 'قاعدة') : t('Pattern', 'نمط')}
        </span>
        {(f.canAnswer || canEdit) && (
          <Dropdown
            items={[
              ...(f.canAnswer ? [{ label: t('Never for this', 'لا تنبّهني لهذا'), icon: <Icon name="bell-off" />, onClick: () => onAct(f, 'never') }] : []),
              ...(canEdit ? [{ label: t('Discard letter', 'تجاهل الرسالة'), icon: <Icon name="trash-2" />, onClick: () => onAct(f, 'discard') }] : []),
            ]}
            trigger={(_, toggle) => (
              <button className="ap-dots" onClick={toggle} aria-label={t('More', 'المزيد')}>
                <Icon name="ellipsis" size={15} />
              </button>
            )}
          />
        )}
      </div>
    </article>
  );
}

function TrackRow({ f, busy, onAct, onDiscuss }: { f: FindingCard; busy: string | null; onAct: (f: FindingCard, w: Answer) => void; onDiscuss: (f: FindingCard) => void }) {
  const { t, tx } = useI18n();
  const [open, setOpen] = useState(false);
  const isBusy = !!busy && busy.startsWith(`${f.id}:`);
  return (
    <li className={cx('trk', `sev-${f.severity}`, open && 'open', isBusy && 'busy')}>
      <div className="trk-row">
        <button className="trk-main" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className={cx('trk-ico', f.kind, f.severity === 'high' && 'high')}>
            <Icon name={KIND_ICON[f.kind] || 'circle-dot'} size={14} />
          </span>
          <span className="trk-txt">
            <b dir="auto">{tx(f.title)}</b>
            <span className="trk-why" dir="auto">
              {tx(f.why)}
            </span>
          </span>
        </button>
        <span className="trk-side">
          {f.severity === 'high' && <span className="brief-urgent">{t('Urgent', 'عاجل')}</span>}
          <RelTime at={f.created_at} className="trk-time" />
        </span>
        <span className="trk-acts">
          {f.href && (
            <Link to={strip(f.href)} className="btn icon sm ghost" title={t('Open', 'فتح')} aria-label={t('Open', 'فتح')}>
              <Icon name="arrow-up-right" />
            </Link>
          )}
          <button className="btn icon sm ghost" onClick={() => onDiscuss(f)} title={t('Discuss', 'ناقش')} aria-label={t('Discuss', 'ناقش')}>
            <Icon name="messages-square" />
          </button>
          {f.canAnswer && (
            <Dropdown
              items={[
                { label: t('Not now', 'ليس الآن'), icon: <Icon name="clock" />, onClick: () => onAct(f, 'not_now') },
                { label: t('Never for this', 'لا تنبّهني لهذا'), icon: <Icon name="bell-off" />, onClick: () => onAct(f, 'never') },
              ]}
              trigger={(_, toggle) => (
                <button className="btn icon sm ghost" onClick={toggle} aria-label={t('More', 'المزيد')}>
                  <Icon name="ellipsis-vertical" />
                </button>
              )}
            />
          )}
        </span>
      </div>
      {open && (
        <div className="trk-more rise">
          {f.evidence.length > 0 && (
            <div className="brief-ev">
              {f.evidence.slice(0, 8).map((e, i) =>
                e.href ? (
                  <Link key={i} to={strip(e.href)} className={cx('brief-chip', e.highlight && 'hi')} dir="auto">
                    {tx(e.label)}
                  </Link>
                ) : (
                  <span key={i} className={cx('brief-chip', e.highlight && 'hi')} dir="auto">
                    {tx(e.label)}
                  </span>
                ),
              )}
            </div>
          )}
          <div className="ap-facts">
            <span className={cx('brief-basis', f.basis)}>{f.basis === 'rule' ? t('Rule', 'قاعدة') : t('Pattern', 'نمط')}</span>
            <span className="muted" dir="auto">
              {tx(f.checkName)} · {tx(f.desk.name)}
            </span>
            {f.cite &&
              (f.cite.href ? (
                <Link to={strip(f.cite.href)} className="brief-cite">
                  <Icon name="book-open" size={12} />
                  <span dir="auto">{tx(f.cite)}</span>
                </Link>
              ) : (
                <span className="brief-cite">
                  <Icon name="book-open" size={12} />
                  <span dir="auto">{tx(f.cite)}</span>
                </span>
              ))}
          </div>
        </div>
      )}
    </li>
  );
}

function DoneRow({ f, onJump }: { f: FindingCard; onJump: (id: string) => void }) {
  const { t, tx } = useI18n();
  // What Sullam did; when a person said yes first, the step it took on their OK.
  const last = [...f.actions].reverse().find((a) => a.by.startsWith('proactive:')) || f.actions[f.actions.length - 1];
  const waiting = needsOk(f) && f.stage === 'drafted';
  const queued = f.draft?.status === 'queued';
  return (
    <li className="done-row">
      <span className="done-ico">
        <Icon name="sparkles" size={13} />
      </span>
      {f.href && !waiting ? (
        <Link to={strip(f.href)} className="done-txt" title={t('Open', 'فتح')}>
          <b dir="auto">{last ? tx(last.what) : tx(f.title)}</b>
          <span className="done-sub" dir="auto">
            {tx(f.title)}
          </span>
        </Link>
      ) : (
        <span className="done-txt">
          <b dir="auto">{last ? tx(last.what) : tx(f.title)}</b>
          <span className="done-sub" dir="auto">
            {tx(f.title)}
          </span>
        </span>
      )}
      <span className="done-side">
        {waiting ? (
          <button className="done-chip wait" onClick={() => onJump(f.id)}>
            {t('Waiting for your OK', 'بانتظار موافقتك')}
            <Icon name="arrow-up" size={11} />
          </button>
        ) : (
          <span className={cx('done-chip', queued ? 'queued' : 'ok')}>{queued ? t('Queued', 'في قائمة الإرسال') : t('Done', 'تم')}</span>
        )}
        <RelTime at={last?.at || f.resolved_at || f.created_at} className="done-time" />
      </span>
    </li>
  );
}
