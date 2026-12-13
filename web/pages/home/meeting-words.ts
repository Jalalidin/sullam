// Small pure helpers for the meeting page, kept apart so the server checks can test them.

/** 0:42, 12:05 or 1:02:05 from the start of the meeting. */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Letters to add, drop or change to turn one word into the other. */
function distance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Greetings that sound like the default name; a meeting often opens with one. */
const GREETINGS = new Set(['salam', 'salaam', 'salem', 'selam', 'shalom']);
/** Whether a heard word is the assistant's name as speech recognition spelled it ("Suleim", "Sulam" for Sullam):
 *  the same first letter and at most two letters apart (one for a four-letter name; exact when shorter). */
function sameName(word: string, name: string) {
  const w = plain(word);
  if (w === name) return true;
  if (w[0] !== name[0] || GREETINGS.has(w)) return false;
  const room = name.length >= 5 ? 2 : name.length === 4 ? 1 : 0;
  return Math.abs(w.length - name.length) <= room && distance(w, name) <= room;
}
/**
 * "Sullam, list the decisions so far" said out loud: the request after the assistant's name, or null.
 * Speech recognition spells the name several ways, so near spellings count too. Two words at
 * least, so the name said in passing ("thanks, Sullam") is not taken as a request.
 */
export function spokenRequest(text: string, name: string): string | null {
  const n = plain((name || 'Sullam').trim());
  let rest: string | undefined;
  if (/\s/.test(n)) {
    // A name of several words is matched as written.
    rest = text.match(new RegExp(`^\\s*(?:(?:hey|ok|okay|hi)[\\s,]+)?${escapeRe(n)}(?![\\p{L}\\p{N}])[\\s,.:;!?،-]*(.*)$`, 'iu'))?.[1];
  } else {
    const first = text.match(/^\s*(?:(?:hey|ok|okay|hi)[\s,]+)?([\p{L}\p{M}\p{N}'’]+)[\s,.:;!?،-]*(.*)$/iu);
    if (first && sameName(first[1], n)) rest = first[2];
  }
  rest ??= text.match(/^\s*يا\s*(?:سُلّم|سُلَّم|سلّم|سلم|سُلم)[\s،,.:!؟-]*(.*)$/u)?.[1];
  rest = rest?.trim() || '';
  return rest.split(/\s+/).filter(Boolean).length >= 2 ? rest : null;
}

/** Where a line was heard: the room's microphone, this computer's sound (an online call), or typed. */
export type Heard = 'mic' | 'call' | 'typed';
/**
 * What a transcript line asks of the assistant, if anything. A request heard while this computer's sound is
 * shared may be anyone on the call, so it waits for the person to tap before it runs (`tap`).
 */
export function askFromLine(text: string, name: string, heard: Heard): { request: string; tap: boolean } | null {
  if (heard === 'typed') return null;
  const request = spokenRequest(text, name);
  return request ? { request, tap: heard === 'call' } : null;
}
