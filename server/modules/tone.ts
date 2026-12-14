// Status colours by meaning. Kept apart from the manifest so the browser can use it without the
// formula engine and the working calendar behind it.
export type Tone = 'accent' | 'attention' | 'ok' | 'danger' | 'info' | 'neutral';

// Any client's states read the same way across the product.
const TONE_RULES: [RegExp, Tone][] = [
  [/^(approved|won|done|answered|active|completed|renewed|resolved|paid|pass|valid|signed|closed|in_service|issued)$/, 'ok'],
  [/^(rejected|lost|failed|fail|cancelled|canceled|expired|terminated|overdue|in_arrears|retired)$/, 'danger'],
  [/^(needs_info|on_hold|waiting|pending|renewal_due|due|minor_issues|blocked|escalated|expiring|follow_up|maintenance)$/, 'attention'],
  [/^(new|lead|draft|prospect|open|submitted|planned|scheduled)$/, 'info'],
  [/^(in_review|in_progress|qualified|proposal|negotiation|drafted|review|reply_drafted)$/, 'accent'],
];
/** The colour a status id reads as: the pack's own tone, else by meaning, else neutral. */
export function toneOf(id: string, explicit?: Tone): Tone {
  if (explicit) return explicit;
  for (const [re, tone] of TONE_RULES) if (re.test(id)) return tone;
  return 'neutral';
}

/**
 * A status a record ends in (approved, rejected, closed, answered…), read from the meaning of its id whatever
 * colour the pack gives it. Every other status is open work: what a list's "Open" chip shows (#579).
 */
export function isFinalStatus(id: string): boolean {
  const tone = toneOf(id);
  return tone === 'ok' || tone === 'danger';
}
