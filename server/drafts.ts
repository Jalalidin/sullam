// Letters and messages Sullam drafts stay editable until a person approves them. One shape for the
// briefing's drafts, chat approvals and record outboxes: the recipient comes from the record and is
// never edited here; the subject and the text can be, in English and Arabic.
export const DRAFT_FIELDS = ['subject', 'subject_ar', 'body', 'body_ar'] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];

export interface Draft {
  to: string | null;
  subject?: string | null;
  subject_ar?: string | null;
  body: string;
  body_ar?: string | null;
  /**
   * The class of what the letter was written from (its record), when the tool knows it. The card that asks to send
   * it is marked at least that class, whatever else the work read (server/agent/toolrun.ts requestApproval).
   */
  dataClass?: string | null;
  /** What a person may change before approving. */
  editable: DraftField[];
  /** A recipient whose address reads as another, said in both languages (#302). */
  toNote?: { en: string; ar: string } | null;
}
export type DraftEdits = Partial<Record<DraftField, string>>;

export class DraftError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const MAX: Record<DraftField, number> = { subject: 300, subject_ar: 300, body: 20000, body_ar: 20000 };
const WORD: Record<DraftField, string> = { subject: 'the subject', subject_ar: 'the Arabic subject', body: 'the text', body_ar: 'the Arabic text' };
const WORD_AR: Record<DraftField, string> = { subject: 'الموضوع', subject_ar: 'الموضوع بالعربية', body: 'النص', body_ar: 'النص بالعربية' };

/** "the text and the Arabic subject" */
export const changedWords = (fields: string[], lang: 'en' | 'ar' = 'en') => {
  const w = fields.filter((f): f is DraftField => f in WORD).map((f) => (lang === 'ar' ? WORD_AR[f] : WORD[f]));
  return w.length <= 1 ? w.join('') : `${w.slice(0, -1).join(', ')} ${lang === 'ar' ? 'و' : 'and '}${w[w.length - 1]}`;
};

/**
 * Keeps only the fields a person may change and actually changed. Anything else (an unknown field,
 * the recipient, an empty letter, text past the limit) is refused rather than silently dropped.
 */
export function cleanEdits(original: Partial<Record<DraftField, string | null | undefined>>, raw: unknown, editable: readonly DraftField[]): DraftEdits {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new DraftError(400, 'Edits are the changed subject and text.');
  const out: DraftEdits = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === 'to') throw new DraftError(400, 'The recipient comes from the record and cannot be changed here.');
    if (!(DRAFT_FIELDS as readonly string[]).includes(k) || !editable.includes(k as DraftField)) throw new DraftError(400, `${k} cannot be changed on this draft.`);
    if (typeof v !== 'string') throw new DraftError(400, `${WORD[k as DraftField]} must be text.`);
    const f = k as DraftField;
    // Keep line breaks and tabs; drop other control characters and trailing spaces.
    const text = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+$/gm, '').trim();
    if (text.length > MAX[f]) throw new DraftError(400, `${WORD[f][0].toUpperCase()}${WORD[f].slice(1)} is too long (${MAX[f].toLocaleString('en')} characters at most).`);
    if (!text && (f === 'body' || f === 'subject') && (original[f] || '').trim()) throw new DraftError(400, `${WORD[f][0].toUpperCase()}${WORD[f].slice(1)} cannot be empty.`);
    if (text !== (original[f] || '').trim()) out[f] = text;
  }
  return out;
}

/** The draft as approved: the original with a person's edits laid over it. */
export const withEdits = (d: Draft, e: DraftEdits): Draft => ({ ...d, ...e });
