// Small text helpers the agent's parts share (stage 9E, from harness.ts): shortening, the sources' numbers,
// and a rough token count for when a provider reports none.

// String lengths count UTF-16 units, and an emoji (or another character outside the basic plane) takes
// two of them. A cut between the two leaves half a character, which some model APIs refuse outright
// ("no low surrogate in string"); the refused text then stays in the job and every later request fails.
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Stored text as it goes into the model's instructions (a note, a brief, an agent's name, instructions or
 * journal, a desk's rule): plain text that cannot open or close a section of them. The "<" of anything that
 * reads as a tag becomes "‹", and a role word at the start of a line ("system:", "assistant:") is quoted.
 * Applied where the text is read, so notes saved before read the same way and what the person sees is theirs.
 */
export function plainForPrompt(s: string): string {
  return s.replace(/<(?=\s*\/?\s*[\p{L}_!?])/gu, '‹').replace(/^([ \t]*)(system|assistant|developer|user|human|tool)([ \t]*):/gimu, '$1"$2"$3:');
}

/**
 * Reasoning a model wrote inside the answer (`<think>…</think>`), including a block it never closed.
 * The words around the block are kept. Nothing is trimmed when the text has no such tag.
 */
export function stripThink(s: string): string {
  if (!s.includes('<think') && !s.includes('</think>')) return s;
  let out = s.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  const open = out.search(/<think\b/i);
  if (open >= 0) out = out.slice(0, open);
  return out.replace(/^\s+/, '').replace(/\s+$/, '');
}

/** The first n units of s, one fewer where the cut would split a character in two. */
export function cutText(s: string, n: number) {
  if (s.length <= n) return s;
  const end = Math.max(0, n);
  return s.slice(0, end > 0 && isHigh(s.charCodeAt(end - 1)) ? end - 1 : end);
}

/** The last n units of s, one fewer where the cut would split a character in two. */
export function tailText(s: string, n: number) {
  if (s.length <= n) return s;
  const start = s.length - Math.max(0, n);
  return s.slice(start < s.length && isLow(s.charCodeAt(start)) ? start + 1 : start);
}

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** s with any half character replaced by U+FFFD, as String.prototype.toWellFormed does. */
export const wellFormed = (s: string) => s.replace(LONE, '\uFFFD');

/** A JSON.stringify replacer that makes every string value well-formed before it is written. Property names
 * are left as they are: a half character in a key is not expected. */
export const wellFormedJson = (_key: string, v: unknown) => (typeof v === 'string' ? wellFormed(v) : v);

/** Shortens long text at its end, keeping its lines. */
export const capText = (s: string, n: number) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);

export const dropSourceNumbers = (s: string) => (s.includes('[') ? s.replace(/[ \t]?(?:\[\d{1,3}\])+/g, '') : s);

export const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? cutText(one, n - 1).trimEnd() + '…' : one;
};

export const isArabicChar = (c: number) => (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfeff);

/** Rough count for when a provider reports none: about 4 characters a token for Latin script, 2.5 for Arabic. */
export function estimateTokens(s: string) {
  let ar = 0;
  for (let i = 0; i < s.length; i++) if (isArabicChar(s.charCodeAt(i))) ar++;
  return Math.round((s.length - ar) / 4 + ar / 2.5);
}

/**
 * What a line of the activity record calls a piece of work. Work in a conversation, and a helper's part
 * of it, is named by its kind and not by its title: the title is the person's own first words, the record
 * cannot be changed afterwards, and deleting the conversation must take those words with it. Activity
 * shows the title beside the line while the work is still there (server/app.ts, /ledger).
 */
export function workName(job: { title: string; thread_id?: string | null; origin?: string | null }) {
  if (!job.thread_id && job.origin !== 'helper') return job.title;
  switch (job.origin) {
    case 'helper':
      return 'a helper’s part of the work';
    case 'routine':
      return 'a workflow’s run in a conversation';
    case 'agent':
      return 'an assistant’s task';
    case 'api':
    case 'mcp':
    case 'a2a':
      return 'a request from another program';
    default:
      return 'a request in a conversation';
  }
}
/** The same, at the start of a line. */
export const WorkName = (job: Parameters<typeof workName>[0]) => {
  const n = workName(job);
  return n.charAt(0).toUpperCase() + n.slice(1);
};
