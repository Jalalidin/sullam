// HTTP API for conversations, jobs, approvals and questions.
import { outsideSources } from './outside.ts';
import { mayGrant } from './decisions.ts';
import { plainError } from '../errors.ts';
import { Hono } from 'hono';
import { requireUser, getUserById, type AppEnv } from '../auth.ts';
import { can, principals, RUNG_LABEL, type Rung } from '../policy.ts';
import { annotateCitation } from '../kb/retire.ts';
import { listLedger, record, verifyChain } from '../ledger.ts';
import { alwaysAllowed, isAlwaysAllowed, ladderView, LADDER, orgNever, orgRules, orgRulesRev, rungOf, setAlwaysAllowed, setLadder, setOrgRules, setOrgRulesIf, switchedOff, type LadderId, type OrgRule, grantTool, storedGrant } from './always.ts';
import { listGrants } from '../folders/store.ts';
import { startJob } from './api.ts';
import { aboveClearance, listedTitle, mayReadThread, noteThreadViewed, ownLocked, threadAccess } from './threadAccess.ts';
import { cardFor, isAssignee, waitingOnly } from './decisions.ts';
import { BusyError, canViewJob, decideApproval, jobAccess, jobBrief, jobSettled, noteJobViewed, stopJob, isLive, mayDecide, noteTap, partialText, partialThought, partialTurn, placeOf, queueFor, sendQueuedNow, suggestNext, withdrawQueued } from './harness.ts';
import { activitySummary, myApprovals } from './attention.ts';
import * as S from './store.ts';
import { listEvents, viewOf } from './transcript.ts';
import { classRank, type DataClass } from '../config.ts';
import { macActOn } from '../mac/level.ts';
import { actOffered, levelView, setActLevel, type ActLevel } from './level.ts';
import { getReview, overrule, resumeReviews, reviewPaused, reviewsOf, reviewsOfJob } from './reviewer.ts';
import { capabilitiesFor, maySwitch, switchOn } from './ready.ts';
import { missionLive } from './missions.ts';
import { answerAndTell, tellWork } from './tell.ts';
import { MAC_ONLY_ERROR, MAC_ONLY_TOOLS, onPhone } from '../phone/door.ts';
import { getTool, listTools } from './tools.ts';
import { NEVER, similarCovers } from './rules.ts';
import { OFF_LIMITS_LINE, OFF_LIMITS_MAX, offLimitsOf, setOffLimits } from './outbound.ts';
import { chatMandate } from './toolrun.ts';
import { skillsFor } from '../skills/store.ts';
import { get } from '../db.ts';
import { stripThink } from './text.ts';
import { getAttachment, threadAttachments } from '../attachments/store.ts';
import { attachmentBrief, inheritedClass } from '../attachments/service.ts';
import { applySkills } from '../skills/index.ts';
import type { Effort } from './api.ts';
import { fitEffort, isEffort } from '../providers/effort.ts';
import { route } from '../providers/router.ts';
import { warmPlan } from '../providers/cli.ts';
import { availableFor } from '../providers/service.ts';
import { openProject } from '../projects/store.ts';
import { publish } from '../events.ts';
import { isPersonal } from '../workspace.ts';
import { removeThreadFiles } from '../attachments/service.ts';

/** Tools that use the screen: their steps are approved at the Mac only. */
const SCREEN_TOOLS = new Set(['screen_read', 'screen_act']);




/**
 * "Always allow this" on an approval card: for a tool that offers it, to the person whose own work it is,
 * once they have approved the same kind of action three times.
 */
/** The place an approval's action touches, when "Always allow" there can be offered (not for sending outside). */
/** No standing grant is offered from a conversation that read outside text (stage 13). */
const readOutsideText = (a: { job_id?: string; tool?: string }, kind: 'tool' | 'place' = 'tool') => {
  const j = a.tool && a.job_id ? S.getJob(a.job_id) : null;
  return !!j && !mayGrant(j, a.tool!, kind);
};
function offerPlace(u: any, a: { status: string; assignee: string; tool: string; args: any; job_id?: string }) {
  if (a.status !== 'pending' || a.assignee !== `user:${u.id}` || rungOf(a.tool) === 'send_outside' || readOutsideText(a, 'place')) return null;
  const p = placeOf(a.tool, a.args, u);
  return p && !isAlwaysAllowed(u.id, a.tool, p) ? p.label : null;
}

function offerAlways(userId: string, a: { status: string; assignee: string; tool: string; job_id?: string }) {
  // Sending outside always asks (always.ts), so a standing yes for it would keep nothing: it is not offered.
  const row = rungOf(a.tool);
  if (a.status !== 'pending' || a.assignee !== `user:${userId}` || row === 'send_outside' || !getTool(a.tool)?.remember || isAlwaysAllowed(userId, a.tool) || readOutsideText(a)) return false;
  const kind = row === 'change_files' ? ['write_file', 'move_file', 'save_file'] : [a.tool];
  return S.countApproved(userId, kind) >= 3;
}

export const router = new Hono<AppEnv>();
// Mounted at /api root, so guard only our own prefixes (a '*' guard would cover every /api path).
for (const p of ['/threads', '/chat', '/jobs', '/approvals', '/questions', '/activity', '/always', '/tools/policy']) {
  router.use(p, requireUser);
  router.use(`${p}/*`, requireUser);
}

const err = (c: any, r: { error: string; status: number; ar?: string }) => c.json({ error: r.error, ...(r.ar ? { ar: r.ar } : {}) }, r.status);

// ---- threads -----------------------------------------------------------------------------------------
router.get('/threads', (c) => {
  const u = c.get('user');
  const limit = Number(c.req.query('limit') || 60);
  // Tasks handed to the agent are listed on their own (under Agent), with how far the plan has come.
  if (c.req.query('kind') === 'task') {
    return c.json({
      threads: S.listThreads(u.id, limit, ['task']).map((t) => {
        if (ownLocked(u, t.id)) return { ...t, title: listedTitle(u, t), plan: null, locked: true };
        const plan = t.last_job ? S.getJob(t.last_job)?.plan?.steps : null;
        return { ...t, plan: plan?.length ? { done: plan.filter((p) => p.status === 'done').length, total: plan.length } : null };
      }),
    });
  }
  // What was archived, to find it again: restore it or delete it for good.
  if (c.req.query('archived')) return c.json({ threads: S.listArchived(u.id, Math.min(300, limit)).map((t) => ({ id: t.id, title: listedTitle(u, t), kind: t.kind, updated_at: t.updated_at, messages: t.messages, version: !!t.version_of })) });
  // A conversation that holds more than the person's clearance now covers is listed by its class alone.
  return c.json({ threads: S.listThreads(u.id, limit, undefined, c.req.query('projects') === 'none').map((t) => (ownLocked(u, t.id) ? { ...t, title: listedTitle(u, t), locked: true } : t)) });
});

const threadBrief = (t: S.ThreadRow | undefined) => (t ? { id: t.id, title: t.title, kind: t.kind } : null);
const ACTIVE = ['queued', 'running', 'waiting'];
// Messages on the first page of a conversation; earlier ones come as the person scrolls up.
const PAGE = 60;

// The sidebar's filter (stage 7E): the person's conversations whose messages mention the words, with the
// passage around the first match. Titles are matched in the page; this finds what was said.
router.get('/threads/search', (c) => {
  const u = c.get('user');
  const q = (c.req.query('q') || '').trim().slice(0, 200);
  if (q.length < 2) return c.json({ hits: [] });
  // Archived conversations are found too, marked so, the person's own only (#779); ?archived=only for the archive panel.
  const archived = c.req.query('archived') === 'only' ? 'only' : true;
  const hits = S.searchMessages(u.id, q, { limit: 30, prefix: true, archived }).filter((h) => !ownLocked(u, h.thread_id));
  return c.json({ hits: hits.map((h) => ({ id: h.thread_id, title: h.title, kind: h.kind, updated_at: h.updated_at, imported_from: h.imported_from, archived: h.archived, snippet: h.snippets[0]?.text || '' })) });
});

/**
 * A conversation, for reading. Its owner always; an administrator only when their clearance covers what it holds
 * (threadAccess), and that reading is written to the activity record. What a person brought in from another
 * assistant is theirs alone. Otherwise the answer to send.
 */
function readThread(c: any, id: string | undefined): { t: S.ThreadRow; res?: undefined } | { t?: undefined; res: Response } {
  const u = c.get('user');
  const t = id ? S.getThread(id) : undefined;
  const access = t ? threadAccess(u, t) : null;
  if (!t || !access) return { res: c.json({ error: 'Conversation not found' }, 404) };
  if (access === 'class') return { res: c.json({ error: aboveClearance(u) }, 403) };
  if (access === 'view') noteThreadViewed(u, t);
  return { t };
}

// The page copies, saves or prints a conversation itself, from what it has read (issue 399): it says so here first,
// and one line goes in the activity record naming who, how and the conversation's class, never its title or text.
const EXPORTS = { copy: 'copied a conversation', file: 'saved a conversation as a file', print: 'printed a conversation' } as const;
router.post('/threads/:id/exported', async (c) => {
  const u = c.get('user');
  const r = readThread(c, c.req.param('id'));
  if (r.res) return r.res;
  const b = await c.req.json().catch(() => ({}));
  const how = typeof b?.how === 'string' && Object.hasOwn(EXPORTS, b.how) ? (b.how as keyof typeof EXPORTS) : null;
  if (!how) return c.json({ error: 'Say how the conversation was kept: copy, file or print.', error_ar: 'حدّد كيف حُفظت المحادثة: نسخ أو ملف أو طباعة.' }, 400);
  record({ actor: u.id, actorType: 'user', action: 'chat.exported', subject: r.t.id, summary: `${u.name} ${EXPORTS[how]}`, data: { how, dataClass: r.t.data_class ?? null, own: r.t.user_id === u.id } });
  return c.json({ ok: true });
});

router.get('/threads/:id', (c) => {
  const u = c.get('user');
  const r = readThread(c, c.req.param('id'));
  if (r.res) return r.res;
  const t = r.t;
  // Opened by its owner: what it holds now counts as read in the list.
  if (t.user_id === u.id && c.req.query('peek') !== '1' && S.markSeen(t.id)) publish(`user:${u.id}`, 'thread.seen', { id: t.id });
  // A long conversation comes a page at a time (stage 7A): the latest PAGE messages, or everything from
  // ?from=<seq> (what the page already shows, kept while new messages arrive), or PAGE more before ?before=<seq>.
  const fromQ = c.req.query('from');
  const beforeQ = Number(c.req.query('before'));
  const fromSeq = fromQ && Number.isFinite(Number(fromQ)) ? Number(fromQ) : S.pageStart(t.id, PAGE, Number.isFinite(beforeQ) && beforeQ > 0 ? beforeQ : undefined);
  const rows = S.messagesFrom(t.id, fromSeq);
  const more = S.hasMessagesBefore(t.id, rows[0]?.seq ?? fromSeq);
  // What shaped an answer names the person's notes and chats: only they see it (an administrator does not).
  const owner = t.user_id === u.id;
  const shownRows = owner ? rows : rows.map((m) => (m.meta?.used ? { ...m, meta: { ...m.meta, used: undefined } } : m));
  // A file Sullam made is kept with the answer as it was then; where it was saved later, and its class (the
  // person may have marked it more or less sensitive since), are read fresh.
  const fresh = (a: any) => {
    const now = getAttachment(a.id);
    return { ...a, saved: now?.meta?.savedShown || null, classification: now?.classification ?? a.classification, inherited: now ? inheritedClass(now) : (a.inherited ?? null) };
  };
  const messages = shownRows.map((m) => {
    // Reasoning written as <think> tags is not part of the answer, including replies saved before this was stripped on the way in.
    const row = m.role === 'assistant' && typeof m.content === 'string' ? { ...m, content: stripThink(m.content) } : m;
    // A citation stored with the answer is read again, so a later withdrawal or replacement can be said here (issues 488, 483).
    const cited = row.citations?.length ? { ...row, citations: row.citations.map((c) => annotateCitation(u, c)) } : row;
    return cited.role === 'assistant' && cited.attachments?.some((a: any) => a?.made)
      ? { ...cited, attachments: cited.attachments.map((a: any) => (a?.made ? fresh(a) : a)) }
      : // An edited message links to the copy kept from before the edit, for as long as that copy exists.
        cited.meta?.edited && !S.getThread(cited.meta.edited.earlier)
        ? { ...cited, meta: { ...cited.meta, edited: { earlier: null } } }
        : cited;
  });
  // The work behind the messages on this page, and any still under way or begun since its first message.
  const shown = new Set(messages.map((m) => m.job_id).filter((x): x is string => !!x));
  const firstAt = rows[0]?.created_at || '';
  const recent = S.listJobs({ threadId: t.id, limit: 200 })
    .reverse()
    .filter((j) => !more || shown.has(j.id) || ACTIVE.includes(j.status) || (j.created_at || '') >= firstAt);
  const listed = new Set(recent.map((j) => j.id));
  const older = [...shown].filter((jid) => !listed.has(jid)).map((jid) => S.getJob(jid)).filter((j): j is S.JobRow => !!j && j.thread_id === t.id);
  const own = [...older, ...recent];
  // A branch keeps the work behind the answers it copied, so "Worked for 12s" and Proof still open. An
  // agent's own conversation shows the runs it did elsewhere the same way, live while they work.
  const have = new Set(own.map((j) => j.id));
  const runs = t.kind === 'agent_chat';
  const copied =
    t.branch_seq != null || runs
      ? [...new Set(messages.filter((m) => m.job_id && !have.has(m.job_id)).map((m) => m.job_id!))].map((id) => S.getJob(id)).filter((j): j is S.JobRow => !!j && j.user_id === t.user_id && (runs || !ACTIVE.includes(j.status)))
      : [];
  const jobs = [...copied, ...own];
  const jobIds = jobs.map((j) => j.id);
  const marks = jobIds.map(() => '?').join(',') || "''";
  const parent = t.parent_id ? S.getThread(t.parent_id) : undefined;
  const counts = S.stepCounts(jobIds, true);
  // What a finished turn left running (a mission), shown under its answer so the person can stop it without
  // opening the steps. Only the owner gets these, with whether it still runs.
  const outcomes = t.user_id === u.id ? S.jobOutcomes(jobs.filter((j) => !ACTIVE.includes(j.status)).map((j) => j.id)) : new Map<string, S.JobOutcome[]>();
  const outcomesOf = (id: string) => {
    const o = outcomes.get(id);
    return o?.length ? { outcomes: o.map((x) => ({ ...x, live: missionLive(x.id) })) } : {};
  };
  return c.json({
    thread: t,
    parent: parent && mayReadThread(u, parent) ? threadBrief(parent) : null,
    sides: sidesFor(u, t),
    messages,
    from: rows[0]?.seq ?? null,
    more,
    // The request that opened the conversation, when it is not on this page ("Make it a workflow").
    firstAsk: more ? S.firstUserMessage(t.id)?.content ?? null : null,
    jobs: jobs.map((j) => ({ ...jobBrief(j), steps: counts.get(j.id) || 0, live: isLive(j.id), ...outcomesOf(j.id), ...(isLive(j.id) ? { partial: partialText(j.id), partialTurn: partialTurn(j.id), thought: partialThought(j.id) } : {}) })),
    approvals: S.listApprovals(`job_id IN (${marks})`, ...jobIds).map((a) => approvalView(u, a)),
    questions: S.listQuestions(`job_id IN (${marks})`, ...jobIds).map((q) => ({ ...q, canAnswer: q.status === 'pending' && (t.user_id === u.id || can(u, 'admin')), canChange: q.status === 'assumed' && (t.user_id === u.id || can(u, 'admin')) })),
    // Messages sent while Sullam was working, waiting for its next step or its answer.
    queue: t.user_id === u.id ? queueFor(t.id) : [],
    // What this conversation read from outside (a page, a message, a connector), for the badge in its header.
    outside: owner ? outsideSources(t.id) : [],
  });
});

// A waiting message taken back (its words go back to the message box), or sent now (the work stops).
router.delete('/threads/:id/queue/:qid', (c) => {
  const r = withdrawQueued(c.get('user'), c.req.param('id'), c.req.param('qid'));
  return 'error' in r ? c.json({ error: r.error }, r.status) : c.json(r);
});
router.post('/threads/:id/queue/:qid', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (b.mode !== 'now') return c.json({ error: 'Only "now" is possible.' }, 400);
  const r = sendQueuedNow(c.get('user'), c.req.param('id'), c.req.param('qid'));
  return 'error' in r ? c.json({ error: r.error }, r.status) : c.json(r);
});

router.patch('/threads/:id', async (c) => {
  const u = c.get('user');
  const t = S.getThread(c.req.param('id'));
  if (!t || t.user_id !== u.id) return c.json({ error: 'Conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({}));
  // Chat or Work (round 18): only a chat or a branch is switched; a task always works and a side chat only talks.
  if (b.mode !== undefined) {
    if (!S.isThreadMode(b.mode)) return c.json({ error: 'The mode is chat or work.' }, 400);
    if (!S.modeChoosable(t.kind)) return c.json({ error: u.locale === 'ar' ? 'لا يمكن تغيير وضع هذه المحادثة.' : 'This conversation’s mode cannot be changed.' }, 400);
    if (b.mode !== t.mode) S.setThreadMode(t.id, b.mode);
  }
  S.touchThread(t.id, {
    title: b.title ? String(b.title).slice(0, 120) : undefined,
    pinned: b.pinned === undefined ? undefined : b.pinned ? 1 : 0,
    archived: b.archived === undefined ? undefined : b.archived ? 1 : 0,
    // A side chat can be kept as a chat of its own: it joins the history and still reads its parent.
    kind: b.kind === 'chat' && t.kind === 'side' ? 'chat' : undefined,
  });
  // A copy kept from before an edit that is restored becomes a conversation of its own.
  if (b.archived === false && t.version_of) S.releaseVersion(t.id);
  publish(`user:${u.id}`, 'thread.changed', { id: t.id });
  return c.json({ thread: S.getThread(t.id) });
});

// Deleting is for good: what was said goes, with its side chats and the copies kept from before edits.
// On a personal installation the work behind the answers and the files attached go too. A team
// installation keeps the record of work (jobs and the ledger) for whoever must answer for it.
router.delete('/threads/:id', (c) => {
  const u = c.get('user');
  const t = S.getThread(c.req.param('id'));
  if (!t || t.user_id !== u.id) return c.json({ error: 'Conversation not found' }, 404);
  const ar = u.locale === 'ar';
  if (t.kind === 'meeting' || t.kind === 'agent' || t.kind === 'agent_chat') return c.json({ error: ar ? 'لا يمكن حذف هذا النوع من المحادثات من هنا.' : 'This kind of conversation cannot be deleted from here.' }, 400);
  if (S.threadBusy(t.id)) return c.json({ error: ar ? 'ما زال Sullam يعمل في هذه المحادثة. أوقفه أولًا ثم احذفها.' : 'Sullam is still working in this conversation. Stop it first, then delete.' }, 409);
  const keepWork = !isPersonal();
  const gone = S.deleteThread(t.id, keepWork);
  const files = keepWork || gone.keepFiles ? 0 : removeThreadFiles(gone.threads);
  // The ledger says that it happened, not what the conversation was called.
  record({ actor: u.id, actorType: 'user', action: 'thread.deleted', subject: t.id, summary: `${u.name} deleted a conversation`, data: { kind: t.kind, messages: gone.messages, work: gone.work, files, with: gone.threads.length - 1 } });
  publish(`user:${u.id}`, 'thread.deleted', { id: t.id });
  return c.json({ ok: true, ...gone, files });
});

// Thumbs up or down on an answer. A thumbs down, with what the person said was wrong, is shown to the
// model with that answer for the rest of the conversation.
router.post('/messages/:id/rate', async (c) => {
  const u = c.get('user');
  const m = S.getMessage(c.req.param('id'));
  const t = m ? S.getThread(m.thread_id) : undefined;
  if (!m || !t || t.user_id !== u.id || m.role !== 'assistant') return c.json({ error: 'Answer not found' }, 404);
  const b = await c.req.json().catch(() => ({}));
  const v = b.rating === 'up' || b.rating === 'down' ? (b.rating as 'up' | 'down') : null;
  const note = v === 'down' && typeof b.note === 'string' ? b.note.trim().slice(0, 500) : '';
  const row = S.rateMessage(m.id, v ? { v, ...(note ? { note } : {}) } : null);
  publish(`thread:${t.id}`, 'message.rated', { id: m.id, rating: row?.meta?.rating || null });
  // A thumbs down is a correction Sullam may learn from (stage 4D).
  if (v === 'down' && m.job_id) jobSettled(m.job_id, 'rated-down', note);
  return c.json({ rating: row?.meta?.rating || null });
});

// "What Sullam can do" (stage 8D): built from what is switched on for this person now, not from a list
// written once. A tool counts when this workspace has it and the person has something for it to work on.
router.get('/capabilities', (c) => {
  const u = c.get('user');
  const present = listTools((t) => (!t.available || t.available()) && (!t.usable || t.usable(u)));
  // What the organisation says "never" to is off, and the row says so (#791).
  const usable = present.filter((t) => !orgNever(t.name));
  const has = (n: string) => usable.some((t) => t.name === n);
  let model: { name: string; plan: boolean } | null = null;
  try {
    const d = route({ purpose: 'chat', dataClass: 'internal', userId: u.id });
    if (d.connection.kind !== 'demo') model = { name: d.alias.name, plan: d.connection.kind === 'cli-plan' || d.connection.kind === 'chatgpt-plan' };
  } catch {
    model = null;
  }
  const title = (n: string) => getTool(n)?.title || { en: n, ar: n };
  // A connector's tools are titled "Search (Notion)" or "Documents in Notion": the connector is the name in them.
  const servers = [...new Set(usable.filter((t) => t.source === 'mcp').map((t) => t.title.en.match(/\(([^)]+)\)$/)?.[1] || t.title.en.match(/ in (.+)$/)?.[1] || ''))].filter(Boolean).slice(0, 8);
  const outside = usable.filter((t) => t.source === 'agent').map((t) => t.title);
  const count = (sql: string) => get<{ n: number }>(sql, u.id)?.n || 0;
  const always = alwaysAllowed(u.id).map((k) => {
    const [base, place] = k.split('#');
    const what = base === '@change_files' ? { en: 'Change files in your shared folders', ar: 'تعديل الملفات في مجلداتك المشتركة' } : base === '@browser_act' ? { en: 'Act on pages in its browser', ar: 'التصرف في الصفحات داخل متصفحه' } : title(base);
    return { what, place: place ? place.replace(/^[a-z]+:/, '') : null };
  });
  return c.json({
    model,
    can: {
      web: has('web_search'),
      browser: has('browser_click') ? 'act' : has('browser_open') ? 'read' : 'off',
      folders: has('list_folder') ? listGrants(u.id).map((g) => g.name) : [],
      code: has('run_code'),
      files: has('create_file'),
      library: has('search_knowledge'),
      memory: has('remember'),
      reminders: has('set_reminder'),
    },
    orgOff: switchedOff({ web: 'web_search', browser: 'browser_open', folders: 'list_folder', code: 'run_code', files: 'create_file', library: 'search_knowledge', memory: 'remember', reminders: 'set_reminder' }, (n) => present.some((t) => t.name === n)),
    connectors: servers,
    agents: outside,
    skills: skillsFor(u).filter((k) => k.enabled).map((k) => k.name).slice(0, 12),
    byItself: {
      goals: count("SELECT COUNT(*) AS n FROM resident_goals WHERE user_id = ? AND status = 'on'"),
      workflows: count("SELECT COUNT(*) AS n FROM routines WHERE owner = ? AND status = 'live'"),
      agents: count("SELECT COUNT(*) AS n FROM resident_agents WHERE user_id = ? AND status = 'on'"),
    },
    always,
  });
});

// Questions to ask next, under the newest answer of the person's own conversation (stage 7C).
router.post('/messages/:id/next', async (c) => {
  const u = c.get('user');
  const m = S.getMessage(c.req.param('id'));
  const t = m ? S.getThread(m.thread_id) : undefined;
  if (!m || !t || t.user_id !== u.id || m.role !== 'assistant') return c.json({ error: 'Answer not found' }, 404);
  if (!mayReadThread(u, t)) return c.json({ error: aboveClearance(u) }, 403);
  if (Array.isArray(m.meta?.next)) return c.json({ next: m.meta!.next });
  // Only the newest answer, and only in a chat of the person's own: not old answers, tasks or agents' work.
  const newest = S.recentMessages(t.id, 1)[0];
  if (newest?.id !== m.id || !['chat', 'branch', 'side'].includes(t.kind)) return c.json({ next: [] });
  return c.json({ next: await suggestNext(m.id) });
});

// A branch: a new conversation that starts as a copy of this one, up to one of its messages.
router.post('/threads/:id/branch', async (c) => {
  const u = c.get('user');
  const t = S.getThread(c.req.param('id'));
  if (!t || t.user_id !== u.id) return c.json({ error: 'Conversation not found' }, 404);
  if (!mayReadThread(u, t)) return c.json({ error: aboveClearance(u) }, 403);
  const b = await c.req.json().catch(() => ({}));
  const all = S.listMessages(t.id);
  const at = b.messageId ? all.find((m) => m.id === String(b.messageId)) : all[all.length - 1];
  if (!at) return c.json({ error: 'There is nothing to branch from yet.' }, 400);
  const branch = S.createThread(u.id, t.title, t.desk_id, { kind: 'branch', parentId: t.id, branchSeq: at.seq });
  S.copyMessages(t.id, branch.id, at.seq);
  // The summary of the older part goes with it when it covers only messages the branch copied.
  const sum = S.getThreadSummary(t.id);
  if (sum && sum.upto_seq <= at.seq) S.setThreadSummary(branch.id, sum.upto_seq, sum.summary, sum.covered);
  return c.json({ thread: S.getThread(branch.id) });
});

// The side chats opened about a conversation, newest first.
router.get('/threads/:id/sides', (c) => {
  const r = readThread(c, c.req.param('id'));
  if (r.res) return r.res;
  const t = r.t;
  return c.json({ sides: sidesFor(c.get('user'), t) });
});
// A side chat can reach a higher class than the conversation it was asked beside: someone else reading the
// conversation is shown only the side chats they may read too (threadAccess).
const sidesFor = (u: any, t: S.ThreadRow) =>
  S.listSideThreads(t.id)
    .filter((x) => x.user_id === u.id || mayReadThread(u, x))
    .map((x) => ({ id: x.id, title: listedTitle(u, x), updated_at: x.updated_at, last_status: x.last_status }));

// What a conversation has gathered: what the person attached (its parent's files too) and the sources its answers used.
router.get('/threads/:id/files', (c) => {
  const r = readThread(c, c.req.param('id'));
  if (r.res) return r.res;
  const u = c.get('user');
  const t = r.t;
  const attachments = threadAttachments(t.id)
    .filter((a) => a.user_id === t.user_id && !!a.message_id)
    .map(attachmentBrief)
    .reverse();
  const seen = new Set<string>();
  const sources: any[] = [];
  // Pages Sullam read from the web are sources; what the person attached is listed above.
  const listed = new Set(attachments.map((a) => a.id));
  for (const j of S.listJobs({ threadId: t.id, limit: 200 }))
    for (const s of S.listCitations(j.id)) {
      const key = S.citationKey(s);
      if (seen.has(key) || (s.attachmentId && (listed.has(s.attachmentId) || !s.external))) continue;
      seen.add(key);
      sources.push(annotateCitation(u, s));
    }
  return c.json({ attachments, sources: sources.slice(0, 80) });
});

router.post('/chat', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(b.attachments) ? b.attachments.map(String) : [];
  let prompt = String(b.prompt || '').trim();
  let title = b.title || prompt;
  // Attachments alone are a request to summarise them.
  if (!prompt && ids.length) {
    prompt = u.locale === 'ar' ? 'لخّص ما أرفقته.' : 'Summarise what I attached.';
    const first = getAttachment(ids[0]);
    title = first && first.user_id === u.id ? `${u.locale === 'ar' ? 'ملخص' : 'Summary of'} ${first.name}${ids.length > 1 ? ` +${ids.length - 1}` : ''}` : prompt;
  }
  // Skills shape the prompt from their template and add their instructions to the job's mandate.
  const typed = prompt;
  const sk = applySkills(u, b.skills, prompt);
  if ('error' in sk) return c.json({ error: sk.error }, 400);
  if (sk.skills.length) {
    prompt = sk.prompt || prompt;
    if (title === typed) title = prompt;
  }
  if (!prompt) return c.json({ error: 'Type a question or a task.' }, 400);
  if (prompt.length > 20000) return c.json({ error: 'That message is too long (20,000 characters at most). Attach long text instead.' }, 400);
  // "Second opinion": the last question again, put to another AI plan in the same conversation. It sees
  // the first answer, reaches its own view, and ends with one line on where the two differ.
  let second: { aliasId: string; name: string } | undefined;
  let display = sk.skills.length ? typed : undefined;
  if (b.secondOpinion && b.threadId && b.aliasId) {
    const pick = availableFor(u.id).aliases.find((a) => a.id === String(b.aliasId));
    if (!pick) return c.json({ error: 'That model is not available to you.' }, 400);
    second = { aliasId: pick.id, name: pick.connectionName || pick.name };
    display = typed;
    prompt =
      u.locale === 'ar'
        ? `رأي ثانٍ. أجب عن سؤالي الأخير بنفسك، ولا تكرّر الإجابة السابقة أو تحسّن صياغتها فقط، بل كوّن رأيك الخاص. كان السؤال:\n\n${typed}\n\nاختم بسطر واحد يبدأ بـ «أين يختلف هذا:» ويقول في جملة واحدة كيف تختلف إجابتك عن الإجابة السابقة، أو «أين يختلف هذا: لا شيء مهم.» إن اتفقتما.`
        : `Second opinion. Answer my last question yourself: do not repeat or polish the answer above, reach your own view. The question was:\n\n${typed}\n\nEnd with one line that starts "Where this differs:" and says in one sentence how your answer differs from the one above, or "Where this differs: nothing important." when they agree.`;
  }
  // A new chat started on a project's page belongs to that project; only its owner may start one there.
  const project = b.projectId && !b.threadId ? openProject(u.id, String(b.projectId)) : null;
  if (b.projectId && !b.threadId && !project) return c.json({ error: 'Project not found' }, 404);
  // Sent from the desktop app's Chat tab: answers only, from what Sullam already holds (toolrun.ts chatMandate).
  const chatOnly = b.chatOnly === true;
  // Typed in the Sullam window on this Mac (not through the phone door): screen control may start (stage 14).
  const atMac = macActOn() && !onPhone(c) && !chatOnly;
  // Heard in a meeting (web/pages/home/Meeting.tsx), not typed: whoever said it, it is not the person's own words.
  const heard = b.heard === 'mic' || b.heard === 'call' ? (b.heard as 'mic' | 'call') : undefined;
  const asked = b.rung || sk.skills.length || isEffort(b.effort) || b.voice || b.web || atMac || heard ? { ...(b.rung ? { rung: b.rung as Rung } : {}), ...(isEffort(b.effort) ? { effort: b.effort as Effort } : {}), ...(sk.skills.length ? { skills: sk.skills } : {}), ...(b.voice ? { spoken: true } : {}), ...(b.web === true ? { web: true } : {}), ...(atMac ? { atMac: true } : {}), ...(heard ? { heard } : {}) } : undefined;
  // Chat or Work (round 18). A new conversation starts in the mode sent (Work when none is); "Continue in
  // Work" switches an existing one and carries on in the same request.
  const mode = S.isThreadMode(b.mode) ? b.mode : undefined;
  if (mode && b.threadId) {
    const t = S.getThread(String(b.threadId));
    if (t && t.user_id === u.id && S.modeChoosable(t.kind) && t.mode !== mode) {
      S.setThreadMode(t.id, mode);
      publish(`user:${u.id}`, 'thread.changed', { id: t.id });
    }
  }
  try {
    const started = await startJob({
      projectId: project?.id ?? null,
      title,
      prompt,
      attachments: ids,
      userId: u.id,
      threadId: b.threadId || null,
      sideOf: b.sideOf ? String(b.sideOf) : null,
      task: !!b.task && !chatOnly,
      mode: b.threadId ? undefined : mode,
      deskId: b.deskId || null,
      aliasId: b.aliasId || null,
      origin: 'chat',
      mandate: chatOnly ? { ...asked, ...chatMandate() } : asked,
      display,
      secondOpinion: second,
      continueOf: b.continueOf ? String(b.continueOf) : null,
      editOf: b.editOf && b.threadId ? String(b.editOf) : null,
    });
    started.done.catch((e) => console.warn('[agent] job failed', e));
    return c.json({ threadId: started.threadId, jobId: started.jobId, ...(started.queued ? { queued: started.queued } : {}) });
  } catch (e) {
    if (e instanceof BusyError) return c.json({ error: plainError(e, undefined, 'chat'), ...(e.ar ? { error_ar: e.ar } : {}), ...(e.code ? { code: e.code } : {}) }, 429);
    return c.json({ error: plainError(e, undefined, 'chat') }, 400);
  }
});

// Getting the model ready while the person types: on a plan reached through its own tool a process
// starts ahead, so the message is answered without waiting for it. Nothing is sent to the model.
router.post('/chat/warm', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}));
  try {
    const d = route({ aliasId: b.aliasId ? String(b.aliasId) : null, purpose: 'agent', dataClass: 'internal', userId: u.id });
    if (d.connection.kind !== 'cli-plan') return c.json({ ready: false });
    return c.json({ ready: warmPlan(d.connection, d.model, fitEffort(d.connection.kind, d.model, isEffort(b.effort) ? b.effort : undefined)) });
  } catch {
    return c.json({ ready: false });
  }
});

// ---- jobs --------------------------------------------------------------------------------------------
/** An approval as the web shows it: whether this person may decide it, and the names around it. */
export const approvalView = (u: any, card: S.ApprovalRow) => approvalShown(u, cardFor(u, card));
const approvalShown = (u: any, a: S.ApprovalRow) => ({ ...a, similar: similarCovers(getTool(a.tool || '')), toolTitle: getTool(a.tool || '')?.title || null, personDoes: getTool(a.tool || '')?.personDoes?.(a.args) || null, canDecide: a.status === 'pending' && mayDecide(u, a), canTakeOver: a.status === 'pending' && S.getJob(a.job_id)?.user_id === u.id && !!getTool(a.tool || '')?.takeOver?.can(a.job_id), remember: offerAlways(u.id, a), place: offerPlace(u, a), assigneeName: assigneeName(a.assignee), decidedByName: a.decided_by ? getUserById(a.decided_by)?.name : null });

function assigneeName(p: string) {
  if (p.startsWith('user:')) return getUserById(p.slice(5))?.name || p;
  if (p.startsWith('role:')) return p.slice(5).replace(/_/g, ' ');
  if (p.startsWith('group:')) return p.slice(6);
  return p;
}

router.get('/jobs', (c) => {
  const u = c.get('user');
  const scope = c.req.query('scope') || 'mine';
  const desk = c.req.query('desk') || undefined;
  const limit = Number(c.req.query('limit') || 60);
  let rows: S.JobRow[];
  if (scope === 'running') rows = S.listJobs({ status: ['queued', 'running', 'waiting'], deskId: desk, limit: 200 }).filter((j) => canViewJob(u, j));
  else if (scope === 'desk' && desk) rows = S.listJobs({ deskId: desk, limit }).filter((j) => canViewJob(u, j));
  else if (scope === 'history') rows = S.listJobs({ status: ['done', 'failed', 'stopped'], limit: 300 }).filter((j) => canViewJob(u, j)).slice(0, limit);
  else rows = S.listJobs({ userId: u.id, limit });
  const counts = S.stepCounts(rows.map((j) => j.id));
  return c.json({
    jobs: rows.map((j) => ({ ...jobBrief(j), live: isLive(j.id), steps: counts.get(j.id) || 0, user_name: getUserById(j.user_id)?.name, user_name_ar: getUserById(j.user_id)?.name_ar })),
  });
});

function jobDetail(u: any, j: S.JobRow) {
  return {
    job: { ...jobBrief(j), prompt: j.prompt, final_text: j.final_text, live: isLive(j.id), user_name: getUserById(j.user_id)?.name, mandate: j.mandate, parent_job_id: j.parent_job_id ?? null },
    steps: S.listSteps(j.id),
    // The helpers this work asked for (stage 3C), each a job whose steps open on their own.
    helpers: S.listHelpers(j.id).map((h) => ({ id: h.id, title: h.title, status: h.status, data_class: h.data_class, call: h.parent_call, error: h.error, started_at: h.started_at, ended_at: h.ended_at })),
    citations: S.listCitations(j.id).map((c) => annotateCitation(u, c)),
    approvals: S.listApprovals('job_id = ?', j.id).map((a) => approvalView(u, a)),
    questions: S.listQuestions('job_id = ?', j.id).map((q) => ({ ...q, canAnswer: q.status === 'pending' && (j.user_id === u.id || can(u, 'admin')), canChange: q.status === 'assumed' && (j.user_id === u.id || can(u, 'admin')) })),
  };
}

/**
 * A piece of work, for reading. Its owner always; anyone else only with a reason to see it and clearance for
 * what it read (jobAccess), and that reading is written to the activity record. Otherwise the answer to send.
 */
function readJob(c: any, id: string | undefined): { job: S.JobRow; res?: undefined } | { job?: undefined; res: Response } {
  const u = c.get('user');
  const j = id ? S.getJob(id) : undefined;
  const access = j ? jobAccess(u, j) : null;
  if (!j || !access) return { res: c.json({ error: 'Job not found' }, 404) };
  if (access === 'class') return { res: c.json({ error: u.locale === 'ar' ? 'مستوى اطلاعك لا يغطي ما قرأه هذا العمل.' : 'Your clearance does not cover what this work read.' }, 403) };
  if (access === 'view') noteJobViewed(u, j);
  return { job: j };
}

router.get('/jobs/:id', (c) => {
  const r = readJob(c, c.req.param('id'));
  if (r.res) return r.res;
  return c.json(jobDetail(c.get('user'), r.job));
});

// The person's device timed the wait from the tap on Send to the first words; kept with the job for Proof.
router.post('/jobs/:id/seen', async (c) => {
  const u = c.get('user');
  const j = S.getJob(c.req.param('id'));
  if (!j || j.user_id !== u.id) return c.json({ error: 'Job not found' }, 404);
  const b = await c.req.json().catch(() => ({}));
  noteTap(j.id, Number(b.tap));
  return c.json({ ok: true });
});

router.post('/jobs/:id/stop', (c) => {
  const r = stopJob(c.get('user'), c.req.param('id'));
  return 'error' in r ? err(c, r as any) : c.json(r);
});

// What the model was shown and what it answered (server/agent/transcript.ts). The job's owner; an
// administrator or auditor only with clearance for the job's data class, and the viewing is recorded.
router.get('/jobs/:id/transcript', (c) => {
  const u = c.get('user');
  const r = readJob(c, c.req.param('id'));
  if (r.res) return r.res;
  const j = r.job;
  if (j.user_id !== u.id) {
    // The desk's people and an approver see the work and its proof, not what the model was shown.
    if (!(can(u, 'admin') || can(u, 'ledger.read'))) return c.json({ error: u.locale === 'ar' ? 'يقرأ ما عُرض على النموذج صاحب العمل، أو مسؤول أو مدقق.' : 'What the model was shown is read by the owner of the work, an administrator or an auditor.' }, 403);
    record({ actor: u.id, actorType: 'user', action: 'transcript.viewed', subject: j.id, jobId: j.id, summary: `${u.name} read what the model was shown in "${j.title}"` });
  }
  const events = listEvents(j.id);
  return c.json({ kept: j.events_kept ?? (events.length ? 'full' : 'none'), events, view: viewOf(events).messages });
});

router.get('/jobs/:id/proof', (c) => {
  const r = readJob(c, c.req.param('id'));
  if (r.res) return r.res;
  const j = r.job;
  const md = proofMarkdown(j);
  if (c.req.query('format') === 'md') {
    // Saved as a file: written in the activity record (issue 399), by the work's kind and class, never its title.
    const u = c.get('user');
    record({ actor: u.id, actorType: 'user', action: 'proof.downloaded', subject: j.id, jobId: j.id, summary: `${u.name} downloaded the proof of a piece of work`, data: { origin: j.origin, dataClass: j.data_class ?? null, own: j.user_id === u.id } });
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="proof-${j.id}.md"`);
    return c.body(md);
  }
  return c.json({ markdown: md });
});

const fmt = (iso?: string | null) => (iso ? iso.replace('T', ' ').slice(0, 19) + ' UTC' : '—');

export function proofMarkdown(j: S.JobRow) {
  const steps = S.listSteps(j.id);
  const cites = S.listCitations(j.id);
  const aps = S.listApprovals('job_id = ?', j.id);
  const qs = S.listQuestions('job_id = ?', j.id);
  const ledger = listLedger({ jobId: j.id, limit: 500 }) as any[];
  const chain = verifyChain();
  const who = getUserById(j.user_id);
  const secs = j.started_at && j.ended_at ? Math.round((Date.parse(j.ended_at) - Date.parse(j.started_at)) / 1000) : null;
  const models = [...new Set(steps.filter((s) => s.kind === 'model').map((s) => `${s.title.replace(/^(Using|Switched to) /, '')} (${s.detail})`))];
  const L: string[] = [];
  L.push(`# Proof of work: ${j.title}`, '');
  L.push(`- **Job:** ${j.id}`);
  L.push(`- **For:** ${who?.name || j.user_id}${who?.title ? `, ${who.title}` : ''}`);
  L.push(`- **Started:** ${fmt(j.started_at)} · **Ended:** ${fmt(j.ended_at)}${secs != null ? ` · ${secs}s` : ''}`);
  L.push(`- **Status:** ${j.status}${j.error ? ` (${j.error})` : ''}`);
  L.push(`- **Authority:** ${RUNG_LABEL[j.rung as Rung]?.en || j.rung}`);
  L.push(`- **Highest data class handled:** ${j.data_class}`);
  if (models.length) L.push(`- **Model:** ${models.join('; ')}`);
  const tm = j.usage?.timing;
  const s1 = (ms?: number) => (ms == null ? null : `${(ms / 1000).toFixed(1)} s`);
  const waits = tm ? [tm.first != null && `first words after ${s1(tm.first)}`, tm.answer != null && tm.answer !== tm.first && `the answer began after ${s1(tm.answer)}`, tm.done != null && `done after ${s1(tm.done)}`, tm.tap != null && `${s1(tm.tap)} from the tap on Send to the first words on the person’s screen`].filter(Boolean) : [];
  if (waits.length) L.push(`- **Speed:** ${waits.join(' · ')}`);
  L.push('', '## Request', '', j.prompt.split('\n').map((l) => `> ${l}`).join('\n'));
  const attached = j.thread_id ? S.listMessages(j.thread_id).find((m) => m.job_id === j.id && m.role === 'user')?.attachments : null;
  if (attached?.length) {
    L.push('', '## Attached', '');
    for (const a of attached) L.push(`- ${a.name} (${a.kind}${a.finalUrl ? `, ${a.finalUrl}` : ''}${a.libraryDoc ? ', from the Library' : ''}, ${a.classification})`);
  }
  if (j.plan?.steps?.length) {
    L.push('', '## Plan', '');
    j.plan.steps.forEach((s, i) => L.push(`${i + 1}. ${s.status === 'done' ? '[x]' : '[ ]'} ${s.text}`));
  }
  L.push('', '## Steps', '');
  steps.forEach((s, i) => {
    const src = s.citations?.length ? ` (sources ${s.citations.map((n) => `[${n}]`).join('')})` : '';
    L.push(`${i + 1}. **${s.title}** — ${s.status}${s.detail ? `: ${s.detail}` : ''}${src}`);
  });
  const helpers = S.listHelpers(j.id);
  if (helpers.length) {
    L.push('', '## Helpers', '', 'Each helper worked on one part of the request at the Watch rung (reading only), with no conversation of its own.', '');
    for (const h of helpers) {
      const hs = S.listSteps(h.id).filter((s) => s.kind === 'tool' || s.kind === 'error');
      const hc = S.listCitations(h.id).length;
      L.push(`- **${h.title}** (${h.id}) — ${h.status}${h.error ? ` (${h.error})` : ''} · ${h.data_class} · ${hs.length} step${hs.length === 1 ? '' : 's'} · ${hc} source${hc === 1 ? '' : 's'}`);
      for (const s of hs) L.push(`  - ${s.title} — ${s.status}${s.detail ? `: ${s.detail}` : ''}`);
    }
  }
  if (aps.length) {
    L.push('', '## Approvals', '');
    for (const a of aps) L.push(`- ${a.preview} — **${a.status}**${a.decided_by ? ` by ${getUserById(a.decided_by)?.name || a.decided_by}` : ''}${a.decided_at ? ` at ${fmt(a.decided_at)}` : ''}${a.note ? ` ("${a.note}")` : ''}. Reason asked: ${a.reason}`);
  }
  if (qs.length) {
    L.push('', '## Questions', '');
    for (const q of qs) L.push(`- ${q.question} — ${q.status === 'answered' ? `answered "${q.answer}"` : q.status}`);
  }
  if (cites.length) {
    L.push('', '## Sources', '');
    for (const c of cites) L.push(`[${c.n}] ${c.title}${c.version ? ` (v${c.version})` : ''}${c.locator ? ` · ${c.locator}` : ''}${c.classification ? ` · ${c.classification}` : ''}`);
  }
  if (j.final_text) L.push('', '## Answer', '', j.final_text);
  L.push('', '## Ledger entries', '');
  for (const e of ledger.slice().reverse()) L.push(`- #${e.seq} ${fmt(e.at)} · ${e.action} · ${e.summary} · \`${String(e.hash).slice(0, 16)}\``);
  L.push('', `Ledger chain check: ${chain.ok ? `intact (${chain.checked} entries)` : `BROKEN at entry ${chain.brokenAt}`}.`);
  return L.join('\n');
}

// ---- approvals & questions -----------------------------------------------------------------------------
router.get('/approvals', (c) => {
  const u = c.get('user');
  const status = c.req.query('status') || 'pending';
  const mine = (a: S.ApprovalRow) => principals(u).includes(a.assignee);
  // An administrator sees everyone's; of other people's work, only steps of work their clearance covers.
  const others = (a: S.ApprovalRow) => {
    const j = S.getJob(a.job_id);
    return !!j && canViewJob(u, j);
  };
  const rows = c.req.query('mine') === '1' || !can(u, 'admin') ? (status === 'pending' ? myApprovals(u) : S.listApprovals('status = ?', status).filter(mine)) : S.listApprovals('status = ?', status).filter((a) => mine(a) || others(a));
  return c.json({ approvals: rows.map((r) => (isAssignee(u, r) ? cardFor(u, r) : waitingOnly(r))).map((a) => ({ ...a, similar: similarCovers(getTool(a.tool || '')), toolTitle: getTool(a.tool || '')?.title || null, personDoes: getTool(a.tool || '')?.personDoes?.(a.args) || null, canDecide: a.status === 'pending' && mayDecide(u, a), remember: offerAlways(u.id, a), place: offerPlace(u, a), assigneeName: assigneeName(a.assignee), job: (() => { const j = S.getJob(a.job_id); return j && !('below' in a) ? jobBrief(j) : null; })() })) });
});

router.post('/approvals/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (b.decision !== 'approve' && b.decision !== 'reject' && b.decision !== 'takeover') return c.json({ error: 'decision must be approve, reject or takeover' }, 400);
  // Switching something on widens what Sullam may do: that card is answered at the computer it runs on (server/agent/ready.ts).
  if (b.decision === 'approve' && onPhone(c) && MAC_ONLY_TOOLS.has(S.getApproval(c.req.param('id'))?.tool || '')) return c.json(MAC_ONLY_ERROR, 403);
  // Sullam uses the screen only while the person is at the Mac (stage 16): its steps are approved there.
  // Declining works anywhere.
  if (b.decision !== 'reject' && onPhone(c) && SCREEN_TOOLS.has(S.getApproval(c.req.param('id'))?.tool || '')) return c.json({ ...MAC_ONLY_ERROR, error: 'Approve this at your Mac: Sullam uses the screen only while you are there. You can decline it here.' }, 403);
  const r = decideApproval(c.get('user'), c.req.param('id'), b.decision, b.note ? String(b.note).slice(0, 500) : undefined, !!b.applySimilar, b.edits, b.always === 'place' ? 'place' : !!b.always);
  return 'error' in r ? err(c, r as any) : c.json(r);
});

router.post('/questions/:id/answer', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const q = S.getQuestion(c.req.param('id'));
  const opt = q?.options.find((o) => o.id === b.optionId);
  const answer = String(opt?.label || b.answer || '').trim();
  if (!answer) return c.json({ error: 'Pick an option or type an answer.' }, 400);
  // A late answer (Sullam went on with its own) reaches the work too (tell.ts).
  const r = await answerAndTell(c.get('user'), c.req.param('id'), answer.slice(0, 1000), !!b.applySimilar);
  if ('error' in r) return err(c, r as any);
  return c.json(r);
});

router.get('/activity/summary', (c) => c.json(activitySummary(c.get('user'))));

// ---- "Always allow": the tools this person chose to stop being asked about ----------------------------
const ROW_TITLE: Record<string, { en: string; ar: string }> = {
  change_files: { en: 'Change files in shared folders', ar: 'تغيير الملفات في المجلدات المشتركة' },
  run_code: { en: 'Run code', ar: 'تشغيل الشيفرة' },
  web: { en: 'Use the web', ar: 'استخدام الويب' },
  connectors: { en: 'Use connected apps', ar: 'استخدام التطبيقات المتصلة' },
  send_outside: { en: 'Send anything outside', ar: 'إرسال أي شيء إلى الخارج' },
  browser_act: { en: 'Act on websites', ar: 'التصرف في المواقع' },
};
/** "on u.ae", "in Documents/Reports": the place a stored grant covers, in words. */
function placeLabel(userId: string, kind: string, scope: string) {
  if (kind === 'site') return { en: `on ${scope}`, ar: `على ${scope}` };
  const [gid, ...rest] = scope.split('/');
  const g = listGrants(userId).find((x) => x.id === gid);
  const shown = g ? [g.name, ...rest].filter(Boolean).join('/') : scope;
  return { en: `in ${shown}`, ar: `في ${shown}` };
}
const alwaysView = (userId: string) => ({
  ladder: ladderView(userId),
  // Tools allowed always, and tools or kinds of action allowed always in one place.
  tools: alwaysAllowed(userId)
    .filter((name) => !name.startsWith('@') || name.includes('#'))
    .map((name) => {
      const [base, rest] = name.split('#');
      const m = rest?.match(/^(site|folder):(.+)$/);
      const t = base.startsWith('@') ? null : grantTool(base);
      const title = base.startsWith('@') ? ROW_TITLE[base.slice(1)] || { en: base, ar: base } : t?.title || { en: base, ar: base };
      // A connector's tool is stored under its server's identity and shown under the name it has now.
      return { name: t && t.grant === base ? name.replace(base, t.name) : name, title, source: t?.source || null, available: base.startsWith('@') || !!t, ...(m ? { place: placeLabel(userId, m[1], m[2]) } : {}) };
    }),
});
router.get('/always', (c) => c.json(alwaysView(c.get('user').id)));

// How far Sullam goes in this person's own chats and tasks (server/agent/level.ts): Draft, or Act and report.
// Raised only at the computer Sullam runs on (server/phone/door.ts); lowered from anywhere.
const levelFor = (userId: string) => ({ ...levelView(userId), paused: reviewPaused(userId) });
router.get('/act/level', (c) => c.json(levelFor(c.get('user').id)));
router.put('/act/level', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (b?.level !== 'draft' && b?.level !== 'act') return c.json({ error: 'Choose draft or act.' }, 400);
  if (b.level === 'act' && !actOffered()) return c.json({ error: u.locale === 'ar' ? 'هذا المستوى غير متاح في مساحة العمل هذه.' : 'This level is not offered in this workspace.' }, 400);
  setActLevel(u.id, b.level as ActLevel);
  // Choosing "Act and report" again, at the computer, starts the second check afresh after it switched itself off.
  if (b.level === 'act') resumeReviews(u.id);
  record({ actor: u.id, actorType: 'user', action: 'act.level', subject: u.id, summary: `${u.name} set how far Sullam goes in their own work: ${b.level === 'act' ? RUNG_LABEL.act.en : RUNG_LABEL.draft.en}`, data: { level: b.level } });
  return c.json(levelFor(u.id));
});

// What Sullam never does itself, at any level (rules.ts NEVER): Settings shows the same list the code enforces.
router.get('/act/never', (c) => c.json({ never: NEVER.map(({ id, en, ar }) => ({ id, en, ar })) }));
// Off limits, in the person's own words (outbound.ts): read anywhere, changed at the computer Sullam runs on.
router.get('/act/offlimits', (c) => c.json({ lines: offLimitsOf(c.get('user').id), max: OFF_LIMITS_MAX, maxLine: OFF_LIMITS_LINE }));
router.put('/act/offlimits', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  let lines: string[];
  try {
    lines = setOffLimits(u.id, b?.lines);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  record({ actor: u.id, actorType: 'user', action: 'act.offlimits', subject: u.id, summary: `${u.name} set what is off limits for Sullam (${lines.length} line${lines.length === 1 ? '' : 's'})`, data: { count: lines.length } });
  return c.json({ lines, max: OFF_LIMITS_MAX, maxLine: OFF_LIMITS_LINE });
});

// The ready check (server/agent/ready.ts): what this installation has that a switch turns on, and its state
// for this person. Switching one on happens at the computer Sullam runs on (server/phone/door.ts).
const readyView = (u: Parameters<typeof capabilitiesFor>[0]) => ({ capabilities: capabilitiesFor(u), canSwitch: maySwitch(u) });
router.get('/ready', (c) => c.json(readyView(c.get('user'))));
router.post('/ready/:id', async (c) => {
  const u = c.get('user');
  const r = await switchOn(u, c.req.param('id'));
  return r.ok ? c.json({ ok: true, ...readyView(u) }) : c.json({ error: r.text, ...readyView(u) }, 409);
});

// What the second check decided (server/agent/reviewer.ts): for one piece of work, or this person's latest.
router.get('/reviews', (c) => {
  const u = c.get('user');
  const jobId = c.req.query('job');
  if (!jobId) return c.json({ reviews: reviewsOf(u.id, Number(c.req.query('limit')) || 100) });
  const r = readJob(c, jobId);
  if (r.res) return r.res;
  return c.json({ reviews: reviewsOfJob(jobId) });
});
// "Do it anyway": the person allows one step the second check refused. At the computer only (server/phone/door.ts).
// It counts once, for that same step, and Sullam is told in the conversation so the step is tried again.
router.post('/reviews/:id/overrule', async (c) => {
  const u = c.get('user');
  const before = getReview(c.req.param('id'));
  if (!before || before.user_id !== u.id) return c.json({ error: 'Not found' }, 404);
  const r = overrule(before.id, u);
  if (!r) return c.json({ error: u.locale === 'ar' ? 'هذه الخطوة لم تُرفض، أو سُمح بها من قبل.' : 'This step was not refused, or was already allowed.' }, 409);
  // Told in fixed words that name the tool only: nothing the step carried is repeated as the person's own words.
  const job = S.getJob(r.job_id);
  const tool = getTool(r.tool);
  let told = false;
  let jobId: string | null = null;
  if (job?.thread_id && S.getThread(job.thread_id)) {
    const ar = u.locale === 'ar';
    const name = (ar && tool?.title.ar) || tool?.title.en || r.tool;
    const prompt = ar ? `أسمح بالخطوة التي رفضها الفحص الثاني (${name}). نفّذها الآن كما حاولتها تمامًا، ثم أكمل.` : `I allow the step the second check refused (${name}). Do it now exactly as you tried it, then carry on.`;
    // When nothing could be told, the person can still say so themselves; the step is allowed either way.
    ({ told, jobId } = await tellWork(u, job.id, job.thread_id, job.title, prompt, true));
  }
  return c.json({ review: r, told, jobId });
});

// The organisation's rules (an administrator): a kind of action never done, or always asked about,
// optionally on one site, for everyone. They come before anyone's own "Always allow".
const ORG_TOOLS = ['@change_files', '@run_code', '@web', '@connectors', '@send_outside', '@browser_act'];
router.get('/tools/policy', (c) => c.json({ rules: orgRules(), canEdit: can(c.get('user'), 'admin'), rev: orgRulesRev() }));
router.put('/tools/policy', async (c) => {
  const u = c.get('user');
  if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can set the rules for everyone.' }, 403);
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!Array.isArray(b?.rules) || b.rules.length > 50) return c.json({ error: 'Send { rules: [...] } with at most 50 rules.' }, 400);
  const rules: OrgRule[] = [];
  for (const r of b.rules) {
    const tool = String(r?.tool || '');
    if (!ORG_TOOLS.includes(tool) && !getTool(tool)) return c.json({ error: `Unknown tool or kind of action: ${tool}.` }, 400);
    if (r?.effect !== 'deny' && r?.effect !== 'ask') return c.json({ error: 'Each rule is "deny" (never) or "ask" (always ask).' }, 400);
    const site = r?.site ? String(r.site).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') : '';
    if (site && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(site)) return c.json({ error: `"${r.site}" is not a site name like example.com.` }, 400);
    rules.push({ tool: getTool(tool)?.grant || tool, effect: r.effect, ...(site ? { site } : {}), ...(r?.note ? { note: String(r.note).slice(0, 200) } : {}) });
  }
  // The page sends the whole list back with the revision it was shown: a change someone made meanwhile is not overwritten.
  if (typeof b.rev === 'string') {
    if (!setOrgRulesIf(rules, b.rev))
      return c.json({ error: u.locale === 'ar' ? 'غيّر شخص آخر القواعد أثناء تعديلك. تعرض القائمة الآن تغييره؛ أعد تغييرك.' : 'Someone else changed the rules while you were editing. The list now shows their change; make yours again.', rules: orgRules(), canEdit: true, rev: orgRulesRev() }, 409);
  } else setOrgRules(rules);
  record({ actor: u.id, actorType: 'user', action: 'tools.policy', subject: 'tools', summary: `${u.name} set ${rules.length} rule${rules.length === 1 ? '' : 's'} for everyone: ${rules.map((r) => `${r.effect === 'deny' ? 'never' : 'always ask'} ${r.tool.replace(/^@/, '').replace(/_/g, ' ')}${r.site ? ` on ${r.site}` : ''}`).join('; ') || 'none'}`, data: { rules } });
  return c.json({ rules, canEdit: true, rev: orgRulesRev() });
});
// The ladder in Settings → Permissions: each row is "Ask every time" or "Always allow"; the person sets it
// for their own work. Reading shared folders and sending anything outside are fixed.
router.post('/always/ladder', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  const id = String(b?.id || '') as LadderId;
  if (!LADDER.includes(id) || (b?.state !== 'always' && b?.state !== 'ask')) return c.json({ error: 'Send { id, state: "always" | "ask" }.' }, 400);
  try {
    setLadder(u.id, id, b.state);
  } catch (e) {
    return c.json({ error: plainError(e, undefined, 'ladder') }, 400);
  }
  record({ actor: u.id, actorType: 'user', action: 'tool.always', subject: `@${id}`, summary: `${u.name} set “${id.replace(/_/g, ' ')}” to ${b.state === 'always' ? 'always allow' : 'ask every time'}`, data: { ladder: id, state: b.state } });
  return c.json(alwaysView(u.id));
});
// Only "Ask every time" is set here; "Always allow" is given on an approval card, with the action in view.
router.post('/always', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (typeof b?.tool !== 'string' || b.on !== false) return c.json({ error: 'Send { tool, on: false } to be asked again before that tool.' }, 400);
  const stored = storedGrant(u.id, b.tool);
  if (stored) {
    setAlwaysAllowed(u.id, stored, false);
    const title = grantTool(stored.split('#')[0])?.title.en || b.tool;
    record({ actor: u.id, actorType: 'user', action: 'tool.always', subject: b.tool, summary: `${u.name} asked Sullam to ask every time before ${title}`, data: { tool: b.tool, on: false } });
  }
  return c.json(alwaysView(u.id));
});
