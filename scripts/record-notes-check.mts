// Who may add a note to a record (server/modules/registry.ts addNoteAs, issue 534). A note is read by everyone who
// opens the record, so it needs write access, as an edit does: an auditor, who reads everything and changes
// nothing, is refused on a record of any class, by the route and by any other path that adds notes; people who may
// edit the record still add notes; and the record page offers the note box only to them (canWrite). Offline.
// Usage: node --import tsx scripts/record-notes-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { listRecords } = await import('../server/records.ts');
const { addNoteAs } = await import('../server/modules/registry.ts');
const { getUserById } = await import('../server/auth.ts');
const { all } = await import('../server/db.ts');

const app = listRecords(null, { module: 'licensing', entity: 'application', limit: 1 })[0];
const inq = listRecords(null, { module: 'inquiries', entity: 'inquiry', limit: 1 })[0];
const notesOn = (id: string) => all<{ body: string; by: string }>('SELECT body, by FROM record_notes WHERE record_id = ?', id);

const before = notesOn(app.id).length;
const view = await k.raw('u_omar', 'GET', `/api/records/${app.id}`);
k.check('the auditor can open a confidential application', view.status === 200, view.status);
k.check('…and is not offered the note box', view.body?.canWrite === false, view.body?.canWrite);
const a1 = await k.raw('u_omar', 'POST', `/api/records/${app.id}/notes`, { body: 'Checked by audit.' });
k.check('an auditor cannot add a note to a confidential application (403)', a1.status === 403 && /not add notes/.test(a1.body?.error || ''), a1);
const a2 = await k.raw('u_omar', 'POST', `/api/records/${inq.id}/notes`, { body: 'Checked by audit.' });
k.check('…nor to an internal inquiry', a2.status === 403, a2);
// Someone the record is closed to gets the answer a made-up id gets: nothing says the record is there.
const closed = await k.raw('u_sara', 'POST', `/api/records/${app.id}/notes`, { body: 'Seen by someone else.' });
const none = await k.raw('u_sara', 'POST', '/api/records/rec_made_up/notes', { body: 'Seen by someone else.' });
k.check('a person the application is closed to gets 404, in the words a made-up id gets', closed.status === 404 && none.status === 404 && JSON.stringify(closed.body) === JSON.stringify(none.body), { closed, none });
k.check('no note was stored under the auditor or the officer', notesOn(app.id).length === before && !notesOn(inq.id).some((n) => n.by === 'u_omar'), notesOn(app.id).length - before);
let thrown = '';
try {
  addNoteAs({ kind: 'agent', user: getUserById('u_omar')! }, app.id, 'From an assistant working for the auditor.');
} catch (e) {
  thrown = (e as Error).message;
}
k.check('another path that adds notes (an assistant working for the auditor) is refused the same way', /not add notes/.test(thrown), thrown);

const ok = await k.raw('u_khalid', 'POST', `/api/records/${app.id}/notes`, { body: 'Site plan received at the counter.' });
k.check('the section head still adds a note', ok.status === 200 && notesOn(app.id).some((n) => n.by === 'u_khalid'), ok.status);
const canNote = await k.raw('u_khalid', 'GET', `/api/records/${app.id}`);
k.check('…and is offered the note box', canNote.body?.canWrite === true, canNote.body?.canWrite);

k.done('record-notes-check');
