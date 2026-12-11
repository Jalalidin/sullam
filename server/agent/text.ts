// Small text helpers the agent's parts share (stage 9E, from harness.ts): shortening, the sources' numbers,
// and a rough token count for when a provider reports none.
/** Shortens long text at its end, keeping its lines. */
export const capText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export const dropSourceNumbers = (s: string) => (s.includes('[') ? s.replace(/[ \t]?(?:\[\d{1,3}\])+/g, '') : s);

export const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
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
