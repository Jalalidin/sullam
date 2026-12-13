// Where a web address came from (stage 13). Once a conversation has read outside text, a page or an email
// can tell Sullam to open an address it builds itself, with what it read tucked inside: reading that page
// would carry it out. So, there, an address opens without asking only when it came from the person (an
// address or a site they wrote), or Sullam saw it in what a tool returned (a search result, a link on a
// page): those existed before, so they cannot hold anything Sullam read. Anything else waits for the person.
import { all, get, registerMigration, run } from '../db.ts';
import * as S from './store.ts';
import { requestFromOutside } from './outside.ts';

registerMigration(
  '150_known_addresses',
  `CREATE TABLE known_addresses (job_id TEXT NOT NULL, thread_id TEXT, url TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (job_id, url));
CREATE INDEX known_addresses_thread ON known_addresses(thread_id, url);`,
);

const URL_RE = /\bhttps?:\/\/[^\s"'<>()[\]{}`]+/gi;

/** One form for an address: lower-case scheme and host, no "www.", no fragment, no trailing slash or punctuation. */
/**
 * The mail address in a sender or recipient written as "Name <address>": the last part in angle brackets,
 * since a display name may itself hold an address in brackets ("CFO <a@b>" <c@d> is from c@d), as Mail on
 * the Mac and the mail reader write it. Lower case; the whole text when there are no brackets.
 */
export function mailAddress(from: string): string {
  const all = [...String(from || '').matchAll(/<([^<>]+)>/g)];
  return (all.length ? all[all.length - 1][1] : String(from || '')).trim().toLowerCase();
}

export function addressKey(raw: string): string | null {
  const s = String(raw || '')
    .trim()
    .replace(/[.,;:!?'"»”’]+$/, '');
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const p = u.pathname.replace(/\/+$/, '');
    return `${host}${u.port ? `:${u.port}` : ''}${p}${u.search}`;
  } catch {
    return null;
  }
}
const hostKey = (raw: string) => {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/**
 * One form for a document's address on another kind of server (docs://handbook, file:///notes/a.md): its
 * scheme in lower case, no fragment or trailing slash. Web addresses use addressKey.
 */
export function uriKey(raw: string): string | null {
  const s = String(raw || '')
    .trim()
    .replace(/[.,;:!?'"»”’]+$/, '');
  const m = /^([a-z][a-z0-9+.-]{1,31}):(\S+)$/i.exec(s);
  if (!m || /^(https?|javascript|data|vbscript|blob)$/i.test(m[1])) return null;
  const rest = m[2].replace(/#.*$/, '').replace(/\/+$/, '');
  return rest ? `${m[1].toLowerCase()}:${rest}` : null;
}
// Addresses with any scheme written out in text ("docs://handbook"); web ones keep their own form.
const ANY_RE = /\b[a-z][a-z0-9+.-]{1,31}:\/\/[^\s"'<>()[\]{}`]+/gi;
const keyOf = (raw: string) => addressKey(raw) ?? uriKey(raw);

export const addressesIn = (text: string) => [...new Set((String(text || '').match(ANY_RE) || []).map(keyOf).filter((x): x is string => !!x))];

/** Remembers the addresses a tool's answer showed, leaving out the ones the call itself was given. */
export function noteAddresses(job: { id: string; thread_id?: string | null }, text: string, args: unknown) {
  const given = new Set(addressesIn(JSON.stringify(args ?? '')));
  const at = new Date().toISOString();
  let n = 0;
  for (const k of addressesIn(text)) {
    if (given.has(k)) continue;
    run('INSERT OR IGNORE INTO known_addresses (job_id, thread_id, url, at) VALUES (?, ?, ?, ?)', job.id, job.thread_id ?? null, k, at);
    if (++n >= 300) break;
  }
}

/** A conversation and the ones it was branched from. */
function threadLine(threadId: string) {
  const ids = [threadId];
  for (let i = 0; i < 4; i++) {
    const up = get<{ parent_id: string | null }>('SELECT parent_id FROM threads WHERE id = ?', ids[ids.length - 1])?.parent_id;
    if (!up || ids.includes(up)) break;
    ids.push(up);
  }
  return ids;
}
/** The work and the work that asked it (a helper's search counts for its parent, and the other way round). */
function jobLine(jobId: string) {
  const ids = [jobId];
  for (let i = 0; i < 3; i++) {
    const up = (S.getJob(ids[ids.length - 1]) as any)?.parent_job_id;
    if (!up || ids.includes(up)) break;
    ids.push(up);
  }
  return ids;
}

/**
 * What the person wrote in this conversation, without the context Sullam adds to a request. Never what a
 * routine, an agent or another program sent in their place (meta.from), as the second check reads it
 * (reviewer.ts personWords). For an agent's own work, only the goal's words: its request also carries what
 * a watch found (a mail, a page), and an address named there is not one the person asked for (round 19).
 */
function personWrote(threadId: string | null | undefined, jobId: string | null | undefined) {
  const texts: string[] = [];
  if (threadId) {
    const ids = threadLine(threadId);
    // Text brought in from another assistant's export was not written to Sullam: its addresses are not the person's ask.
    // Nor was a request that came with outside text in it (a task an outside agent handed in, work handed over
    // from a conversation that read outside text, what a watch found, a workflow's record): its addresses are not theirs.
    // Nor is a request heard in a meeting: anyone in the room, or on the call, may have said it.
    for (const r of all<{ content: string | null }>(`SELECT content FROM messages m WHERE role = 'user' AND thread_id IN (${ids.map(() => '?').join(',')}) AND (meta_json IS NULL OR (json_extract(meta_json, '$.imported') IS NULL AND json_extract(meta_json, '$.heard') IS NULL AND json_extract(meta_json, '$.from') IS NULL)) AND NOT EXISTS (SELECT 1 FROM outside_marks o WHERE o.job_id = m.job_id AND o.request = 1)`, ...ids)) texts.push(r.content || '');
  }
  for (const id of jobId ? jobLine(jobId) : []) {
    const j = S.getJob(id) as any;
    if (!j || j.origin === 'helper' || j.mandate?.heard) continue;
    // An agent's own work: only the goal's words, which the person wrote; never what its watch found (round 19).
    if (j.origin === 'agent') texts.push(String(j.mandate?.goal || ''));
    else if (!requestFromOutside(id)) texts.push(String(j.prompt || ''));
  }
  return texts.map((t) => t.split('<request-context>')[0]).join('\n');
}

const squash = (t: string) => t.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
/**
 * Whether the person wrote this text themselves in this conversation or this task's request, as whole words
 * (stage 16: typing their own words on a page needs no card; text Sullam composed does).
 */
export function personSaid(threadId: string | null | undefined, jobId: string | null | undefined, text: string) {
  const want = squash(String(text || ''));
  if (!want) return false;
  const hay = squash(personWrote(threadId, jobId));
  const word = /[\p{L}\p{N}]/u;
  for (let i = hay.indexOf(want); i >= 0; i = hay.indexOf(want, i + 1)) {
    const before = hay[i - 1] || ' ';
    const after = hay[i + want.length] || ' ';
    if (!word.test(before) && !word.test(after)) return true;
  }
  return false;
}

/**
 * Whether this address came from the person or from what a tool showed in this conversation. wholeSite: a site
 * the person wrote by name covers every page on it; only for a conversation that has read no outside text
 * (mac_open), where nothing read could ride along.
 */
export function knownAddress(threadId: string | null | undefined, jobId: string | null | undefined, url: string, o: { wholeSite?: boolean } = {}) {
  const web = addressKey(url);
  const k = web ?? uriKey(url);
  if (!k) return false;
  const jobs = jobId ? jobLine(jobId) : [];
  if (jobs.length && get(`SELECT 1 AS x FROM known_addresses WHERE url = ? AND job_id IN (${jobs.map(() => '?').join(',')}) LIMIT 1`, k, ...jobs)) return true;
  if (threadId) {
    const ids = threadLine(threadId);
    if (get(`SELECT 1 AS x FROM known_addresses WHERE url = ? AND thread_id IN (${ids.map(() => '?').join(',')}) LIMIT 1`, k, ...ids)) return true;
  }
  // The person's own words: the address itself, or its site written by them ("open apple.com").
  const said = personWrote(threadId, jobId);
  const wrote = said.toLowerCase();
  if (addressesIn(wrote).includes(k) || addressesIn(said).includes(k)) return true;
  // A site by name is for web addresses only: a document server's name ("handbook") is an ordinary word.
  if (!web) return false;
  const host = hostKey(url);
  if (!host) return false;
  // A site written by name ("open apple.com", "github.com/acme/handbook") covers what was written and no more:
  // its front page, or the path written after it. A path or a query Sullam added could carry what was read to
  // whoever controls that page.
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`(?:^|[^a-z0-9.-])(?:www\\.)?${esc}((?::\\d+)?(?:[/?#][^\\s"'<>()[\\]{}\`]*)?)(?=[^a-z0-9-]|$)`, 'gi');
  for (const m of said.matchAll(named)) if (o.wholeSite || addressKey(`https://${host}${m[1]}`) === web) return true;
  return false;
}

/**
 * Whether this value already went to, or came from, the same outside party in this work or conversation:
 * it is in a finished step of one of that party's tools (what was sent and what it answered). Sending it
 * there again tells that party nothing it did not have. Matched as a whole word.
 */
export function shownTo(threadId: string | null | undefined, jobId: string | null | undefined, tools: string, value: string) {
  const want = JSON.stringify(String(value)).slice(1, -1);
  if (!want || !tools) return false;
  const jobs = new Set(jobId ? jobLine(jobId) : []);
  if (threadId) {
    const ids = threadLine(threadId);
    for (const r of all<{ id: string }>(`SELECT id FROM jobs WHERE thread_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC LIMIT 100`, ...ids)) jobs.add(r.id);
  }
  if (!jobs.size) return false;
  const like = `${tools.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = all<{ result_json: string | null; args_json: string | null }>(
    `SELECT result_json, args_json FROM job_steps WHERE job_id IN (${[...jobs].map(() => '?').join(',')}) AND status = 'done' AND tool LIKE ? ESCAPE '\\'`,
    ...jobs,
    like,
  );
  const word = /[\p{L}\p{N}]/u;
  for (const r of rows)
    for (const hay of [r.result_json || '', r.args_json || '']) {
      for (let i = hay.indexOf(want); i >= 0; i = hay.indexOf(want, i + 1)) {
        if (!word.test(hay[i - 1] || ' ') && !word.test(hay[i + want.length] || ' ')) return true;
      }
    }
  return false;
}
