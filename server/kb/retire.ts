// Withdrawing a Library document, changing who can see it, and noticing that one language
// moved on without the other (issues 488 and 483). Nothing is closed because the wording
// looks like a cancellation: the uploader chooses.
import fs from 'node:fs';
import path from 'node:path';
import { classRank, config, DATA_CLASSES, type DataClass } from '../config.ts';
import { run, tx, now } from '../db.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';
import { relinkFamily } from './ingest.ts';
import { TWIN_NOTICE, chunksOf, docById, docs, invalidate, userMaySee, validOn as onDay, type DocRow } from './store.ts';
import { today } from './text.ts';

export const WITHDRAWN_EN = 'This document was withdrawn.';
export const WITHDRAWN_AR = 'سُحب هذا المستند.';
export const TWIN_EN = TWIN_NOTICE.en;
export const TWIN_AR = TWIN_NOTICE.ar;

const INDIC = '٠١٢٣٤٥٦٧٨٩';

/** The uploader, or an administrator, may withdraw an uploaded document or change its access. */
export function mayRetire(u: User, d: DocRow) {
  return d.source === 'upload' && (d.created_by === u.id || u.roles.includes('admin'));
}

export function dayBefore(iso: string) {
  const prev = new Date(iso + 'T00:00:00Z');
  prev.setUTCDate(prev.getUTCDate() - 1);
  return prev.toISOString().slice(0, 10);
}

function dropPassages(id: string) {
  const ns = chunksOf(id).map((r) => r.n);
  for (const n of ns) {
    run('DELETE FROM kb_fts WHERE rowid = ?', n);
    run('DELETE FROM kb_vectors WHERE chunk_n = ?', n);
  }
  run('DELETE FROM kb_chunks WHERE doc_id = ?', id);
}

function removeStoredFile(d: DocRow) {
  if (d.source !== 'upload' || !d.path) return;
  const root = path.resolve(config.dataDir, 'files', 'library') + path.sep;
  const file = path.resolve(d.path);
  if (file.startsWith(root) && fs.existsSync(file)) fs.rmSync(file, { force: true });
}

/** Removes the file, the passages and the search rows. The row stays so a citation can say it was withdrawn. */
export function withdrawDocument(d: DocRow, by: string) {
  removeStoredFile(d);
  tx(() => {
    dropPassages(d.id);
    run('UPDATE kb_documents SET withdrawn_at = ?, withdrawn_by = ?, path = NULL, needs_match = 0, updated_at = ? WHERE id = ?', now(), by, now(), d.id);
  });
  invalidate();
}

export function changeDocumentAccess(d: DocRow, patch: { classification?: DataClass; acl?: string[] }) {
  const classification = patch.classification || d.classification;
  const acl = patch.acl || d.acl;
  run('UPDATE kb_documents SET classification = ?, acl_json = ?, updated_at = ? WHERE id = ?', classification, JSON.stringify(acl), now(), d.id);
  invalidate();
  return docById(d.id)!;
}

/**
 * A current document whose other language has a later version still in force needs a matching
 * version. One language on its own is left alone. A twin the uploader has not replaced stays
 * current: it is marked, not closed.
 */
export function noteOpenTwins(family: string) {
  const day = today();
  const fam = [...docs().values()].filter((d) => d.family === family && !d.withdrawn_at);
  for (const d of fam) {
    const open = onDay(d, day);
    const newerOther = open && fam.some((o) => o.id !== d.id && (o.lang || '') !== (d.lang || '') && (o.valid_from || '') > (d.valid_from || '') && onDay(o, day) && !o.withdrawn_at);
    const flag = newerOther ? 1 : 0;
    if ((d.needs_match ? 1 : 0) !== flag) run('UPDATE kb_documents SET needs_match = ? WHERE id = ?', flag, d.id);
  }
  invalidate();
}

function western(s: string) {
  return s.replace(/[٠-٩]/g, (ch) => String(INDIC.indexOf(ch))).replace(/[\u064B-\u0652\u0670]/g, '').toLowerCase();
}

function mentions(blob: string, number: string, year: string) {
  const a = new RegExp(`(?:^|\\D)${number}(?:\\D)[\\s\\S]{0,40}${year}(?:\\D|$)`);
  const b = new RegExp(`(?:^|\\D)${year}(?:\\D)[\\s\\S]{0,40}${number}(?:\\D|$)`);
  return a.test(blob) || b.test(blob);
}

/**
 * Reads the opening of a new document for "cancels / supersedes / amends" and the Arabic
 * "يُلغى" and "يحل محل", with Arabic-Indic digits and a Hijri or Gregorian year. Returns
 * candidates. Changes nothing.
 */
export function cancelCandidates(text: string, user: User, excludeId: string) {
  const flat = western(text).slice(0, 8000);
  if (!/cancels|supersedes|amends|يلغى|يحل محل/.test(flat)) return [];
  const pairs = new Map<string, { number: string; year: string }>();
  const re = /(?:circular\s+no\.?\s*|رقم\s+)(\d{1,4})\s+(?:of|لسنة|لعام|عام)\s+(\d{3,4})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(flat))) pairs.set(`${m[1]}:${m[2]}`, { number: m[1], year: m[2] });
  if (!pairs.size) return [];
  const out: { id: string; title: string; number: string; year: string }[] = [];
  for (const d of docs().values()) {
    if (d.id === excludeId || d.withdrawn_at || !userMaySee(user, d)) continue;
    const head = chunksOf(d.id)[0]?.text?.slice(0, 500) || '';
    const blob = western(`${d.title}\n${d.title_ar || ''}\n${head}`);
    for (const pair of pairs.values()) {
      if (!mentions(blob, pair.number, pair.year)) continue;
      out.push({ id: d.id, title: d.title, number: pair.number, year: pair.year });
      break;
    }
  }
  return out;
}

export function applyChoice(newer: DocRow, older: DocRow, choice: 'version' | 'end' | 'ignore') {
  if (choice === 'ignore') return;
  const start = newer.valid_from || today();
  const prev = dayBefore(start);
  if (choice === 'version') {
    run('UPDATE kb_documents SET family = ?, valid_from = COALESCE(valid_from, ?), updated_at = ? WHERE id = ?', older.family, start, now(), newer.id);
    run('UPDATE kb_documents SET valid_to = ?, updated_at = ? WHERE id = ?', prev, now(), older.id);
    invalidate();
    relinkFamily(older.family);
    noteOpenTwins(older.family);
    return;
  }
  run('UPDATE kb_documents SET valid_to = ?, updated_at = ? WHERE id = ?', prev, now(), older.id);
  invalidate();
  relinkFamily(older.family);
}

/** A citation read again, after the document was withdrawn or replaced. No title the reader cannot see. */
export function annotateCitation(user: User, c: any) {
  if (!c?.docId) return c;
  const d = docById(String(c.docId));
  if (!d || !userMaySee(user, d)) return c;
  if (d.withdrawn_at) {
    const { snippet: _snippet, ...rest } = c;
    return { ...rest, withdrawn: true, notice: { en: WITHDRAWN_EN, ar: WITHDRAWN_AR } };
  }
  const newer = d.superseded_by ? docById(d.superseded_by) : undefined;
  if (newer && d.valid_to && d.valid_to < today()) {
    if (!userMaySee(user, newer)) {
      return {
        ...c,
        notice: { en: 'This answer used a version that has since been replaced.', ar: 'استخدمت هذه الإجابة إصدارًا حلّ محله إصدار أحدث.' },
      };
    }
    return {
      ...c,
      replacedBy: { id: newer.id, version: newer.version, href: `#/library/doc/${newer.id}` },
      notice: {
        en: `This answer used version ${d.version || 'the earlier version'}, replaced by version ${newer.version || 'a newer version'}.`,
        ar: `استخدمت هذه الإجابة الإصدار ${d.version || 'السابق'}، وحلّ محله الإصدار ${newer.version || 'الأحدث'}.`,
      },
    };
  }
  if (d.needs_match) return { ...c, notice: { en: TWIN_EN, ar: TWIN_AR } };
  return c;
}

export function recordWithdrawal(u: User, id: string) {
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.document.withdrawn',
    subject: id,
    summary: `${u.name} withdrew document ${id}`,
    data: { id },
  });
}

export function recordAccess(u: User, id: string, data: { classification: string; acl: string[] }) {
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.document.access',
    subject: id,
    summary: `${u.name} changed access for ${id}`,
    data: { id, classification: data.classification, acl: data.acl },
  });
}

export function recordChoice(u: User, newerId: string, olderId: string, choice: string) {
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.document.choice',
    subject: newerId,
    summary: `${u.name} chose "${choice}" for ${newerId} and ${olderId}`,
    data: { choice, documentId: newerId, otherId: olderId },
  });
}

export function cleanAcl(raw: unknown): string[] | null {
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : null;
  if (!list) return null;
  return list.map((s) => s.trim()).filter((p) => p === 'all' || /^(group|role|user):[\w.-]+$/.test(p));
}

export function cleanClass(raw: unknown): DataClass | null {
  return (DATA_CLASSES as string[]).includes(String(raw)) ? (raw as DataClass) : null;
}

export const aboveClearance = (u: User, classification: DataClass) => classRank(classification) > classRank(u.clearance);
