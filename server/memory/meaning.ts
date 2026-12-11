// Memory by meaning (stage 4A). When a person has more notes than fit in the instructions, the notes
// that mean the same as the request come first, not only those that share its words: "an email to my
// boss" brings "Her line manager is Fatima", and an Arabic request brings an English note.
//
// Two rankings are merged (Reciprocal Rank Fusion, as library search does): the shared words, and the
// meaning. Meaning is the local text model's vectors when one is installed and every note has one;
// otherwise the ideas a note shares with the request, from a short list of related words about a
// person's life and work in both languages (boss = manager = مدير). The built-in feature-hashing
// embedding was tried and left out: on one-line notes it is mostly noise. Ranking only happens when
// the notes do not all fit, so the instructions stay the same from request to request otherwise.
// Local-model vectors are kept in memory_vectors with a fingerprint of the note's text.
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { all, run } from '../db.ts';
import { cosine, fromBlob, toBlob } from '../kb/embed.ts';
import { terms } from '../kb/text.ts';

export interface Note {
  id: string;
  text: string;
  pinned?: number | boolean;
}

/** The request's meaning from the local model, worked out before the instructions are written. */
export interface MemoryHint {
  model: string;
  query: Float32Array;
}

const RRF_K = 60;
// Shared ideas from the word list are coarser than shared words, so they count for a little less; a real model counts fully.
const IDEAS_WEIGHT = 0.8;
// Below this, a match from the local model is noise.
const LOCAL_FLOOR = 0.3;
/** How long the start of a piece of work waits for the local model before going on without it. */
export const PREPARE_MS = 400;

// Related words about a person's life and work, in both languages. Matching a group in the request
// adds the rest of the group to the request's meaning. Kept short: each group is one idea.
const CONCEPTS: string[][] = [
  ['manager', 'boss', 'line manager', 'supervisor', 'head of department', 'director', 'مدير', 'مديري', 'المدير', 'رئيسي', 'المسؤول المباشر'],
  ['email', 'e-mail', 'mail', 'inbox', 'message', 'reply', 'بريد', 'إيميل', 'رسالة', 'الرد'],
  ['meeting', 'appointment', 'call', 'calendar', 'invite', 'اجتماع', 'موعد', 'مكالمة', 'التقويم', 'دعوة'],
  ['short', 'brief', 'concise', 'bullet points', 'summary', 'مختصر', 'قصير', 'موجز', 'نقاط', 'ملخص'],
  ['formal', 'tone', 'polite', 'writing style', 'casual', 'رسمي', 'أسلوب', 'نبرة', 'لهجة'],
  ['arabic', 'english', 'language', 'translate', 'عربي', 'العربية', 'إنجليزي', 'الإنجليزية', 'لغة', 'ترجمة'],
  ['wife', 'husband', 'spouse', 'family', 'son', 'daughter', 'child', 'children', 'kids', 'mother', 'father', 'زوجة', 'زوجي', 'عائلة', 'ابن', 'ابنة', 'أطفال', 'أولاد', 'والدة', 'والد'],
  ['birthday', 'anniversary', 'born on', 'عيد ميلاد', 'ميلاد', 'ذكرى'],
  ['allergy', 'allergic', 'diet', 'vegetarian', 'vegan', 'food', 'lunch', 'dinner', 'restaurant', 'حساسية', 'نباتي', 'طعام', 'أكل', 'غداء', 'غدائي', 'عشاء', 'مطعم'],
  ['doctor', 'health', 'clinic', 'hospital', 'medical', 'medicine', 'طبيب', 'صحة', 'عيادة', 'مستشفى', 'دواء'],
  ['travel', 'trip', 'flight', 'fly', 'airline', 'airport', 'hotel', 'visa', 'سفر', 'رحلة', 'طيران', 'مطار', 'فندق', 'تأشيرة'],
  ['office', 'works from', 'based in', 'workplace', 'مكتب', 'مقر العمل', 'يعمل من'],
  ['time zone', 'working hours', 'morning', 'evening', 'توقيت', 'المنطقة الزمنية', 'ساعات العمل', 'دوام', 'صباح', 'مساء'],
  ['report', 'document', 'presentation', 'slides', 'spreadsheet', 'تقرير', 'مستند', 'عرض تقديمي', 'شرائح', 'جدول بيانات'],
  ['budget', 'money', 'cost', 'price', 'expense', 'invoice', 'payment', 'ميزانية', 'تكلفة', 'سعر', 'مصروفات', 'فاتورة', 'دفع'],
  ['car', 'drive', 'parking', 'commute', 'سيارة', 'قيادة', 'موقف', 'مواقف'],
  ['phone', 'mobile', 'whatsapp', 'telegram', 'هاتف', 'جوال', 'واتساب', 'تيليجرام'],
  ['team', 'colleague', 'coworker', 'staff', 'department', 'فريق', 'زميل', 'زملاء', 'موظفين', 'قسم'],
  ['client', 'customer', 'supplier', 'vendor', 'partner', 'عميل', 'عملاء', 'مورد', 'شريك'],
  ['project', 'deadline', 'due date', 'milestone', 'مشروع', 'موعد نهائي', 'مهلة', 'مرحلة'],
  ['holiday', 'leave', 'vacation', 'day off', 'إجازة', 'عطلة'],
  ['call me', 'my name', 'address me', 'nickname', 'ناديني', 'اسمي', 'لقب'],
  ['currency', 'dirham', 'aed', 'dollar', 'عملة', 'درهم', 'دولار'],
  ['date format', 'dates', 'calendar year', 'hijri', 'gregorian', 'تاريخ', 'هجري', 'ميلادي'],
  ['sport', 'gym', 'football', 'running', 'exercise', 'رياضة', 'نادي رياضي', 'كرة القدم', 'جري'],
  ['coffee', 'tea', 'قهوة', 'شاي'],
  ['code', 'programming', 'python', 'javascript', 'developer', 'برمجة', 'كود', 'مبرمج'],
  ['home', 'house', 'apartment', 'villa', 'lives in', 'بيت', 'منزل', 'شقة', 'فيلا', 'يسكن'],
  ['school', 'university', 'study', 'course', 'مدرسة', 'جامعة', 'دراسة', 'دورة'],
  // Where they live, and a move: "Moved to Riyadh" is about the same thing as "Lives in Dubai".
  ['lives in', 'living in', 'moved to', 'move to', 'moving to', 'relocated', 'يسكن', 'أسكن', 'يقيم', 'أقيم', 'انتقل', 'انتقلت', 'انتقلنا'],
];
// Arabic words keep their endings in library search (مديري, مديرها); for ideas, "my" and "her" go.
const AR = /[\u0600-\u06FF]/;
function keyOf(t: string) {
  if (!AR.test(t)) return t;
  let w = t;
  if (w.length > 4) w = w.replace(/^[وفبلك](?=..[^\s]{2})/, '');
  if (w.length > 4) w = w.replace(/(تها|تهم|تنا|تكم|ته|تي|تك)$/, '');
  if (w.length > 3) w = w.replace(/(ها|هم|هن|نا|كم)$/, '');
  if (w.length > 3) w = w.replace(/[يكه]$/, '');
  return w;
}
const keys = (text: string) => terms(text).map(keyOf);

const contains = (hay: string[], needle: string[]) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};
let groups: string[][][] | null = null;
const conceptGroups = () => (groups ??= CONCEPTS.map((g) => g.map(keys).filter((seq) => seq.length)));

export const markOf = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

// The ideas in a note, by fingerprint. Small and bounded: a person has a few hundred notes.
const cache = new Map<string, Set<number>>();
/** The ideas from the word list that a text mentions (indexes into CONCEPTS). */
export function ideasOf(text: string): Set<number> {
  const k = markOf(text);
  let out = cache.get(k);
  if (!out) {
    if (cache.size > 5000) cache.clear();
    const hay = keys(text);
    out = new Set<number>();
    conceptGroups().forEach((g, i) => {
      if (g.some((seq) => contains(hay, seq))) out!.add(i);
    });
    cache.set(k, out);
  }
  return out;
}

function storedVectors(model: string, notes: Note[]): Map<string, Float32Array> | null {
  if (!notes.length) return new Map();
  const out = new Map<string, Float32Array>();
  const marks = new Map(notes.map((n) => [n.id, markOf(n.text)]));
  for (let i = 0; i < notes.length; i += 400) {
    const ids = notes.slice(i, i + 400).map((n) => n.id);
    for (const r of all<{ memory_id: string; mark: string; vec: Uint8Array }>(`SELECT memory_id, mark, vec FROM memory_vectors WHERE model = ? AND memory_id IN (${ids.map(() => '?').join(',')})`, model, ...ids))
      if (marks.get(r.memory_id) === r.mark) out.set(r.memory_id, fromBlob(r.vec));
  }
  return out.size === notes.length ? out : null;
}

export interface Ranked<T> {
  note: T;
  index: number;
  score: number;
  words: number; // rank among notes sharing words with the request, 0 when none
  meaning: number; // rank among notes that mean the same, 0 when none
}

/**
 * Notes in the order they suit a request: pinned first, then by the merged ranking of shared words
 * and meaning, then in their own order (newest first). wordScore is the caller's shared-word score.
 */
export function rankByMeaning<T extends Note>(list: T[], request: string, wordScore: (i: number) => number, hint?: MemoryHint | null): Ranked<T>[] {
  const out: Ranked<T>[] = list.map((note, index) => ({ note, index, score: 0, words: 0, meaning: 0 }));
  if (!list.length || !request.trim()) return out;
  const byWords = out.map((r) => ({ r, s: wordScore(r.index) })).filter((x) => x.s > 0);
  byWords.sort((a, b) => b.s - a.s || a.r.index - b.r.index);
  byWords.forEach((x, i) => (x.r.words = i + 1));

  let local = hint ? storedVectors(hint.model, list) : null;
  if (local?.size && hint!.query.length !== local.values().next().value!.length) local = null;
  let byMeaning: { r: Ranked<T>; s: number }[];
  if (local) byMeaning = out.map((r) => ({ r, s: cosine(hint!.query, local!.get(r.note.id)!) })).filter((x) => x.s >= LOCAL_FLOOR);
  else {
    const want = ideasOf(request);
    byMeaning = !want.size
      ? []
      : out
          .map((r) => {
            let s = 0;
            for (const i of ideasOf(r.note.text)) if (want.has(i)) s++;
            return { r, s };
          })
          .filter((x) => x.s > 0);
  }
  byMeaning.sort((a, b) => b.s - a.s || a.r.index - b.r.index);
  byMeaning.forEach((x, i) => (x.r.meaning = i + 1));

  const wv = local ? 1 : IDEAS_WEIGHT;
  for (const r of out) r.score = (r.words ? 1 / (RRF_K + r.words) : 0) + (r.meaning ? wv / (RRF_K + r.meaning) : 0);
  out.sort((a, b) => Number(!!b.note.pinned) - Number(!!a.note.pinned) || b.score - a.score || a.index - b.index);
  return out;
}

export const byMeaningOn = () => config.memory.byMeaning;

// ---- the local model, when one is installed ----------------------------------------------------------
type Embedder = (texts: string[], as: 'query' | 'passage') => Promise<{ model: string; vecs: Float32Array[] } | null>;
let embedder: Embedder | null = null;
/** Tests replace the local model with one of their own. */
export function setNoteEmbedder(fn: Embedder | null) {
  embedder = fn;
}
async function embed(texts: string[], as: 'query' | 'passage') {
  if (embedder) return embedder(texts, as);
  const { embedTexts } = await import('../kb/search.ts');
  return embedTexts(texts, as);
}

const filling = new Set<string>();
/** Gives notes without a vector from the model one, in the background, a batch at a time. */
async function fillVectors(model: string, notes: Note[]) {
  const key = `${model}:${notes.map((n) => n.id).join(',').slice(0, 200)}`;
  if (filling.has(key)) return;
  filling.add(key);
  try {
    const have = new Set<string>();
    const marks = new Map(notes.map((n) => [n.id, markOf(n.text)]));
    for (let i = 0; i < notes.length; i += 400) {
      const ids = notes.slice(i, i + 400).map((n) => n.id);
      for (const r of all<{ memory_id: string; mark: string }>(`SELECT memory_id, mark FROM memory_vectors WHERE model = ? AND memory_id IN (${ids.map(() => '?').join(',')})`, model, ...ids))
        if (marks.get(r.memory_id) === r.mark) have.add(r.memory_id);
    }
    const todo = notes.filter((n) => !have.has(n.id));
    for (let i = 0; i < todo.length; i += 32) {
      const part = todo.slice(i, i + 32);
      const got = await embed(part.map((n) => n.text), 'passage');
      if (!got || got.model !== model) return;
      part.forEach((n, j) => run('INSERT OR REPLACE INTO memory_vectors (memory_id, model, mark, vec) VALUES (?, ?, ?, ?)', n.id, model, marks.get(n.id), toBlob(got.vecs[j])));
    }
  } catch (e) {
    console.warn('[memory] vectors for notes:', (e as Error).message);
  } finally {
    filling.delete(key);
  }
}

/**
 * Before a piece of work writes its instructions: when the notes do not all fit and a local model is
 * ready, the request's vector, waited for at most PREPARE_MS. Notes still without a vector get one in
 * the background; until every note has one, the built-in meaning is used.
 */
export async function prepareHint(notes: Note[], request: string, capMs = PREPARE_MS): Promise<MemoryHint | null> {
  if (!byMeaningOn() || !request.trim() || !notes.length) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const q = embed([request.slice(0, 2000)], 'query');
    const got = await Promise.race([q, new Promise<null>((r) => (timer = setTimeout(() => r(null), capMs)))]);
    if (!got) {
      // Too slow this time: the vectors are still worth having for the next request.
      q.then((g) => g && fillVectors(g.model, notes)).catch(() => {});
      return null;
    }
    void fillVectors(got.model, notes);
    return { model: got.model, query: got.vecs[0] };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
