// Long work: one request the agent keeps at for hours, in short parts. Each part starts from the saved
// progress note; two parts in a row without progress stop it and ask the person whether to carry on.
import { useState } from 'react';
import { api, onPhone, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { cx, Field, Icon, Loading, LoadError, toast, toastError } from '../../ui/index.tsx';
import { useAgentName, type AgentInfo } from './agents.tsx';

interface Note {
  done: string[];
  next: string[];
  notes: string;
  finished: boolean;
}
interface Parked {
  what: string;
  why: string;
  site?: string | null;
  at: string;
}
/** A mission: long work Sullam started from a chat, with written terms (server/agent/missions.ts). */
interface MissionView {
  level: 'act' | 'draft';
  termsLines: string[];
  parked: Parked[];
  sentToday: number;
  originThread: string | null;
  assumed: number;
  allowed: number;
  refused: number;
}
interface LongRun {
  id: string;
  mission: MissionView | null;
  title: string;
  brief: string;
  status: 'running' | 'asking' | 'done' | 'stopped';
  reason: 'finished' | 'time' | 'stuck' | 'person' | 'blocked' | null;
  hours: number;
  part: number;
  streak: number;
  note: Note;
  threadId: string | null;
  agentId: string | null;
  working: string | null;
  createdAt: string;
  deadlineAt: string;
  endedAt: string | null;
}
interface LongData {
  runs: LongRun[];
  maxHours: number;
  partMinutes: number;
  atOnce: number;
}

const ENDED_SHOWN = 3;
const HOURS = [1, 2, 4, 8];

export function LongWorkCard({ agents }: { agents: AgentInfo[] }) {
  const { t } = useI18n();
  const { me } = useSession();
  const q = useApi<LongData>('resident/long');
  useEvents([`user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'agent.changed' || (ev.type === 'notification' && ['agent.long', 'agent.report'].includes(String(ev.data?.kind)))) q.reload(true);
  });
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const d = q.data;
  if (!d)
    return (
      <section className="ag2-section">
        <div className="ag2-section-head">
          <h2>{t('Long work', 'عمل طويل')}</h2>
        </div>
        <div className="card pad">{q.error ? <LoadError compact error={q.error} onRetry={q.reload} /> : <Loading lines={2} />}</div>
      </section>
    );
  const open = d.runs.filter((r) => r.status === 'running' || r.status === 'asking');
  const ended = d.runs.filter((r) => r.status === 'done' || r.status === 'stopped');
  const shownEnded = all ? ended : ended.slice(0, ENDED_SHOWN);
  const canStart = open.length < d.atOnce;
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{t('Long work', 'عمل طويل')}</h2>
        {!adding && canStart && (
          <button className="btn sm" onClick={() => setAdding(true)}>
            <Icon name="hourglass" />
            {t('Start long work', 'ابدأ عملًا طويلًا')}
          </button>
        )}
      </div>
      {adding && (
        <LongForm
          agents={agents}
          maxHours={d.maxHours}
          partMinutes={d.partMinutes}
          onClose={() => setAdding(false)}
          onStarted={() => {
            setAdding(false);
            q.reload(true);
          }}
        />
      )}
      {open.length + ended.length ? (
        <div className="ag2-list">
          {[...open, ...shownEnded].map((r) => (
            <LongRow key={r.id} r={r} agents={agents} onChange={() => q.reload(true)} />
          ))}
          {ended.length > ENDED_SHOWN && (
            <button className="ag2-more" onClick={() => setAll(!all)}>
              {all ? t('Show fewer', 'عرض أقل') : t(`Show all ${ended.length} finished`, `عرض كل المنتهية (${ended.length})`)}
            </button>
          )}
        </div>
      ) : (
        !adding && <p className="ag2-lead">{t(`For work that takes hours: research, a long document, going through many files. It works in ${d.partMinutes}-minute parts, keeps a progress note, and stops to ask you if it stops getting anywhere.`, `للعمل الذي يستغرق ساعات: بحث، أو مستند طويل، أو مراجعة ملفات كثيرة. يعمل على أجزاء مدة كل منها ${d.partMinutes} دقيقة، ويحفظ ملاحظة بالتقدّم، ويتوقف ليسألك إن لم يعد يتقدّم.`)}</p>
      )}
    </section>
  );
}

function LongRow({ r, agents, onChange }: { r: LongRun; agents: AgentInfo[]; onChange: () => void }) {
  const { t, rel } = useI18n();
  const nameOf = useAgentName();
  const [busy, setBusy] = useState('');
  const act = async (what: 'stop' | 'resume') => {
    setBusy(what);
    try {
      await api(`resident/long/${r.id}/${what}`, { body: {} });
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  const agent = agents.length > 1 ? agents.find((a) => (r.agentId ? a.id === r.agentId : a.is_default)) : undefined;
  const live = r.status === 'running';
  const asking = r.status === 'asking';
  const state = live
    ? r.working
      ? t(`Working · part ${r.part}`, `يعمل · الجزء ${r.part}`)
      : t(`Between parts · part ${r.part} done`, `بين جزأين · انتهى الجزء ${r.part}`)
    : asking
      ? t('Waiting for you: no progress in the last two parts', 'ينتظرك: لا تقدّم في آخر جزأين')
      : r.reason === 'finished'
        ? t('Finished', 'انتهى')
        : r.reason === 'time'
          ? t('Out of time', 'انتهى الوقت')
          : r.reason === 'blocked'
            ? t('Could not start a part', 'تعذّر بدء جزء')
            : t('Stopped', 'أُوقف');
  const done = r.note.done.length;
  const when = live || asking ? t(`ends ${rel(r.deadlineAt)}`, `ينتهي ${rel(r.deadlineAt)}`) : rel(r.endedAt);
  const m = r.mission;
  const waiting = m?.parked.length || 0;
  // The site a step was left on, opened in Sullam's browser for the person (at the Mac).
  const openSite = async (site: string) => {
    setBusy(`site:${site}`);
    try {
      await api('browser/window', { body: { url: site } });
      toast(t(`Sullam’s browser is open on ${site}.`, `متصفح سُلّم مفتوح على ${site}.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className={cx('ag2-long', asking && 'asking', live && 'live')}>
      <div className="ag2-long-main">
        <Icon name={live ? 'hourglass' : asking ? 'hand' : r.reason === 'finished' ? 'circle-check' : 'circle-pause'} size={15} className="ag2-long-icon" />
        <div className="ag2-long-txt">
          <b dir="auto">
            {m && <span className="badge outline">{m.level === 'act' ? t('Mission · Act and report', 'مهمة · تنفيذ وإبلاغ') : t('Mission · Draft', 'مهمة · مسودة')}</span>} {r.title}
          </b>
          <span className="tiny muted">
            {state}
            {' · '}
            {done === 0 ? t('nothing done yet', 'لم يُنجز شيء بعد') : done === 1 ? t('1 thing done', 'أُنجز أمر واحد') : done === 2 ? t('2 things done', 'أُنجز أمران') : t(`${done} things done`, `أُنجزت ${done} أمور`)}
            {' · '}
            {when}
            {agent && ` · ${nameOf(agent)}`}
          </span>
          {m && (
            <span className="tiny muted">
              {waiting ? t(`${waiting} waiting for you`, `${waiting} بانتظارك`) : t('nothing waiting for you', 'لا شيء بانتظارك')}
              {m.assumed > 0 && ` · ${t(`${m.assumed} assumed`, `${m.assumed} مُفترض`)}`}
              {m.allowed > 0 && ` · ${t(`${m.allowed} allowed by the second check`, `${m.allowed} سمح بها الفحص الثاني`)}`}
              {m.refused > 0 && ` · ${t(`${m.refused} refused`, `${m.refused} مرفوض`)}`}
              {m.sentToday > 0 && ` · ${t(`${m.sentToday} sent today`, `${m.sentToday} أُرسل اليوم`)}`}
            </span>
          )}
          {(live || asking) && r.note.next[0] && (
            <span className="tiny ag2-long-next" dir="auto">
              {t('Next:', 'التالي:')} {r.note.next[0]}
            </span>
          )}
        </div>
        <div className="ag2-long-acts">
          {asking && (
            <button className="btn sm primary" disabled={!!busy} onClick={() => act('resume')}>
              <Icon name="play" />
              {t('Carry on', 'استمر')}
            </button>
          )}
          {r.threadId && (
            <a className="btn sm ghost" href={`#/chat/${r.threadId}`}>
              {m ? t('Its work', 'عمله') : t('Open chat', 'فتح المحادثة')}
            </a>
          )}
          {(live || asking) && (
            <button className="btn sm ghost" disabled={!!busy} onClick={() => act('stop')}>
              <Icon name="square" />
              {t('Stop', 'أوقف')}
            </button>
          )}
        </div>
      </div>
      {waiting > 0 && (
        <div className="ag2-long-note col gap-4">
          <h4>{t('Waiting for you', 'بانتظارك')}</h4>
          <ul dir="auto" className="col gap-4">
            {m!.parked.map((p, i) => (
              <li key={i}>
                <b>{p.what}</b>
                <span className="tiny muted"> · {p.why}</span>
                {p.site &&
                  (onPhone() ? (
                    <span className="tiny muted"> · {t(`open ${p.site} on your Mac`, `افتح ${p.site} على الماك`)}</span>
                  ) : (
                    <button className="ag-link" disabled={!!busy} onClick={() => void openSite(p.site!)}>
                      <Icon name="log-in" size={12} /> {t(`Open ${p.site}`, `افتح ${p.site}`)}
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {m && (
        <details className="ag2-long-note">
          <summary>{t('Its terms', 'شروطه')}</summary>
          <ul dir="auto">
            {m.termsLines.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </details>
      )}
      {(done > 0 || r.note.next.length > 0 || r.note.notes) && (
        <details className="ag2-long-note">
          <summary>{t('Progress note', 'ملاحظة التقدّم')}</summary>
          {done > 0 && (
            <>
              <h4>{t('Done', 'أُنجز')}</h4>
              <ul dir="auto">
                {r.note.done.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {r.note.next.length > 0 && (
            <>
              <h4>{t('Next', 'التالي')}</h4>
              <ul dir="auto">
                {r.note.next.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {r.note.notes && (
            <p className="tiny muted" dir="auto">
              {r.note.notes}
            </p>
          )}
        </details>
      )}
    </div>
  );
}

function LongForm({ agents, maxHours, partMinutes, onClose, onStarted }: { agents: AgentInfo[]; maxHours: number; partMinutes: number; onClose: () => void; onStarted: () => void }) {
  const { t } = useI18n();
  const nameOf = useAgentName();
  const [brief, setBrief] = useState('');
  const [hours, setHours] = useState(2);
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await api('resident/long', { body: { brief, hours, ...(agentId ? { agentId } : {}) } });
      toast(t('Started. It will tell you when it is done.', 'بدأ. سيخبرك حين ينتهي.'), { tone: 'ok' });
      onStarted();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  // The field says "at most", so each option is just the length.
  const hourLabel = (h: number) => (h === 1 ? t('1 hour', 'ساعة') : h === 2 ? t('2 hours', 'ساعتان') : t(`${h} hours`, `${h} ساعات`));
  return (
    <form
      className="card pad ag2-form ag2-long-form"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <Field label={t('What should it work on?', 'على ماذا يعمل؟')} hint={t('Say what “done” looks like. It reads your shared folders and the web the way it does in chat, and asks before sending or changing anything.', 'قل كيف يبدو «الانتهاء». يقرأ مجلداتك المشتركة والويب كما في المحادثة، ويستأذن قبل أن يرسل أو يغيّر شيئًا.')}>
        <textarea className="textarea" dir="auto" rows={4} value={brief} maxLength={4000} onChange={(e) => setBrief(e.target.value)} autoFocus />
      </Field>
      <div className="ag2-form-row">
        <Field label={t('How long, at most', 'أقصى مدة')} hint={t(`In ${partMinutes}-minute parts.`, `على أجزاء مدة كل منها ${partMinutes} دقيقة.`)}>
          <select className="select" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {HOURS.filter((h) => h <= maxHours).map((h) => (
              <option key={h} value={h}>
                {hourLabel(h)}
              </option>
            ))}
          </select>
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
      </div>
      <div className="ag2-rem-form-acts">
        <button type="button" className="btn sm ghost" onClick={onClose}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="submit" className="btn sm primary" disabled={busy || brief.trim().length < 3}>
          {t('Start', 'ابدأ')}
        </button>
      </div>
    </form>
  );
}
