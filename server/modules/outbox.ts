// Drafts in a record's outbox: a person edits them, approves them into the queue or discards them.
// Sullam's own proactive drafts go through proactive/engine.ts, which adds the briefing's checks.
import { get, now, run, J, P } from '../db.ts';
import { publish } from '../events.ts';
import { record as ledger } from '../ledger.ts';
import { getRecord } from '../records.ts';
import type { User } from '../policy.ts';
import { DraftError, changedWords, cleanEdits, type DraftField } from '../drafts.ts';
import { insertNote, type OutboxRow } from './store.ts';

export function getOutboxItem(id: string): OutboxRow | undefined {
  const r = get<any>('SELECT * FROM record_outbox WHERE id = ?', id);
  return r ? { ...r, data: P(r.data_json) } : undefined;
}

/** The text of an outbox item as a draft (Sullam keeps the Arabic subject of its own drafts in data). */
export const outboxText = (o: OutboxRow) => ({ subject: o.subject, subject_ar: o.data?.subject_ar ?? null, body: o.body, body_ar: o.body_ar });
export const outboxEditable = (o: OutboxRow): DraftField[] => ['subject', ...(o.data?.subject_ar ? (['subject_ar'] as const) : []), 'body', ...(o.body_ar ? (['body_ar'] as const) : [])];
const subjectOf = (o: OutboxRow) => o.subject || 'the message';

export type DraftEdit = { user: User; item: OutboxRow; before: ReturnType<typeof outboxText>; fields: DraftField[] };
const editListeners: ((e: DraftEdit) => void)[] = [];
/** Lets a feature learn from people's edits to drafts (the desks turn them into signals for lessons). */
export const onDraftEdited = (fn: (e: DraftEdit) => void) => void (editListeners.includes(fn) || editListeners.push(fn));
const subjectArOf = (o: OutboxRow) => o.data?.subject_ar || o.subject || 'الرسالة';

/**
 * Saves a person's changes to a draft that is still a draft. The first version Sullam wrote is kept
 * in data.original so the record and the Ledger can show what the person changed. Callers check
 * that the person may edit it.
 */
export function editOutboxDraft(user: User, o: OutboxRow, raw: unknown, opts: { deskId?: string | null; quiet?: boolean } = {}) {
  if (o.status !== 'draft') throw new DraftError(409, o.status === 'queued' ? 'This has already been approved and queued, so it can no longer be edited.' : 'This draft is no longer open.');
  const edits = cleanEdits(outboxText(o), raw, outboxEditable(o));
  const fields = Object.keys(edits) as DraftField[];
  if (!fields.length) return { item: o, fields };
  const before = outboxText(o);
  const data = {
    ...(o.data || {}),
    ...(edits.subject_ar !== undefined ? { subject_ar: edits.subject_ar } : {}),
    original: o.data?.original || before,
    edited: { by: user.id, at: now(), fields: [...new Set([...(o.data?.edited?.fields || []), ...fields])] },
  };
  run('UPDATE record_outbox SET subject = ?, body = ?, body_ar = ?, data_json = ? WHERE id = ?', edits.subject ?? o.subject, edits.body ?? o.body, edits.body_ar ?? o.body_ar, J(data), o.id);
  const item = getOutboxItem(o.id)!;
  const rec = getRecord(o.record_id);
  if (!opts.quiet)
    insertNote({
      recordId: o.record_id,
      body: `${user.name} edited ${changedWords(fields)} of “${subjectOf(item)}”. It is still a draft; nothing has been sent.`,
      bodyAr: `عدّل ${user.name_ar || user.name} ${changedWords(fields, 'ar')} في «${subjectArOf(item)}». ما زالت مسودة، ولم يُرسل شيء.`,
      by: user.id,
      byType: 'user',
    });
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'outbox.edited',
    subject: o.record_id,
    deskId: opts.deskId ?? null,
    summary: `${user.name} edited ${changedWords(fields)} of the draft “${subjectOf(item)}”${rec ? ` for ${rec.title}` : ''} before approval (not sent).`,
    data: { outboxId: o.id, fields, before: Object.fromEntries(fields.map((f) => [f, before[f]])), after: edits },
  });
  for (const fn of editListeners) {
    try {
      fn({ user, item, before, fields });
    } catch {
      /* learning from an edit must never block saving it */
    }
  }
  publish('records', 'record.outbox', { recordId: o.record_id, id: o.id, status: item.status });
  return { item, fields };
}

/** A person approves an outbox draft (with any last edits). There is no mail connector, so it waits queued. */
export function queueOutboxDraft(user: User, o: OutboxRow, raw?: unknown) {
  if (o.status !== 'draft') throw new DraftError(409, 'This has already been approved, queued or discarded.');
  const { fields } = editOutboxDraft(user, o, raw, { quiet: true });
  const cur = getOutboxItem(o.id)!;
  run('UPDATE record_outbox SET status = ?, data_json = ? WHERE id = ?', 'queued', J({ ...(cur.data || {}), approvedBy: user.id, approvedAt: now() }), o.id);
  const rec = getRecord(o.record_id);
  const edited = fields.length > 0;
  insertNote({
    recordId: o.record_id,
    body: `${user.name} ${edited ? `edited ${changedWords(fields)} of` : 'approved'} “${subjectOf(cur)}”${edited ? ', approved it' : ''} and queued it. This installation has no outbound mail connector, so it is held in the outbox until one is connected.`,
    bodyAr: `${edited ? `عدّل ${user.name_ar || user.name} ${changedWords(fields, 'ar')} في «${subjectArOf(cur)}» ثم اعتمدها` : `اعتمد ${user.name_ar || user.name} «${subjectArOf(cur)}»`} ووضعها في قائمة الإرسال. لا يوجد في هذا التثبيت موصل بريد صادر، لذا تبقى في صندوق الصادر حتى يُربط موصل.`,
    by: user.id,
    byType: 'user',
  });
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'outbox.queued',
    subject: o.record_id,
    summary: `${user.name} ${edited ? 'edited and approved' : 'approved'} “${subjectOf(cur)}”${rec ? ` for ${rec.title}` : ''}; it is queued in the outbox (no mail connector, nothing sent).`,
    data: { outboxId: o.id, edited: fields },
  });
  publish('records', 'record.outbox', { recordId: o.record_id, id: o.id, status: 'queued' });
  return getOutboxItem(o.id)!;
}

export function discardOutboxDraft(user: User, o: OutboxRow) {
  if (o.status !== 'draft') throw new DraftError(409, 'Only drafts can be discarded.');
  run('UPDATE record_outbox SET status = ?, data_json = ? WHERE id = ?', 'cancelled', J({ ...(o.data || {}), discardedBy: user.id, discardedAt: now() }), o.id);
  const rec = getRecord(o.record_id);
  insertNote({
    recordId: o.record_id,
    body: `${user.name} discarded the draft “${subjectOf(o)}”. It will not be sent.`,
    bodyAr: `ألغى ${user.name_ar || user.name} المسودة «${subjectArOf(o)}»، ولن تُرسل.`,
    by: user.id,
    byType: 'user',
  });
  ledger({ actor: user.id, actorType: 'user', action: 'outbox.discarded', subject: o.record_id, summary: `${user.name} discarded the draft “${subjectOf(o)}”${rec ? ` for ${rec.title}` : ''}.`, data: { outboxId: o.id } });
  publish('records', 'record.outbox', { recordId: o.record_id, id: o.id, status: 'cancelled' });
  return getOutboxItem(o.id)!;
}
