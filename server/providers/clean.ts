// Models sometimes write another product's tool-call markup as plain text (<invoke>, <function_calls>
// and the like). It does nothing here, so it is removed before anyone reads it.
const NAMES = ['function_calls', 'function_results', 'invoke', 'parameter', 'tool_use', 'tool_call'];
const CANDIDATES = [...NAMES, ...NAMES.map((n) => `antml:${n}`)];
const TAG = String.raw`(?:antml:)?(?:${NAMES.join('|')})`;
const BLOCK = new RegExp(String.raw`<(${TAG})\b[^<>]*>[\s\S]*?</\1\s*>`, 'g');
const OPEN = new RegExp(String.raw`<${TAG}\b[^<>]*>`);
const CLOSE = new RegExp(String.raw`</${TAG}\s*>`, 'g');
const LONE = new RegExp(String.raw`</?${TAG}\b[^<>]*>`, 'g');
/** A block that never closes is given up on after this much text. */
const MAX_HELD = 20_000;

/** Whole text at once: for stored notes and finished answers. */
export const stripToolMarkup = (s: string) => (s.includes('<') ? s.replace(BLOCK, '').replace(LONE, '') : s);

/** Could the text after the last "<" still turn into one of the tags above? */
function tailStart(s: string): number {
  const lt = s.lastIndexOf('<');
  if (lt < 0 || s.indexOf('>', lt) >= 0) return -1;
  const body = s.slice(lt + 1).replace(/^\//, '');
  const name = body.split(/\s/)[0];
  const complete = body.length > name.length;
  return CANDIDATES.some((c) => (complete ? c === name : c.startsWith(name))) ? lt : -1;
}

/** The same for streamed text: a half-written or unclosed block is held until the rest arrives. */
export class MarkupFilter {
  private buf = '';

  push(delta: string): string {
    if (!this.buf && !delta.includes('<')) return delta;
    this.buf = (this.buf + delta).replace(BLOCK, '');
    const open = OPEN.exec(this.buf);
    // A closing tag with nothing open before it is a stray.
    if (!open) this.buf = this.buf.replace(CLOSE, '');
    const at = open ? open.index : tailStart(this.buf);
    if (at < 0) return this.take(this.buf.length);
    if (this.buf.length - at > MAX_HELD) {
      this.buf = this.buf.replace(LONE, '');
      return this.take(this.buf.length);
    }
    return this.take(at);
  }

  finish(): string {
    const out = stripToolMarkup(this.buf);
    this.buf = '';
    return out;
  }

  private take(n: number): string {
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }
}
