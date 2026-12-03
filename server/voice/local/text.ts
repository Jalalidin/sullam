// Text on its way to being heard, on the server: the same rules as web/voice/speech.ts, which the page
// uses for the realtime engines. Kept as a copy because the packed app carries no web sources; change
// both together.
/** An answer as it should be spoken: no code, link addresses, source marks or formatting signs. */
export const forSpeech = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' ')
    .replace(/[`*_#>|]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

export const isArabicText = (s: string) => /[؀-ۿ]/.test(s);

/**
 * Takes an answer as it streams in and hands back whole sentences, so speaking can start before the
 * answer is finished. Only the first paragraph is spoken: in a call the model puts detail after a
 * blank line, where it is shown on screen and not read out.
 */
export class Sentences {
  private buf = '';
  private closed = false;
  /** How many characters have been handed out to be spoken. */
  spoken = 0;

  push(delta: string): string[] {
    if (this.closed) return [];
    this.buf += delta;
    const out: string[] = [];
    const stop = this.buf.search(/\n\s*\n/);
    let text = this.buf;
    if (stop >= 0 && this.buf.slice(0, stop).trim()) {
      text = this.buf.slice(0, stop) + '\n';
      this.closed = true;
    }
    let from = 0;
    const end = /[.!?؟…。]+["')\]]*(?=\s)|\n/g;
    let m: RegExpExecArray | null;
    while ((m = end.exec(text))) {
      const piece = text.slice(from, m.index + m[0].length);
      // A sentence is worth a breath of its own; "1." or "e.g." is not.
      if (forSpeech(piece).length < 14 && !this.closed) continue;
      out.push(piece);
      from = m.index + m[0].length;
    }
    this.buf = this.closed ? '' : text.slice(from);
    if (this.closed && from < text.length) out.push(text.slice(from));
    return this.take(out);
  }

  /** The answer is over: whatever is left of the first paragraph. */
  flush(): string[] {
    if (this.closed) return [];
    this.closed = true;
    const rest = this.buf;
    this.buf = '';
    return this.take([rest]);
  }

  private take(pieces: string[]) {
    const out = pieces.map(forSpeech).filter((s) => /[\p{L}\p{N}]/u.test(s));
    for (const s of out) this.spoken += s.length;
    return out;
  }
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/**
 * True when what the microphone heard is the assistant's own voice coming back from the speaker.
 * Echo cancellation removes nearly all of it; this catches the rest, so Sullam never answers itself.
 */
export function isEcho(heard: string, spokenLately: string) {
  const h = words(heard);
  if (!h.length || !spokenLately) return false;
  const said = new Set(words(spokenLately));
  const hits = h.filter((w) => said.has(w)).length;
  return h.length <= 2 ? hits === h.length : hits / h.length >= 0.6;
}
