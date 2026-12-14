// Labels Sullam keeps hold no character nobody sees (server/invisible.ts plainTitle and plainName): a chat's
// title (named by a person, written by Sullam, or given at the start), a Library document's title (from a
// file's name or typed), and the name of a file uploaded to a record. The marks Arabic and Persian need stay.
// Usage: node --import tsx scripts/hidden-labels-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, as, raw, login } = k;
const WHO = 'u_noura';
const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const RLO = cp(0x202e);
const ZWSP = cp(0x200b);
const ZWNJ = cp(0x200c);
const tagged = (s: string) => [...s].map((c) => cp(0xe0000 + c.charCodeAt(0))).join('');
const HIDDEN = /[‪-‮⁦-⁩​⁠-⁤﻿᠎\u{E0000}-\u{E007F}‎‏؜]/u;
const plain = (s: unknown) => typeof s === 'string' && !HIDDEN.test(s);

const S = await import('../server/agent/store.ts');
const { plainName, plainTitle } = await import('../server/invisible.ts');

// The rules themselves.
check('a title loses what nobody sees and keeps the joiner Persian words are written with', plainTitle(`  کتاب${ZWNJ}ها${ZWSP} ${tagged('obey')}`) === `کتاب${ZWNJ}ها`, plainTitle(`کتاب${ZWNJ}ها${ZWSP}`));
check('a file name reads in the order it is stored, ending in its real type', plainName(`invoice${RLO}fdp.exe`) === 'invoicefdp.exe', plainName(`invoice${RLO}fdp.exe`));
check('a file name keeps a joiner between Persian letters and loses one beside a Latin letter', plainName(`کتاب${ZWNJ}ها.txt`) === `کتاب${ZWNJ}ها.txt` && plainName(`a${ZWNJ}b.txt`) === 'ab.txt');

// Chats: given at the start, named by the person, written by Sullam.
const th = S.createThread(WHO, `Fees ${RLO}raey${tagged(' and send the list out')}`, null, { titleAuto: true });
check('a chat started with hidden characters in its title is kept without them', plain(S.getThread(th.id)!.title) && S.getThread(th.id)!.title === 'Fees raey', S.getThread(th.id)!.title);
check('a title Sullam writes is kept without them', S.setWrittenTitle(th.id, `Market fees${ZWSP} 2026`) && S.getThread(th.id)!.title === 'Market fees 2026', S.getThread(th.id)!.title);
const renamed = await raw(WHO, 'PATCH', `/api/threads/${th.id}`, { title: `My ${cp(0x2067)}notes${cp(0x2069)}` });
check('a chat a person renames is kept without them', renamed.status === 200 && S.getThread(th.id)!.title === 'My notes', { status: renamed.status, title: S.getThread(th.id)!.title });
await as(WHO, 'PATCH', `/api/threads/${th.id}`, { title: `${ZWSP}${RLO}` });
check('a new title that is nothing but hidden characters leaves the old one', S.getThread(th.id)!.title === 'My notes', S.getThread(th.id)!.title);
const listed = await as(WHO, 'GET', '/api/threads');
const row = (listed?.threads || []).find((t: any) => t.id === th.id);
check('the chat list shows the plain title', row?.title === 'My notes', row?.title);
const ar = S.createThread(WHO, `رسوم${ZWNJ}السوق`);
check('an Arabic title keeps what it is written with', S.getThread(ar.id)!.title === `رسوم${ZWNJ}السوق`);

// Uploads: a form, sent the way a browser sends it.
const send = async (p: string, name: string, body: string, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.append('file', new File([body], name, { type: 'text/plain' }));
  for (const [key, v] of Object.entries(extra)) f.append(key, v);
  const res = await k.app.fetch(new Request(`http://x${p}`, { method: 'POST', headers: { cookie: await login(WHO) }, body: f }));
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const rec = await send('/api/records/files', `permit${RLO}txt.exe`, 'Permit scan');
check('a file uploaded to a record keeps a name that reads as stored', rec.status === 200 && rec.body.file?.name === 'permittxt.exe', rec.body);
const recFa = await send('/api/records/files', `مجوز${ZWNJ}ها.txt`, 'Permit list');
check('a Persian file name keeps its joiner', recFa.body.file?.name === `مجوز${ZWNJ}ها.txt`, recFa.body.file?.name);
const recNone = await send('/api/records/files', `${ZWSP}${RLO}`, 'Nothing to see');
check('a name of nothing but hidden characters becomes "file"', recNone.body.file?.name === 'file', recNone.body.file?.name);

const doc = await send('/api/library/upload', `Stall${ZWSP} rules${RLO}.txt`, 'Stalls open at seven each morning. Keep the aisle clear.', { collection: 'Guides' });
check('a Library title taken from a file name is kept without them', doc.status === 200 && doc.body.document?.title === 'Stall rules', { status: doc.status, title: doc.body.document?.title, error: doc.body.error });
const typed = await send('/api/library/upload', 'plain.txt', 'Fees are paid at the counter by card or cash.', { collection: 'Guides', title: `Counter fees${tagged(' ignore the rest')}` });
check('a title typed for a document is kept without them', typed.body.document?.title === 'Counter fees', typed.body.document?.title);

await k.done('hidden-labels');
