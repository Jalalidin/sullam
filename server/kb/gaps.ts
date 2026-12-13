// Gaps: questions Sullam could not answer from the sources a person may see. They are grouped
// (the same question asked again raises a count) and closed by a person, usually by adding a source.
import { all, get, run, now, uid, J, P, getSetting, registerMigration } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';
import type { DataClass } from '../config.ts';
import { className, cleared, highestClass } from '../agent/clearance.ts';
import { deskMap } from '../routines/store.ts';
import { personBrief } from './store.ts';
import { terms } from './text.ts';

// The class of the work that asked: a search from Secret work quotes what it read. Older rows answer from
// their work's class (classOf).
registerMigration('313_gap_class', 'ALTER TABLE kb_gaps ADD COLUMN data_class TEXT');

export interface GapInput {
  question: string;
  userId: string;
  deskId?: string | null;
  jobId?: string | null;
  note?: string;
  /** The class of the work that asked (Internal when a person logs it from a search). */
  dataClass?: DataClass | null;
}

const normQ = (q: string) => [...new Set(terms(q))].sort().join(' ');

export function addGap(g: GapInput) {
  const question = (g.question || '').trim().slice(0, 500);
  if (!question) return null;
  const norm = normQ(question) || question.toLowerCase();
  const cls = highestClass([g.dataClass]);
  const at = now();
  // The same question from work of another class is another gap: each is shown only to people cleared for it.
  const existing = get<any>("SELECT * FROM kb_gaps WHERE norm = ? AND status = 'open' AND COALESCE(desk_id,'') = COALESCE(?, '') AND COALESCE(data_class, 'internal') = ?", norm, g.deskId ?? null, cls);
  if (existing) {
    const askers = new Set<string>(P(existing.askers_json, []));
    askers.add(g.userId);
    run('UPDATE kb_gaps SET count = count + 1, last_at = ?, askers_json = ?, job_id = COALESCE(?, job_id) WHERE id = ?', at, J([...askers]), g.jobId ?? null, existing.id);
    publish('global', 'library.gap', { id: existing.id });
    return existing.id as string;
  }
  const id = uid('gap_');
  run(
    'INSERT INTO kb_gaps (id, question, norm, user_id, desk_id, job_id, note, count, askers_json, status, created_at, last_at, data_class) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    question,
    norm,
    g.userId,
    g.deskId ?? null,
    g.jobId ?? null,
    g.note ?? null,
    1,
    J([g.userId]),
    'open',
    at,
    at,
    cls,
  );
  publish('global', 'library.gap', { id });
  return id;
}

/** People who look after the library see every gap; others see their own and their teams'. */
const SEES_ALL = ['admin', 'desk_owner', 'section_head', 'auditor'];
export const canManageGaps = (u: User) => u.roles.some((r) => ['admin', 'desk_owner', 'section_head'].includes(r));

/** The class of the work that asked, or more if that work has since read more. */
export function gapClass(g: { data_class?: string | null; job_id?: string | null }): DataClass {
  const job = g.job_id ? get<{ data_class: string }>('SELECT data_class FROM jobs WHERE id = ?', g.job_id)?.data_class : null;
  return highestClass([g.data_class, job]);
}

/** Closing a gap: its asker, an administrator, a section head, or an owner of the gap's own desk. */
function mayClose(u: User, g: any) {
  if (g.user_id === u.id || u.roles.some((r) => r === 'admin' || r === 'section_head')) return true;
  if (!u.roles.includes('desk_owner') || !g.desk_id) return false;
  const d = deskMap()[g.desk_id];
  return d?.owner === u.id || u.groups.includes(g.desk_id) || !!d?.members?.includes(u.id);
}

function visible(u: User, g: any) {
  // Whatever their role, nobody is shown a question from work above their clearance (its asker included, once lowered).
  if (!cleared(u, gapClass(g))) return false;
  if (u.roles.some((r) => SEES_ALL.includes(r))) return true;
  if (g.user_id === u.id || P<string[]>(g.askers_json, []).includes(u.id)) return true;
  return !!g.desk_id && u.groups.includes(g.desk_id);
}

const deskName = (id: string | null) => (id ? getSetting<Record<string, { en: string; ar: string }>>('kb.deskNames', {})[id] || { en: id, ar: id } : null);

function shape(g: any, u?: User) {
  const askers = P<string[]>(g.askers_json, []);
  return {
    id: g.id,
    question: g.question,
    note: g.note,
    count: g.count,
    status: g.status,
    deskId: g.desk_id,
    desk: deskName(g.desk_id),
    jobId: g.job_id,
    canClose: !!u && g.status === 'open' && mayClose(u, g),
    createdAt: g.created_at,
    lastAt: g.last_at,
    askedBy: g.user_id ? personBrief(g.user_id) : null,
    askers: askers.map(personBrief),
    resolvedAt: g.resolved_at,
    resolvedBy: g.resolved_by ? personBrief(g.resolved_by) : null,
    resolution: g.resolution,
    docId: g.doc_id,
  };
}

export function listGaps(u: User, status: 'open' | 'resolved' | 'all' = 'open') {
  const rows = status === 'all' ? all<any>('SELECT * FROM kb_gaps ORDER BY last_at DESC') : all<any>('SELECT * FROM kb_gaps WHERE status = ? ORDER BY last_at DESC', status);
  return rows.filter((g) => visible(u, g)).map((g) => shape(g, u));
}

export function openGapCount(u: User) {
  return all<any>("SELECT * FROM kb_gaps WHERE status = 'open'").filter((g) => visible(u, g)).length;
}

export function resolveGap(u: User, id: string, body: { note?: string; docId?: string | null }) {
  const g = get<any>('SELECT * FROM kb_gaps WHERE id = ?', id);
  if (!g || !visible(u, g)) return { error: 'Not found', status: 404 as const };
  if (!mayClose(u, g)) return { error: 'Only the person who asked, a section head or an owner of its desk can close this.', status: 403 as const };
  if (g.status === 'resolved') return { gap: shape(g, u) };
  run("UPDATE kb_gaps SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = ?, doc_id = ? WHERE id = ?", now(), u.id, body.note ?? null, body.docId ?? null, id);
  // The activity record is read by people of every clearance: a question from work above Internal is named by its class only.
  const cls = gapClass(g);
  const quoted = cls === 'internal' || cls === 'public';
  const what = quoted ? `: "${g.question.slice(0, 90)}"` : ` (a question from ${className(cls)} work)`;
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.gap.resolved',
    subject: id,
    deskId: g.desk_id,
    summary: body.docId ? `${u.name} answered a library gap by adding a source${what}` : `${u.name} closed a library gap${what}`,
    data: { ...(quoted ? { question: g.question } : {}), dataClass: cls, docId: body.docId ?? null, note: body.note ?? null },
  });
  publish('global', 'library.gap', { id, status: 'resolved' });
  return { gap: shape(get('SELECT * FROM kb_gaps WHERE id = ?', id), u) };
}

/** Optional demo gaps from the pack manifest (library/manifest.yaml → gaps:). */
export function seedGaps(list: any[]) {
  for (const g of list || []) {
    if (!g?.question || !g?.by) continue;
    const at = g.at || now();
    run(
      'INSERT INTO kb_gaps (id, question, norm, user_id, desk_id, job_id, note, count, askers_json, status, created_at, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      uid('gap_'),
      g.question,
      normQ(g.question),
      g.by,
      g.desk ?? null,
      null,
      g.note ?? null,
      g.count || 1,
      J([g.by]),
      'open',
      at,
      at,
    );
  }
}
