// A file saved from the Library is written in the activity record (issue 399): one line naming who, which document
// and its class, never its title or content. Opening it in the page writes nothing, nor does a later part of the
// same download, nor a request for a file the person may not see.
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

k.done('download-log-check');
