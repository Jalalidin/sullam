// What goes out is looked at (round 19). A step that reaches outside the person's own space and carries a
// card number, a bank account (IBAN), an Emirates ID number, a password or a key always goes to the person:
// never to the second check, a standing permission or "similar actions"; the card says what was found, and
// in a mission the step is set aside for them. Plain code, no model: a number either checks or it does not.
import { getSetting, setSetting } from '../db.ts';

export interface Found {
  kind: 'card' | 'iban' | 'emirates_id' | 'key' | 'password';
  en: string;
  ar: string;
}

const WORDS: Record<Found['kind'], { en: string; ar: string }> = {
  card: { en: 'a card number', ar: 'رقم بطاقة' },
  iban: { en: 'a bank account number (IBAN)', ar: 'رقم حساب مصرفي (IBAN)' },
  emirates_id: { en: 'an Emirates ID number', ar: 'رقم هوية إماراتية' },
  key: { en: 'a key or token', ar: 'مفتاح أو رمز دخول' },
  password: { en: 'a password', ar: 'كلمة مرور' },
};

/** The Luhn check every card number passes (and most other long numbers do not). */
export function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** The ISO 13616 check an IBAN carries in its third and fourth characters. */
export function ibanOk(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of v) rest = (rest * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

// 13 to 19 digits, in groups split by single spaces or dashes; a longer run of digits is not a card.
const CARD = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g;
// Two letters, two check digits, then 11 to 30 letters or digits, maybe in groups of four.
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
// 784-YYYY-NNNNNNN-C, with or without the dashes.
const EID = /(?<!\d)784[- ]?\d{4}[- ]?\d{7}[- ]?\d(?!\d)/;
const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|rk|xai)-[A-Za-z0-9_\-]{16,}/,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bAIza[0-9A-Za-z_\-]{30,}/,
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[A-Za-z0-9_\-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b\d{6,}:[A-Za-z0-9_\-]{30,}\b/,
];
// "password: hunter22", "كلمة المرور: ..." — a written-down password, not a sentence about one.
const PASSWORD = /(?:\b(?:pass(?:word)?|passcode|pwd|pin)\b|كلمة (?:ال)?(?:مرور|سر))\s*[:=：]\s*["'«]?([^\s"'»<>{}]{4,})/giu;
const PLACEHOLDER = /^(?:your|my|xxx+|\*+|•+|example|placeholder|changeme|none|null|\.\.\.|…)/i;

/** What in this text should not leave without the person seeing it; empty when nothing. */
export function sensitive(text: string): Found[] {
  if (!text) return [];
  const kinds = new Set<Found['kind']>();
  for (const m of text.matchAll(CARD)) {
    const d = m[0].replace(/[ -]/g, '');
    // A run of the same digit, or a number that starts with 0, is not a card.
    if (d.length >= 13 && d.length <= 19 && !/^0/.test(d) && !/^(\d)\1+$/.test(d) && luhn(d)) {
      kinds.add('card');
      break;
    }
  }
  for (const m of text.matchAll(IBAN)) {
    if (ibanOk(m[0])) {
      kinds.add('iban');
      break;
    }
  }
  if (EID.test(text)) kinds.add('emirates_id');
  if (KEYS.some((r) => r.test(text))) kinds.add('key');
  for (const m of text.matchAll(PASSWORD)) {
    if (!PLACEHOLDER.test(m[1])) {
      kinds.add('password');
      break;
    }
  }
  return [...kinds].map((k) => ({ kind: k, ...WORDS[k] }));
}

/** The text of a step that would go out: its input and the message it would send, as one string. */
export function outgoingText(args: unknown, draft?: { subject?: string | null; body?: string | null; subject_ar?: string | null; body_ar?: string | null } | null): string {
  const parts: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || parts.length > 400) return;
    if (typeof v === 'string') parts.push(v);
    else if (typeof v === 'number') parts.push(String(v));
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(args, 0);
  if (draft) for (const x of [draft.subject, draft.body, draft.subject_ar, draft.body_ar]) if (x) parts.push(x);
  return parts.join('\n');
}

/** "a card number and a password", in either language. */
export function foundWords(found: Found[], lang: 'en' | 'ar' = 'en'): string {
  const w = found.map((f) => f[lang]);
  if (w.length <= 1) return w.join('');
  return `${w.slice(0, -1).join('، ')}${lang === 'ar' ? ' و' : ' and '}${w[w.length - 1]}`.replace(/، /g, lang === 'ar' ? '، ' : ', ');
}

// ---- off limits, in the person's own words -------------------------------------------------------------
// Lines the person wrote ("anything about my health", "the Finance/Tax folder"), kept verbatim. They go into
// the instructions and the second check's facts; a step whose words touch one is left to the person. Set at
// the computer Sullam runs on (server/phone/door.ts), since removing a line widens what Sullam may do.
export const OFF_LIMITS_MAX = 20;
export const OFF_LIMITS_LINE = 200;
const offKey = (userId: string) => `agent.offlimits.${userId}`;

export function offLimitsOf(userId: string): string[] {
  const v = getSetting<unknown>(offKey(userId), []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, OFF_LIMITS_MAX) : [];
}

/** Cleans and stores the lines; throws a plain reason when they do not fit. */
export function setOffLimits(userId: string, lines: unknown): string[] {
  if (!Array.isArray(lines)) throw new Error('Give the lines as a list.');
  const out: string[] = [];
  for (const x of lines) {
    if (typeof x !== 'string') throw new Error('Each line must be text.');
    const line = x.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (line.length > OFF_LIMITS_LINE) throw new Error(`A line can be at most ${OFF_LIMITS_LINE} characters.`);
    if (!out.some((o) => o.toLowerCase() === line.toLowerCase())) out.push(line);
  }
  if (out.length > OFF_LIMITS_MAX) throw new Error(`At most ${OFF_LIMITS_MAX} lines.`);
  setSetting(offKey(userId), out);
  return out;
}

// Words that say how, not what: they never decide a match on their own.
const STOP = new Set(
  'anything everything something nothing about never ever with from that this these those them they their there have your yours mine what when where which into onto dont don’t touch touching send sending share sharing open read please sullam should must other else some also only just like over more than then without keep away stay leave alone things stuff related regarding concerning except unless even'.split(
    ' ',
  ),
);
const wordsOf = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).filter((w) => w.length >= 4 && !STOP.has(w));

/**
 * The off-limits line a step's words touch, or null: at least half of a line's own words (one at least)
 * appear in what the step says, names or would send. Leaning towards asking: "health" also finds "healthcare".
 */
export function offLimitsHit(lines: string[], text: string): string | null {
  const low = text.toLowerCase();
  for (const line of lines) {
    const ws = [...new Set(wordsOf(line))];
    if (!ws.length) continue;
    const hits = ws.filter((w) => low.includes(w)).length;
    if (hits >= Math.max(1, Math.ceil(ws.length / 2))) return line;
  }
  return null;
}
