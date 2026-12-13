// Watchers: what a goal keeps an eye on between runs. A folder watcher notes the files in a folder the
// person shared; a tool watcher calls a reading tool (a connection's mail, calendar or anything else that
// only reads). Each compares what it sees with last time and asks the router for a ticket when something
// is new. The first look only notes what is there: what existed before the goal is not news.
//
// What a look finds is written down (events.ts) in the same transaction as what it saw, and only then is
// work asked for. When the router refuses (paused, today's limit, already working on it), the items wait
// with the reason and are offered again on the next tick: nothing a watch found is lost (round 19).
import crypto from 'node:crypto';
import path from 'node:path';
import { getUserById } from '../auth.ts';
import { getGrant, listGrants } from '../folders/store.ts';
import { inside, walk } from '../folders/access.ts';
import { getTool, listTools, type ToolDef } from '../agent/tools.ts';
import * as R from './store.ts';
import { submit } from './router.ts';
import type { GoalRow, Watch } from './types.ts';
import { underPressure } from './upkeep.ts';
import { tx } from '../db.ts';
import * as E from './events.ts';
import { onSettled } from './worker.ts';
import { LEVEL_WORDS, RANK, ROUTE, sortItems, sortingFor } from './sort.ts';
import type { Level } from './events.ts';

// A run on what a watch found has ended: its items are marked worked, failed, or waiting again.
onSettled((t) => {
  if (t.source === 'watch') E.settleTicket(t);
});

const MAX_FILES = 5000;
const MAX_ITEMS = 500;
const DEFAULT_MINUTES = { folder: 5, tool: 10 } as const;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

export interface Seen {
  news: { key: string; text: string }[]; // what is new, one line each, for the worker to read
  state: unknown; // what to compare with next time
  label: string; // "Reports", "Inbox (Mail)"
}
/** Items handed to one piece of work at most; the rest wait for the next. */
const PER_TICKET = 40;

// ---- folders -------------------------------------------------------------------------------------------
function lookFolder(g: GoalRow, w: Extract<Watch, { kind: 'folder' }>, before: Record<string, string> | null): Seen {
  const grant = getGrant(g.user_id, w.grantId);
  if (!grant) throw new Error('The folder is no longer shared with Sullam');
  const base = path.resolve(grant.path, w.sub || '.');
  if (base !== grant.path && !inside(base, grant.path)) throw new Error('That folder is outside the shared one');
  const files: Record<string, string> = {};
  let n = 0;
  walk(
    [base],
    (e) => {
      if (e.dir) return;
      files[path.relative(base, e.abs).split(path.sep).join('/')] = `${Math.round(e.mtime)}:${e.size}`;
      return ++n < MAX_FILES;
    },
    { maxEntries: MAX_FILES * 2, ms: 3000 },
  );
  const label = w.sub ? `${grant.name}/${w.sub}` : grant.name;
  if (!before) return { news: [], state: files, label };
  const news: Seen['news'] = [];
  for (const [rel, sig] of Object.entries(files)) {
    if (!(rel in before)) news.push({ key: `file:${rel}`, text: `New: ${label}/${rel}` });
    else if (before[rel] !== sig) news.push({ key: `file:${rel}`, text: `Changed: ${label}/${rel}` });
  }
  return { news, state: files, label };
}

// ---- reading tools -------------------------------------------------------------------------------------
/** Tools a goal may watch: they only read, and they need nothing filled in beyond what the goal gives. */
export function watchable(t: ToolDef) {
  return t.risk === 'read' && (t.source === 'mcp' || t.source === 'module' || t.source === 'core' || t.source === 'personal');
}

/** The items in a tool's answer: a list in its data when it has one, otherwise its lines. */
function itemsOf(r: { content: string; data?: any }): string[] {
  const d = r.data;
  const list = Array.isArray(d) ? d : d && typeof d === 'object' ? Object.values(d).find(Array.isArray) : null;
  if (Array.isArray(list) && list.length) return list.slice(0, MAX_ITEMS).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  // An answer from a connection starts with a line saying where it came from; that line is not an item.
  const body = r.content.replace(/^Result from [^\n]*\n/, '');
  return body
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 3)
    .slice(0, MAX_ITEMS);
}

const keyOf = (item: string) => {
  try {
    const o = JSON.parse(item);
    const id = o && typeof o === 'object' ? (o.id ?? o.uid ?? o.messageId ?? o.message_id ?? o.eventId ?? o.event_id) : undefined;
    if (id != null) return `id:${id}`;
  } catch {
    /* plain text */
  }
  return hash(item);
};

async function lookTool(g: GoalRow, w: Extract<Watch, { kind: 'tool' }>, before: string[] | null): Promise<Seen> {
  const user = getUserById(g.user_id);
  if (!user) throw new Error('Unknown person');
  const def = getTool(w.tool);
  if (!def) throw new Error('That connection is not available now');
  if (!watchable(def)) throw new Error('Only tools that read can be watched');
  if (def.available && !def.available()) throw new Error('That connection is not available now');
  const ctx = { user, touchClass: () => {}, cite: () => 0, signal: AbortSignal.timeout(60_000) };
  const args = w.args || {};
  const denied = def.guard?.(args, ctx);
  if (denied) throw new Error(denied);
  const r = await def.handler(args, ctx);
  if (r.isError) throw new Error(clip(r.summary || r.content, 200));
  const items = itemsOf(r);
  const keys = items.map(keyOf);
  const label = w.label || def.title.en;
  if (!before) return { news: [], state: keys, label };
  const had = new Set(before);
  const news = items.flatMap((x, i) => (had.has(keys[i]) ? [] : [{ key: keys[i], text: clip(x.replace(/\s+/g, ' '), 400) }]));
  // Keep what was seen before too, so an item that drops off one answer and comes back is not news again.
  return { news, state: [...new Set([...keys, ...before])].slice(0, MAX_ITEMS * 2), label };
}

// ---- running them --------------------------------------------------------------------------------------
const busy = new Set<string>();

/** Looks once at what a goal watches; writes down what is new, then offers it for work. */
export async function check(g: GoalRow): Promise<{ news: number; error?: string; ticket?: string }> {
  const w = g.watch;
  if (!w || busy.has(g.id)) return { news: 0 };
  busy.add(g.id);
  let n = 0;
  try {
    const prev = R.watchState(g.id);
    const before = prev?.state ?? null;
    let seen: Seen;
    try {
      seen = w.kind === 'folder' ? lookFolder(g, w, before) : await lookTool(g, w, before);
    } catch (e) {
      const msg = (e as Error).message;
      R.watchFailed(g.id, msg);
      // The same failure every few minutes is one line in the log, not one per look.
      if (prev?.error !== msg.slice(0, 300)) E.logDecision({ userId: g.user_id, kind: 'look', subject: g.id, decision: 'failed', reason: msg.slice(0, 300), data: { label: g.title } });
      return { news: 0, error: msg };
    }
    n = seen.news.length;
    // What is new and what was seen, together: if anything after this fails, the items are still there.
    tx(() => {
      for (const item of seen.news) E.found({ userId: g.user_id, goalId: g.id, source: w.kind, key: item.key, text: item.text });
      R.saveWatchState(g.id, seen.state, null);
    });
    if (n) E.logDecision({ userId: g.user_id, kind: 'look', subject: g.id, decision: 'found', reason: `${n} new in ${seen.label}`, data: { count: n, label: seen.label } });
    const r = await offer(g, seen.label);
    return { news: n, ...(r ? { ticket: r } : {}) };
  } finally {
    busy.delete(g.id);
  }
}

/** Asks for work on what a goal's watch found and nothing has yet. Refused, the items wait with the reason.
 *  A goal that sorts first (sort.ts) has its new items sorted: with sorting on, only "now" and "today" start
 *  work, "later" waits for the brief and "nothing" is set aside; in shadow, every item is worked as before and
 *  the log says what sorting would have done. */
export async function offer(g: GoalRow, label?: string): Promise<string | undefined> {
  const w = g.watch;
  if (!w || offering.has(g.id)) return undefined;
  offering.add(g.id);
  try {
    let items = E.waiting(g.id);
    if (!items.length) return undefined;
    const mode = sortingFor(g);
    if (mode !== 'off') {
      const fresh = items.filter((e) => !e.sorted_at);
      if (fresh.length) {
        const sorted = await sortItems(g, fresh);
        const at = new Date().toISOString();
        for (const x of sorted) {
          const route = mode === 'on' ? ROUTE[x.level] : `would be ${ROUTE[x.level]}`;
          const status = mode === 'on' && x.level === 'later' ? 'later' : mode === 'on' && x.level === 'nothing' ? 'set_aside' : undefined;
          E.setEvent(x.id, { level: x.level, why: x.why, facts: x.facts, sorted_at: at, route, night: x.night ? 1 : 0, ...(status ? { status } : {}) });
          E.logDecision({ userId: g.user_id, kind: 'sort', subject: x.id, decision: mode === 'on' ? x.level : `would be ${x.level}`, reason: x.why, data: { goal: g.id, mode, floor: x.floor, night: x.night, form: x.form, facts: x.facts } });
        }
        items = E.waiting(g.id);
      }
      // With sorting on, only what was sorted starts work; the rest is sorted on the next offer.
      if (mode === 'on') items = items.filter((e) => e.sorted_at).sort((a, b) => RANK[(b.level || 'today') as Level] - RANK[(a.level || 'today') as Level] || (a.first_seen < b.first_seen ? -1 : 1));
      if (!items.length) return undefined;
    }
    const take = items.slice(0, PER_TICKET);
    const more = items.length - take.length;
    const where = label || (w.kind === 'tool' ? w.label : w.sub) || (w.kind === 'folder' ? 'the folder' : 'the connection');
    const n = take.length;
    const why = w.kind === 'folder' ? `${n} new or changed file${n === 1 ? '' : 's'} in ${where}` : `${n} new item${n === 1 ? '' : 's'} in ${where}`;
    // With sorting on, each line carries its level and why, for the worker to read.
    const line = (e: E.EventRow) => (mode === 'on' && e.level && e.why ? `${e.text}\n  (${LEVEL_WORDS[e.level].en}: ${e.why})` : e.text);
    const found = take.map(line).join('\n') + (more > 0 ? `\n… and ${more} more, waiting for the next run` : '');
    const top = mode === 'on' ? take.reduce<Level>((m, e) => (RANK[(e.level || 'today') as Level] > RANK[m] ? ((e.level || 'today') as Level) : m), 'today') : null;
    const night = mode === 'on' && take.some((e) => e.level === 'now' && !!e.night);
    const mandate = { events: take.map((e) => e.id), ...(top === 'now' || top === 'today' ? { level: top } : {}), ...(night ? { night: true } : {}) };
    const r = submit({ userId: g.user_id, source: 'watch', goal: g, why, found, extra: mandate });
    if ('ticket' in r) {
      E.queue(take.map((e) => e.id), r.ticket.id);
      return r.ticket.id;
    }
    if (E.hold(take.map((e) => e.id), r.skipped.en)) E.logDecision({ userId: g.user_id, kind: 'look', subject: g.id, decision: 'waiting', reason: r.skipped.en, data: { count: items.length } });
  } catch (e) {
    console.warn('[agent] offer', (e as Error).message);
  } finally {
    offering.delete(g.id);
  }
  return undefined;
}
const offering = new Set<string>();

const due = (g: GoalRow, at: number) => {
  const st = R.watchState(g.id);
  const every = Math.max(1, g.watch?.minutes || DEFAULT_MINUTES[g.watch!.kind]) * 60_000;
  return !st?.checked_at || at - Date.parse(st.checked_at) >= every;
};

/** Every goal that watches something and is due for a look. */
export async function tick(at = Date.now()) {
  // Memory is over its limit: watches wait for the next tick.
  if (underPressure()) return;
  for (const g of R.liveGoals()) {
    if (!g.watch || R.isPaused(g.user_id)) continue;
    if (due(g, at)) await check(g);
    // Not due for a look, but items wait from before (paused, today's limit, a run still going): offer them.
    else if (!busy.has(g.id) && !R.openTicketFor(g.id) && E.hasWaiting(g.id)) await offer(g);
  }
}

let timer: NodeJS.Timeout | null = null;
export function startWatchers() {
  stopWatchers();
  timer = setInterval(() => void tick().catch((e) => console.warn('[agent] watchers', (e as Error).message)), Math.max(1000, Number(process.env.SULLAM_WATCH_TICK_MS || 60_000)));
  timer.unref();
}
export function stopWatchers() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** What this person could watch: their shared folders, and the reading tools of their connections. */
export function sources(userId: string) {
  const kindOf = (t: ToolDef): 'mail' | 'calendar' | 'other' => {
    const s = `${t.name} ${t.title.en}`.toLowerCase();
    if (/mail|inbox|message/.test(s)) return 'mail';
    if (/calendar|event|meeting|agenda/.test(s)) return 'calendar';
    return 'other';
  };
  const needsNothing = (t: ToolDef) => !(t.parameters?.required || []).length;
  return {
    folders: listGrants(userId).map((g) => ({ id: g.id, name: g.name })),
    // Connections, and the person's own apps on this Mac that they switched on (calendar, reminders, mail).
    tools: listTools((t) => watchable(t) && (t.source === 'mcp' || t.source === 'personal') && needsNothing(t) && (t.source !== 'personal' || !t.usable || (() => { const u = getUserById(userId); return !!u && t.usable!(u); })())).map((t) => ({ name: t.name, title: t.title, kind: kindOf(t) })),
  };
}

/** A clean Watch, or an error saying what is wrong. */
export function readWatch(raw: any, userId: string): Watch | null | string {
  if (raw == null || raw === false) return null;
  const minutes = raw.minutes == null ? undefined : Math.min(1440, Math.max(1, Math.round(Number(raw.minutes)) || 0)) || undefined;
  if (raw.kind === 'folder') {
    if (!getGrant(userId, String(raw.grantId || ''))) return 'Pick a folder you shared with Sullam';
    const sub = typeof raw.sub === 'string' && raw.sub.trim() ? raw.sub.trim().replace(/^\/+|\/+$/g, '') : undefined;
    if (sub && sub.split('/').some((p: string) => p === '..' || p.startsWith('.'))) return 'That folder name is not allowed';
    return { kind: 'folder', grantId: String(raw.grantId), ...(sub ? { sub } : {}), ...(minutes ? { minutes } : {}) };
  }
  if (raw.kind === 'tool') {
    const t = getTool(String(raw.tool || ''));
    if (!t || !watchable(t)) return 'Pick something that only reads';
    const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? raw.args : undefined;
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 60) : undefined;
    return { kind: 'tool', tool: t.name, ...(args ? { args } : {}), ...(minutes ? { minutes } : {}), ...(label ? { label } : {}) };
  }
  return 'kind must be folder or tool';
}
