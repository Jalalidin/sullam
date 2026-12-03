// How a sentence someone said becomes a note about them. Used by the offline memory review and
// by the built-in model, which only ever keep the person's own words. No imports beyond the store,
// so the model adapters can use it without a circular import.
import { tidy } from './store.ts';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const third = (v: string) => `${v.toLowerCase()}s`;

/** Sentences worth keeping, and how each reads as a note. */
const DURABLE: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^i\s+(prefer|like|love|hate|dislike|need|want)\s+(.{4,})$/i, (m) => `${cap(third(m[1]))} ${m[2]}`],
  [/^i\s+(always|never|usually|often)\s+(.{4,})$/i, (m) => `${cap(m[1])} ${m[2]}`],
  [/^i\s+(use|work|live|report|manage|run|own|lead|write|speak|read)\b\s*(.{2,})$/i, (m) => `${cap(third(m[1]))} ${m[2]}`],
  [/^i(?:'m|’m| am)\s+(.{4,})$/i, (m) => `Is ${m[1]}`],
  [/^we\s+(use|work|prefer|always|never|usually)\s+(.{4,})$/i, (m) => `The team ${/^(always|never|usually)$/i.test(m[1]) ? m[1].toLowerCase() : third(m[1])} ${m[2]}`],
  [/^my\s+(.{2,40}?)\s+(is|are)\s+(.{2,})$/i, (m) => `${cap(m[1])} ${m[2]} ${m[3]}`],
  [/^call me\s+(.{2,40})$/i, (m) => `Likes to be called ${m[1]}`],
  [/^(?:أفضّل|أفضل|أحب)\s+(.{4,})$/, (m) => `يفضّل ${m[1]}`],
];
/** "Remember that …", "From now on …": the person asked for it to be kept. */
const ASKED = [/^(?:please\s+)?(?:remember|note|keep in mind)\s+(?:that\s+)?(.{6,})$/i, /^from now on,?\s+(.{6,})$/i, /^(?:تذكّر|تذكر|لاحظ)\s+(?:أن|ان)\s+(.{6,})$/, /^(?:من الآن فصاعدًا|من الآن)[،,]?\s+(.{6,})$/];

/** "me/my/I" in the rest of a sentence read wrongly once it is a note about the person. */
const settle = (s: string) =>
  tidy(
    s
      .replace(/\bmy\b/gi, 'their')
      .replace(/\bme\b/gi, 'them')
      .replace(/\bI\b/g, 'they')
      .replace(/[.!\s]+$/, ''),
  ) + '.';

const reword = (s: string) => {
  for (const [re, make] of DURABLE) {
    const m = s.match(re);
    if (m) return make(m);
  }
  return null;
};

/** True when the person asked outright for something to be remembered. */
export const askedToRemember = (sentence: string) => ASKED.some((re) => re.test(sentence.trim().replace(/[.!]+$/, '')));

/** The note a sentence makes, or null when it says nothing lasting. */
export function noteFromSentence(sentence: string): string | null {
  const s = sentence.trim().replace(/[.!]+$/, '');
  for (const re of ASKED) {
    const m = s.match(re);
    if (m) return settle(reword(m[1]) || cap(m[1]));
  }
  const made = reword(s);
  return made ? settle(made) : null;
}
