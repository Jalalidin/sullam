// Words for people from a failure (stage 7A). A sentence Sullam wrote passes as it is; a runtime's own
// message (an error code, a stack, JSON, an HTML page) goes to the log and a plain sentence goes to the
// person. The web app holds the same line (web/lib/errors.ts); scripts/agent-check.mts keeps them in step.
import { FriendlyError, ProviderHttpError, scrubUserinfo } from './providers/http.ts';

const TECHNICAL = new RegExp(
  [
    String.raw`\bE(?:CONN\w+|NOTFOUND|TIMEDOUT|AI_AGAIN|NOENT|ACCES|PERM|PIPE|EXIST|ISDIR|NOTDIR|ADDRINUSE|HOSTUNREACH|NETUNREACH|MFILE|NOSPC)\b`,
    String.raw`\b(?:SQLITE_[A-Z_]+|ERR_[A-Z_]+)\b`,
    String.raw`Cannot read propert|is not a function|is not defined|is not iterable|Maximum call stack|\bundefined\b|\bnull\b|\bNaN\b`,
    String.raw`Unexpected (?:token|end of|character)|in JSON at|JSON\.parse|\[object \w+\]|Failed to (?:execute|construct|read|set) '`,
    String.raw`<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>|\bat (?:async )?[\w.$<>]+ \(|\.(?:ts|tsx|js|mjs|cjs):\d+`,
    String.raw`^\s*[{[]|^(?:HTTP )?\d{3}(?:$|:|\s+[A-Z])|\bstatus code \d{3}\b`,
    String.raw`^(?:Request failed|Internal Server Error|Bad Gateway|Bad Request|Service Unavailable|Gateway Time-?out|Not Implemented|Forbidden|Unauthorized|Too Many Requests|Payload Too Large|Conflict|Unprocessable Entity|Error|Unknown error)\.?$`,
  ].join('|'),
);

/** True for text no person should be shown as it is. */
export function looksTechnical(msg: string): boolean {
  return !msg.trim() || msg.length > 400 || TECHNICAL.test(msg);
}

export const SERVER_ERROR = 'Something went wrong on the server. Try again.';

// A connection that failed, in words: what the person can check.
const CONNECT: [RegExp, string][] = [
  [/ECONNREFUSED/, 'Nothing answered at that address. Check it, and that the service there is running.'],
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo/, 'That address could not be found. Check that it is spelled right.'],
  [/ETIMEDOUT|timed? ?out|aborted due to timeout/i, 'That address did not answer in time.'],
  [/CERT_|certificate|self[- ]signed|SSL|TLS/i, 'The address’s security certificate was not accepted.'],
  [/ECONNRESET|socket hang up|EPIPE/, 'The connection closed before an answer came. Try again.'],
  [/fetch failed|ENETUNREACH|EHOSTUNREACH/, 'Could not connect to that address.'],
];

const ownText = (e: unknown) => String((e as { message?: unknown } | null)?.message ?? e ?? '').trim();
// fetch() puts the network's reason under cause ("fetch failed" says nothing by itself).
const causeText = (e: unknown) => {
  const c = (e as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  return c ? `${String(c.code ?? '')} ${String(c.message ?? '')}`.trim() : '';
};

/**
 * The message to send a person for a failure. Runtime errors (TypeError and the like) and anything that
 * looks technical become `fallback`, or a connection sentence when the network was the cause; the cause
 * is logged under `where` when given.
 */
export function plainError(e: unknown, fallback = SERVER_ERROR, where?: string): string {
  const msg = scrubUserinfo(ownText(e));
  // Written for people already: a model service's failure in Sullam's words, with the service's own reason.
  if ((e instanceof FriendlyError || e instanceof ProviderHttpError) && msg) return msg;
  const name = (e as Error)?.name || '';
  const bug = /^(?:Type|Reference|Syntax|Range|Internal|Eval|URI)Error$/.test(name);
  if (!bug && !looksTechnical(msg)) return msg;
  if (where) console.error(`[sullam] ${where}:`, e);
  const all = `${msg} ${causeText(e)}`;
  const net = CONNECT.find(([re]) => re.test(all));
  return net ? net[1] : fallback;
}

/** Where JSON text breaks, as words (" near character 13"), from JSON.parse's own message; empty when it does not say. */
export function jsonSpot(e: unknown): string {
  const m = /position (\d+)/.exec(String((e as Error)?.message ?? ''));
  return m ? ` near character ${Number(m[1]) + 1}` : '';
}
