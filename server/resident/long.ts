// Long work: one request worked on for up to LONG_MAX_HOURS, in parts of about 20 minutes. Each part is a
// ticket like any other (the router keeps its limits, the watchdog its time), and starts from the progress
// note the last part saved. The driver below looks at each run after every part and on a slow clock:
// a part still working is left alone; a part that ended is judged once; then the next part starts, or the
// work ends (finished, out of time), or, after two parts in a row that added nothing, it stops and asks.
import { getUserById } from '../auth.ts';
import { haltJob, setLongHooks } from '../agent/harness.ts';
import * as A from '../agent/store.ts';
import type { DataClass } from '../config.ts';
import { all } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import { notify, settleNotices } from '../notify.ts';
import * as R from './store.ts';
import * as L from './long-store.ts';
import { addEntry, agentFor, getAgent } from './agents.ts';
import { submit } from './router.ts';
import { registerPhoneAction } from './telegram.ts';
import { onSettled } from './worker.ts';
import { LONG_MAX_HOURS, MISSION_MAX_HOURS, OPEN_TICKET, type LongReason, type LongRow, type MissionPart, type TicketRow } from './types.ts';
import { setMissionSource, type Mission, type MissionTerms } from '../agent/missions.ts';

/** Parts in a row that add nothing to "done" before the work stops and asks. */
export const STUCK_AFTER = 2;
/** Long work at once for one person: one, so a goal's check always has room to run beside it. */
export const LONG_AT_ONCE = 1;
const TICK = Math.max(1000, Number(process.env.SULLAM_LONG_TICK_MS) || 30_000);

export class LongError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const Tx = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The parts of one run, newest first. */
const partsOf = (id: string) => all<any>("SELECT id FROM resident_tickets WHERE json_extract(mandate_json, '$.long.id') = ? ORDER BY created_at DESC", id).map((r) => R.getTicket(r.id)!);

// ---- starting, stopping, carrying on --------------------------------------------------------------------
export function startLong(input: { userId: string; brief: string; title?: string; hours: number; agentId?: string | null; mission?: { terms: MissionTerms; words: string[]; level: 'act' | 'draft'; originThread: string | null; dataClass?: DataClass } }) {
  const brief = input.brief.trim().slice(0, 4000);
  if (brief.length < 3) throw new LongError(Tx(input.userId, 'Say what the work is.', 'اذكر ما العمل المطلوب.'));
  const hours = Number(input.hours);
  const most = input.mission ? MISSION_MAX_HOURS : LONG_MAX_HOURS;
  if (!(hours >= 0.5 && hours <= most)) throw new LongError(Tx(input.userId, `Pick between half an hour and ${most} hours.`, `اختر بين نصف ساعة و${most} ساعة.`));
  if (L.activeLong(input.userId).length >= LONG_AT_ONCE) throw new LongError(Tx(input.userId, 'Long work is already going. Stop it or let it finish first.', 'هناك عمل طويل جارٍ. أوقفه أو انتظر انتهاءه أولًا.'), 409);
  const agent = agentFor(input.userId, input.agentId ?? null);
  const title = (input.title?.trim() || brief.split('\n')[0]).slice(0, 120);
  const mission: MissionPart | null = input.mission ? { terms: input.mission.terms, words: input.mission.words, level: input.mission.level, origin_thread: input.mission.originThread, ...(input.mission.dataClass ? { dataClass: input.mission.dataClass } : {}), parked: [], sent: null } : null;
  const l = L.insertLong({ userId: input.userId, agentId: agent.id, title, brief, hours, mission });
  record({
    actor: input.userId,
    actorType: mission ? 'agent' : 'user',
    action: mission ? 'agent.mission.started' : 'agent.long.started',
    subject: l.id,
    summary: mission ? `Mission: ${title} (up to ${hours} h, at ${mission.level === 'act' ? 'Act and report' : 'Draft'})` : `Long work: ${title} (up to ${hours} h)`,
    data: { hours, agent: agent.id, ...(mission ? { level: mission.level, terms: mission.terms } : {}) },
  });
  nextPart(l);
  return L.getLong(l.id)!;
}

// ---- missions (server/agent/missions.ts): what the tool runner and the second check read -----------------
const today = () => new Date().toISOString().slice(0, 10);
const missionRow = (id: string) => {
  const l = L.getLong(id);
  return l?.mission && (l.status === 'running' || l.status === 'asking') ? (l as LongRow & { mission: MissionPart }) : null;
};
setMissionSource({
  isMission: (id) => !!L.getLong(id)?.mission,
  get: (id) => {
    const l = missionRow(id);
    return l ? ({ id: l.id, userId: l.user_id, title: l.title, words: l.mission.words, terms: l.mission.terms, level: l.mission.level } satisfies Mission) : null;
  },
  park: (id, item) => {
    const l = missionRow(id);
    if (!l) return;
    const m = l.mission;
    // The same step on the same site is written down once.
    if (m.parked.some((p) => p.what === item.what && (p.site || '') === (item.site || ''))) return;
    const parked = [...m.parked, { ...item, at: new Date().toISOString() }].slice(-40);
    L.setLong(id, { mission: { ...m, parked } });
    record({ actor: 'agent:long', actorType: 'agent', action: 'agent.mission.parked', subject: id, jobId: item.jobId || undefined, summary: `${l.title}: left for the person: ${clip(item.what, 120)} (${clip(item.why, 160)})`, data: { site: item.site || null } });
    // The person hears once that something waits for them, not once per step.
    if (parked.length === 1) {
      const u = l.user_id;
      notify(`user:${u}`, { kind: 'agent.long', title: Tx(u, `A mission left something for you: ${l.title}`, `تركت المهمة شيئًا لك: ${l.title}`), body: clip(`${item.what}: ${item.why}`, 200), href: '#/agent', attention: true, data: { longId: id } });
    }
  },
  sentToday: (id) => {
    const s = missionRow(id)?.mission.sent;
    return s && s.day === today() ? s.n : 0;
  },
  countSent: (id) => {
    const l = missionRow(id);
    if (!l) return;
    const s = l.mission.sent;
    L.setLong(id, { mission: { ...l.mission, sent: { day: today(), n: s && s.day === today() ? s.n + 1 : 1 } } });
  },
});

export function stopLong(userId: string, id: string, by = 'person') {
  const l = L.getLong(id);
  if (!l || l.user_id !== userId) throw new LongError('Not found', 404);
  if (l.status === 'done' || l.status === 'stopped') return l;
  const name = getUserById(userId)?.name || 'a person';
  for (const t of partsOf(id)) if (OPEN_TICKET.includes(t.status) && t.job_id) haltJob(t.job_id, name);
  return end(l, 'person', by);
}

/** After it stopped to ask: carry on. The time spent waiting for the person is given back. */
export function resumeLong(userId: string, id: string) {
  const l = L.getLong(id);
  if (!l || l.user_id !== userId) throw new LongError('Not found', 404);
  if (l.status !== 'asking') throw new LongError(Tx(userId, 'This work is not waiting for you.', 'هذا العمل لا ينتظرك.'));
  const waited = l.asked_at ? Math.max(0, Date.now() - Date.parse(l.asked_at)) : 0;
  const deadline = new Date(Math.max(Date.parse(l.deadline_at) + waited, Date.now() + L.longPartMinutes() * 60_000)).toISOString();
  const r = L.setLong(id, { status: 'running', streak: 0, asked_at: null, deadline_at: deadline })!;
  record({ actor: userId, actorType: 'user', action: 'agent.long.resumed', subject: id, summary: `Long work: ${l.title}: carry on` });
  settleNotes(id);
  nextPart(r);
  return L.getLong(id)!;
}

// ---- the parts ---------------------------------------------------------------------------------------------
function nextPart(l: LongRow) {
  if (l.status !== 'running') return;
  if (Date.now() >= Date.parse(l.deadline_at)) return void end(l, 'time');
  // A part that ran short still counts: the hours, not the parts, bound the work; this only stops a runaway.
  if (l.part >= Math.ceil((l.hours * 60) / L.longPartMinutes()) * 2 + 2) return void end(l, 'time');
  const part = l.part + 1;
  const r = submit({ userId: l.user_id, source: 'long', why: `Long work, part ${part}`, title: l.title, brief: l.brief, agentId: l.agent_id, long: { id: l.id, part } });
  if ('skipped' in r) return void end(l, 'blocked', undefined, r.skipped.en);
  L.setLong(l.id, { part, done_before: l.note.done.length });
}

// A claim that the whole work is finished is checked once by the harness (stage 3B): taken back, the
// points the check found open lead the next list, and the next part works on them.
setLongHooks({
  claimed: (id) => {
    const l = L.getLong(id);
    return l && l.note.finished && !l.note.rechecked ? l.note.done : null;
  },
  notYet: (id, missing) => {
    const l = L.getLong(id);
    if (!l) return;
    L.setLong(id, { note: { ...l.note, finished: false, rechecked: true, next: [...missing.map((m) => `Still open: ${m}`), ...l.note.next].slice(0, 30) } });
    record({ actor: 'agent:long', actorType: 'agent', action: 'agent.long.rechecked', subject: id, summary: `${l.title}: said it was finished; ${missing.length} point${missing.length === 1 ? '' : 's'} still open, so it carries on` });
  },
});

/** Judges a part that ended: progress, finished, stuck, or stopped by the person. */
function judge(l: LongRow, t: TicketRow) {
  L.setLong(l.id, { last_ticket: t.id });
  // A part's own failure is the run's to report, not a separate item under Needs you.
  if (!t.settled) R.setTicket(t.id, { settled: 1 });
  record({ actor: 'agent:long', actorType: 'agent', action: 'agent.long.part', subject: l.id, jobId: t.job_id, summary: `${l.title}: part ${t.mandate.long?.part} ${t.status}`, data: { ticket: t.id, done: l.note.done.length, before: l.done_before } });
  if (t.status === 'skipped') return void end(l, 'blocked', undefined, t.note?.en);
  // Stopped from its conversation by the person (the watchdog always says why it stopped something).
  if (t.status === 'stopped' && !t.note) return void end(l, 'person');
  if (l.note.finished) return void end(l, 'finished');
  // A part that ended because a question or an approval went unanswered asks the person now: another
  // part would only reach the same point.
  if (t.job_id && A.listSteps(t.job_id).some((s) => s.status === 'denied' && /^Nobody answered within/.test(s.detail || ''))) return void ask(L.getLong(l.id)!, t, true);
  const progress = l.note.done.length > l.done_before;
  const streak = progress ? 0 : l.streak + 1;
  L.setLong(l.id, { streak });
  if (streak >= STUCK_AFTER) ask(L.getLong(l.id)!, t);
}

function ask(l: LongRow, t: TicketRow, unanswered = false) {
  L.setLong(l.id, { status: 'asking', asked_at: new Date().toISOString() });
  const u = l.user_id;
  const why = t.status === 'done' ? '' : t.note ? (ar(u) ? t.note.ar : t.note.en) : t.report || '';
  const body = unanswered
    ? Tx(u, 'A question or an approval in the last part went unanswered, so it could not go on. Carry on, or stop it?', 'لم يُجب عن سؤال أو موافقة في الجزء الأخير، فتعذّر الاستمرار. هل يستمر أم يتوقف؟')
    : Tx(u, `${STUCK_AFTER} parts in a row added nothing to what is done.${why ? ` Last part: ${why}.` : ''} Carry on, or stop it?`, `لم يُضف آخر ${STUCK_AFTER} جزأين شيئًا إلى ما أُنجز.${why ? ` آخر جزء: ${why}.` : ''} هل يستمر أم يتوقف؟`);
  const title = Tx(u, `Long work needs you: ${l.title}`, `عمل طويل يحتاجك: ${l.title}`);
  notify(`user:${u}`, { kind: 'agent.long', title, body, href: l.thread_id ? `#/chat/${l.thread_id}` : '#/agent', attention: true, data: { longId: l.id } });
  record({ actor: 'agent:long', actorType: 'agent', action: 'agent.long.asked', subject: l.id, summary: unanswered ? `${l.title}: a request went unanswered; asked the person` : `${l.title}: no progress in ${STUCK_AFTER} parts; asked the person` });
}

/** The closing report, written from the note: what is done and what is left. No model is needed for it. */
function report(l: LongRow, reason: LongReason, detail?: string) {
  const u = l.user_id;
  const n = l.note;
  const head: Record<LongReason, string> = {
    finished: Tx(u, 'Finished.', 'اكتمل.'),
    time: Tx(u, `Its ${l.hours === 1 ? 'hour' : `${l.hours} hours`} ran out.`, `انتهى وقته (${l.hours} ${l.hours === 1 ? 'ساعة' : 'ساعات'}).`),
    stuck: Tx(u, 'Stopped: it made no progress.', 'توقف: لم يتقدّم.'),
    person: Tx(u, 'Stopped by you.', 'أوقفته أنت.'),
    blocked: Tx(u, `Could not carry on${detail ? `: ${detail}` : ''}.`, `تعذّر الاستمرار${detail ? `: ${detail}` : ''}.`),
  };
  const done = n.done.length ? `${Tx(u, `Done (${n.done.length}):`, `أُنجز (${n.done.length}):`)}\n${n.done.slice(-12).map((x) => `- ${x}`).join('\n')}${n.done.length > 12 ? `\n- ${Tx(u, `…and ${n.done.length - 12} earlier`, `…و${n.done.length - 12} قبلها`)}` : ''}` : Tx(u, 'Nothing was marked done.', 'لم يُعلَّم شيء كمُنجز.');
  const left = !n.finished && n.next.length ? `\n\n${Tx(u, 'Still to do:', 'ما بقي:')}\n${n.next.slice(0, 6).map((x) => `- ${x}`).join('\n')}` : '';
  const parked = l.mission?.parked.length ? `\n\n${Tx(u, 'Waiting for you:', 'ينتظرك:')}\n${l.mission.parked.slice(0, 10).map((p) => `- ${p.what}${p.site && !p.what.includes(p.site) ? ` (${p.site})` : ''}: ${p.why}`).join('\n')}` : '';
  return `**${l.mission ? Tx(u, 'Mission', 'مهمة') : Tx(u, 'Long work', 'عمل طويل')}: ${l.title}**\n\n${head[reason]} ${Tx(u, `${l.part} part${l.part === 1 ? '' : 's'}.`, `${l.part} ${l.part === 1 ? 'جزء' : 'أجزاء'}.`)}\n\n${done}${left}${parked}`;
}

function end(l: LongRow, reason: LongReason, by?: string, detail?: string) {
  const r = L.setLong(l.id, { status: reason === 'person' || reason === 'blocked' ? 'stopped' : 'done', reason, ended_at: new Date().toISOString(), asked_at: null })!;
  settleNotes(l.id);
  const text = report(r, reason, detail);
  const last = partsOf(l.id)[0];
  if (r.thread_id && A.getThread(r.thread_id)) {
    const msg = A.addMessage({ threadId: r.thread_id, role: 'assistant', content: text, jobId: last?.job_id ?? null });
    publish(`thread:${r.thread_id}`, 'message.added', msg);
  }
  // A mission reports back in the chat it was asked for in, too.
  const back = r.mission?.origin_thread;
  if (back && back !== r.thread_id && A.getThread(back)) {
    // The report carries what the mission read: the chat it goes back to is at least that sensitive from now on.
    if (r.thread_id) A.raiseThreadClass(back, A.threadClass(r.thread_id));
    const msg = A.addMessage({ threadId: back, role: 'assistant', content: text, jobId: null });
    publish(`thread:${back}`, 'message.added', msg);
  }
  record({ actor: by === 'person' ? l.user_id : 'agent:long', actorType: by === 'person' ? 'user' : 'agent', action: 'agent.long.ended', subject: l.id, summary: `${l.title}: ${reason}, ${r.part} parts, ${r.note.done.length} done`, data: { reason, parts: r.part, done: r.note.done.length } });
  if (r.agent_id && getAgent(r.agent_id))
    try {
      addEntry({ userId: r.user_id, agentId: r.agent_id, kind: reason === 'finished' ? 'did' : 'open', text: clip(`Long work "${r.title}": ${reason === 'finished' ? 'finished' : `${reason}; left: ${r.note.next.slice(0, 3).join('; ') || 'see the note'}`}`, 400), threadId: r.thread_id });
    } catch (e) {
      console.warn('[agent] long journal', (e as Error).message);
    }
  if (reason !== 'person') {
    const u = r.user_id;
    notify(`user:${u}`, { kind: 'agent.report', title: Tx(u, `Long work: ${r.title}`, `عمل طويل: ${r.title}`), body: clip(text.replace(/\*\*/g, '').replace(/\s+/g, ' '), 200), href: r.thread_id ? `#/chat/${r.thread_id}` : '#/agent', attention: false, push: true, data: { longId: r.id, text: clip(text.replace(/\*\*/g, ''), 3500) } });
  }
  return r;
}

/** Its "needs you" notification is answered once the work carries on or ends. */
const settleNotes = (id: string) => settleNotices('agent.long', 'longId', id);

// ---- the clock ----------------------------------------------------------------------------------------------
/** Looks at one run: waits for a working part, judges an ended one once, then starts the next. */
export function drive(l: LongRow) {
  if (l.status !== 'running') return;
  const parts = partsOf(l.id);
  const open = parts.find((t) => OPEN_TICKET.includes(t.status));
  if (open) {
    if (!l.thread_id && open.thread_id) L.setLong(l.id, { thread_id: open.thread_id });
    return;
  }
  const last = parts[0];
  if (last && last.id !== l.last_ticket) {
    if (!l.thread_id && last.thread_id) L.setLong(l.id, { thread_id: last.thread_id });
    judge(L.getLong(l.id)!, last);
  }
  const now = L.getLong(l.id)!;
  if (now.status === 'running') nextPart(now);
}

let running = false;
export function tickLong() {
  if (running) return;
  running = true;
  try {
    for (const l of L.longWith(['running'])) {
      try {
        if (!getUserById(l.user_id)) L.setLong(l.id, { status: 'stopped', reason: 'blocked', ended_at: new Date().toISOString() });
        else drive(l);
      } catch (e) {
        console.warn('[agent] long work', (e as Error).message);
      }
    }
  } finally {
    running = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startLongWork() {
  if (timer) return;
  timer = setInterval(tickLong, TICK);
  timer.unref?.();
  tickLong();
}
export function stopLongWork() {
  if (timer) clearInterval(timer);
  timer = null;
}

// A part ended: look at its run straight away rather than at the next tick.
onSettled((t) => {
  if (t.mandate.long) setImmediate(tickLong);
});

registerPhoneAction('lw', (userId, id, choice) => {
  if (choice === 'stop') {
    stopLong(userId, id, 'person');
    return Tx(userId, 'Stopped', 'أُوقف');
  }
  resumeLong(userId, id);
  return Tx(userId, 'Carrying on', 'يستمر');
});
