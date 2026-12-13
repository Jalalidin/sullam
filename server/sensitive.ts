// Personal data Sullam recognises in text (issue 73): Emirates ID, Saudi ID and residence (iqama) numbers,
// passport numbers, bank account numbers (IBAN), card numbers, and a list of many people's phone numbers or
// addresses. Plain code, no model: an identity number either passes its check digit or it does not, so a
// mistyped number is left alone. When something is found, the conversation is handled at a higher data
// class from then on (server/agent/toolrun.ts, raiseFor), so it only reaches models approved for it.
// Nothing here keeps or repeats what was found: callers get the kind, never the number.
//
// A pack can tune it in pack.yaml (docs/PACK_FORMAT.md, "What raises the data class"):
//   sensitive: { raise_to: confidential, off: [contacts], contacts: 10, mail: { senders: [...], folders: [...] } }
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { config, DATA_CLASSES, classRank, type DataClass } from './config.ts';

export type Kind = 'card' | 'iban' | 'emirates_id' | 'saudi_id' | 'passport' | 'contacts';
export const KINDS: Kind[] = ['emirates_id', 'saudi_id', 'passport', 'iban', 'card', 'contacts'];

export interface Found {
  kind: Kind;
  en: string;
  ar: string;
}

// The same words server/agent/outbound.ts uses for the kinds both know.
const WORDS: Record<Kind, { en: string; ar: string }> = {
  emirates_id: { en: 'an Emirates ID number', ar: 'رقم هوية إماراتية' },
  saudi_id: { en: 'a Saudi ID or residence (iqama) number', ar: 'رقم هوية وطنية سعودية أو إقامة' },
  passport: { en: 'a passport number', ar: 'رقم جواز سفر' },
  iban: { en: 'a bank account number (IBAN)', ar: 'رقم حساب مصرفي (IBAN)' },
  card: { en: 'a card number', ar: 'رقم بطاقة' },
  contacts: { en: "a list of many people's phone numbers or email addresses", ar: 'قائمة بأرقام هواتف أو عناوين بريد لأشخاص كثيرين' },
};
export const wordsFor = (k: Kind) => WORDS[k];

/** Arabic-Indic and Persian digits as 0-9, and the dash family as "-", so "٧٨٤-١٩٩٠-…" checks like "784-1990-…". */
export function foldDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹‐-―−]/g, (ch) => {
    const c = ch.charCodeAt(0);
    if (c >= 0x0660 && c <= 0x0669) return String(c - 0x0660);
    if (c >= 0x06f0 && c <= 0x06f9) return String(c - 0x06f0);
    return '-';
  });
}

/** The Luhn check card numbers and Emirates ID and Saudi ID numbers carry in their last digit. */
export function luhn(digits: string): boolean {
  if (!digits) return false;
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

// How long an IBAN is in each country that issues them (ISO 13616 registry). A country not listed here has no IBAN.
const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21, CR: 22,
  CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22,
  GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30,
  KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20,
  MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26,
  UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

/** An IBAN from a country that issues them, of that country's length, whose two check digits are right (mod 97). */
export function ibanOk(raw: string): boolean {
  const s = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s) || IBAN_LENGTH[s.slice(0, 2)] !== s.length) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of v) rest = (rest * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

/** An Emirates ID number: 784, then 12 digits, the last of them a Luhn check over all 15. Dashes and spaces are ignored. */
export function emiratesIdOk(raw: string): boolean {
  const d = foldDigits(raw).replace(/[\s-]/g, '');
  return /^784\d{12}$/.test(d) && luhn(d);
}

/** A Saudi national ID (starts with 1) or residence number (starts with 2): 10 digits, the last a Luhn check. */
export function saudiIdOk(raw: string): boolean {
  const d = foldDigits(raw).replace(/[\s-]/g, '');
  return /^[12]\d{9}$/.test(d) && luhn(d);
}

/** A card number from a card network that exists, of a length that network uses, passing the Luhn check. */
export function cardOk(raw: string): boolean {
  const d = raw.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const n = d.length;
  const four = Number(d.slice(0, 4));
  const network =
    (/^4/.test(d) && (n === 13 || n === 16 || n === 19)) || // Visa (and most Mada cards)
    ((/^5[1-5]/.test(d) || (four >= 2221 && four <= 2720)) && n === 16) || // Mastercard
    (/^3[47]/.test(d) && n === 15) || // American Express
    (/^(6011|65|64[4-9])/.test(d) && n >= 16) || // Discover
    (/^35(2[89]|[3-8]\d)/.test(d) && n >= 16) || // JCB
    (/^62/.test(d) && n >= 16) || // UnionPay
    (/^3(0[0-5]|[689])/.test(d) && n >= 14); // Diners Club
  return network && luhn(d);
}

// The check digit of a passport's machine-readable line: weights 7, 3, 1; A-Z count 10-35, "<" counts 0.
const mrzValue = (ch: string) => (ch === '<' ? 0 : ch >= 'A' && ch <= 'Z' ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48);
function mrzCheck(s: string): number {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += mrzValue(s[i]) * [7, 3, 1][i % 3];
  return sum % 10;
}
/** The second line of a passport's machine-readable zone (44 characters), with all four of its check digits right. */
export function passportLineOk(line: string): boolean {
  if (!/^[A-Z0-9<]{9}\d[A-Z<]{3}\d{6}\d[MFX<]\d{6}\d[A-Z0-9<]{14}[\d<]\d$/.test(line)) return false;
  const digit = (i: number) => Number(line[i] === '<' ? 0 : line[i]);
  return (
    mrzCheck(line.slice(0, 9)) === digit(9) &&
    mrzCheck(line.slice(13, 19)) === digit(19) &&
    mrzCheck(line.slice(21, 27)) === digit(27) &&
    mrzCheck(line.slice(0, 10) + line.slice(13, 20) + line.slice(21, 43)) === digit(43)
  );
}

// 784-YYYY-NNNNNNN-C, with or without its dashes or spaces.
const EID = /(?<![\d-])784[- ]?\d{4}[- ]?\d{7}[- ]?\d(?![\d-])/g;
// A Saudi ID or iqama number is only counted beside a word naming it: on its own, ten digits starting with 1
// is as likely a time stamp. The word may come a few words before the number.
const SAUDI = /(?:\b(?:iqama|national\s+id|resident\s+id|id\s+(?:no|number)|saudi\s+id)\b|هوية|الهوية|إقامة|اقامة|الإقامة|الاقامة|السجل\s+المدني|سجل\s+مدني)[^\d\n]{0,30}(?<!\d)([12]\d{9})(?!\d)/giu;
// A passport number beside the word for it ("Passport No. N1234567", "رقم جواز السفر: A12345678").
const PASSPORT = /(?:\bpassport\b|جواز(?:\s+(?:ال)?سفر)?)[^\dA-Za-z\n]{0,20}(?:(?:no|number|num)\b\.?[^\dA-Za-z\n]{0,6})?([A-Za-z]{0,2}\d{6,9})(?![\dA-Za-z])/giu;
// A machine-readable passport line, as copied from a scan.
const MRZ = /[A-Z0-9<]{9}\d[A-Z<]{3}\d{6}\d[MFX<]\d{6}\d[A-Z0-9<]{14}[\d<]\d/g;
// Two letters, two check digits, then 11 to 30 letters or digits, maybe in groups of four.
const IBAN = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/gi;
// 13 to 19 digits, in groups split by single spaces or dashes; a longer run of digits is not a card.
const CARD = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g;
// Email addresses, and phone numbers written with a country code or as a Gulf local number (05…, 04…).
const EMAILS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONES = /(?<![\d+])(?:(?:\+|00)\d{1,3}[ -]?(?:\d[ -]?){7,11}\d|0\d(?:[ -]?\d){7,8})(?![\d])/g;

export interface FindOptions {
  /** Count a list of many people's phone numbers or addresses (only in what the person sent: mail lists have them). */
  contacts?: number | false;
  /** Kinds not to look for. */
  off?: Iterable<Kind>;
}

/** What personal data this text holds, by kind; empty when none. Never returns the numbers themselves. */
export function findPersonal(text: string, opts: FindOptions = {}): Found[] {
  if (!text) return [];
  const t = foldDigits(text);
  const off = new Set(opts.off || []);
  const kinds = new Set<Kind>();
  const want = (k: Kind) => !off.has(k) && !kinds.has(k);
  if (want('emirates_id')) for (const m of t.matchAll(EID)) if (emiratesIdOk(m[0])) { kinds.add('emirates_id'); break; }
  if (want('saudi_id')) for (const m of t.matchAll(SAUDI)) if (saudiIdOk(m[1])) { kinds.add('saudi_id'); break; }
  if (want('passport')) {
    for (const m of t.matchAll(MRZ)) if (passportLineOk(m[0])) { kinds.add('passport'); break; }
    if (!kinds.has('passport')) for (const m of t.matchAll(PASSPORT)) if (/\d{6}/.test(m[1]) || /^[A-Za-z]{1,2}\d{6,}/.test(m[1])) { kinds.add('passport'); break; }
  }
  if (want('iban')) for (const m of t.matchAll(IBAN)) if (ibanOk(m[0])) { kinds.add('iban'); break; }
  if (want('card')) for (const m of t.matchAll(CARD)) if (cardOk(m[0])) { kinds.add('card'); break; }
  const many = opts.contacts || 0;
  if (many > 0 && want('contacts')) {
    const seen = new Set<string>();
    for (const m of t.matchAll(EMAILS)) seen.add(m[0].toLowerCase());
    for (const m of t.matchAll(PHONES)) seen.add(m[0].replace(/\D/g, '').replace(/^00/, ''));
    if (seen.size >= many) kinds.add('contacts');
  }
  return KINDS.filter((k) => kinds.has(k)).map((k) => ({ kind: k, ...WORDS[k] }));
}

/** "an Emirates ID number and a passport number", in either language. */
export function foundWords(found: Found[], lang: 'en' | 'ar' = 'en'): string {
  const w = found.map((f) => f[lang]);
  if (w.length <= 1) return w.join('');
  return lang === 'ar' ? `${w.slice(0, -1).join('، ')} و${w[w.length - 1]}` : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`;
}

// ---- marks on mail ----------------------------------------------------------------------------------------
// A message its sender marked ("[Confidential]", «سري» at the start of the subject or the text, Outlook's
// Sensitivity header) is handled at the class it names. A pack can add senders and folders whose mail is
// always confidential (sensitive.mail.senders, sensitive.mail.folders).

const SECRET_MARK = /^(?:top\s+secret|secret|strictly\s+secret|سري\s+للغاية|سرّي\s+للغاية|سري\s+جدا|سري\s+جدًا)$/i;
const MARK_WORDS = String.raw`top\s+secret|strictly\s+confidential|highly\s+confidential|confidential|secret|private\s+(?:and|&)\s+confidential|personal\s+(?:and|&)\s+confidential|سري\s+للغاية|سرّي\s+للغاية|سري\s+جدًا|سري\s+جدا|سري\s+وشخصي|سري\s+و\s*شخصي|شخصي\s+وسري|خاص\s+وسري|سري|سرّي`;
// At the start (after Re:/Fwd: and the like), alone or followed by ":", "-" or "|"; or anywhere in brackets.
const SUBJECT_START = new RegExp(String.raw`^(?:\s*(?:re|fw|fwd|aw|tr|رد|إعادة\s+توجيه|توجيه)\s*:\s*)*[\[(«]?\s*(${MARK_WORDS})\s*[\])»]?(?=\s*(?:[:\-–|/]|$))`, 'iu');
const SUBJECT_BRACKET = new RegExp(String.raw`[\[(«]\s*(${MARK_WORDS})\s*[\])»]`, 'iu');
// The text's first line is only a mark ("CONFIDENTIAL", «سري للغاية»).
const FIRST_LINE = new RegExp(String.raw`^[\s*_\[(«]*(${MARK_WORDS})[\s*_\])».:]*$`, 'iu');

export interface MailMark {
  cls: DataClass;
  en: string;
  ar: string;
  /** What gave it away, for the record: never the message's words. */
  by: 'subject' | 'text' | 'header' | 'sender' | 'folder';
}

const markClass = (word: string): DataClass => (SECRET_MARK.test(word.replace(/\s+/g, ' ').trim()) ? 'secret' : 'confidential');
const CLASS_WORD: Record<string, { en: string; ar: string }> = { confidential: { en: 'confidential', ar: 'سرية' }, secret: { en: 'secret', ar: 'سرية للغاية' } };

/** The mark a subject line carries, if any: what mail_list and mail_search show is checked with this alone. */
export function subjectMark(subject: string): DataClass | null {
  const m = SUBJECT_START.exec(subject || '') || SUBJECT_BRACKET.exec(subject || '');
  return m ? markClass(m[1]) : null;
}

/** Whether a message is marked confidential (or secret) by its sender, its Sensitivity header, or the pack's rules. */
export function mailMark(m: { subject?: string; text?: string; from?: string; box?: string; sensitivity?: string | null }, s: SensitiveSettings = sensitiveSettings()): MailMark | null {
  const said = (cls: DataClass, by: MailMark['by'], en: string, ar: string): MailMark => ({ cls, by, en, ar });
  const subj = subjectMark(m.subject || '');
  const firstLine = (m.text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const lineHit = s.mail.marks && firstLine.length <= 40 ? FIRST_LINE.exec(firstLine) : null;
  const sens = (m.sensitivity || '').trim().toLowerCase();
  const found: MailMark[] = [];
  if (s.mail.marks && subj) found.push(said(subj, 'subject', `The email is marked ${CLASS_WORD[subj].en} in its subject`, `الرسالة موسومة بأنها ${CLASS_WORD[subj].ar} في عنوانها`));
  if (lineHit) {
    const c = markClass(lineHit[1]);
    found.push(said(c, 'text', `The email is marked ${CLASS_WORD[c].en} at the top of its text`, `الرسالة موسومة بأنها ${CLASS_WORD[c].ar} في أول نصها`));
  }
  if (s.mail.marks && (sens === 'company-confidential' || sens === 'private'))
    found.push(said('confidential', 'header', 'The email was sent marked as private or confidential', 'أُرسلت الرسالة موسومة بأنها خاصة أو سرية'));
  const addr = ((m.from || '').match(/<([^>]+)>/)?.[1] || m.from || '').trim().toLowerCase();
  if (addr && s.mail.senders.some((x) => (x.startsWith('@') ? addr.endsWith(x) : addr === x)))
    found.push(said('confidential', 'sender', 'Mail from this sender is confidential in this organisation', 'البريد الوارد من هذا المرسل سري في هذه الجهة'));
  const box = (m.box || '').trim().toLowerCase();
  if (box && s.mail.folders.some((f) => box === f || box.endsWith(`/${f}`)))
    found.push(said('confidential', 'folder', 'Mail in this folder is confidential in this organisation', 'البريد في هذا المجلد سري في هذه الجهة'));
  if (!found.length) return null;
  return found.reduce((a, b) => (classRank(b.cls) > classRank(a.cls) ? b : a));
}

// ---- the pack's settings ----------------------------------------------------------------------------------

export interface SensitiveSettings {
  /** The class a conversation is raised to when personal data is found. */
  raiseTo: DataClass;
  off: Set<Kind>;
  /** How many different phone numbers or addresses in what the person sent count as a list of contacts; 0 is off. */
  contacts: number;
  mail: { marks: boolean; senders: string[]; folders: string[] };
}

/** Reads pack.yaml's sensitive block; anything it does not understand falls back to the default. */
export function parseSensitive(raw: any): SensitiveSettings {
  const to = String(raw?.raise_to || '').toLowerCase() as DataClass;
  const list = (v: any) => (Array.isArray(v) ? v : v ? [v] : []).map((x: any) => String(x).trim().toLowerCase()).filter(Boolean);
  const n = Number(raw?.contacts);
  return {
    raiseTo: DATA_CLASSES.includes(to) && classRank(to) >= classRank('confidential') ? to : 'confidential',
    off: new Set(list(raw?.off).filter((k: string): k is Kind => (KINDS as string[]).includes(k))),
    contacts: raw?.contacts === false ? 0 : Number.isFinite(n) && n >= 2 ? Math.round(n) : 10,
    mail: {
      marks: raw?.mail?.marks !== false,
      senders: list(raw?.mail?.senders).map((x: string) => (x.includes('@') ? x : `@${x}`)),
      folders: list(raw?.mail?.folders),
    },
  };
}

let settings: SensitiveSettings | null = null;
export function sensitiveSettings(): SensitiveSettings {
  if (settings) return settings;
  let raw: any = null;
  try {
    const f = path.join(config.packDir, 'pack.yaml');
    if (fs.existsSync(f)) raw = YAML.parse(fs.readFileSync(f, 'utf8'))?.sensitive;
  } catch {
    raw = null;
  }
  return (settings = parseSensitive(raw));
}
/** For checks: use these settings instead of pack.yaml's (null reads pack.yaml again). */
export function setSensitiveSettings(s: SensitiveSettings | null) {
  settings = s;
}

/** What the person sent (their message, its attachments): every kind, and a list of contacts. */
export const findInPersonText = (text: string, s = sensitiveSettings()) => findPersonal(text, { off: s.off, contacts: s.contacts });
/** What a tool brought back, or earlier in the conversation: every kind but the contacts list. */
export const findInOtherText = (text: string, s = sensitiveSettings()) => findPersonal(text, { off: s.off, contacts: false });
