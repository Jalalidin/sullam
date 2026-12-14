// A file saved from the Library, a proof of work saved as a file, a file saved from a chat, and a conversation copied,
// saved or printed are each written in the activity record (issue 399): one line naming who, what and its class,
// never its title or content. Opening it in the page writes nothing, nor does a later part of the same download,
// nor a request for something the person may not see.
// Usage: node --import tsx scripts/download-log-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw } = k;
const { all } = await import('../server/db.ts');
const { ingest } = await import('../server/kb/ingest.ts');
const { invalidate } = await import('../server/kb/store.ts');
const { afterIngest } = await import('../server/kb/search.ts');

const dir = fs.mkdtempSync(path.join(k.dir, 'dl-'));
const add = async (name: string, title: string, text: string, classification: any, acl: string[]) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  const d = await ingest({ title, collection: 'Check downloads', lang: 'en', classification, acl, source: 'upload', file, fileName: name, createdBy: 'u_khalid' });
  invalidate();
  afterIngest();
  return d;
};
const open = await add('fee-schedule.txt', 'Fee schedule for the Harbourline kiosks', 'Kiosk fees for 2027.', 'internal', []);
const kept = await add('kept.txt', 'Kept to Khalid', 'Only Khalid reads this.', 'internal', ['user:u_khalid']);
const lines = (id: string) => all<any>("SELECT * FROM ledger WHERE action = 'library.downloaded' AND subject = ?", id);

const shown = await raw('u_noura', 'GET', `/api/library/file/${open.id}`);
check('opening a text file in the page writes nothing', shown.status === 200 && lines(open.id).length === 0, { status: shown.status, lines: lines(open.id).length });

const saved = await raw('u_noura', 'GET', `/api/library/file/${open.id}?download=1`);
const got = lines(open.id);
check('saving it writes one line, naming the person and the document', saved.status === 200 && got.length === 1 && got[0].actor === 'u_noura' && got[0].actor_type === 'user', got.map((l) => l.summary));
check('…with its kind and class, and not its title or content', !!got[0] && JSON.parse(got[0].data_json).dataClass === 'internal' && !/Harbourline|Kiosk/.test(`${got[0].summary} ${got[0].data_json}`), got[0]?.summary);

const part = await k.app.fetch(new Request(`http://x/api/library/file/${open.id}?download=1`, { headers: { cookie: await k.login('u_noura'), range: 'bytes=5-' } }));
check('a later part of the same download writes no second line', [200, 206].includes(part.status) && lines(open.id).length === 1, { status: part.status, lines: lines(open.id).length });

const refused = await raw('u_noura', 'GET', `/api/library/file/${kept.id}?download=1`);
check('a file the person may not see is refused, and nothing is written', refused.status === 404 && lines(kept.id).length === 0, refused.status);

const listed = (await raw('u_omar', 'GET', '/api/ledger?action=library.downloaded')).body?.entries || [];
check('the auditor finds it in the activity record', listed.some((e: any) => e.subject === open.id && e.actor === 'u_noura'), listed.length);

// The proof of a piece of work, saved as a file: one line, by the work's kind and class, never its title. Reading it in
// the page writes nothing, and someone with no part in the work is refused.
const S = await import('../server/agent/store.ts');
{
  const j = S.insertJob({ user_id: 'u_khalid', title: 'Proof check for the Harbourline kiosks', prompt: 'Check the kiosk fees.', origin: 'agent', rung: 'draft' });
  const said = () => all<any>("SELECT * FROM ledger WHERE action = 'proof.downloaded' AND subject = ?", j.id);
  const shown = await raw('u_khalid', 'GET', `/api/jobs/${j.id}/proof`);
  check('reading a proof in the page writes nothing', shown.status === 200 && said().length === 0, { status: shown.status, lines: said().length });
  const saved = await raw('u_khalid', 'GET', `/api/jobs/${j.id}/proof?format=md`);
  const got = said();
  check('saving a proof as a file writes one line, naming the person and the work', saved.status === 200 && got.length === 1 && got[0].actor === 'u_khalid' && got[0].job_id === j.id, got.map((l) => l.summary));
  check('…with its kind and class, and not its title', !!got[0] && JSON.parse(got[0].data_json).origin === 'agent' && !/Harbourline|kiosk/i.test(`${got[0].summary} ${got[0].data_json}`), got[0]?.summary);
  const other = await raw('u_noura', 'GET', `/api/jobs/${j.id}/proof?format=md`);
  check('someone with no part in the work is refused, and nothing more is written', other.status === 404 && said().length === 1, other.status);
}

// A file from a chat, saved: one line, as for the Library. Opened in the page, a later part of the same download, or
// another person's file: nothing.
{
  const { addFile } = await import('../server/attachments/service.ts');
  const { getUserById } = await import('../server/auth.ts');
  const a = await addFile(getUserById('u_noura')!, { name: 'harbourline-notes.txt', type: 'text/plain', buf: Buffer.from('Harbourline kiosk notes for the committee.') });
  const said = () => all<any>("SELECT * FROM ledger WHERE action = 'attachment.downloaded' AND subject = ?", a.id);
  const shown = await raw('u_noura', 'GET', `/api/attachments/${a.id}/file`);
  check('opening a chat file in the page writes nothing', shown.status === 200 && said().length === 0, { status: shown.status, lines: said().length });
  const saved = await raw('u_noura', 'GET', `/api/attachments/${a.id}/file?download=1`);
  const got = said();
  check('saving a chat file writes one line, with its kind and class, and not its name or content', saved.status === 200 && got.length === 1 && got[0].actor === 'u_noura' && !!JSON.parse(got[0].data_json).dataClass && !/harbourline|kiosk/i.test(`${got[0].summary} ${got[0].data_json}`), got.map((l) => [l.summary, l.data_json]));
  const part = await k.app.fetch(new Request(`http://x/api/attachments/${a.id}/file?download=1`, { headers: { cookie: await k.login('u_noura'), range: 'bytes=5-' } }));
  check('…and a later part of the same download writes no second line', [200, 206].includes(part.status) && said().length === 1, { status: part.status, lines: said().length });
  const other = await raw('u_khalid', 'GET', `/api/attachments/${a.id}/file?download=1`);
  check('another person’s chat file is refused, and nothing is written', other.status === 404 && said().length === 1, other.status);
}

// A conversation copied, saved or printed in the page: the page says so first, and one line is written for each,
// saying how, never the conversation's title or text.
{
  const th = S.createThread('u_noura', 'Harbourline kiosk plans', null, { kind: 'chat' });
  S.addMessage({ threadId: th.id, role: 'user', content: 'Plans for the Harbourline kiosks.' });
  const said = () => all<any>("SELECT * FROM ledger WHERE action = 'chat.exported' AND subject = ?", th.id);
  const answers: number[] = [];
  for (const how of ['copy', 'file', 'print']) answers.push((await raw('u_noura', 'POST', `/api/threads/${th.id}/exported`, { how })).status);
  const got = said();
  check('copying, saving and printing a conversation each write one line, saying how', answers.every((s) => s === 200) && got.map((l) => JSON.parse(l.data_json).how).sort().join() === 'copy,file,print' && got.every((l) => l.actor === 'u_noura'), { answers, got: got.map((l) => l.summary) });
  check('…never its title or text', got.length === 3 && got.every((l) => !/Harbourline|kiosk/i.test(`${l.summary} ${l.data_json}`)), got.map((l) => l.summary));
  const odd = await raw('u_noura', 'POST', `/api/threads/${th.id}/exported`, { how: 'fax' });
  check('an unknown way is refused in both languages, and nothing is written', odd.status === 400 && !!odd.body?.error_ar && said().length === 3, odd);
  const other = await raw('u_khalid', 'POST', `/api/threads/${th.id}/exported`, { how: 'file' });
  check('someone else’s conversation is refused, and nothing is written', other.status === 404 && said().length === 3, other.status);
  const listed = (await raw('u_omar', 'GET', '/api/ledger?action=chat.exported')).body?.entries || [];
  check('the auditor finds it in the activity record', listed.some((e: any) => e.subject === th.id), listed.length);
}

k.done('download-log-check');
