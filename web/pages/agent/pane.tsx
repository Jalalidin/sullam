// An agent's details, beside its conversation, opened from its name at the top. Nothing here is needed to
// talk to it: how far it goes on its own (Draft, or "Act and report"), what it does by itself (its routines), a look at its browser
// while it works, what it keeps in its journal, and the files in its conversation. The first agent also
// keeps what belongs to Sullam as a whole: reminders, things it noticed, long work, the phone and the
// rules for adding agents.
import { useEffect, useRef, useState } from 'react';
import { api, onPhone, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Cls, cx, Icon, RelTime, Seg, Switch, toast, toastError } from '../../ui/index.tsx';
import { BrowserView } from '../../agent/BrowserView.tsx';
import { agentEvent } from '../../shell/agentStatus.ts';
import { AgentFace, agentName, agentsChanged, type AgentBrief } from '../../shell/Agents.tsx';
import { actHeldWhy, useActLevel } from '../../agent/useActLevel.ts';
import { ThreadFiles } from '../../shell/Dock.tsx';
import { GoalList, type Goal, type Template } from './goals.tsx';
import { AgentForm, type AgentInfo } from './agents.tsx';
import { RemindersCard } from './reminders.tsx';
import { NoticingCard } from './noticing.tsx';
import { LongWorkCard } from './long.tsx';
import { ConcernsCard } from './concerns.tsx';
import { PhoneCard, type Telegram } from './reach.tsx';

interface PageData {
  status: { paused: boolean; goals: number };
  agents: AgentInfo[];
  maxAgents: number;
  agentCap?: { min: number; max: number };
  makeAgents?: 'ask' | 'free';
  goals: Goal[];
  reach: { telegram: Telegram | null; blocked?: string | null; why?: 'off' | 'closed' | null };
  templates: Template[];
}
interface Entry {
  id: string;
  kind: 'did' | 'promise' | 'open' | 'note';
  text: string;
  status: 'open' | 'closed' | 'pending';
  due_at: string | null;
  thread_id: string | null;
  created_at: string;
  /** The class of the work that wrote it: only runs at that class or above read it. */
  dataClass?: string;
}

/** Old links (/agent?tab=reminders) open the details on that part. */
export type Part = 'goals' | 'reminders' | 'long' | 'agents' | 'phone';
export const PARTS: readonly Part[] = ['goals', 'reminders', 'long', 'agents', 'phone'];

export function AgentPane({ a, threadId, part, onClose }: { a: AgentBrief; threadId: string; part?: Part | null; onClose: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [view, setView] = useState<'details' | 'files'>('details');
  const [editing, setEditing] = useState(false);
  const page = useApi<PageData>('resident');
  useEvents(['global', `user:${me?.user?.id}`], (ev) => {
    if (agentEvent(ev.type)) page.reload(true);
  });
  const d = page.data;
  const info = d?.agents.find((x) => x.id === a.id);
  const mine = (g: Goal) => (a.is_default ? !g.agent_id || g.agent_id === a.id : g.agent_id === a.id);
  const reload = () => {
    page.reload(true);
    agentsChanged();
  };
  const name = agentName(a, t);
  const self = useRef<HTMLElement>(null);
  useEffect(() => {
    if (part && d) self.current?.querySelector('.agp-part.asked')?.scrollIntoView({ block: 'start' });
  }, [part, !!d]);

  return (
    <aside className="agp-pane" id="agent-pane" ref={self} aria-label={t(`About ${name}`, `عن ${name}`)}>
      <div className="agp-pane-top">
        <Seg<'details' | 'files'>
          value={view}
          onChange={setView}
          options={[
            { id: 'details', label: t('Details', 'التفاصيل') },
            { id: 'files', label: t('Files', 'الملفات') },
          ]}
        />
        <span className="grow" />
        <button className="btn icon sm ghost" onClick={onClose} title={t('Close', 'إغلاق')} aria-label={t('Close', 'إغلاق')}>
          <Icon name="x" />
        </button>
      </div>

      {view === 'files' ? (
        <div className="agp-files">
          <ThreadFiles threadId={threadId} />
        </div>
      ) : (
        <div className="agp-pane-body">
          <div className="agp-id">
            <AgentFace a={a} size={56} />
            <div className="agp-id-txt">
              <b dir="auto">{name}</b>
              <span className="small muted" dir="auto">
                {a.is_default ? t('Coordinates the others and takes anything nobody owns', 'ينسّق بين الآخرين ويتولى ما لا مسؤول له') : a.purpose || t('No job written yet', 'لم يُكتب عمله بعد')}
              </span>
              {info && (
                <span className="tiny muted">
                  {info.aliasName || t('Auto model', 'نموذج تلقائي')}
                  {a.status === 'paused' && ` · ${t('Paused', 'متوقف')}`}
                </span>
              )}
            </div>
            {info && (
              <button className="btn sm ghost" onClick={() => setEditing(true)}>
                {t('Change', 'تعديل')}
              </button>
            )}
          </div>

          {a.is_default && <ConcernsCard onChange={reload} />}

          <Level />

          {d && (
            <div className={cx('agp-part', part === 'goals' && 'asked')}>
              <GoalList goals={d.goals.filter(mine)} templates={d.templates} agents={d.agents} owner={a.id} onChange={reload} />
            </div>
          )}

          <Computer a={a} />

          <Journal a={a} />

          {a.is_default && d && (
            <>
              <div className={cx('agp-part', part === 'reminders' && 'asked')}>
                <RemindersCard />
                <NoticingCard />
              </div>
              <div className={cx('agp-part', part === 'long' && 'asked')}>
                <LongWorkCard agents={d.agents} />
              </div>
              <div className={cx('agp-part', part === 'phone' && 'asked')}>
                <PhoneCard telegram={d.reach.telegram} blocked={d.reach.blocked} why={d.reach.why} onChange={reload} />
              </div>
              <div className={cx('agp-part', part === 'agents' && 'asked')}>
                <Rules d={d} onChange={reload} />
              </div>
              <Pause paused={d.status.paused} onChange={reload} />
            </>
          )}
        </div>
      )}
      {editing && info && <AgentForm agent={info} onClose={() => setEditing(false)} onSaved={reload} />}
    </aside>
  );
}

/**
 * How far it goes on its own, said in a sentence, with the one switch that changes it: "Act and report"
 * (server/agent/level.ts). One setting for the person, so every assistant's pane shows the same. It is raised at
 * the computer Sullam runs on only; from a phone it can only be lowered.
 */
function Level() {
  const { t } = useI18n();
  const { view, busy, error, choose } = useActLevel();
  const acts = view?.level === 'act';
  const on = view?.chosen === 'act';
  const why = view ? actHeldWhy(view, t) : null;
  const sentence = acts
    ? t('It does the work and tells you afterwards. A second check looks at each step that reaches outside; paying, signing in and deleting stay yours.', 'ينجز العمل ثم يخبرك. فحص ثانٍ يراجع كل خطوة تصل إلى الخارج، ويبقى الدفع وتسجيل الدخول والحذف بيدك.')
    : t('It does the work on its own and asks you before it sends or changes anything.', 'ينجز العمل وحده ويستأذنك قبل أن يرسل أو يغيّر أي شيء.');
  return (
    <section className="agp-sec">
      <h3>{t('How it acts', 'كيف يعمل')}</h3>
      {view?.offered ? (
        <label className="agp-rule">
          <span className="grow">
            <span className="small">{t('Act and report', 'تنفيذ وإبلاغ')}</span>
            <span className="tiny muted">{sentence}</span>
          </span>
          <Switch on={on} disabled={busy || (onPhone() && !on)} onChange={(v) => void choose(v ? 'act' : 'draft')} label={t('Act and report', 'تنفيذ وإبلاغ')} />
        </label>
      ) : (
        <p className="small">{sentence}</p>
      )}
      {why && (
        <p className="tiny muted" role="status">
          {why}{' '}
          {view?.paused && !onPhone() && (
            <button type="button" className="ag-link" disabled={busy} onClick={() => void choose('act')}>
              {t('Start it again', 'شغّله من جديد')}
            </button>
          )}
        </p>
      )}
      {error && (
        <p className="tiny" role="alert">
          {error}
        </p>
      )}
      {view?.offered && (
        <Link to="/settings/tools" className="tiny agp-more">
          {t('What always stays your decision', 'ما يبقى قرارك دائمًا')}
        </Link>
      )}
      {/* The decision log (round 19): what was told, what was kept back, and why. */}
      <Link to="/settings/reach" className="tiny agp-more">
        {t('What Sullam told you, and what it kept', 'ما أبلغك به سُلّم، وما احتفظ به')}
      </Link>
    </section>
  );
}

/** While it works in its browser: the page it has open now. */
function Computer({ a }: { a: AgentBrief }) {
  const { t } = useI18n();
  return (
    <section className="agp-sec">
      <h3>{t('Its computer', 'حاسوبه')}</h3>
      {a.liveJob ? <BrowserView key={a.liveJob} jobId={a.liveJob} live compact /> : null}
      <p className="tiny muted">
        {a.liveJob
          ? t('When it works in its browser, the page it has open shows here.', 'حين يعمل في متصفحه تظهر هنا الصفحة المفتوحة.')
          : t('Resting. It wakes when work needs the web or this Mac.', 'في راحة. يستيقظ حين يحتاج العمل إلى الويب أو إلى هذا الماك.')}
      </p>
    </section>
  );
}

const KIND: Record<Entry['kind'], [string, string]> = {
  did: ['Did', 'أنجز'],
  promise: ['Promised', 'وعد'],
  open: ['Left open', 'بقي مفتوحًا'],
  note: ['Note', 'ملاحظة'],
};

/** What it keeps for its next run: what it promised or left open, and the last few things it did. */
function Journal({ a }: { a: AgentBrief }) {
  const { t } = useI18n();
  const j = useApi<{ entries: Entry[] }>(`resident/agents/${a.id}/journal?limit=30`, [a.id]);
  const { me } = useSession();
  useEvents([`user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'agent.changed') j.reload(true);
  });
  const entries = j.data?.entries || [];
  const open = entries.filter((e) => e.status === 'open');
  const waiting = entries.filter((e) => e.status === 'pending');
  const did = entries.filter((e) => e.kind === 'did').slice(0, 4);
  const act = async (id: string, what: 'close' | 'keep' | 'drop') => {
    try {
      await api(`resident/journal/${id}/${what}`, { body: {} });
      j.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const close = (id: string) => act(id, 'close');
  return (
    <section className="agp-sec">
      <h3>{t('What it remembers', 'ما يتذكره')}</h3>
      {!entries.length && <p className="tiny muted">{t('Nothing yet. After each piece of work it notes what it did, and keeps what it promised until it is done.', 'لا شيء بعد. بعد كل عمل يدوّن ما أنجزه، ويحتفظ بما وعد به حتى يُنجز.')}</p>}
      {waiting.length > 0 && (
        <p className="tiny muted">
          {t(
            'Written while it was reading something from outside, so it does not use these until you keep them.',
            'كُتبت بينما كان يقرأ شيئًا من الخارج، لذا لا يستخدمها حتى تحتفظ بها.',
          )}
        </p>
      )}
      {waiting.map((e) => (
        <div key={e.id} className="agp-entry">
          <span className="tiny agp-entry-kind">{t(...KIND[e.kind])}</span>
          <span className="small grow" dir="auto">
            <Cls c={e.dataClass} /> <bdi>{e.text}</bdi>
          </span>
          <button className="btn sm ghost" onClick={() => void act(e.id, 'keep')}>
            {t('Keep', 'احتفظ')}
          </button>
          <button className="btn sm ghost" onClick={() => void act(e.id, 'drop')}>
            {t('Drop', 'احذف')}
          </button>
        </div>
      ))}
      {open.map((e) => (
        <div key={e.id} className="agp-entry">
          <span className="tiny agp-entry-kind">{t(...KIND[e.kind])}</span>
          <span className="small grow" dir="auto">
            <Cls c={e.dataClass} /> <bdi>{e.text}</bdi>
            {e.due_at && (
              <span className="tiny muted">
                {' · '}
                <RelTime at={e.due_at} />
              </span>
            )}
          </span>
          <button className="btn sm ghost" onClick={() => void close(e.id)}>
            {t('Done', 'تم')}
          </button>
        </div>
      ))}
      {did.map((e) => (
        <div key={e.id} className="agp-entry">
          <span className="tiny agp-entry-kind">{t(...KIND.did)}</span>
          <span className="small grow muted" dir="auto">
            <Cls c={e.dataClass} /> <bdi>{e.text}</bdi>
          </span>
          <RelTime at={e.created_at} className="tiny muted" />
        </div>
      ))}
      <Link to="/memory" className="tiny agp-more">
        {t('What Sullam knows about you', 'ما يعرفه سُلّم عنك')}
      </Link>
    </section>
  );
}

/** The person's rules for agents: whether Sullam may add one without asking, and how many may be on. */
function Rules({ d, onChange }: { d: PageData; onChange: () => void }) {
  const { t, num } = useI18n();
  const on = d.agents.filter((a) => a.status !== 'paused').length;
  const set = async (body: Record<string, unknown>) => {
    try {
      await api('resident/prefs', { method: 'PATCH', body });
      onChange();
    } catch (e) {
      toastError(e);
    }
  };
  if (!d.agentCap) return null;
  return (
    <section className="agp-sec">
      <h3>{t('Assistants', 'المساعدون')}</h3>
      <label className="agp-rule">
        <span className="grow">
          <span className="small">{t('Sullam may add assistants without asking', 'يضيف سُلّم مساعدين دون سؤال')}</span>
          <span className="tiny muted">
            {d.makeAgents === 'free'
              ? t('It adds one when a job needs a standing owner and tells you in the conversation.', 'يضيف مساعدًا حين يحتاج عملٌ إلى مسؤول دائم ويخبرك في المحادثة.')
              : t('Now it shows you the new assistant first, and one tap adds it.', 'الآن يعرض عليك المساعد الجديد أولًا، ونقرة واحدة تضيفه.')}
          </span>
        </span>
        <Switch on={d.makeAgents === 'free'} disabled={onPhone()} onChange={(v) => void set({ makeAgents: v ? 'free' : 'ask' })} label={t('Sullam may add assistants without asking', 'يضيف سُلّم مساعدين دون سؤال')} />
      </label>
      <label className="agp-rule">
        <span className="grow">
          <span className="small">{t('How many may be on', 'كم مساعدًا يعمل')}</span>
          <span className="tiny muted">{t('Each assistant that works on its own uses your AI plan.', 'كل مساعد يعمل بمفرده يستهلك من اشتراكك.')}</span>
        </span>
        <select className="select agp-cap" value={d.maxAgents} disabled={onPhone()} onChange={(e) => void set({ maxAgents: Number(e.target.value) })} aria-label={t('How many may be on', 'كم مساعدًا يعمل')}>
          {Array.from({ length: d.agentCap.max - d.agentCap.min + 1 }, (_, i) => d.agentCap!.min + i).map((n) => (
            <option key={n} value={n} disabled={n < on}>
              {num(n)}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

/** Stops everything the agents start on their own, until resumed. The person's own messages still go. */
function Pause({ paused, onChange }: { paused: boolean; onChange: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api('resident/pause', { body: { on: !paused } });
      toast(paused ? t('Back at work', 'عاد إلى العمل') : t('Paused. Nothing starts on its own.', 'متوقف مؤقتًا. لن يبدأ شيء بنفسه.'));
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="agp-sec agp-pause">
      <button className="btn sm" onClick={flip} disabled={busy}>
        <Icon name={paused ? 'play' : 'pause'} />
        {paused ? t('Resume what runs by itself', 'استئناف ما يعمل وحده') : t('Pause what runs by itself', 'إيقاف ما يعمل وحده مؤقتًا')}
      </button>
    </section>
  );
}
