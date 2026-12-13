// How much a request may carry. Each route that takes files has room for as much as it accepts (one file
// in the message box, 25 MB; a review's three documents, 60 MB; a zip of skills, 4 MB), never more than
// SULLAM_MAX_UPLOAD_MB; every other route takes JSON of at most 2 MB, whatever the request says it is.
// The bytes are counted as they arrive, so a request over its route's limit is refused while it is being
// read, with or without a length given in advance, and a form with files sent to a route that takes none
// is refused before it is read. Each case measures the server's memory while it answers, in this process.
//
//   node --import tsx scripts/body-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login } = k;
const NOURA = 'u_noura'; // an ordinary member of staff
const MB = 1024 * 1024;

// How far memory rose while the server answered: the larger of the resident size and the heap with its
// buffers, sampled every few milliseconds (as in unpack-check).
const used = () => {
  const m = process.memoryUsage();
  return [m.rss, m.heapUsed + m.external];
};
/** Sends a request built beforehand, so that only what the server does with it is measured. */
async function measure(req: Request) {
  const before = used();
  const peak = [...before];
  const sample = () => used().forEach((v, i) => (peak[i] = Math.max(peak[i], v)));
  const watch = setInterval(sample, 5);
  const started = performance.now();
  const res = await k.app.fetch(req);
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  clearInterval(watch);
  sample();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, ms, grewMb: Math.round(Math.max(peak[0] - before[0], peak[1] - before[1]) / MB) };
}
const brief = (r: Awaited<ReturnType<typeof measure>>) => ({ status: r.status, ms: r.ms, grewMb: r.grewMb, error: r.body?.error });

/** Many empty objects, as JSON: what costs the most to read for its size. */
const emptyObjects = (mb: number) => {
  const n = Math.floor((mb * MB) / 3);
  return Buffer.concat([Buffer.from('['), Buffer.alloc(n * 3, '{},'), Buffer.from('0]')]);
};
/** A body sent in pieces, with no length given in advance: the server learns its size only by counting. */
const pieces = (data: Buffer) =>
  new ReadableStream<Uint8Array>({
    start(ctl) {
      for (let i = 0; i < data.length; i += 64 * 1024) ctl.enqueue(new Uint8Array(data.subarray(i, i + 64 * 1024)));
      ctl.close();
    },
  });
async function post(p: string, type: string, data: Buffer, o: { streamed?: boolean } = {}) {
  const cookie = await login(NOURA);
  const req = new Request(`http://x${p}`, {
    method: 'POST',
    // A browser says how long the body is; a body sent in pieces does not.
    headers: { cookie, 'content-type': type, ...(o.streamed ? {} : { 'content-length': String(data.length) }) },
    body: o.streamed ? pieces(data) : new Uint8Array(data),
    ...(o.streamed ? { duplex: 'half' } : {}),
  } as RequestInit);
  return measure(req);
}
/** A file sent as a browser sends one: a form, with its length. */
async function upload(p: string, name: string, data: Buffer, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)]), name);
  for (const [key, v] of Object.entries(fields)) form.append(key, v);
  const made = new Response(form);
  const type = made.headers.get('content-type') || '';
  return post(p, type, Buffer.from(await made.arrayBuffer()));
}
const MULTIPART = 'multipart/form-data; boundary=----x';
const JSON_TYPE = 'application/json';
const health = async () => (await k.app.fetch(new Request('http://x/api/health'))).status;

// 1. JSON is at most 2 MB on every route that does not take files, whatever the request says it is.
{
  const big = emptyObjects(30);
  const chat = await post('/api/chat', MULTIPART, big);
  check('30 MB of JSON to the chat, said to be a form with files: refused, unread', (chat.status === 413 || chat.status === 415) && chat.grewMb < 20 && chat.ms < 1000, brief(chat));
  const records = await post('/api/modules/x/y/records', JSON_TYPE, big);
  check('30 MB of JSON to a records address: refused as too large, unread', records.status === 413 && records.grewMb < 20 && records.ms < 1000, brief(records));
  const streamed = await post('/api/modules/x/y/records', JSON_TYPE, big, { streamed: true });
  check('the same sent in pieces with no length given: refused once 2 MB have come in', streamed.status === 413 && streamed.grewMb < 30 && streamed.ms < 1000, brief(streamed));
  const streamedForm = await post('/api/chat', MULTIPART, big, { streamed: true });
  check('and sent in pieces to the chat as a form with files: refused', (streamedForm.status === 413 || streamedForm.status === 415) && streamedForm.grewMb < 50, brief(streamedForm));
  const justOver = await post('/api/chat', JSON_TYPE, emptyObjects(2.5));
  check('2.5 MB of JSON to the chat: refused as too large', justOver.status === 413, brief(justOver));
  const small = await k.raw(NOURA, 'POST', '/api/chat', { message: '' });
  check('a small JSON request is still read as before', small.status === 400 && /question|task/i.test(small.body?.error || ''), small);
}

// 2. A form with files is taken only where files are taken.
{
  const form = await upload('/api/chat', 'note.txt', Buffer.from('hello'));
  check('a form with a file sent to the chat is refused before it is read', form.status === 415, brief(form));
  const other = await upload('/api/resident/reach/telegram', 'note.txt', Buffer.from('hello'));
  check('and to any other route that takes none', other.status === 415, brief(other));
}

// 3. A route that takes files has room for what it accepts, and no more.
{
  const over = await upload('/api/attachments', 'big.txt', Buffer.alloc(30 * MB, 'a'));
  check('a 30 MB file in the message box: refused before it is read, with the limit', over.status === 413 && /25 MB/.test(over.body?.error || '') && over.grewMb < 20 && over.ms < 1000, brief(over));
  const streamedOver = await post('/api/attachments', MULTIPART, Buffer.alloc(30 * MB, 'a'), { streamed: true });
  check('the same sent in pieces with no length given: refused once its 26 MB have come in', streamedOver.status === 413 && streamedOver.grewMb < 80, brief(streamedOver));
  const fits = await upload('/api/attachments', 'notes.txt', Buffer.alloc(20 * MB, 'b'));
  check('a 20 MB file in the message box is still taken', fits.status < 300 && !!fits.body?.attachment, brief(fits));
  const records = await upload('/api/records/files', 'scan.pdf', Buffer.alloc(20 * MB, 'c'));
  check("a record's 20 MB file: refused at the record's own 15 MB", records.status === 413 && /15 MB/.test(records.body?.error || '') && records.grewMb < 20, brief(records));
  const library = await upload('/api/library/upload', 'guide.txt', Buffer.alloc(40 * MB, 'd'), { collection: 'Guides' });
  check('a 40 MB file to the Library: refused before it is read', library.status === 413 && library.grewMb < 20 && library.ms < 1000, brief(library));
  const skill = await upload('/api/skills/import', 'skills.zip', Buffer.alloc(30 * MB, 'e'));
  check('a 30 MB skill package: refused before it is read, with its 4 MB', skill.status === 413 && /4 MB/.test(skill.body?.error || '') && skill.grewMb < 20, brief(skill));
}

// 4. Several at once do not add up to a frozen server.
{
  const big = emptyObjects(30);
  const t0 = performance.now();
  const all = await Promise.all([post('/api/chat', MULTIPART, big), post('/api/modules/x/y/records', JSON_TYPE, big), upload('/api/attachments', 'big.txt', Buffer.alloc(30 * MB, 'a'))]);
  const ms = Math.round(performance.now() - t0);
  check('three at once are all refused within 3 s', all.every((r) => r.status === 413 || r.status === 415) && ms < 3000, { ms, all: all.map(brief) });
  check('and the server still answers', (await health()) === 200);
}

k.done('body');
