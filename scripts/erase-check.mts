// Erasing a record, or one field's value, for good (issue 577). An administrator who may see the record erases it,
// saying why. One field's value leaves the record, every line of its history (the line that made it included), its
// notes and its messages, and what the list's search box matches. A whole record leaves with its history, notes and
// messages. The activity record keeps a line saying it was done, by whom and why, and no value. Offline; no model.
// Usage: node --import tsx scripts/erase-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw } = k;
const { all, get, run } = await import('../server/db.ts');

const EMAIL = 'hala.nasser.quill@cedar.example';
const OLDER = 'h.nasser.older@cedar.example';
const app = { ref: 'ER-0001', kind: 'new', business_name: 'Cedar Bakery', business_name_ar: 'مخبز الأرز', activity: 'cafe', applicant_name: 'Hala Nasser', applicant_email: OLDER, submitted_at: '2026-12-10', status: 'in_review' };
const made = await Promise.resolve(k.app.fetch(new Request('http://x/api/modules/licensing/application/records', { method: 'POST', headers: { cookie: await k.login('u_khalid'), 'content-type': 'application/json', 'idempotency-key': 'erase-check-1' }, body: JSON.stringify({ data: app }) }))).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
const id = made.body?.record?.id as string;
await raw('u_khalid', 'PATCH', `/api/records/${id}`, { patch: { applicant_email: EMAIL } });
await raw('u_khalid', 'POST', `/api/records/${id}/notes`, { body: `Called the applicant; she asked us to write to ${EMAIL} rather than ${OLDER}.` });
run("INSERT INTO record_outbox (id, record_id, module, kind, to_addr, subject, body, status, at) VALUES ('ob_erase_1', ?, 'licensing', 'email', ?, 'Your application', 'Dear applicant, we write to you at the address you gave.', 'draft', '2026-12-10T00:00:00Z')", id, EMAIL);
const said = (v: string) => ({
  history: all<any>('SELECT 1 FROM record_history WHERE record_id = ? AND instr(change_json, ?) > 0', id, v).length,
  notes: all<any>('SELECT 1 FROM record_notes WHERE record_id = ? AND instr(body, ?) > 0', id, v).length,
  outbox: all<any>('SELECT 1 FROM record_outbox WHERE record_id = ? AND (instr(to_addr, ?) > 0 OR instr(body, ?) > 0)', id, v, v).length,
  record: all<any>('SELECT 1 FROM records WHERE id = ? AND (instr(data_json, ?) > 0 OR instr(search_text, ?) > 0)', id, v, v).length,
});
check('the value is in the record, its history, a note and a message before', !!id && all<any>('SELECT 1 FROM record_create_keys WHERE record_id = ?', id).length === 1 && said(EMAIL).history > 0 && said(OLDER).history > 0 && said(EMAIL).notes === 1 && said(EMAIL).outbox === 1 && said(EMAIL).record === 1, { id, email: said(EMAIL), older: said(OLDER) });

// 1. One field's value.
const officer = await raw('u_khalid', 'POST', `/api/records/${id}/erase-field`, { field: 'applicant_email', reason: 'Erasure request' });
check('someone who is not an administrator is refused, and nothing changes', officer.status === 403 && said(EMAIL).record === 1, officer.status);
const noWhy = await raw('u_aisha', 'POST', `/api/records/${id}/erase-field`, { field: 'applicant_email' });
const noField = await raw('u_aisha', 'POST', `/api/records/${id}/erase-field`, { field: 'not_a_field', reason: 'Erasure request' });
check('without a reason, or for a field the list does not have, it is refused in both languages', noWhy.status === 400 && !!noWhy.body?.error_ar && noField.status === 400 && !!noField.body?.error_ar && said(EMAIL).record === 1, [noWhy.status, noField.status]);
const version = (get<any>('SELECT version FROM records WHERE id = ?', id) as any).version;
const done = await raw('u_aisha', 'POST', `/api/records/${id}/erase-field`, { field: 'applicant_email', reason: 'Erasure request DP-0412' });
const now = { email: said(EMAIL), older: said(OLDER) };
check('the administrator erases it: gone from the record, every line of its history, its notes and its messages', done.status === 200 && Object.values(now.email).every((n) => n === 0) && Object.values(now.older).every((n) => n === 0), { status: done.status, now });
check('the key it was made with, which keeps a hash of what was sent, is gone too', all<any>('SELECT 1 FROM record_create_keys WHERE record_id = ?', id).length === 0);
const rec = (await raw('u_khalid', 'GET', `/api/records/${id}`)).body?.record;
check('the record is still there without it, one version on, and the rest of it is kept', rec?.data?.applicant_email === undefined && rec?.data?.applicant_name === 'Hala Nasser' && rec?.version === version + 1, rec?.data);
const notes = all<any>('SELECT body FROM record_notes WHERE record_id = ?', id).map((n) => n.body);
check('a note keeps its words, with the value replaced', notes.length === 1 && notes[0].includes('[erased]') && notes[0].startsWith('Called the applicant'), notes);
const found = (await raw('u_khalid', 'GET', `/api/modules/licensing/application/records?q=${encodeURIComponent('quill@cedar')}`)).body?.records || [];
check('the list’s search no longer finds the record by it', !found.some((r: any) => r.id === id), found.length);
const line = get<any>("SELECT * FROM ledger WHERE action = 'record.field_erased' AND subject = ?", id);
check('the activity record says who erased which field and why, and holds no value', !!line && line.actor === 'u_aisha' && JSON.parse(line.data_json).reason === 'Erasure request DP-0412' && !/cedar\.example/.test(`${line.summary} ${line.data_json}`), line?.summary);

// 2. The whole record.
const stranger = await raw('u_noura', 'DELETE', `/api/records/${id}`, { reason: 'Erasure request' });
const officer2 = await raw('u_khalid', 'DELETE', `/api/records/${id}`, { reason: 'Erasure request' });
check('nobody but an administrator who may see it can erase a record', [403, 404].includes(stranger.status) && officer2.status === 403 && !!get('SELECT 1 FROM records WHERE id = ?', id), [stranger.status, officer2.status]);
const noWhy2 = await raw('u_aisha', 'DELETE', `/api/records/${id}`, {});
check('erasing a record without a reason is refused in both languages', noWhy2.status === 400 && !!noWhy2.body?.error_ar && !!get('SELECT 1 FROM records WHERE id = ?', id), noWhy2.status);
const gone = await raw('u_aisha', 'DELETE', `/api/records/${id}`, { reason: 'Erasure request DP-0412' });
const left = ['records WHERE id', 'record_history WHERE record_id', 'record_notes WHERE record_id', 'record_outbox WHERE record_id'].map((t) => all<any>(`SELECT 1 FROM ${t} = ?`, id).length);
check('the administrator erases it: the record, its history, notes and messages are gone', gone.status === 200 && left.every((n) => n === 0) && (await raw('u_aisha', 'GET', `/api/records/${id}`)).status === 404, { status: gone.status, left });
const erased = get<any>("SELECT * FROM ledger WHERE action = 'record.erased' AND subject = ?", id);
check('the activity record says who erased a record of which list and why, with no value or title from it', !!erased && erased.actor === 'u_aisha' && JSON.parse(erased.data_json).entity === 'application' && !/Hala|Cedar|ER-0001/.test(`${erased.summary} ${erased.data_json}`), erased?.summary);
check('the earlier lines of the activity record are kept as they were', !!get("SELECT 1 FROM ledger WHERE action = 'record.created' AND subject = ?", id));

k.done('erase-check');
