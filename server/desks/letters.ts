// Letter lessons. When people keep adding the same policy section to a workflow's letters, the sentence
// they add becomes a lesson. Once it is tested on past letters and approved, every new draft of that
// template carries the sentence, so nobody has to add it by hand again. Templates stay untouched.
import fs from 'node:fs';
import path from 'node:path';
import { all, run, J, P, now } from '../db.ts';
import { config } from '../config.ts';
import { readLibraryManifest } from '../seed/pack.ts';
import * as St from './store.ts';
import type { Bi, LessonRow } from './store.ts';

export interface LetterApply {
  kind: 'letter';
  template: string;
  cite: string;
  doc: { path: string; title: Bi } | null;
  line: Bi;
  anchor: { en: string | null; ar: string | null };
}

// ---- citations and edit patterns --------------------------------------------------------------------
const VERSION = /(?:\bv|version\s*|الإصدار\s*)\d+\.\d+/gi;
export const citationsIn = (s: string) => new Set(s.replace(VERSION, '').match(/\d{1,2}\.\d{1,2}/g) || []);
const isArabic = (s: string) => /[\u0600-\u06FF]/.test(s);

/** A coarse label for what an edit did, so similar edits can be grouped into a lesson. */
export function patternOf(before: string | null, after: string | null) {
  const b = citationsIn(before || '');
  const a = citationsIn(after || '');
  const added = [...a].filter((x) => !b.has(x)).sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
  if (added.length) return `cite-${added[0]}`;
  const removed = [...b].filter((x) => !a.has(x));
  if (removed.length) return `uncite-${removed[0]}`;
  return 'wording';
}

export function lineDiff(a: string, b: string) {
  const A = (a || '').split('\n');
  const B = (b || '').split('\n');
  const sa = new Set(A);
  const sb = new Set(B);
  return { removed: A.filter((l) => l.trim() && !sb.has(l)), added: B.filter((l) => l.trim() && !sa.has(l)) };
}

// ---- the library: which document holds a section ------------------------------------------------------
type LibFile = { path: string; title: string; title_ar?: string; lang?: string };
function libraryFiles(): LibFile[] {
  try {
    const man = readLibraryManifest(config.packDir);
    return (man.files || []).filter((f: any) => f?.path && !String(f.path).startsWith('templates/'));
  } catch {
    return [];
  }
}
const headingRe = (sec: string) => new RegExp(`^#{1,4}\\s*(?:Section\\s*|البند\\s*)?${sec.replace('.', '\\.')}(?![\\d.])`, 'm');

/** The library document with a heading for this section, preferring one the sentence names. */
export function sectionDoc(sec: string, hint = ''): { path: string; title: Bi; text: string } | null {
  const found: { path: string; title: Bi; text: string; named: boolean }[] = [];
  for (const f of libraryFiles()) {
    if (f.lang && f.lang !== 'en') continue;
    let md = '';
    try {
      md = fs.readFileSync(path.join(config.packDir, 'library', f.path), 'utf8');
    } catch {
      continue;
    }
    const m = md.match(headingRe(sec));
    if (!m) continue;
    const rest = md.slice((m.index || 0) + m[0].length);
    const end = rest.search(/^#{1,4}\s/m);
    const title = { en: String(f.title), ar: String(f.title_ar || f.title) };
    const words = title.en.toLowerCase().split(/\W+/).filter((w) => w.length > 4);
    const h = hint.toLowerCase();
    found.push({ path: f.path.replace(/\.(en|ar)\.md$/, ''), title, text: (end < 0 ? rest : rest.slice(0, end)).trim(), named: words.some((w) => h.includes(w)) || h.includes(title.ar) });
  }
  return found.find((x) => x.named) || found[0] || null;
}

// ---- learning the sentence ------------------------------------------------------------------------------
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The sentence people added for this section (the most common one per language) and the line it went before. */
export function learnLine(signals: { before: string | null; after: string | null }[], sec: string) {
  const seen: Record<'en' | 'ar', Map<string, { n: number; anchor: string | null }>> = { en: new Map(), ar: new Map() };
  for (const s of signals) {
    const after = s.after || '';
    const lines = after.split('\n');
    for (const added of lineDiff(s.before || '', after).added) {
      if (!citationsIn(added).has(sec)) continue;
      const lang = isArabic(added) ? 'ar' : 'en';
      const i = lines.indexOf(added);
      const anchor = lines.slice(i + 1).find((l) => l.trim()) || null;
      const key = norm(added);
      const cur = seen[lang].get(key);
      seen[lang].set(key, { n: (cur?.n || 0) + 1, anchor: cur?.anchor || anchor });
    }
  }
  const top = (m: Map<string, { n: number; anchor: string | null }>) => [...m.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  return { en: top(seen.en), ar: top(seen.ar) };
}

export function letterApply(template: string, sec: string, signals: { before: string | null; after: string | null }[]): LetterApply {
  const learned = learnLine(signals, sec);
  const doc = sectionDoc(sec, `${learned.en?.[0] || ''} ${learned.ar?.[0] || ''}`);
  const line: Bi = {
    en: learned.en?.[0] || `This is in line with Section ${sec}${doc ? ` of the ${doc.title.en}` : ''}.`,
    ar: learned.ar?.[0] || `وذلك وفقًا للبند ${sec}${doc ? ` من ${doc.title.ar}` : ''}.`,
  };
  return { kind: 'letter', template, cite: sec, doc: doc && { path: doc.path, title: doc.title }, line, anchor: { en: learned.en?.[1].anchor || null, ar: learned.ar?.[1].anchor || null } };
}

// ---- applying it --------------------------------------------------------------------------------------
/** Puts the sentence in its own paragraph before the anchor line, else before the sign-off paragraph. */
export function withLine(text: string, line: string, anchor?: string | null) {
  if (!text || !line.trim() || norm(text).includes(norm(line))) return text;
  const lines = text.split('\n');
  let at = anchor ? lines.findIndex((l) => norm(l) === norm(anchor)) : -1;
  if (at < 0) {
    const lastBlank = lines.map((l, i) => (l.trim() ? -1 : i)).filter((i) => i >= 0 && lines.slice(i + 1).some((l) => l.trim())).pop();
    at = lastBlank === undefined ? lines.length : lastBlank + 1;
  }
  const out = [...lines.slice(0, at), line, ...(at < lines.length ? [''] : []), ...lines.slice(at)];
  if (at > 0 && out[at - 1].trim()) out.splice(at, 0, '');
  return out.join('\n');
}

export const applyOf = (l: LessonRow): LetterApply | null => ((l as any).apply?.kind === 'letter' ? (l as any).apply : null);

export function letterLessons(template: string, statuses: string[] = ['active']) {
  return St.listLessons(`status IN (${statuses.map(() => '?').join(',')})`, ...statuses).filter((l) => applyOf(l)?.template === template);
}

/** A letter with the given lessons applied (by default, the live lessons for its template). */
export function applyLetterLessons(template: string | null | undefined, letter: { en: string; ar: string }, lessons?: LessonRow[]) {
  if (!template) return { ...letter, applied: [] as string[] };
  let { en, ar } = letter;
  const applied: string[] = [];
  for (const l of lessons ?? letterLessons(template)) {
    const a = applyOf(l);
    if (!a || a.template !== template) continue;
    const en2 = withLine(en, a.line.en, a.anchor.en);
    const ar2 = ar ? withLine(ar, a.line.ar, a.anchor.ar) : ar;
    if (en2 !== en || ar2 !== ar) applied.push(l.id);
    en = en2;
    ar = ar2;
  }
  return { en, ar, applied };
}

/** When a letter lesson goes live, drafts still waiting (and not yet touched by a person) follow it too. */
export function refreshWaitingDrafts(l: LessonRow) {
  const a = applyOf(l);
  if (!a) return 0;
  let n = 0;
  for (const o of all<any>("SELECT * FROM record_outbox WHERE status = 'draft'")) {
    const data = P(o.data_json) || {};
    if (data.template !== a.template || data.edited) continue;
    const r = applyLetterLessons(a.template, { en: o.body || '', ar: o.body_ar || '' }, [l]);
    if (!r.applied.length) continue;
    run('UPDATE record_outbox SET body = ?, body_ar = ?, data_json = ? WHERE id = ?', r.en, r.ar || o.body_ar, J({ ...data, lessons: [...new Set([...(data.lessons || []), l.id])], refreshed: { lessonId: l.id, at: now() } }), o.id);
    n++;
  }
  return n;
}

/** Numbers in the added sentence that are not the section, a section it names, or a figure from the policy itself. */
export function caseSpecificNumbers(line: string, sec: string, policyText = '') {
  const allowed = new Set([sec, ...citationsIn(line), ...(policyText.match(/\d[\d,.]*/g) || [])].map((x) => x.replace(/[.,]$/, '')));
  return (line.replace(VERSION, '').match(/\d[\d,.]*\d|\d/g) || []).map((x) => x.replace(/[.,]$/, '')).filter((x) => !allowed.has(x));
}
