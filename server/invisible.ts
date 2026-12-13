// Characters nobody sees: one place that knows them, for text on its way to a model, for text shown to a
// person who is about to approve something, and for names and addresses. No imports, so the web app can
// use it too.
//
// Two groups. HIDDEN has no honest use in the text Sullam handles and can carry a message or reorder what
// is shown: Unicode tag characters (U+E0000–E007F), the direction embeddings, overrides and isolates
// (U+202A–202E, U+2066–2069), the zero-width space and word joiner, the invisible operators, a byte-order
// mark inside a text and the Mongolian vowel separator. MARKS are needed to write Arabic, Persian, Urdu
// and the Indic scripts correctly and stay in prose: the zero-width joiner and non-joiner (U+200D, U+200C)
// and the direction marks (U+200E, U+200F, U+061C). In a file name or an address, where one hidden
// character can change what a person thinks they approve, a mark is allowed only where a word needs it.

const HIDDEN = /[‪-‮⁦-⁩​⁠-⁤﻿᠎\u{E0000}-\u{E007F}]/gu;
const DIRECTION_MARKS = /[‎‏؜]/u;
const JOINERS = /[‌‍]/u;
// Scripts whose words use a joiner or a non-joiner between letters.
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/u;

const code = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Takes the hidden characters out of text that came from outside (a page, a file, a message, a tool's
 * answer) before a model reads it, and says how many went. The marks Arabic needs are kept. A byte-order
 * mark at the very start of a file is dropped without being counted: it is how some programs save a file.
 */
export function stripHidden(text: string): { text: string; removed: number } {
  if (typeof text !== 'string' || !text) return { text: text ?? '', removed: 0 };
  let removed = 0;
  const from = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out = from.replace(HIDDEN, () => {
    removed++;
    return '';
  });
  return { text: out, removed };
}

/** How many hidden characters the text holds (a leading byte-order mark is not one). */
export const hiddenCount = (text: string) => stripHidden(text).removed;

/**
 * The same text for a person to read before they decide: every hidden character is written out as a
 * visible mark (‹U+202E›), so what is shown is what will be written or sent, in the order it is stored.
 */
export function showHidden(text: string): string {
  if (typeof text !== 'string' || !text) return text ?? '';
  return text.replace(HIDDEN, (ch) => `‹${code(ch)}›`);
}

/**
 * Why a file name or an address may not be used as written, or null. A name may hold no hidden character
 * and no direction mark; a joiner is allowed only between two letters of a script that uses it.
 */
export function nameProblem(name: string): { char: string; at: number } | null {
  if (typeof name !== 'string') return null;
  const chars = [...name];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    HIDDEN.lastIndex = 0;
    if (HIDDEN.test(ch) || DIRECTION_MARKS.test(ch)) return { char: code(ch), at: i };
    if (JOINERS.test(ch) && !(JOINING.test(chars[i - 1] || '') && JOINING.test(chars[i + 1] || ''))) return { char: code(ch), at: i };
  }
  return null;
}

/** How much of a link's text the quick-ask box takes (desktop sullam://ask). */
export const LINK_TEXT_MAX = 1000;

/**
 * Words handed over by a link (sullam://ask?text=…) for a person to read before they send them: the hidden
 * characters taken out (counted), and cut to LINK_TEXT_MAX characters (said), so that what the box shows is
 * all of what would be sent.
 */
export function fromLink(raw: string, max = LINK_TEXT_MAX): { text: string; removed: number; cut: boolean } {
  const { text, removed } = stripHidden(typeof raw === 'string' ? raw : '');
  const chars = [...text];
  return { text: chars.slice(0, max).join(''), removed, cut: chars.length > max };
}

/** A name with nothing hidden in it: every hidden character, direction mark and stray joiner written out as a visible mark. */
export function showName(name: string): string {
  if (typeof name !== 'string' || !name) return name ?? '';
  const chars = [...name];
  return chars
    .map((ch, i) => {
      HIDDEN.lastIndex = 0;
      if (HIDDEN.test(ch) || DIRECTION_MARKS.test(ch)) return `‹${code(ch)}›`;
      if (JOINERS.test(ch) && !(JOINING.test(chars[i - 1] || '') && JOINING.test(chars[i + 1] || ''))) return `‹${code(ch)}›`;
      return ch;
    })
    .join('');
}
