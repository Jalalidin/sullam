// Gaps: questions Sullam could not answer from the sources a person may see. They are grouped
// (the same question asked again raises a count) and closed by a person, usually by adding a source.
import { all, get, run, now, uid, J, P, getSetting } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';
import { personBrief } from './store.ts';
import { terms } from './text.ts';

export interface GapInput {
  question: string;
  userId: string;
  deskId?: string | null;
  jobId?: string | null;
  note?: string;
}

const normQ = (q: string) => [...new Set(terms(q))].sort().join(' ');

export function addGap(g: GapInput) {
  const question = (g.question || '').trim().slice(0, 500);
  if (!question) return null;
  const norm = normQ(question) || question.toLowerCase();
  const at = now();
  const existing = get<any>("SELECT * FROM kb_gaps WHERE norm = ? AND status = 'open' AND COALESCE(desk_id,'') = COALESCE(?, '')", norm, g.deskId ?? null);
  if (existing) {
    const askers = new Set<string>(P(existing.askers_json, []));
    askers.add(g.userId);
    run('UPDATE kb_gaps SET count = count + 1, last_at = ?, askers_json = ?, job_id = COALESCE(?, job_id) WHERE id = ?', at, J([...askers]), g.jobId ?? null, existing.id);
    publish('global', 'library.gap', { id: existing.id });
    return existing.id as string;
  }
  const id = uid('gap_');
  run(
    'INSERT INTO kb_gaps (id, question, norm, user_id, desk_id, job_id, note, count, askers_json, status, created_at, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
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
  );
  publish('global', 'library.gap', { id });
  return id;
}

/** People who look after the library see every gap; others see their own and their teams'. */
const SEES_ALL = ['admin', 'desk_owner', 'section_head', 'auditor'];
export const canManageGaps = (u: User) => u.roles.some((r) => ['admin', 'desk_owner', 'section_head'].includes(r));

function visible(u: User, g: any) {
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
    canClose: !!u && g.status === 'open' && (canManageGaps(u) || g.user_id === u.id),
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
  if (!canManageGaps(u) && g.user_id !== u.id) return { error: 'Only the person who asked, a section head or a desk owner can close this.', status: 403 as const };
  if (g.status === 'resolved') return { gap: shape(g, u) };
  run("UPDATE kb_gaps SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = ?, doc_id = ? WHERE id = ?", now(), u.id, body.note ?? null, body.docId ?? null, id);
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.gap.resolved',
    subject: id,
    deskId: g.desk_id,
    summary: body.docId ? `${u.name} answered a library gap by adding a source: "${g.question.slice(0, 90)}"` : `${u.name} closed a library gap: "${g.question.slice(0, 90)}"`,
    data: { question: g.question, docId: body.docId ?? null, note: body.note ?? null },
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
