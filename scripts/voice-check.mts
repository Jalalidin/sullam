// Voice, end to end on the server: the dictation routes, the WAV reader that needs no converter, and
// (when a local speech model is installed) real speech to text in English and Arabic.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/voice-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropProviderKeys } from './kit.mts';

// No AI key from the shell: a Gemini or Grok key would become a connection, and a call on Automatic would go to it.
dropProviderKeys();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-voice-'));
process.env.SULLAM_DATA_DIR = tmp;
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { readWav, resetSpeech } = await import('../server/kb/transcribe.ts');
const { detectSpeechModel } = await import('../server/kb/reading.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};

const login = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_omar' }) }));
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (method: string, p: string, body?: Buffer, signedIn = true) => {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { ...(signedIn ? { cookie } : {}), ...(body ? { 'content-type': 'application/octet-stream' } : {}) }, body: body ? new Uint8Array(body) : undefined }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};

// ---- routes ------------------------------------------------------------------------------------------
const anon = await call('GET', '/api/dictate', undefined, false);
check('dictation: signed-out people are refused', anon.status === 401, anon.status);

const info = await call('GET', '/api/dictate');
check('dictation: the page is told what the microphone can do', info.status === 200 && typeof info.body.ok === 'boolean' && info.body.maxSeconds === 30 && typeof info.body.convert === 'boolean', info.body);

const tiny = await call('POST', '/api/dictate', Buffer.alloc(1000));
check('dictation: a click with no speech gives no words', tiny.status === 200 && tiny.body.text === '', tiny.body);

const long = await call('POST', '/api/dictate', Buffer.alloc(32 * 16_000 * 2));
check('dictation: more than 30 seconds at once is refused', long.status === 413, long.status);

// ---- WAV without a converter ---------------------------------------------------------------------------
function wav(opts: { rate: number; channels: number; bits: 16 | 24 | 32; float?: boolean; seconds: number }): Buffer {
  const n = Math.floor(opts.rate * opts.seconds);
  const bytes = opts.bits / 8;
  const data = Buffer.alloc(n * opts.channels * bytes);
  for (let i = 0; i < n; i++) {
    const v = 0.5 * Math.sin((2 * Math.PI * 440 * i) / opts.rate);
    for (let c = 0; c < opts.channels; c++) {
      const o = (i * opts.channels + c) * bytes;
      if (opts.float) data.writeFloatLE(v, o);
      else if (bytes === 2) data.writeInt16LE(Math.round(v * 32767), o);
      else data.writeIntLE(Math.round(v * 8388607), o, 3);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(opts.float ? 3 : 1, 20);
  h.writeUInt16LE(opts.channels, 22);
  h.writeUInt32LE(opts.rate, 24);
  h.writeUInt32LE(opts.rate * opts.channels * bytes, 28);
  h.writeUInt16LE(opts.channels * bytes, 32);
  h.writeUInt16LE(opts.bits, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const rms = (s: Float32Array) => Math.sqrt(s.reduce((a, x) => a + x * x, 0) / (s.length || 1));
for (const o of [
  { rate: 16_000, channels: 1, bits: 16 as const, seconds: 2 },
  { rate: 44_100, channels: 2, bits: 16 as const, seconds: 2 },
  { rate: 48_000, channels: 2, bits: 24 as const, seconds: 2 },
  { rate: 48_000, channels: 1, bits: 32 as const, float: true, seconds: 2 },
  { rate: 8_000, channels: 1, bits: 16 as const, seconds: 2 },
]) {
  const f = path.join(tmp, `t-${o.rate}-${o.channels}-${o.bits}.wav`);
  fs.writeFileSync(f, wav(o));
  const all = readWav(f, 0, 600)!;
  const part = readWav(f, 1, 0.5)!;
  const past = readWav(f, 5, 1)!;
  // A 440 Hz tone at half volume has an RMS near 0.35 whatever the format.
  const ok = Math.abs(all.length - 32_000) <= 2 && Math.abs(part.length - 8_000) <= 2 && past.length === 0 && Math.abs(rms(all) - 0.354) < 0.03;
  check(`wav: ${o.rate} Hz, ${o.channels} ch, ${o.bits}-bit${o.float ? ' float' : ''} reads as 16 kHz mono`, ok, { samples: all.length, window: part.length, rms: Number(rms(all).toFixed(3)) });
}
const notWav = path.join(tmp, 'note.txt');
fs.writeFileSync(notWav, 'This is not a recording.');
check('wav: another kind of file is left to the converter', readWav(notWav, 0, 10) === null);

// ---- real speech, when a model is installed -------------------------------------------------------------
const pcm = (file: string) => {
  const b = fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
  const at = b.indexOf('data', 12, 'ascii');
  return b.subarray(at + 8);
};
if (info.body.ok && info.body.via === 'builtin' && detectSpeechModel('dictation')) {
  const ready = await call('POST', '/api/dictate/ready');
  check('speech: the model loads before the first words', ready.status === 200 && ready.body.ok === true, ready.body);
  const en = await call('POST', '/api/dictate', pcm('dictation-en.wav'));
  check('speech: English is typed out', en.status === 200 && /open the budget file/i.test(en.body.text) && en.body.language === 'en', en.body);
  const ar = await call('POST', '/api/dictate?last=en', pcm('dictation-ar.wav'));
  check('speech: Arabic after English is noticed and typed out', ar.status === 200 && /الميزانية/.test(ar.body.text) && ar.body.language === 'ar', ar.body);
  const pinned = await call('POST', '/api/dictate?lang=en', pcm('dictation-en.wav'));
  check('speech: a chosen language is used as given', pinned.status === 200 && pinned.body.language === 'en' && /budget/i.test(pinned.body.text), pinned.body);
  const quiet = await call('POST', '/api/dictate', Buffer.alloc(2 * 16_000 * 2));
  check('speech: silence gives no invented words', quiet.status === 200 && quiet.body.text === '', quiet.body);
} else {
  console.log('SKIP  speech: no local speech model here (npm run models:fetch adds one)');
}

// ---- the live call --------------------------------------------------------------------------------------
const { listLedger } = await import('../server/ledger.ts');
const { liveConnectSrc } = await import('../server/voice/call.ts');
const { startStandIn } = await import('./trial/fake-live.mjs');
const adminLogin = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_aisha' }) }));
const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
const jsonCall = async (method: string, p: string, body?: unknown, who: string | null = cookie) => {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { ...(who ? { cookie: who } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const type = res.headers.get('content-type') || '';
  return { status: res.status, type, body: type.includes('json') ? ((await res.json().catch(() => null)) as any) : null, bytes: type.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
};
const ledger = (action: string) => listLedger({ action, limit: 50 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

check('call: signed-out people are refused', (await jsonCall('GET', '/api/voice', undefined, null)).status === 401);
const voiceChanges = () => ledger('settings.voice').length;
const changesBefore = voiceChanges();
const cfg = await jsonCall('GET', '/api/voice');
// With the open-source voice's models on this computer (server/voice/local), Automatic uses it when no
// realtime key is set up; without them, the basic voice on this computer while any speech model is here.
const models = cfg.body.local?.models === true;
const anyLocal = cfg.body.local?.available === true;
check('call: the page is told what a call can use', cfg.status === 200 && cfg.body.enabled === true && cfg.body.engine === 'auto' && cfg.body.dictation === 'auto' && cfg.body.canEdit === false && Array.isArray(cfg.body.local.voices.en) && cfg.body.xai.available === false && cfg.body.gemini.available === false && cfg.body.active === (anyLocal ? 'local' : null) && cfg.body.local.basic === (anyLocal && !models) && Array.isArray(cfg.body.local.localVoices) && typeof cfg.body.local.download?.bytes === 'number' && cfg.body.liveModel === 'gemini-3.1-flash-live-preview', { active: cfg.body.active, models, basic: cfg.body.local.basic, liveModel: cfg.body.liveModel });
check('call: with no realtime key the page may not connect anywhere else', liveConnectSrc().length === 0, liveConnectSrc());
check('call: only an administrator changes the settings', (await jsonCall('PUT', '/api/voice', { enabled: false })).status === 403);
const noKey = await jsonCall('POST', '/api/voice/session', {});
if (models) {
  check('call: with no realtime key, Automatic uses the open-source voice on this computer', noKey.status === 200 && noKey.body.engine === 'local' && noKey.body.stream === true && !noKey.body.live, noKey.body);
  await jsonCall('POST', '/api/voice/end', { callId: noKey.body.callId });
} else if (anyLocal) {
  check('call: with no realtime key and no voice models, Automatic starts the basic voice on this computer', noKey.status === 200 && noKey.body.engine === 'local' && noKey.body.stream === false && (noKey.body.basic === 'get' || noKey.body.basic === 'coming'), noKey.body);
  await jsonCall('POST', '/api/voice/end', { callId: noKey.body.callId });
} else check('call: with no realtime key and no speech model at all, Automatic says what is missing', noKey.status === 409 && noKey.body.reason === 'none', noKey.body);

const hasLocal = cfg.body.local.available === true;
await jsonCall('PUT', '/api/voice', { engine: 'local' }, adminCookie);
if (hasLocal) {
  const s1 = await jsonCall('POST', '/api/voice/session', {});
  check('call: "on this computer" starts with no key', s1.status === 200 && s1.body.engine === 'local' && /^call_/.test(s1.body.callId) && !s1.body.live && typeof s1.body.cutIn === 'boolean', s1.body);
  const id = s1.body.callId;
  check('call: the start is in the ledger', ledger('voice.call.started').some((r: any) => r.subject === id));
  check("call: another person cannot use someone's call", (await jsonCall('POST', '/api/voice/line', { callId: id, role: 'user', text: 'hello' }, adminCookie)).status === 404);

  const l1 = await jsonCall('POST', '/api/voice/line', { callId: id, role: 'user', text: 'Good morning.' });
  const l2 = await jsonCall('POST', '/api/voice/line', { callId: id, role: 'assistant', text: 'Good morning, Omar.' });
  check('call: what was said is kept in a conversation', l1.status === 200 && !!l1.body.threadId && l2.body.threadId === l1.body.threadId, l1.body);
  const thread = await jsonCall('GET', `/api/threads/${l1.body.threadId}`);
  const msgs = thread.body?.messages || [];
  check('call: spoken lines are marked as spoken', msgs.length === 2 && msgs.every((m: any) => m.meta?.voice === true) && msgs[0].role === 'user' && msgs[1].role === 'assistant', msgs.map((m: any) => [m.role, m.meta]));

  const none = await jsonCall('POST', '/api/voice/tool', { callId: id, name: 'check_task' });
  check('call: asking about a task before one exists says so', none.body.result?.status === 'none', none.body);
  const empty = await jsonCall('POST', '/api/voice/tool', { callId: id, name: 'start_task', args: {} });
  check('call: a task needs a request', !!empty.body.result?.error && !empty.body.jobId, empty.body);
  const started = await jsonCall('POST', '/api/voice/tool', { callId: id, name: 'start_task', args: { request: 'What are the working hours of the service centre?' } });
  check('call: the talker hands work to the same agent job as a typed message', !!started.body.jobId && started.body.threadId === l1.body.threadId && started.body.result?.status === 'started', started.body);
  let job: any = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    job = (await jsonCall('GET', `/api/jobs/${started.body.jobId}`)).body?.job;
    if (job && !job.live && job.status !== 'running' && job.status !== 'queued') break;
  }
  check('call: the task finishes and has an answer', !!job && job.status === 'done' && String(job.final_text || '').length > 10, { status: job?.status, chars: String(job?.final_text || '').length });
  const after = await jsonCall('POST', '/api/voice/tool', { callId: id, name: 'check_task' });
  check('call: the talker can ask how the task went', after.body.result?.status === 'done' && String(after.body.result?.soFar || '').length > 10, after.body.result?.status);
  check('call: an unknown tool is refused', !!(await jsonCall('POST', '/api/voice/tool', { callId: id, name: 'delete_everything' })).body.result?.error);

  const speak = await jsonCall('POST', '/api/voice/speak', { text: 'I am listening.', lang: 'en' });
  if (process.platform === 'darwin')
    check('call: a sentence is read aloud on this computer', speak.status === 200 && speak.type === 'audio/wav' && speak.bytes!.subarray(0, 4).toString() === 'RIFF' && speak.bytes!.readUInt32LE(24) === 24_000 && speak.bytes!.length > 8000, { status: speak.status, bytes: speak.bytes?.length });
  else check('call: off macOS the page reads aloud itself', speak.status === 501, speak.status);
  check('call: nothing to say is refused', (await jsonCall('POST', '/api/voice/speak', { text: '  ' })).status === (process.platform === 'darwin' ? 400 : 501));

  const ended = await jsonCall('POST', '/api/voice/end', { callId: id });
  const endRow = ledger('voice.call.ended').find((r: any) => r.subject === id) as any;
  check('call: the end is in the ledger with what happened', ended.status === 200 && !!endRow && endRow.data?.engine === 'local' && endRow.data?.lines === 2 && endRow.data?.threadId === l1.body.threadId, endRow?.data);
  check('call: a call that is over takes no more lines', (await jsonCall('POST', '/api/voice/line', { callId: id, role: 'user', text: 'still there?' })).status === 404);
  check('call: ending twice writes one ledger entry', (await jsonCall('POST', '/api/voice/end', { callId: id })).status === 200 && ledger('voice.call.ended').filter((r: any) => r.subject === id).length === 1);
} else {
  const s1 = await jsonCall('POST', '/api/voice/session', {});
  check('call: "on this computer" without its speech model says what is missing', s1.status === 409 && s1.body.reason === 'no-local', s1.body);
}
await jsonCall('PUT', '/api/voice', { engine: 'auto' }, adminCookie);

// The Gemini realtime engine, against a stand-in on this computer.
const standIn = await startStandIn(0);
process.env.SULLAM_VOICE_LIVE_BASE = standIn.base;
const last = (kind: string) => [...standIn.state.log].reverse().find((e: any) => e.kind === kind) as any;
const cfg2 = await jsonCall('GET', '/api/voice');
check('call: a realtime voice is used when there is one', cfg2.body.active === 'gemini' && cfg2.body.gemini.available === true, cfg2.body.active);
check('call: the page may connect to the realtime address and nothing more', liveConnectSrc().length === 1 && liveConnectSrc()[0] === standIn.base.replace('http', 'ws'), liveConnectSrc());
const r1 = await jsonCall('POST', '/api/voice/session', {});
const tok = last('token');
check('call: the page gets a short-lived token, never the key', r1.status === 200 && r1.body.engine === 'gemini' && /^auth_tokens\//.test(r1.body.live?.token || '') && r1.body.live.url.startsWith('ws://127.0.0.1') && !JSON.stringify(r1.body).includes('stand-in"') && r1.body.canFallBack === anyLocal, { engine: r1.body.engine, url: r1.body.live?.url, canFallBack: r1.body.canFallBack });
check('call: instructions and the three tools are locked into the token', tok?.hasKey === true && tok.uses === 1 && tok.instructions > 300 && tok.tools.join() === 'start_task,check_task,stop_task' && tok.spelling === 'setup' && tok.voice === 'Kore', tok);
const r2 = await jsonCall('POST', '/api/voice/session', { callId: r1.body.callId, resume: 'handle-abc' });
check('call: reconnecting carries on the same call from where it stopped', r2.status === 200 && r2.body.callId === r1.body.callId && r2.body.live.token !== r1.body.live.token && last('token').resume === 'handle-abc', { same: r2.body.callId === r1.body.callId, resume: last('token')?.resume });
await jsonCall('POST', '/api/voice/end', { callId: r1.body.callId });
standIn.state.mode.token = 'second';
const r4 = await jsonCall('POST', '/api/voice/session', {});
check('call: the token request is retried in the other documented spelling', r4.status === 200 && r4.body.engine === 'gemini' && last('token').spelling === 'constraints' && last('token').tools.length === 3, last('token'));
await jsonCall('POST', '/api/voice/end', { callId: r4.body.callId });
standIn.state.mode.token = 'fail';
const r5 = await jsonCall('POST', '/api/voice/session', {});
check('call: a refused key is reported, not swapped for the voice on this computer', r5.status === 502 && /refused the key/.test(r5.body.error || ''), r5.body);
standIn.state.mode.token = 'ok';

// A conversation above what the realtime service may receive (the stand-in takes internal at most).
const { run: dbRun } = await import('../server/db.ts');
const r7 = await jsonCall('POST', '/api/voice/session', {});
const t7 = await jsonCall('POST', '/api/voice/tool', { callId: r7.body.callId, name: 'start_task', args: { request: 'What are the working hours of the service centre?' } });
for (let i = 0; i < 80; i++) {
  await sleep(250);
  const j = (await jsonCall('GET', `/api/jobs/${t7.body.jobId}`)).body?.job;
  if (j && !j.live && j.status !== 'running' && j.status !== 'queued') break;
}
dbRun("UPDATE jobs SET data_class = 'confidential' WHERE id = ?", t7.body.jobId);
const held = await jsonCall('POST', '/api/voice/tool', { callId: r7.body.callId, name: 'check_task' });
check('call: an answer above the realtime ceiling is not given to the talker', r7.body.engine === 'gemini' && held.body.result?.soFar === null && /on the person’s screen/.test(held.body.result?.note || ''), held.body.result);
await jsonCall('POST', '/api/voice/end', { callId: r7.body.callId });
const r8 = await jsonCall('POST', '/api/voice/session', { threadId: t7.body.threadId });
check('call: in such a conversation a realtime call is refused with the reason', r8.status === 409 && r8.body.reason === 'held', r8.body);
const r9 = await jsonCall('POST', '/api/voice/session', {});
check('call: a new conversation still uses the realtime voice', r9.status === 200 && r9.body.engine === 'gemini' && r9.body.live?.ceiling === 'internal', r9.body.engine);
await jsonCall('POST', '/api/voice/end', { callId: r9.body.callId });

// Grok Voice, against its own stand-in: it comes first when both keys are there.
const { startXaiStandIn, SCRIPT } = await import('./trial/fake-xai.mjs');
const xai = await startXaiStandIn(0);
process.env.SULLAM_VOICE_XAI_BASE = xai.base;
const lastX = (kind: string) => [...xai.state.log].reverse().find((e: any) => e.kind === kind) as any;
const cfg3 = await jsonCall('GET', '/api/voice');
check('grok: Automatic picks Grok Voice when there is a key', cfg3.body.active === 'xai' && cfg3.body.xai.available === true && cfg3.body.xai.voices.includes('eve'), { active: cfg3.body.active, voices: cfg3.body.xai?.voices });
check('grok: the page may connect to both realtime addresses and nothing more', liveConnectSrc().length === 2 && liveConnectSrc().includes(xai.base.replace('http', 'ws')), liveConnectSrc());
const x1 = await jsonCall('POST', '/api/voice/session', {});
const xs = x1.body.live?.session;
check('grok: the page gets a five-minute token, never the key', x1.status === 200 && x1.body.engine === 'xai' && /^xai-eph-/.test(x1.body.live?.token || '') && x1.body.live.url.startsWith('ws://127.0.0.1') && /model=grok-voice-latest/.test(x1.body.live.url) && !JSON.stringify(x1.body).includes('stand-in"') && lastX('token')?.hasKey === true && lastX('token')?.seconds === 300, { engine: x1.body.engine, url: x1.body.live?.url, token: lastX('token') });
check('grok: the session carries the instructions, the voice, the tools and turn-taking by the server', !!xs && xs.instructions.length > 300 && xs.voice === 'eve' && xs.turn_detection?.type === 'server_vad' && xs.audio?.input?.format?.rate === 16000 && ['start_task', 'check_task', 'stop_task'].every((n) => xs.tools.some((t: any) => t.name === n)), xs && { voice: xs.voice, tools: xs.tools.map((t: any) => t.name || t.type) });
await jsonCall('POST', '/api/voice/end', { callId: x1.body.callId });
// Grok's own web search follows the organisation's web settings: none when search words come only from what
// people type (Grok would write its own), none when web search is off.
const hasWeb = (r: any) => (r.body.live?.session?.tools || []).some((t: any) => t.type === 'web_search') || /use `web_search` yourself/.test(r.body.live?.session?.instructions || '');
check('grok: by default it may search the web itself', hasWeb(x1), x1.body.live?.session?.tools);
for (const [label, set, back] of [
  ['grok: with search words only from what people type, it has no web search of its own', { typedOnly: true }, { typedOnly: false }],
  ['grok: with web search off, it has no web search of its own', { enabled: false }, { enabled: true }],
] as const) {
  await jsonCall('PUT', '/api/web', set, adminCookie);
  const xw = await jsonCall('POST', '/api/voice/session', {});
  check(label, xw.status === 200 && xw.body.engine === 'xai' && !hasWeb(xw), { status: xw.status, engine: xw.body.engine, tools: xw.body.live?.session?.tools });
  await jsonCall('POST', '/api/voice/end', { callId: xw.body.callId });
  await jsonCall('PUT', '/api/web', back, adminCookie);
}
const voiceMaySearch = (await import('../server/voice/call.ts')).voiceMaySearch as undefined | ((u: { id: string }, t: string | null) => boolean);
const { run: classRun } = await import('../server/db.ts');
const S2 = await import('../server/agent/store.ts');
const ct = S2.createThread('u_omar', 'Tender notes');
classRun('UPDATE threads SET data_class = ? WHERE id = ?', 'confidential', ct.id);
check('grok: from a Confidential conversation it would not search the web itself', !!voiceMaySearch && voiceMaySearch({ id: 'u_omar' }, null) && !voiceMaySearch({ id: 'u_omar' }, ct.id));
xai.state.mode.token = 'fail';
const x2 = await jsonCall('POST', '/api/voice/session', {});
check('grok: on Automatic a refused key is passed over for Gemini, with the reason, and the page is told which voice was passed over', x2.status === 200 && x2.body.engine === 'gemini' && !!x2.body.live?.token && /refused the key/.test(x2.body.note || '') && (x2.body.passedOver || []).join() === 'xai', { status: x2.status, engine: x2.body.engine, note: x2.body.note, passedOver: x2.body.passedOver });
await jsonCall('POST', '/api/voice/end', { callId: x2.body.callId });
await jsonCall('PUT', '/api/voice', { engine: 'xai' }, adminCookie);
const x2b = await jsonCall('POST', '/api/voice/session', {});
check('grok: chosen by name, its refused key is reported, never swapped for another voice', x2b.status === 502 && /refused the key/.test(x2b.body.error || ''), x2b.body);
await jsonCall('PUT', '/api/voice', { engine: 'auto' }, adminCookie);
xai.state.mode.token = 'ok';
// Grok Voice that does not connect in the page: the same call moves on to Gemini, then to this computer.
const m1 = await jsonCall('POST', '/api/voice/session', {});
check('call: a Grok call on Automatic says another voice can take over', m1.status === 200 && m1.body.engine === 'xai' && m1.body.canFallBack === true, { engine: m1.body.engine, canFallBack: m1.body.canFallBack });
const m2 = await jsonCall('POST', '/api/voice/session', { callId: m1.body.callId, skip: ['xai'], engine: 'local' });
check('call: when Grok does not connect, the same call moves on to Gemini', m2.status === 200 && m2.body.callId === m1.body.callId && m2.body.engine === 'gemini' && !!m2.body.live?.token && /Grok Voice/.test(m2.body.note || '') && m2.body.canFallBack === anyLocal, { next: m2.body.engine, note: m2.body.note, canFallBack: m2.body.canFallBack });
const m3 = await jsonCall('POST', '/api/voice/session', { callId: m1.body.callId, resume: 'handle-m' });
check('call: reconnecting stays on the voice the call moved to', m3.status === 200 && m3.body.engine === 'gemini' && last('token').resume === 'handle-m', { engine: m3.body.engine, resume: last('token')?.resume });
const m4 = await jsonCall('POST', '/api/voice/session', { callId: m1.body.callId, skip: ['xai', 'gemini', 'nonsense'], engine: 'local' });
check('call: when no realtime voice connects, the call carries on with this computer, or ends with the reason', anyLocal ? m4.status === 200 && m4.body.engine === 'local' : m4.status === 409 && m4.body.reason === 'none', { status: m4.status, engine: m4.body.engine, reason: m4.body.reason });
await jsonCall('POST', '/api/voice/end', { callId: m1.body.callId });
await jsonCall('PUT', '/api/voice', { engine: 'xai' }, adminCookie);
const m5 = await jsonCall('POST', '/api/voice/session', {});
const m6 = await jsonCall('POST', '/api/voice/session', { callId: m5.body.callId, skip: ['xai'] });
check('call: Grok chosen by name is never swapped for Gemini', m5.body.engine === 'xai' && m5.body.canFallBack === anyLocal && m6.body.engine !== 'gemini', { first: m5.body.engine, canFallBack: m5.body.canFallBack, next: m6.body.engine ?? m6.status });
await jsonCall('POST', '/api/voice/end', { callId: m5.body.callId });
await jsonCall('PUT', '/api/voice', { engine: 'auto' }, adminCookie);
const xh = await jsonCall('POST', '/api/voice/session', { threadId: t7.body.threadId });
check('grok: a conversation above its ceiling is not read out to it', xh.status === 409 && xh.body.reason === 'held', xh.body);
await jsonCall('PUT', '/api/voice', { engine: 'gemini' }, adminCookie);
const x3 = await jsonCall('POST', '/api/voice/session', {});
check('grok: choosing Gemini uses Gemini although Grok is there', x3.status === 200 && x3.body.engine === 'gemini', x3.body.engine);
await jsonCall('POST', '/api/voice/end', { callId: x3.body.callId });
await jsonCall('PUT', '/api/voice', { engine: 'auto' }, adminCookie);

// Voice typing through Grok: the server relays the sound and hands back words as they firm up.
const tone = (seconds: number, loud: boolean) => {
  const n = Math.floor(16_000 * seconds);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(loud ? Math.round(12_000 * Math.sin((2 * Math.PI * 180 * i) / 16_000)) : 0, i * 2);
  return b;
};
const d0 = await call('GET', '/api/dictate');
check('typing: the page is told Grok can type', d0.body.stream?.engine === 'Grok', d0.body.stream);
const open1 = await call('POST', '/api/dictate/live?lang=en');
const sid = open1.body?.id;
check('typing: a stream opens', open1.status === 200 && !!sid && open1.body.engine === 'Grok', open1.body);
const sttOpen = lastX('stt.open')?.params || {};
check('typing: the stream asks for 16 kHz sound, words while speaking, and the chosen language', sttOpen.sample_rate === '16000' && sttOpen.encoding === 'pcm' && sttOpen.interim_results === 'true' && sttOpen.language === 'en' && /transcribe/.test(sttOpen.model || ''), sttOpen);
const events: any[] = [];
for (const [secs, loud] of [[0.5, true], [0.5, true], [0.5, true], [0.5, true], [0.5, true], [0.4, false], [0.4, false], [0.4, false]] as [number, boolean][]) {
  const r = await call('POST', `/api/dictate/live/${sid}`, tone(secs, loud));
  events.push(...(r.body?.events || []));
  await sleep(60);
}
await sleep(150);
events.push(...((await call('POST', `/api/dictate/live/${sid}`, Buffer.alloc(0))).body?.events || []));
const interim = events.filter((e) => e.t === 'words' && !e.final);
const ended = events.find((e) => e.t === 'words' && e.end);
const said = events.filter((e) => e.t === 'words' && e.final).map((e) => e.text).join(' ');
check('typing: words arrive while speaking, then firm up at the pause', interim.length >= 2 && !!ended && said.replace(/\s+/g, ' ').includes(SCRIPT[0]), { interim: interim.length, said });
const other = await app.fetch(new Request(`http://x/api/dictate/live/${sid}`, { method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/octet-stream' }, body: new Uint8Array(tone(0.2, true)) }));
check("typing: another person cannot use someone's stream", ((await other.json()) as any).closed === true);
check('typing: more than three seconds in one piece is refused', (await call('POST', `/api/dictate/live/${sid}`, tone(3.5, true))).status === 413);
const fin = await call('POST', `/api/dictate/live/${sid}/done`);
check('typing: Done ends the stream with its last words', fin.status === 200 && fin.body.closed === true && fin.body.events.some((e: any) => e.t === 'done'), fin.body);
check('typing: a finished stream takes nothing more', (await call('POST', `/api/dictate/live/${sid}`, tone(0.2, true))).body?.closed === true);
const heldType = await call('POST', `/api/dictate/live?thread=${t7.body.threadId}`);
check('typing: a conversation above the ceiling is typed on this computer instead', heldType.status === 409 && heldType.body.reason === 'held', heldType.body);
xai.state.mode.stt = 'fail';
const refused = await call('POST', '/api/dictate/live');
check('typing: a stream that cannot open says so', refused.status === 502 && !!refused.body.error, refused.body);
xai.state.mode.stt = 'ok';
await jsonCall('PUT', '/api/voice', { dictation: 'local' }, adminCookie);
const d1 = await call('GET', '/api/dictate');
check('typing: "on this computer" keeps the sound here', d1.body.stream === null && (await call('POST', '/api/dictate/live')).status === 409, d1.body.stream);
await jsonCall('PUT', '/api/voice', { dictation: 'auto' }, adminCookie);

const put = await jsonCall('PUT', '/api/voice', { engine: 'local', name: '  Noor  ', liveVoice: 'Nobody', xaiVoice: 'not a voice!', cutIn: false }, adminCookie);
check('call: an administrator changes the settings; unknown voices are ignored', put.status === 200 && put.body.engine === 'local' && put.body.name === 'Noor' && put.body.liveVoice === 'Kore' && put.body.xaiVoice === 'eve' && put.body.cutIn === false, put.body);
check('call: "on this computer" never connects to a realtime address', liveConnectSrc().length === 0 && !['gemini', 'xai'].includes((await jsonCall('GET', '/api/voice')).body.active));
await jsonCall('PUT', '/api/voice', { enabled: false }, adminCookie);
const off = await jsonCall('POST', '/api/voice/session', {});
check('call: switched off means no call', off.status === 409 && !off.body.reason, off.body);
check('call: every change is in the ledger', voiceChanges() - changesBefore >= 8, voiceChanges() - changesBefore);
await jsonCall('PUT', '/api/voice', { enabled: true, engine: 'auto', name: 'Sullam', cutIn: true }, adminCookie);
delete process.env.SULLAM_VOICE_LIVE_BASE;
delete process.env.SULLAM_VOICE_XAI_BASE;
const { resetLiveDictation } = await import('../server/voice/live-dictate.ts');
resetLiveDictation();
await standIn.close();
await xai.close();

await resetSpeech();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nAll voice checks passed');
process.exit(failed ? 1 : 0);
