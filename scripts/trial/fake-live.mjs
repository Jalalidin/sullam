#!/usr/bin/env node
// A stand-in for a realtime speech service, on this computer only, so the live call can be tested
// without a key, without the internet and without anyone's voice leaving the machine.
//
//   node scripts/trial/fake-live.mjs [port]            (default 47480)
//   SULLAM_VOICE_LIVE_BASE=http://127.0.0.1:47480      tells Sullam to use it
//
// It answers the two things Sullam uses: the token request, and the two-way socket. It cannot
// understand speech; it notices when sound starts and stops, and plays a fixed script:
//   1st thing said   "What is in my budget file?" → asks for a task (or the one set with /_mode {task}), says "I am on it."
//   task result      says the result back
//   2nd thing said   a long answer, so that cutting in can be tried
//   later            a short answer
// Control, for the tests:  GET /_log   POST /_mode {token, setup}   POST /_goaway   POST /_drop   POST /_reset
import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';

/** One unmasked frame from the server. */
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

/** A quiet tone as 24 kHz PCM16: what "speech" from the stand-in sounds like. */
function tone(ms) {
  const n = Math.floor((24_000 * ms) / 1000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 24_000) * 2600), i * 2);
  return b;
}

export function startStandIn(port = 47480) {
  const state = { log: [], mode: { token: 'ok', setup: 'ok' }, tokens: 0, sessions: new Set(), utterances: 0 };
  const note = (kind, data = {}) => state.log.push({ at: Date.now(), kind, ...data });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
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
      if (req.method === 'POST' && url.pathname === '/v1beta/auth_tokens') {
        const setup = body.bidiGenerateContentSetup || body.liveConnectConstraints || null;
        const cfg = body.bidiGenerateContentSetup || body.liveConnectConstraints?.config || {};
        note('token', {
          hasKey: !!req.headers['x-goog-api-key'],
          spelling: body.bidiGenerateContentSetup ? 'setup' : body.liveConnectConstraints ? 'constraints' : 'none',
          uses: body.uses,
          model: setup?.model || null,
          tools: (cfg.tools?.[0]?.functionDeclarations || []).map((t) => t.name),
          instructions: String(cfg.systemInstruction?.parts?.[0]?.text || '').length,
          resume: cfg.sessionResumption?.handle || null,
          voice: (cfg.generationConfig || cfg).speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName || null,
        });
        if (!req.headers['x-goog-api-key']) return json(401, { error: { message: 'API key missing.' } });
        if (state.mode.token === 'fail') return json(403, { error: { message: 'API key not valid.' } });
        if (state.mode.token === 'second' && body.bidiGenerateContentSetup) return json(400, { error: { message: 'Unknown name "bidiGenerateContentSetup".' } });
        state.tokens += 1;
        return json(200, { name: `auth_tokens/stand-in-${state.tokens}` });
      }
      if (url.pathname === '/_log') return json(200, { log: state.log, mode: state.mode, open: state.sessions.size, utterances: state.utterances });
      if (req.method === 'POST' && url.pathname === '/_mode') {
        Object.assign(state.mode, body);
        return json(200, state.mode);
      }
      if (req.method === 'POST' && url.pathname === '/_reset') {
        state.log.length = 0;
        state.utterances = 0;
        state.mode = { token: 'ok', setup: 'ok' };
        return json(200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/_goaway') {
        for (const s of state.sessions) s.goAway();
        return json(200, { ok: true, told: state.sessions.size });
      }
      if (req.method === 'POST' && url.pathname === '/_drop') {
        for (const s of state.sessions) s.drop();
        return json(200, { ok: true });
      }
      json(404, { error: { message: 'Not found.' } });
    });
  });

  server.on('upgrade', (req, sock) => {
    const url = new URL(req.url, 'http://x');
    const key = req.headers['sec-websocket-key'];
    const token = url.searchParams.get('access_token') || '';
    if (url.pathname !== WS_PATH || !key || !token.startsWith('auth_tokens/stand-in-')) {
      note('refused', { path: url.pathname, token: !!token });
      sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    session(sock);
  });

  function session(sock) {
    let buf = Buffer.alloc(0);
    let parts = [];
    let closed = false;
    let ready = false;
    let voiced = 0;
    let quiet = 0;
    let inSpeech = false;
    let chunks = 0;
    /** The answer being "spoken": a timer that sends sound at the pace it would be heard. */
    let speaking = null;
    const queue = [];

    const send = (o) => !closed && sock.write(frame(2, Buffer.from(JSON.stringify(o))));
    const close = (code, reason) => {
      if (closed) return;
      const r = Buffer.from(reason || '');
      const p = Buffer.alloc(2 + r.length);
      p.writeUInt16BE(code, 0);
      r.copy(p, 2);
      sock.write(frame(8, p));
      end();
      sock.end();
    };
    const end = () => {
      if (closed) return;
      closed = true;
      if (speaking) clearInterval(speaking);
      speaking = null;
      state.sessions.delete(api);
      note('closed', { chunks });
    };
    const api = {
      goAway() {
        send({ goAway: { timeLeft: '1s' } });
        note('goAway');
        setTimeout(() => close(1000, 'Session time is up.'), 1200);
      },
      drop() {
        note('drop');
        end();
        sock.destroy();
      },
    };
    state.sessions.add(api);
    sock.on('close', end);
    sock.on('error', end);

    /** Says something: the words as a transcript, then sound for `ms`, then the end of the turn. */
    function speak(text, ms) {
      if (speaking) return void queue.push([text, ms]);
      note('says', { text });
      const words = text.split(' ');
      const half = Math.ceil(words.length / 2);
      send({ serverContent: { outputTranscription: { text: words.slice(0, half).join(' ') + (words.length > half ? ' ' : '') } } });
      let left = Math.max(1, Math.round(ms / 100));
      let told = words.length <= half;
      speaking = setInterval(() => {
        send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: tone(100).toString('base64') } }] } } });
        if (!told) {
          told = true;
          send({ serverContent: { outputTranscription: { text: words.slice(half).join(' ') } } });
        }
        if (--left > 0) return;
        clearInterval(speaking);
        speaking = null;
        send({ serverContent: { generationComplete: true } });
        send({ serverContent: { turnComplete: true } });
        const next = queue.shift();
        if (next) setTimeout(() => speak(...next), 150);
      }, 100);
    }
    function interrupted() {
      if (!speaking) return;
      clearInterval(speaking);
      speaking = null;
      queue.length = 0;
      note('interrupted');
      send({ serverContent: { interrupted: true } });
    }
    function utterance() {
      state.utterances += 1;
      const n = state.utterances;
      note('utterance', { n });
      if (n === 1) {
        send({ serverContent: { inputTranscription: { text: 'What is in my ' } } });
        send({ serverContent: { inputTranscription: { text: 'budget file?' } } });
        // POST /_mode {task} asks for another task (V5 uses one that needs a decision on screen).
        send({ toolCall: { functionCalls: [{ id: `fc-${n}`, name: 'start_task', args: { request: state.mode.task || 'What is in my budget file?' } }] } });
        speak('I am on it.', 700);
      } else if (n === 2) {
        send({ serverContent: { inputTranscription: { text: 'Thank you.' } } });
        speak('You are welcome. I will keep talking for a few seconds so that you can cut in.', 6000);
      } else {
        send({ serverContent: { inputTranscription: { text: 'Are you still there?' } } });
        speak('Yes, I am here.', 600);
      }
    }
    function sound(b64) {
      const b = Buffer.from(b64, 'base64');
      let sum = 0;
      const n = b.length >> 1;
      for (let i = 0; i < n; i++) {
        const v = b.readInt16LE(i * 2) / 32768;
        sum += v * v;
      }
      const loud = Math.sqrt(sum / Math.max(1, n)) > 0.02;
      chunks += 1;
      if (loud) {
        voiced += 1;
        quiet = 0;
        // 200 ms of sound in a row is someone speaking.
        if (voiced >= 4) {
          inSpeech = true;
          interrupted();
        }
      } else {
        quiet += 1;
        if (quiet >= 3) voiced = 0;
        // 700 ms of quiet after speech is the end of what they said.
        if (inSpeech && quiet >= 14) {
          inSpeech = false;
          utterance();
        }
      }
    }
    function message(text) {
      let m;
      try {
        m = JSON.parse(text);
      } catch {
        return;
      }
      if (m.setup) {
        note('setup', { model: m.setup.model || null, keys: Object.keys(m.setup) });
        if (state.mode.setup === 'fail') return close(1008, 'The stand-in refused this session.');
        if (state.mode.setup === 'silent') return; // never answers: the page's own timeout has to notice
        ready = true;
        send({ setupComplete: {} });
        send({ sessionResumptionUpdate: { newHandle: `handle-${state.tokens}-${Date.now() % 100000}`, resumable: true } });
        return;
      }
      if (!ready) return;
      const ri = m.realtimeInput;
      if (ri?.audio?.data) sound(ri.audio.data);
      if (ri?.audioStreamEnd) {
        note('streamEnd');
        voiced = 0;
        if (inSpeech) {
          inSpeech = false;
          utterance();
        }
      }
      if (typeof ri?.text === 'string') {
        note('text', { text: ri.text });
        if (/decision/.test(ri.text)) speak('There is a decision waiting on your screen.', 900);
        else if (/question/.test(ri.text)) speak('The task has a question for you on your screen.', 900);
        else if (/Task update/.test(ri.text)) speak('Your task has finished. The answer is on your screen.', 900);
      }
      for (const fr of m.toolResponse?.functionResponses || []) {
        note('toolResponse', { id: fr.id, name: fr.name, response: fr.response });
        const r = fr.response?.result || {};
        if (fr.name === 'start_task') speak(`The task is ${r.status || 'finished'}. ${String(r.answer || '').replace(/\s+/g, ' ').slice(0, 90)}`, 1500);
      }
    }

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
          note('clientClosed');
          end();
          sock.end();
          return;
        }
        if (op === 9) {
          sock.write(frame(10, payload));
          continue;
        }
        if (op === 10) continue;
        parts.push(payload);
        if (!fin) continue;
        const whole = Buffer.concat(parts);
        parts = [];
        message(whole.toString('utf8'));
      }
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
  const s = await startStandIn(Number(process.argv[2] || 47480));
  console.log(`Stand-in speech service on ${s.base}`);
}
