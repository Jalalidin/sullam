// Upkeep: keeps Sullam within bounds on this computer and says plainly when something is wrong.
// - Trim: the step details (tool arguments and results) of work that ended more than 30 days ago are
//   cleared. Answers, reports, step titles, sources, undo data for file changes and the activity record
//   are kept. A switch in Settings → Overview turns it off.
// - Limits: the database file and this process's memory are measured. Past the memory limit, background
//   work (goals, watches, noticing) waits in line until memory is back under it; what the person asks
//   for still runs.
// - Concerns: goals that keep failing, a source a watch cannot read, connections that fail, the AI
//   model not answering, the phone link failing, the database growing fast or large, memory. Shown on
//   the Agent page; each new one is also one quiet notification, read again when it clears.
// Nothing here calls a model, and no sealed key is ever read: connections are checked by their status.
import { trimEvents } from '../agent/transcript.ts';
import fs from 'node:fs';
import path from 'node:path';
import { getUserById, listUsers } from '../auth.ts';
import { config } from '../config.ts';
import { all, db, get, getSetting, run, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { notify, settleNotices } from '../notify.ts';
import { can } from '../policy.ts';
import * as R from './store.ts';
import { phoneTrouble } from './telegram.ts';
import { localOf } from './when.ts';

const MB = 1024 * 1024;
const DAY = 86_400_000;
const env = process.env;
export const TRIM_DAYS = () => Math.max(1, Number(env.SULLAM_TRIM_DAYS) || 30);
const DB_WARN_MB = () => Math.max(1, Number(env.SULLAM_DB_WARN_MB) || 2048);
const GROWTH_WARN_MB = () => Math.max(1, Number(env.SULLAM_DB_GROWTH_MB) || 200);
const RSS_LIMIT_MB = () => Math.max(64, Number(env.SULLAM_RSS_LIMIT_MB) || 1536);
const TICK = () => Math.max(1000, Number(env.SULLAM_UPKEEP_TICK_MS) || 10 * 60_000);
/** Steps of files written, moved, copied or put in the Trash keep their result: it is what Undo needs. */
const KEEP_RESULT = ['write_file', 'move_file', 'copy_file', 'trash_file'];
/** Earlier versions of changed files (server/folders/tools.ts) are kept this long, then removed. */
const UNDO_KEEP_DAYS = () => Math.max(1, Number(env.SULLAM_UNDO_KEEP_DAYS) || 90);
/** Three failures in a row is a pattern, not bad luck. */
const IN_A_ROW = 3;

// ---- the switch ------------------------------------------------------------------------------------------
export interface UpkeepPrefs {
  trimSteps: boolean;
}
const PREFS = 'upkeep.prefs';
export const upkeepPrefs = (): UpkeepPrefs => ({ trimSteps: true, ...getSetting<Partial<UpkeepPrefs>>(PREFS, {}) });
export function setUpkeepPrefs(p: Partial<UpkeepPrefs>, by: string) {
  const next = { ...upkeepPrefs(), ...(typeof p.trimSteps === 'boolean' ? { trimSteps: p.trimSteps } : {}) };
  setSetting(PREFS, next);
  record({ actor: by, actorType: 'user', action: 'upkeep.changed', summary: next.trimSteps ? `Step details are trimmed after ${TRIM_DAYS()} days` : 'Step details are kept for good' });
  return next;
}

// ---- trimming --------------------------------------------------------------------------------------------
export interface TrimResult {
  at: string;
  steps: number;
  jobs: number;
  before: string;
}
const LAST = 'upkeep.lastTrim';
export const lastTrim = () => getSetting<TrimResult | null>(LAST, null);

// A step still holds detail when it has arguments, a result that is more than its one-line summary
// (except the undo data of file changes), or a long detail text.
const UNTRIMMED = `(s.args_json IS NOT NULL
  OR (s.result_json IS NOT NULL AND IFNULL(s.tool, '') NOT IN (${KEEP_RESULT.map(() => '?').join(',')})
      AND (CASE WHEN json_valid(s.result_json) THEN json_extract(s.result_json, '$.trimmed') END) IS NULL)
  OR length(s.detail) > 501)`;

/** Clears the details of steps in work that ended before the cut-off. Batched so nothing waits long. */
/** Removes earlier versions of changed files older than UNDO_KEEP_DAYS; Put it back then says Sullam no longer keeps it. */
export function sweepUndo(at = new Date()) {
  const dir = path.join(config.dataDir, 'folder-undo');
  const until = at.getTime() - UNDO_KEEP_DAYS() * DAY;
  let n = 0;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const p = path.join(dir, name);
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (st && st.mtimeMs < until) {
      fs.rmSync(p, { recursive: true, force: true });
      n++;
    }
  }
  return n;
}

export function trimSteps(at = new Date(), force = false): TrimResult | null {
  if (!force && !upkeepPrefs().trimSteps) return null;
  const before = new Date(at.getTime() - TRIM_DAYS() * DAY).toISOString();
  let steps = 0;
  const jobs = new Set<string>();
  for (let round = 0; round < 1000; round++) {
    const ids = all<{ id: string; job_id: string }>(
      `SELECT s.id, s.job_id FROM job_steps s JOIN jobs j ON j.id = s.job_id WHERE j.ended_at IS NOT NULL AND j.ended_at < ? AND ${UNTRIMMED} LIMIT 500`,
      before,
      ...KEEP_RESULT,
    );
    if (!ids.length) break;
    db.exec('BEGIN');
    try {
      for (const r of ids) {
        run(
          `UPDATE job_steps SET args_json = NULL,
             result_json = CASE
               WHEN IFNULL(tool, '') IN (${KEEP_RESULT.map(() => '?').join(',')}) THEN result_json
               WHEN result_json IS NULL THEN NULL
               WHEN NOT json_valid(result_json) THEN json_object('trimmed', 1)
               WHEN json_extract(result_json, '$.summary') IS NOT NULL THEN json_object('summary', json_extract(result_json, '$.summary'), 'trimmed', 1)
               ELSE json_object('trimmed', 1) END,
             detail = CASE WHEN length(detail) > 501 THEN substr(detail, 1, 500) || '…' ELSE detail END
           WHERE id = ?`,
          ...KEEP_RESULT,
          r.id,
        );
        jobs.add(r.job_id);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    steps += ids.length;
  }
  // What the model was shown in that work is cut to an outline at the same age (server/agent/transcript.ts).
  const transcripts = trimEvents(before);
  sweepUndo(at);
  const result = { at: at.toISOString(), steps, jobs: jobs.size, before, transcripts };
  setSetting(LAST, result);
  if (steps || transcripts)
    record({ actor: 'agent:upkeep', actorType: 'agent', action: 'upkeep.trimmed', summary: `Cleared the details of ${steps} step${steps === 1 ? '' : 's'} in ${jobs.size} finished job${jobs.size === 1 ? '' : 's'} older than ${TRIM_DAYS()} days${transcripts ? `, and cut ${transcripts} record${transcripts === 1 ? '' : 's'} of what the model was shown to an outline` : ''}`, data: { steps, jobs: jobs.size, before, transcripts } });
  return result;
}

// ---- measuring -------------------------------------------------------------------------------------------
const dbFile = path.join(config.dataDir, 'sullam.db');
const sizeOf = (f: string) => {
  try {
    return fs.statSync(f).size;
  } catch {
    return 0;
  }
};
/** The database with its write-ahead log: what it takes on disk. */
export const dbBytes = () => sizeOf(dbFile) + sizeOf(`${dbFile}-wal`);
/** Space SQLite holds for reuse inside the file. */
const freeBytes = () => {
  const n = get<{ n: number }>('PRAGMA freelist_count')?.n ?? 0;
  const page = get<{ page_size: number }>('PRAGMA page_size')?.page_size ?? 4096;
  return n * page;
};

const SIZES = 'upkeep.sizes';
interface Sample {
  day: string;
  bytes: number;
}
/** One sample a day, the last 14 days. */
function sample(at: Date) {
  const day = localOf(at).date;
  const list = getSetting<Sample[]>(SIZES, []).filter((s) => s.day !== day);
  list.push({ day, bytes: dbBytes() });
  setSetting(SIZES, list.slice(-14));
}
/** Growth over the last day measured, in bytes; null with fewer than two samples. */
function growth(): number | null {
  const list = getSetting<Sample[]>(SIZES, []);
  if (list.length < 2) return null;
  return list[list.length - 1].bytes - list[list.length - 2].bytes;
}

// Memory: on above the limit, off again below 85% of it, so it does not flap.
let pressure = false;
let rssNow = 0;
export function measureMemory() {
  rssNow = process.memoryUsage.rss();
  const limit = RSS_LIMIT_MB() * MB;
  if (!pressure && rssNow > limit) {
    pressure = true;
    record({ actor: 'agent:upkeep', actorType: 'agent', action: 'upkeep.memory', summary: `Memory at ${Math.round(rssNow / MB)} MB, over ${RSS_LIMIT_MB()} MB: background work waits`, data: { rss: rssNow } });
  } else if (pressure && rssNow < limit * 0.85) pressure = false;
  return pressure;
}
/** True while background work should wait. */
export const underPressure = () => pressure;

export function storageView() {
  return {
    dbBytes: dbBytes(),
    freeBytes: freeBytes(),
    warnBytes: DB_WARN_MB() * MB,
    growthBytes: growth(),
    rssBytes: rssNow || process.memoryUsage.rss(),
    rssLimitBytes: RSS_LIMIT_MB() * MB,
    pressure,
    trimDays: TRIM_DAYS(),
    prefs: upkeepPrefs(),
    lastTrim: lastTrim(),
    waiting: all<{ n: number }>("SELECT COUNT(*) AS n FROM job_steps s JOIN jobs j ON j.id = s.job_id WHERE j.ended_at IS NOT NULL AND j.ended_at < ? AND " + UNTRIMMED, new Date(Date.now() - TRIM_DAYS() * DAY).toISOString(), ...KEEP_RESULT)[0]?.n ?? 0,
  };
}

// ---- concerns --------------------------------------------------------------------------------------------
export type ConcernKind = 'goal' | 'watch' | 'connection' | 'tool' | 'model' | 'phone' | 'storage' | 'growth' | 'memory';
export interface Concern {
  key: string;
  kind: ConcernKind;
  id?: string;
  name?: string;
  message?: string;
  n?: number;
  since?: string;
}
/** Keys and tokens that an error message may carry never reach the page or a notification. */
export const maskSecrets = (s: string) =>
  s
    .replace(/\bpk_[A-Za-z0-9_\-]+/g, 'pk_***')
    .replace(/\b(sk|xai|rk)-[A-Za-z0-9_\-]{8,}/g, '$1-***')
    .replace(/\bAIza[0-9A-Za-z_\-]{20,}/g, 'AIza***')
    .replace(/\b(gh[pousr]_|xox[abprs]-|glpat-)[A-Za-z0-9_\-]{8,}/g, '$1***')
    .replace(/\b\d{5,}:[A-Za-z0-9_\-]{30,}\b/g, '***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]{8,}/gi, '$1 ***')
    .replace(/\b(api[_-]?key|access[_-]?token|token|secret|password|key)=([^&\s"']+)/gi, '$1=***')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi, '$1');
const clip = (s: unknown, n = 200) =>
  maskSecrets(String(s ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
const statusOf = (raw: string | null) => {
  try {
    return raw ? (JSON.parse(raw) as { ok?: boolean; message?: string; at?: string }) : null;
  } catch {
    return null;
  }
};

/** What is wrong for this person now, most pressing first. */
export function concernsFor(userId: string, at = new Date()): Concern[] {
  const user = getUserById(userId);
  if (!user) return [];
  const out: Concern[] = [];
  // The AI model: the last three pieces of work in the last six hours all failed.
  const recent = all<{ status: string; error: string | null; ended_at: string }>(
    "SELECT status, error, ended_at FROM jobs WHERE user_id = ? AND status IN ('done', 'failed') AND ended_at > ? ORDER BY ended_at DESC LIMIT ?",
    userId,
    new Date(at.getTime() - 6 * 3_600_000).toISOString(),
    IN_A_ROW,
  );
  if (recent.length === IN_A_ROW && recent.every((j) => j.status === 'failed')) out.push({ key: 'model', kind: 'model', message: clip(recent[0].error), n: IN_A_ROW, since: recent[IN_A_ROW - 1].ended_at });
  // Goals that failed three times in a row, and watches that cannot read their source.
  for (const g of R.listGoals(userId).filter((x) => x.status === 'on')) {
    const last = all<{ status: string; note_json: string | null; ended_at: string }>("SELECT status, note_json, ended_at FROM resident_tickets WHERE goal_id = ? AND status IN ('done', 'quiet', 'failed') ORDER BY created_at DESC LIMIT ?", g.id, IN_A_ROW);
    if (last.length === IN_A_ROW && last.every((t) => t.status === 'failed')) out.push({ key: `goal:${g.id}`, kind: 'goal', id: g.id, name: g.title, n: IN_A_ROW, since: last[IN_A_ROW - 1].ended_at });
    const w = g.watch ? R.watchState(g.id) : null;
    if (w?.error) out.push({ key: `watch:${g.id}`, kind: 'watch', id: g.id, name: g.title, message: clip(w.error), since: w.checked_at || undefined });
  }
  // Connections: the person's own AI accounts, and for whoever looks after this computer, the shared ones
  // and outside tool servers. Only the status column is read.
  const admin = can(user, 'admin');
  const conns = all<{ id: string; name: string; status_json: string | null; owner: string | null }>(
    `SELECT id, name, status_json, owner FROM connections WHERE enabled = 1 AND (owner = ?${admin ? ' OR owner IS NULL' : ''})`,
    userId,
  );
  for (const c of conns) {
    const s = statusOf(c.status_json);
    if (s && s.ok === false) out.push({ key: `connection:${c.id}`, kind: 'connection', id: c.id, name: c.name, message: clip(s.message), since: s.at });
  }
  if (admin)
    for (const m of all<{ id: string; name: string; status_json: string | null }>('SELECT id, name, status_json FROM mcp_servers WHERE enabled = 1')) {
      const s = statusOf(m.status_json);
      if (s && s.ok === false) out.push({ key: `tool:${m.id}`, kind: 'tool', id: m.id, name: m.name, message: clip(s.message), since: s.at });
    }
  // The phone link.
  const p = phoneTrouble(userId);
  if (p) out.push({ key: 'phone', kind: 'phone', message: clip(p.message), n: p.n, since: p.since });
  // This computer: storage and memory, for whoever looks after it.
  if (admin) {
    const bytes = dbBytes();
    if (bytes > DB_WARN_MB() * MB) out.push({ key: 'storage', kind: 'storage', n: Math.round(bytes / MB) });
    const g = growth();
    if (g != null && g > GROWTH_WARN_MB() * MB) out.push({ key: 'growth', kind: 'growth', n: Math.round(g / MB) });
    if (pressure) out.push({ key: 'memory', kind: 'memory', n: Math.round(rssNow / MB) });
  }
  return out;
}

// One quiet notification per new concern; read again once it clears.
const OPEN = (userId: string) => `upkeep.concerns.${userId}`;
const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
function concernText(userId: string, c: Concern): { title: string; body: string } {
  const A = ar(userId);
  const name = c.name || '';
  switch (c.kind) {
    case 'model':
      return { title: A ? 'نموذج الذكاء الاصطناعي لا يجيب' : 'Your AI model is not answering', body: c.message || '' };
    case 'goal':
      return { title: A ? `«${name}» فشل ${c.n} مرات متتالية` : `“${name}” failed ${c.n} times in a row`, body: '' };
    case 'watch':
      return { title: A ? `«${name}» لا يستطيع قراءة مصدره` : `“${name}” cannot read its source`, body: c.message || '' };
    case 'connection':
      return { title: A ? `${name} لا يستجيب` : `${name} is not answering`, body: c.message || '' };
    case 'tool':
      return { title: A ? `أداة «${name}» لا تستجيب` : `The tool “${name}” is not answering`, body: c.message || '' };
    case 'phone':
      return { title: A ? 'تعذّر الوصول إلى تيليجرام' : 'Sullam cannot reach Telegram', body: c.message || '' };
    case 'storage':
      return { title: A ? `قاعدة البيانات بلغت ${c.n} م.ب` : `The database is ${c.n} MB`, body: '' };
    case 'growth':
      return { title: A ? `قاعدة البيانات زادت ${c.n} م.ب في يوم` : `The database grew ${c.n} MB in a day`, body: '' };
    case 'memory':
      return { title: A ? 'الذاكرة مرتفعة؛ العمل في الخلفية ينتظر' : 'Memory is high; background work waits', body: '' };
  }
}
export function noticeConcerns(userId: string, at = new Date()) {
  const now = concernsFor(userId, at);
  const before = new Set(getSetting<string[]>(OPEN(userId), []));
  const keys = now.map((c) => c.key);
  for (const c of now) {
    if (before.has(c.key)) continue;
    const { title, body } = concernText(userId, c);
    notify(`user:${userId}`, { kind: 'agent.concern', title, body, href: '#/agent', attention: false, push: false, data: { concern: `${userId}|${c.key}` } });
  }
  for (const k of before) if (!keys.includes(k)) settleNotices('agent.concern', 'concern', `${userId}|${k}`);
  setSetting(OPEN(userId), keys);
  return now;
}

// ---- the clock -------------------------------------------------------------------------------------------
let timer: ReturnType<typeof setInterval> | null = null;
let first: ReturnType<typeof setTimeout> | null = null;
let memTimer: ReturnType<typeof setInterval> | null = null;
const TRIM_EVERY = 6 * 3_600_000;
const TRIMMED_AT = 'upkeep.trimmedAt';

/** One pass: measure, trim at most every six hours, and look for concerns for everyone. */
export function upkeepTick(at = new Date()) {
  measureMemory();
  sample(at);
  const lastAt = getSetting<string | null>(TRIMMED_AT, null);
  if (!lastAt || at.getTime() - Date.parse(lastAt) >= TRIM_EVERY) {
    setSetting(TRIMMED_AT, at.toISOString());
    try {
      trimSteps(at);
    } catch (e) {
      console.warn('[agent] trim', (e as Error).message);
    }
  }
  for (const u of listUsers()) {
    try {
      noticeConcerns(u.id, at);
    } catch (e) {
      console.warn('[agent] concerns', (e as Error).message);
    }
  }
}

export function startUpkeep() {
  if (timer) return;
  measureMemory();
  memTimer = setInterval(measureMemory, 60_000);
  memTimer.unref?.();
  // A minute after start, so opening the app stays quick.
  first = setTimeout(() => upkeepTick(), Math.min(60_000, TICK()));
  first.unref?.();
  timer = setInterval(() => upkeepTick(), TICK());
  timer.unref?.();
}
export function stopUpkeep() {
  if (timer) clearInterval(timer);
  if (first) clearTimeout(first);
  if (memTimer) clearInterval(memTimer);
  timer = first = memTimer = null;
}
