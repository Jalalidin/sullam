// The person's assistants at the top of the sidebar's list: each with its picture, a dot while it works or
// waits for them, and one for what it said that they have not read. A row opens the agent's own
// conversation (/agent/:id); its menu pins, renames, pauses or archives it; "+" adds one.
import { useEffect, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Link, navigate, type Route } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { cx, Dropdown, Field, Icon, Modal, Seg, confirmDialog, toast, toastError, type MenuItem } from '../ui/index.tsx';
import { AgentPic, FACES, SHAPES, TONES, readPic, writePic, type Face, type Pic } from '../ui/agent-pic.tsx';
import { Orb } from './Presence.tsx';
import { orbFor, useAgentStatus } from './agentStatus.ts';
import { NameField } from './Projects.tsx';
import { useLongPress } from './chats.tsx';

export interface AgentBrief {
  id: string;
  name: string;
  purpose: string;
  status: 'on' | 'paused';
  is_default: boolean;
  pic: string | null;
  pinned: boolean;
  threadId: string | null;
  /** Working now: a run of its own, or an answer in its conversation. */
  live: boolean;
  /** That work waits for the person (an approval or a question). */
  waiting: boolean;
  /** What it said that the person has not read. */
  unread: number;
  /** The work it is doing now, if any. */
  liveJob: string | null;
}

/** The first agent keeps the product's name, said in the reader's language. */
export function agentName(a: { name: string; is_default?: boolean }, t: (en: string, ar: string) => string) {
  return a.is_default && a.name === 'Sullam' ? t('Sullam', 'سُلّم') : a.name;
}
export const agentHref = (a: { id: string; is_default?: boolean }) => (a.is_default ? '/agent' : `/agent/${a.id}`);
/** Tells every list of agents on screen that one changed. */
export const agentsChanged = () => window.dispatchEvent(new Event('sullam:agents'));

/** The person's agents, the first one first, kept fresh as they work, talk and change. */
export function useAgents() {
  const { me } = useSession();
  const q = useApi<{ agents: AgentBrief[]; max: number }>(me?.user ? 'resident/agents' : null);
  useEvents([`user:${me?.user?.id}`], (ev) => {
    // thread.row is for the chat list: what it says also comes as job.updated or thread.changed.
    if (ev.type === 'thread.row') return;
    if (ev.type === 'agent.changed' || ev.type.startsWith('job.') || ev.type.startsWith('thread') || ev.type === 'notification') q.reload(true);
  });
  const reload = useRef(q.reload);
  reload.current = q.reload;
  useEffect(() => {
    const again = () => reload.current(true);
    window.addEventListener('sullam:agents', again);
    return () => window.removeEventListener('sullam:agents', again);
  }, []);
  return q;
}

/** The picture beside an agent's name: the first assistant's orb (with its state), or the picture the person picked. */
export function AgentFace({ a, size = 20 }: { a: AgentBrief; size?: number }) {
  const s = useAgentStatus().data;
  if (a.is_default) return <Orb state={orbFor(s)} size={size} className="agent-orb" />;
  return <AgentPic pic={a.pic} id={a.id} size={size} working={a.live} paused={a.status === 'paused'} />;
}

export function AgentsGroup({ route }: { route: Route }) {
  const { t } = useI18n();
  const { data, reload } = useAgents();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  if (!data) return null;
  const list = data.agents;
  const on = list.filter((a) => a.status !== 'paused').length;
  const full = on >= data.max;
  const here = route.path === '/agent' ? list.find((a) => a.is_default)?.id : route.path.startsWith('/agent/') ? route.parts[1] : null;

  const change = async (a: AgentBrief, path: string, body: any, method = 'POST') => {
    try {
      await api(`resident/agents/${a.id}${path}`, { method, body });
      reload(true);
      agentsChanged();
    } catch (e) {
      toastError(e);
    }
  };
  const rename = async (a: AgentBrief, name: string | null) => {
    setRenaming(null);
    if (name) await change(a, '', { name }, 'PATCH');
  };
  const archive = async (a: AgentBrief) => {
    const ok = await confirmDialog({
      title: t(`Archive ${a.name}?`, `أرشفة ${a.name}؟`),
      body: t('It stops working. Its routines move to Sullam; its conversation, journal and past work stay.', 'يتوقف عن العمل، وتنتقل مهامه الدورية إلى سُلّم، وتبقى محادثته وسجله وعمله السابق.'),
      confirm: t('Archive', 'أرشفة'),
    });
    if (!ok) return;
    await change(a, '/archive', {});
    if (here === a.id) navigate('/agent');
  };
  const menu = (a: AgentBrief): MenuItem[] => [
    { icon: <Icon name={a.pinned ? 'pin-off' : 'pin'} />, label: a.pinned ? t('Unpin', 'إلغاء التثبيت') : t('Pin', 'تثبيت'), onClick: () => void change(a, '', { pinned: !a.pinned }, 'PATCH') },
    { icon: <Icon name="pencil-line" />, label: t('Rename', 'إعادة التسمية'), onClick: () => setRenaming(a.id) },
    ...(a.is_default
      ? []
      : [
          { icon: <Icon name={a.status === 'paused' ? 'play' : 'pause'} />, label: a.status === 'paused' ? t('Turn on', 'تشغيل') : t('Pause', 'إيقاف مؤقت'), onClick: () => void change(a, '/pause', { paused: a.status !== 'paused' }) },
          { divider: true } as MenuItem,
          { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), danger: true, onClick: () => void archive(a) },
        ]),
  ];

  return (
    <div className="side-group side-agents">
      <div className="caps">
        <span className="grow">{t('Assistants', 'المساعدون')}</span>
        <button
          type="button"
          className="side-add"
          onClick={() => (full ? toast(t(`You have ${on} assistants on, which is your limit. Pause or archive one first.`, `لديك ${on} مساعدين يعملون، وهذا حدّك. أوقف أحدهم أو أرشفه أولًا.`)) : setAdding(true))}
          title={t('New assistant', 'مساعد جديد')}
          aria-label={t('New assistant', 'مساعد جديد')}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      {list.map((a) =>
        renaming === a.id ? (
          <NameField key={a.id} className="side-name" initial={agentName(a, t)} label={t('Name of the assistant', 'اسم المساعد')} onDone={(n) => void rename(a, n)} />
        ) : (
          <AgentRow key={a.id} a={a} on={here === a.id} items={menu(a)} />
        ),
      )}
      {adding && <NewAgent onClose={() => setAdding(false)} onMade={(a) => (reload(true), navigate(agentHref(a)))} />}
    </div>
  );
}

function AgentRow({ a, on, items }: { a: AgentBrief; on: boolean; items: MenuItem[] }) {
  const { t } = useI18n();
  const name = agentName(a, t);
  const hold = useLongPress((el) => el.parentElement?.querySelector<HTMLButtonElement>('.side-proj-btn')?.click());
  return (
    <div className={cx('side-proj side-row side-agent-row', a.status === 'paused' && 'paused')}>
      <Link to={agentHref(a)} className={cx('side-item side-chat', on && 'on')} aria-current={on ? 'page' : undefined} {...hold}>
        <AgentFace a={a} />
        <span className="label" dir="auto">
          {name}
        </span>
        {a.status === 'paused' ? (
          <span className="side-paused">{t('Paused', 'متوقف')}</span>
        ) : a.waiting ? (
          <span className="dot accent" title={t('Waiting for you', 'بانتظارك')} />
        ) : a.live ? (
          <span className="dot live" title={t('Working', 'يعمل')} />
        ) : a.unread > 0 && !on ? (
          <span className="side-unread" title={t('Something new you have not read', 'جديد لم تقرأه')} />
        ) : null}
      </Link>
      <span className="side-proj-more">
        <Dropdown
          items={items}
          trigger={(open, toggle) => (
            <button type="button" className={cx('side-proj-btn', open && 'on')} onClick={toggle} aria-label={t(`Options for ${name}`, `خيارات ${name}`)} aria-expanded={open} aria-haspopup="menu">
              <Icon name="ellipsis" size={14} />
            </button>
          )}
        />
      </span>
    </div>
  );
}

/** A picture to choose: the shapes, the tones and the faces, with the agent as it will look. */
export function PicPicker({ value, onChange, id }: { value: Pic; onChange: (p: Pic) => void; id: string }) {
  const { t, tx } = useI18n();
  return (
    <div className="pic-picker">
      <div className="pic-shapes" role="radiogroup" aria-label={t('Shape', 'الشكل')}>
        {Object.entries(SHAPES).map(([k, s]) => (
          <button key={k} type="button" role="radio" aria-checked={value.shape === k} className={cx('pic-opt', value.shape === k && 'on')} title={tx(s)} aria-label={tx(s)} onClick={() => onChange({ ...value, shape: k })}>
            <AgentPic pic={writePic({ ...value, shape: k })} id={id} size={28} />
          </button>
        ))}
      </div>
      <div className="pic-tones" role="radiogroup" aria-label={t('Tone', 'اللون')}>
        {TONES.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={value.tone === x.id} className={cx('pic-tone', value.tone === x.id && 'on')} title={tx(x)} aria-label={tx(x)} onClick={() => onChange({ ...value, tone: x.id })}>
            <svg viewBox="0 0 24 24" aria-hidden>
              <circle cx="12" cy="12" r="12" fill={x.fill} />
            </svg>
          </button>
        ))}
      </div>
      <Seg<Face>
        className="pic-faces"
        value={value.face}
        onChange={(face) => onChange({ ...value, face })}
        options={FACES.map((f) => ({ id: f, label: f === 'rungs' ? t('Two rungs', 'درجتان') : f === 'mouth' ? t('With a mouth', 'مع فم') : t('With a spark', 'مع شرارة') }))}
      />
    </div>
  );
}

/** Adding an agent: a name, the one job it owns, and its picture. Its conversation opens with its greeting. */
function NewAgent({ onClose, onMade }: { onClose: () => void; onMade: (a: AgentBrief) => void }) {
  const { t } = useI18n();
  const [seed] = useState(() => Math.random().toString(36).slice(2));
  const [name, setName] = useState('');
  const [job, setJob] = useState('');
  const [pic, setPic] = useState<Pic>(() => readPic(null, seed));
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const r = await api<{ agent: AgentBrief }>('resident/agents', { body: { name: name.trim(), purpose: job.trim(), pic: writePic(pic) } });
      agentsChanged();
      onMade(r.agent);
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t('A new assistant', 'مساعد جديد')}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" disabled={!name.trim() || busy} onClick={make}>
            {t('Add the assistant', 'إضافة المساعد')}
          </button>
        </>
      }
    >
      <div className="new-agent">
        <div className="new-agent-preview">
          <AgentPic pic={writePic(pic)} id={seed} size={56} />
          <span>
            <b dir="auto">{name.trim() || t('Its name', 'اسمه')}</b>
            <span className="tiny muted" dir="auto">
              {job.trim() || t('The one job it owns', 'العمل الوحيد الذي يتولاه')}
            </span>
          </span>
        </div>
        <Field label={t('Name', 'الاسم')}>
          <input className="input" dir="auto" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t('Stall keeper', 'أمين الأجنحة')} autoFocus />
        </Field>
        <Field label={t('Its job', 'عمله')} hint={t('In a line. The other assistants see it, so each request goes to the right one.', 'في سطر. يراه المساعدون الآخرون فيذهب كل طلب إلى صاحبه.')}>
          <input className="input" dir="auto" value={job} maxLength={160} onChange={(e) => setJob(e.target.value)} placeholder={t('Looks after the stall bookings', 'يتابع حجوزات الأجنحة')} />
        </Field>
        <Field label={t('Picture', 'الصورة')}>
          <PicPicker value={pic} onChange={setPic} id={seed} />
        </Field>
      </div>
    </Modal>
  );
}
