// Optional lines saying that something Sullam wrote was prepared with AI help (#291): a footer line and a
// document property in the Word files it makes, and a closing line on desk letters queued to go out. Each is
// off until an administrator turns it on, and the wording is the organisation's own, in English and Arabic.
// A letter says "reviewed by" only when the ledger shows that a person approved that very letter. A label is
// added to what is written out; it never changes who must approve it or which data class it carries.
import { get, getSetting, setSetting } from './db.ts';
import { isArabicText } from './kb/text.ts';

type Bi = { en: string; ar: string };
export type LabelLang = 'auto' | 'en' | 'ar';

export interface Labels {
  /** Word files Sullam makes: a footer line and a document property. */
  docx: boolean;
  /** Which language the Word label is in; auto follows the document's own text. */
  docxLang: LabelLang;
  /** Desk letters accepted by a person and queued in the outbox. */
  letters: boolean;
  /** The line itself. */
  text: Bi;
  /** Added after it when a person's approval is on record; {name} is the person. */
  reviewed: Bi;
}

export const DEFAULT_LABELS: Labels = {
  docx: false,
  docxLang: 'auto',
  letters: false,
  text: { en: 'Prepared with the help of AI.', ar: 'أُعدّ بمساعدة الذكاء الاصطناعي.' },
  reviewed: { en: 'Reviewed by {name}.', ar: 'راجعه {name}.' },
};

const str = (v: any, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const bi = (v: any, fallback: Bi): Bi => ({ en: str(v?.en, 300) || fallback.en, ar: str(v?.ar, 300) || fallback.ar });

/** The labels as set, with the default wording wherever a line was left empty. */
export function getLabels(): Labels {
  const s: Partial<Labels> = getSetting<Partial<Labels> | null>('ai_labels', null) || {};
  return {
    docx: s.docx === true,
    docxLang: s.docxLang === 'en' || s.docxLang === 'ar' ? s.docxLang : 'auto',
    letters: s.letters === true,
    text: bi(s.text, DEFAULT_LABELS.text),
    reviewed: bi(s.reviewed, DEFAULT_LABELS.reviewed),
  };
}

/** Saves what the body changes and keeps the rest. Returns the labels as they now are. */
export function saveLabels(body: any): Labels {
  const prev = getLabels();
  const next: Labels = {
    docx: typeof body?.docx === 'boolean' ? body.docx : prev.docx,
    docxLang: body?.docxLang === 'en' || body?.docxLang === 'ar' || body?.docxLang === 'auto' ? body.docxLang : prev.docxLang,
    letters: typeof body?.letters === 'boolean' ? body.letters : prev.letters,
    // A line for one language keeps the other as it was saved.
    text: body?.text ? bi({ ...prev.text, ...body.text }, DEFAULT_LABELS.text) : prev.text,
    reviewed: body?.reviewed ? bi({ ...prev.reviewed, ...body.reviewed }, DEFAULT_LABELS.reviewed) : prev.reviewed,
  };
  setSetting('ai_labels', next);
  return next;
}

/** The footer line and property for a Word file made from this text, or null while the label is off. */
export function docxLabel(markdown: string): { text: string; lang: 'en' | 'ar' } | null {
  const l = getLabels();
  if (!l.docx) return null;
  const lang = l.docxLang === 'auto' ? (isArabicText(markdown) ? 'ar' : 'en') : l.docxLang;
  return { text: l.text[lang], lang };
}

/**
 * The person who reviewed this desk draft, from the last review.accepted or review.edited line in the ledger
 * for it, or null when no person did. That line's reviewedBy names who approved this very letter: the person
 * deciding on the review page, or the person who approved the send_letter call on its card. It is null when
 * the AI second check or "approve similar actions" let the letter go without anyone seeing it, so no name is
 * given then. A line written before reviewedBy existed counts only when it came from the review page.
 */
export function reviewerOnRecord(reviewId: string): Bi | null {
  const row = get<{ actor: string; kind: string | null; reviewer: string | null; via: string | null }>(
    "SELECT actor, json_type(data_json, '$.reviewedBy') AS kind, json_extract(data_json, '$.reviewedBy') AS reviewer, json_extract(data_json, '$.via') AS via FROM ledger WHERE subject = ? AND action IN ('review.accepted', 'review.edited') AND actor_type = 'user' ORDER BY seq DESC LIMIT 1",
    reviewId,
  );
  if (!row) return null;
  const id = row.kind != null ? (typeof row.reviewer === 'string' && row.reviewer ? row.reviewer : null) : row.via === 'review' ? row.actor : null;
  if (!id) return null;
  const u = get<{ name: string; name_ar: string | null }>('SELECT name, name_ar FROM users WHERE id = ?', id);
  const en = u?.name || id;
  return { en, ar: u?.name_ar || en };
}

/** A name kept whole and in its own order inside a sentence in the other direction (Unicode isolate). */
const isolate = (name: string, lang: 'en' | 'ar') => (lang === 'ar' && !isArabicText(name) ? `⁨${name}⁩` : name);

/** The closing line for a desk letter, in each language, or null while the label is off. */
export function letterLabel(reviewId: string): Bi | null {
  const l = getLabels();
  if (!l.letters) return null;
  const who = reviewerOnRecord(reviewId);
  const line = (lang: 'en' | 'ar') => [l.text[lang], who ? l.reviewed[lang].replace(/\{name\}/g, () => isolate(who[lang], lang)) : ''].filter(Boolean).join(' ');
  return { en: line('en'), ar: line('ar') };
}

/** The letter with the label as its last paragraph, in each language it is written in. */
export const withLabel = (letter: Bi, label: Bi): Bi => ({ en: letter.en ? `${letter.en}\n\n${label.en}` : letter.en, ar: letter.ar ? `${letter.ar}\n\n${label.ar}` : letter.ar });
