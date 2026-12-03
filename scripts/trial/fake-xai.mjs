#!/usr/bin/env node
// A stand-in for xAI's voice services, on this computer only, so the Grok Voice call and voice typing
// can be tested without a key, without the internet and without anyone's voice leaving the machine.
//
//   node scripts/trial/fake-xai.mjs [port]             (default 47490)
//   SULLAM_VOICE_XAI_BASE=http://127.0.0.1:47490       tells Sullam to use it
//
// It answers what Sullam uses: the short-lived token, the voice list, the realtime call socket
// (/v1/realtime) and the streaming transcription socket (/v1/stt). It cannot understand speech; it
// notices when sound starts and stops, and plays a fixed script:
//   call, 1st thing said   "What is in my budget file?" → calls start_task and says "On it."
//   call, 2nd thing said   a long answer, so that cutting in can be tried
//   call, later            a short answer
//   typing                 each stretch of sound becomes the next words of SCRIPT, firmed up every ~2 s
// Control, for the tests:  GET /_log   POST /_mode {token, setup, stt}   POST /_drop   POST /_reset
import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** What "dictation" types, in order: English, then Chinese, then English again. */
export const SCRIPT = ['Please draft a short note', 'to the team about Friday', '我们周五开会', 'and attach the budget file'];

function frame(op, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | op, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | op;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | op;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

function tone(ms) {
  const n = Math.floor((24_000 * ms) / 1000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 24_000) * 2600), i * 2);
  return b;
}

const loudness = (b) => {
  let sum = 0;
  const n = b.length >> 1;
  for (let i = 0; i < n; i++) {
    const v = b.readInt16LE(i * 2) / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, n));
};

/** Reads client frames off a socket; calls onText / onBinary per whole message. */
function reader(sock, { onText, onBinary, onClose }) {
  let buf = Buffer.alloc(0);
  let parts = [];
  let partOp = 1;
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        at = 10;
      }
      const need = at + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(at + (masked ? 4 : 0), need);
      if (masked) {
        const key = buf.subarray(at, at + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3];
      }
      buf = buf.subarray(need);
      if (op === 8) {
        onClose();
        sock.end();
        return;
      }
      if (op === 9) {
        sock.write(frame(10, payload));
        continue;
      }
      if (op === 10) continue;
      if (op !== 0) partOp = op;
      parts.push(payload);
      if (!fin) continue;
      const whole = Buffer.concat(parts);
      parts = [];
      if (partOp === 2) onBinary(whole);
      else onText(whole.toString('utf8'));
    }
  });
}

export function startXaiStandIn(port = 47490) {
  const state = { log: [], mode: { token: 'ok', setup: 'ok', stt: 'ok' }, tokens: new Set(), sessions: new Set(), utterances: 0, typed: 0 };
  const note = (kind, data = {}) => state.log.push({ at: Date.now(), kind, ...data });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        /* not JSON */
      }
      const keyed = /^Bearer \S+/.test(req.headers.authorization || '');
      if (req.method === 'POST' && url.pathname === '/v1/realtime/client_secrets') {
        note('token', { hasKey: keyed, seconds: body.expires_after?.seconds ?? null, keys: Object.keys(body) });
        if (!keyed) return json(401, { error: 'Missing API key.' });
        if (state.mode.token === 'fail') return json(401, { error: 'Incorrect API key provided.' });
        const value = `xai-eph-${crypto.randomBytes(6).toString('hex')}`;
        state.tokens.add(value);
        return json(200, { value, expires_at: Math.floor(Date.now() / 1000) + 300 });
      }
      if (req.method === 'GET' && url.pathname === '/v1/tts/voices') {
        if (!keyed) return json(401, { error: 'Missing API key.' });
        return json(200, { voices: ['Eve', 'Ara', 'Leo', 'Rex', 'Sal', 'Una'].map((n) => ({ voice_id: n.toLowerCase(), name: n, language: 'multilingual' })) });
      }
      if (url.pathname === '/_log') return json(200, { log: state.log, mode: state.mode, open: state.sessions.size, utterances: state.utterances });
      if (req.method === 'POST' && url.pathname === '/_mode') {
        Object.assign(state.mode, body);
        return json(200, state.mode);
      }
      if (req.method === 'POST' && url.pathname === '/_reset') {
        state.log.length = 0;
        state.utterances = 0;
        state.typed = 0;
        state.mode = { token: 'ok', setup: 'ok', stt: 'ok' };
        return json(200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/_drop') {
        for (const s of state.sessions) s.drop();
        return json(200, { ok: true });
      }
      json(404, { error: 'Not found.' });
    });
  });

  server.on('upgrade', (req, sock) => {
    const url = new URL(req.url, 'http://x');
    const key = req.headers['sec-websocket-key'];
    const protocols = String(req.headers['sec-websocket-protocol'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const secret = protocols.find((p) => p.startsWith('xai-client-secret.'));
    const bearer = /^Bearer \S+/.test(req.headers.authorization || '');
    const refuse = (why) => {
      note('refused', { path: url.pathname, why });
      sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    };
    if (!key) return refuse('not a socket');
    if (url.pathname === '/v1/realtime') {
      const token = secret?.slice('xai-client-secret.'.length);
      if (!token || !state.tokens.has(token)) return refuse('token');
      if (state.mode.setup === 'fail') return refuse('setup');
    } else if (url.pathname === '/v1/stt') {
      if (!bearer) return refuse('no key');
      if (state.mode.stt === 'fail') return refuse('stt');
    } else return refuse('path');
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${secret ? `Sec-WebSocket-Protocol: ${secret}\r\n` : ''}\r\n`);
    if (url.pathname === '/v1/stt') stt(sock, url);
    else realtime(sock, url);
  });

  /** Streaming transcription: interim words every ~0.5 s of speech, firmed up at ~2 s and at each pause. */
  function stt(sock, url) {
    let closed = false;
    let bytes = 0;
    let voiced = 0;
    let quiet = 0;
    let inSpeech = false;
    let words = []; // the words of the stretch being spoken
    let sep = ' ';
    let shown = 0; // how many of them are already final
    let segStart = 0;
    const send = (o) => !closed && sock.write(frame(1, Buffer.from(JSON.stringify(o))));
    const end = () => {
      if (closed) return;
      closed = true;
      state.sessions.delete(api);
      note('stt.closed', { seconds: bytes / 32000 });
    };
    const api = { drop: () => (end(), sock.destroy()) };
    state.sessions.add(api);
    sock.on('close', end);
    sock.on('error', end);
    note('stt.open', { params: Object.fromEntries(url.searchParams) });
    if (state.mode.stt === 'silent') return;
    send({ type: 'transcript.created', id: 'stt-1' });
    const now = () => bytes / 32000;
    let lastInterim = 0;
    const partial = (isFinal, speechFinal) => {
      const text = words.slice(shown).join(sep);
      if (!text && !speechFinal) return;
      send({ type: 'transcript.partial', text, words: [], is_final: isFinal, speech_final: speechFinal, start: segStart, duration: Math.max(0, now() - segStart) });
      if (isFinal) {
        shown = words.length;
        segStart = now();
      }
    };
    reader(sock, {
      onBinary(b) {
        bytes += b.length;
        const loud = loudness(b) > 0.02;
        if (loud) {
          voiced += b.length;
          quiet = 0;
          if (!inSpeech && voiced >= 3200 * 2) {
            inSpeech = true;
            const line = SCRIPT[state.typed % SCRIPT.length];
            state.typed += 1;
            sep = line.includes(' ') ? ' ' : '';
            words = sep ? line.split(' ') : [...line];
            shown = 0;
            segStart = now();
            words.reveal = 1;
          }
          if (inSpeech && now() - lastInterim >= 0.5) {
            lastInterim = now();
            // One more word per half second, as if it were being heard.
            words.reveal = Math.min(words.length, (words.reveal || 1) + 1);
            const text = words.slice(shown, words.reveal).join(sep);
            if (text) send({ type: 'transcript.partial', text, words: [], is_final: false, speech_final: false, start: segStart, duration: now() - segStart });
            // Every ~2 s of speech what is there is firmed up.
            if (now() - segStart >= 2 && words.reveal > shown) {
              send({ type: 'transcript.partial', text: words.slice(shown, words.reveal).join(sep), words: [], is_final: true, speech_final: false, start: segStart, duration: now() - segStart });
              shown = words.reveal;
              segStart = now();
            }
          }
        } else {
          quiet += b.length;
          if (quiet >= 3200 * 3) voiced = 0;
          // 0.8 s of quiet after speech ends the stretch: the rest of its words, as final.
          if (inSpeech && quiet >= 3200 * 8) {
            inSpeech = false;
            words.reveal = words.length;
            const text = words.slice(shown).join(sep);
            send({ type: 'transcript.partial', text, words: [], is_final: true, speech_final: true, start: segStart, duration: now() - segStart });
            note('stt.utterance', { text: words.join(sep) });
            shown = words.length;
            segStart = now();
          }
        }
      },
      onText(t) {
        let m;
        try {
          m = JSON.parse(t);
        } catch {
          return;
        }
        note('stt.message', { type: m.type });
        if (m.type === 'finalize' || m.type === 'audio.done') {
          if (inSpeech) {
            inSpeech = false;
            words.reveal = words.length;
            partial(true, true);
          }
        }
        if (m.type === 'audio.done') {
          send({ type: 'transcript.done', text: '', language: 'en', duration: now() });
          setTimeout(() => {
            if (closed) return;
            sock.write(frame(8, Buffer.from([0x03, 0xe8])));
            end();
            sock.end();
          }, 20);
        }
      },
      onClose: () => (note('stt.clientClosed'), end()),
    });
  }

  /** The realtime call, in the OpenAI-compatible event shape xAI uses. */
  function realtime(sock, url) {
    let closed = false;
    let ready = false;
    let voiced = 0;
    let quiet = 0;
    let inSpeech = false;
    let chunks = 0;
    let speaking = null; // the response being "spoken"
    let rid = 0;
    const conv = url.searchParams.get('conversation_id') || `conv_${crypto.randomBytes(3).toString('hex')}`;
    const send = (o) => !closed && sock.write(frame(1, Buffer.from(JSON.stringify(o))));
    const end = () => {
      if (closed) return;
      closed = true;
      if (speaking) clearInterval(speaking.timer);
      speaking = null;
      state.sessions.delete(api);
      note('closed', { chunks });
    };
    const api = { drop: () => (note('drop'), end(), sock.destroy()) };
    state.sessions.add(api);
    sock.on('close', end);
    sock.on('error', end);
    note('open', { model: url.searchParams.get('model'), resume: url.searchParams.get('conversation_id') });
    send({ type: 'conversation.created', conversation: { id: conv } });

    /** One response: an optional function call, then words with sound at the pace they would be heard. */
    function respond(text, ms, call = null) {
      if (speaking) finish('cancelled');
      rid += 1;
      const id = `resp_${rid}`;
      const item = `item_${rid}`;
      note('says', { text, call: call?.name || null });
      send({ type: 'response.created', response: { id, status: 'in_progress' } });
      if (call) send({ type: 'response.function_call_arguments.done', response_id: id, call_id: `call_${rid}`, name: call.name, arguments: JSON.stringify(call.args) });
      if (!text) return void (speaking = { id, timer: null }) && finish('completed');
      const words = text.split(' ');
      let left = Math.max(1, Math.round(ms / 100));
      const per = Math.ceil(words.length / left);
      let w = 0;
      speaking = { id, timer: null };
      speaking.timer = setInterval(() => {
        send({ type: 'response.output_audio.delta', response_id: id, item_id: item, delta: tone(100).toString('base64') });
        if (w < words.length) {
          send({ type: 'response.output_audio_transcript.delta', response_id: id, item_id: item, delta: (w ? ' ' : '') + words.slice(w, w + per).join(' ') });
          w += per;
        }
        if (--left > 0) return;
        finish('completed');
      }, 100);
    }
    function finish(status) {
      if (!speaking) return;
      if (speaking.timer) clearInterval(speaking.timer);
      send({ type: 'response.done', response: { id: speaking.id, status } });
      if (status === 'cancelled') note('interrupted');
      speaking = null;
    }
    function utterance() {
      state.utterances += 1;
      const n = state.utterances;
      const item = `in_${n}`;
      note('utterance', { n });
      send({ type: 'input_audio_buffer.speech_stopped', item_id: item });
      const heard = n === 1 ? 'What is in my budget file?' : n === 2 ? 'Thank you.' : 'Are you still there?';
      send({ type: 'conversation.item.input_audio_transcription.updated', item_id: item, transcript: heard.split(' ').slice(0, 2).join(' ') });
      send({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript: heard });
      if (n === 1) respond('On it.', 500, { name: 'start_task', args: { request: state.mode.task || 'What is in my budget file?' } });
      else if (n === 2) respond('You are welcome. I will keep talking for a few seconds so that you can cut in.', 6000);
      else respond('Yes, I am here.', 600);
    }
    function sound(b) {
      chunks += 1;
      if (loudness(b) > 0.02) {
        voiced += 1;
        quiet = 0;
        if (voiced >= 4 && !inSpeech) {
          inSpeech = true;
          send({ type: 'input_audio_buffer.speech_started', item_id: `in_${state.utterances + 1}` });
          if (speaking) finish('cancelled');
        }
      } else {
        quiet += 1;
        if (quiet >= 3) voiced = 0;
        if (inSpeech && quiet >= 14) {
          inSpeech = false;
          utterance();
        }
      }
    }
    let pendingOutputs = [];
    reader(sock, {
      onBinary() {},
      onText(t) {
        let m;
        try {
          m = JSON.parse(t);
        } catch {
          return;
        }
        if (m.type === 'session.update') {
          const s = m.session || {};
          note('session', {
            instructions: String(s.instructions || '').length,
            voice: s.voice || null,
            tools: (s.tools || []).map((x) => x.name || x.type),
            vad: s.turn_detection?.type || null,
            inRate: s.audio?.input?.format?.rate || null,
            outRate: s.audio?.output?.format?.rate || null,
            transcription: s.audio?.input?.transcription?.model || null,
            resumption: !!s.resumption?.enabled,
            history: /## Conversation So Far/.test(String(s.instructions || '')),
            chinese: /Chinese/.test(String(s.instructions || '')),
          });
          if (state.mode.setup === 'silent') return;
          ready = true;
          send({ type: 'session.updated', session: s });
          return;
        }
        if (!ready) return;
        if (m.type === 'input_audio_buffer.append') return void sound(Buffer.from(String(m.audio || ''), 'base64'));
        note(m.type, m.type === 'conversation.item.truncate' ? { item: m.item_id, ms: m.audio_end_ms } : m.type === 'conversation.item.create' ? { item: m.item?.type, text: m.item?.content?.[0]?.text?.slice(0, 160) || null, output: m.item?.output ? String(m.item.output).slice(0, 200) : null } : m.type === 'response.create' ? { instructions: String(m.response?.instructions || '').slice(0, 80) } : {});
        if (m.type === 'conversation.item.create' && m.item?.type === 'function_call_output') pendingOutputs.push(m.item);
        if (m.type === 'response.cancel') finish('cancelled');
        if (m.type === 'response.create') {
          const text = String(m.response?.instructions || '');
          const lastNews = [...state.log].reverse().find((r) => r.kind === 'conversation.item.create' && r.item === 'message');
          if (/just connected/.test(text)) respond('Hey, what can I do?', 700);
          else if (pendingOutputs.length) {
            pendingOutputs = [];
            respond('', 0);
          } else if (lastNews && /decision/.test(lastNews.text || '')) respond('There is a decision waiting on your screen.', 900);
          else if (lastNews && /question/.test(lastNews.text || '')) respond('The task has a question for you on your screen.', 900);
          else if (lastNews && /Task result/.test(lastNews.text || '')) respond('Your task has finished. The answer is on your screen.', 900);
          else respond('Okay.', 400);
        }
      },
      onClose: () => (note('clientClosed'), end()),
    });
  }

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        base: `http://127.0.0.1:${server.address().port}`,
        state,
        close: () =>
          new Promise((done) => {
            for (const s of [...state.sessions]) s.drop();
            server.close(() => done());
          }),
      }),
    );
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await startXaiStandIn(Number(process.argv[2] || 47490));
  console.log(`Stand-in xAI voice service on ${s.base}`);
}
