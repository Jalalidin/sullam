// Sullam's presence panel, for one person: what it is doing now, what it did today, what comes next,
// what it may do on its own here (Access) and what it has learned (Memory). Built from the same
// findings, jobs, routines and lessons the rest of the app shows; nothing here is stored separately.
import type { User } from '../policy.ts';
import { RUNG_LABEL } from '../policy.ts';
import { getInitiative, deskOn, levelFor } from '../initiative.ts';
import { listJobs } from '../agent/store.ts';
import { listRoutineRows } from '../routines/store.ts';
import { nextRunAt } from '../routines/engine.ts';
import * as St from '../desks/store.ts';
import { isMember } from '../desks/engine.ts';
import { stopActive } from './guard.ts';
import { workingWeek } from '../calendar.ts';
import { addDays, dubaiDate } from './dates.ts';
import { localToDate } from '../resident/when.ts';
import { everyMs } from './engine.ts';
import { tuningSuggestions, visibleFindings } from './briefing.ts';
import { getSettings, listChecks, listGrants } from './store.ts';
import type { Bi, FindingRow } from './types.ts';

const isAdmin = (u: User) => u.roles.includes('admin');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type TodayRow = { id: string; kind: 'job' | 'acted' | 'waiting' | 'noticed' | 'round'; title: Bi; step: Bi; at: string; href: string | null; jobId?: string; canStop?: boolean };
type UpcomingRow = { id: string; kind: 'briefing' | 'watch' | 'routine'; title: Bi; detail: Bi; at: string };

/** The next working day at hh:mm on the office clock: the same days the briefing runs (server/calendar.ts). */
function nextBriefing(hhmm: string) {
  let day = dubaiDate();
  for (let i = 0; i < 8; i++) {
    const at = localToDate(`${day}T${hhmm}:00`);
    // Weekday of the calendar date, not of noon in a zone that can cross a day.
    const w = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (at && !workingWeek().weekend.includes(w) && at.getTime() > Date.now()) return at.toISOString();
    day = addDays(day, 1);
  }
  return null;
}

const STATE_LINE = {
  stopped: { en: 'Emergency stop is on. Sullam only reads and reports.', ar: 'إيقاف الطوارئ مفعّل. يكتفي سُلّم بالقراءة والإبلاغ.' },
  off: { en: 'Proactive help is off. Sullam answers when asked.', ar: 'المساعدة الاستباقية متوقفة. يجيب سُلّم عند سؤاله.' },
};

export function presenceFor(user: User) {
  const st = getInitiative();
  const s = getSettings();
  const stop = stopActive();
  const admin = isAdmin(user);
  const desks = St.listDesks().filter((d) => admin || isMember(user, d));
  const deskIds = new Set(desks.map((d) => d.id));
  const checks = listChecks().filter((c) => deskIds.has(c.desk_id));
  const watching = st.mode === 'off' ? [] : checks.filter((c) => c.enabled && deskOn(c.desk_id, st));
  const today = dubaiDate();
  const open = visibleFindings(user, "status = 'open'");
  const doneToday = visibleFindings(user, "status = 'done'").filter((f) => f.resolved_at && dubaiDate(f.resolved_at) === today);
  const needsOk = open.filter((f) => f.stage === 'proposed' || f.stage === 'drafted');
  const running = listJobs({ status: ['queued', 'running', 'waiting'], limit: 20 }).filter((j) => j.user_id === user.id || (j.desk_id && deskIds.has(j.desk_id)));

  // ---- today: running work first, then what Sullam did, asked and noticed, then its last round.
  const rows: TodayRow[] = running.map((j) => {
    const step = j.plan?.steps.find((x) => x.status === 'active')?.text || (j.status === 'waiting' ? 'Waiting for a person' : 'Working');
    return { id: `job-${j.id}`, kind: 'job', title: { en: j.title, ar: j.title }, step: { en: step, ar: step }, at: j.started_at || j.created_at, href: j.thread_id ? `#/c/${j.thread_id}` : null, jobId: j.id, canStop: j.user_id === user.id || admin };
  });
  const href = (f: FindingRow) => (f.record_id ? `#/record/${f.record_id}` : '#/');
  for (const f of [...open, ...doneToday]) {
    const mine = f.actions.filter((a) => a.by.startsWith('proactive:') && dubaiDate(a.at) === today);
    const last = mine[mine.length - 1];
    if (last) rows.push({ id: `fnd-${f.id}`, kind: 'acted', title: last.what, step: f.stage === 'drafted' ? { en: 'Waiting for your OK to queue it', ar: 'بانتظار موافقتك لوضعها في قائمة الإرسال' } : f.title, at: last.at, href: href(f) });
    else if (f.status === 'open' && dubaiDate(f.created_at) === today) {
      const label = f.action?.label;
      rows.push(
        f.stage === 'proposed' && label
          ? { id: `fnd-${f.id}`, kind: 'waiting', title: f.title, step: { en: `Asked to ${label.en.charAt(0).toLowerCase()}${label.en.slice(1)}`, ar: `يقترح ${label.ar}` }, at: f.created_at, href: href(f) }
          : { id: `fnd-${f.id}`, kind: 'noticed', title: f.title, step: { en: 'Noticed and told you', ar: 'لاحظه وأبلغك' }, at: f.created_at, href: href(f) },
      );
    }
  }
  const runs = watching.filter((c) => c.last);
  const lastRun = runs.reduce<string | null>((m, c) => (c.last!.at > (m || '') ? c.last!.at : m), null);
  const looked = runs.reduce((a, c) => a + (c.last!.looked || 0), 0);
  const quiet = runs.reduce((a, c) => a + (c.last!.quiet?.length || 0), 0);
  if (lastRun && dubaiDate(lastRun) === today)
    rows.push({
      id: 'round',
      kind: 'round',
      title: { en: `Watch round: ${plural(watching.length, 'thing')} on your desks`, ar: `جولة مراقبة: ${watching.length} على مكاتبك` },
      step: { en: `Looked at ${plural(looked, 'item')}, kept ${quiet} quiet`, ar: `اطّلع على ${looked} عنصرًا، وأبقى ${quiet} دون تنبيه` },
      at: lastRun,
      href: null,
    });
  rows.sort((a, b) => (a.kind === 'job' ? -1 : 0) - (b.kind === 'job' ? -1 : 0) || b.at.localeCompare(a.at));

  // ---- upcoming: the briefing, the next watch rounds and live scheduled routines on these desks.
  const upcoming: UpcomingRow[] = [];
  const nb = st.mode !== 'off' && levelFor(user.id) !== 'off' ? nextBriefing(s.briefing) : null;
  if (nb) upcoming.push({ id: 'briefing', kind: 'briefing', title: { en: 'Morning briefing', ar: 'موجز الصباح' }, detail: { en: 'What needs your OK, what Sullam did, what to know', ar: 'ما يحتاج موافقتك، وما أنجزه سُلّم، وما يهمك' }, at: nb });
  const soon = watching
    .map((c) => ({ c, at: new Date(c.last_run_at ? Math.max(Date.now(), Date.parse(c.last_run_at) + everyMs(c.def.every)) : Date.now()).toISOString() }))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 3);
  for (const { c, at } of soon) upcoming.push({ id: `watch-${c.id}`, kind: 'watch', title: c.def.name, detail: { en: `Watch round, every ${c.def.every}`, ar: `جولة مراقبة كل ${c.def.every}` }, at });
  for (const r of listRoutineRows()) {
    if (r.status !== 'live' || r.trigger.type !== 'schedule' || (r.desk_id && !deskIds.has(r.desk_id))) continue;
    const at = nextRunAt(r.id);
    if (at) upcoming.push({ id: `routine-${r.id}`, kind: 'routine', title: { en: r.name.en, ar: r.name.ar || r.name.en }, detail: { en: 'Scheduled workflow', ar: 'روتين مجدول' }, at });
  }
  upcoming.sort((a, b) => a.at.localeCompare(b.at));

  // ---- access: per desk, whether proactive help is on, what it watches and how far each task may go.
  const access = {
    cap: s.cap,
    capNote: s.capNote,
    desks: desks.map((d) => ({
      id: d.id,
      name: d.name,
      on: deskOn(d.id, st),
      watches: checks.filter((c) => c.desk_id === d.id).map((c) => ({ id: c.id, name: c.def.name, mode: c.def.mode, autonomy: c.def.autonomy, rung: RUNG_LABEL[c.def.autonomy], enabled: !!c.enabled })),
      tasks: St.listTasks(d.id).map((t) => ({ id: t.id, name: t.name, rung: t.rung, label: RUNG_LABEL[t.rung] })),
    })),
    grants: listGrants(admin ? '1=1' : 'user_id = ?', ...(admin ? [] : [user.id])).map((g) => {
      const c = checks.find((x) => x.id === g.check_id);
      return { id: g.id, checkName: c?.def.name || { en: g.check_id, ar: g.check_id }, risk: g.risk, userId: g.user_id, at: g.created_at };
    }),
  };

  // ---- memory: lessons on these desks and, for admins and desk owners, tuning suggestions.
  const lessons = St.listLessons("status IN ('proposed','testing','approving','shadow','active','paused')")
    .filter((l) => deskIds.has(l.desk_id))
    .map((l) => ({ id: l.id, text: l.text, why: l.why, status: l.status, desk: { id: l.desk_id, name: desks.find((d) => d.id === l.desk_id)!.name }, href: `#/desk/${l.desk_id}/train?lesson=${l.id}`, at: l.updated_at }));
  const owns = new Set(desks.filter((d) => admin || d.owner === user.id).map((d) => d.id));
  const tuning = tuningSuggestions().filter((t) => owns.has(t.desk));

  const state = stop ? 'stopped' : st.mode === 'off' ? 'off' : running.length ? 'working' : needsOk.length ? 'waiting' : 'watching';
  const line: Bi =
    state === 'stopped' || state === 'off'
      ? STATE_LINE[state]
      : state === 'working'
        ? { en: `Working on “${running[0].title}”`, ar: `يعمل على «${running[0].title}»` }
        : state === 'waiting'
          ? { en: `Waiting for your OK on ${plural(needsOk.length, 'thing')}`, ar: `بانتظار موافقتك على ${needsOk.length}` }
          : watching.length
            ? { en: `Watching ${plural(watching.length, 'thing')} on your desks`, ar: `يراقب ${watching.length} على مكاتبك` }
            : { en: 'Ready. Nothing to watch yet.', ar: 'جاهز. لا شيء للمراقبة بعد.' };

  return {
    initiative: { mode: st.mode, chosen: st.chosen, ceiling: st.ceiling, selfImprove: st.selfImprove, selfImproveAllowed: st.selfImproveAllowed, canChange: admin },
    stop,
    status: { state, line },
    counts: { watching: watching.length, needsOk: needsOk.length, doneToday: rows.filter((r) => r.kind === 'acted').length, quiet, running: running.length, lastRun },
    today: rows.slice(0, 12),
    upcoming: upcoming.slice(0, 6),
    access,
    memory: { lessons, tuning, selfImprove: st.selfImprove },
    me: { level: levelFor(user.id) },
  };
}
export type Presence = ReturnType<typeof presenceFor>;
