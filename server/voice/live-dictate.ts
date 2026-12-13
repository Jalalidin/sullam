// Voice typing through a streaming speech service (xAI Grok). The page sends the microphone in short
// pieces; this server passes them on over one connection and hands back the words as they firm up.
// The service's key never reaches the page.
//
//   POST /api/dictate/live?lang=xx&thread=id   open a stream → { id, engine }
//   POST /api/dictate/live/:id                 a piece of sound (16 kHz mono 16-bit) → { events, closed }
//   POST /api/dictate/live/:id/done            no more sound → the last words
//   POST /api/dictate/live/:id/cancel          drop it
//
// Nothing is stored: the sound goes on to the service and the words go back to the page.
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { classRank } from '../config.ts';
import { uid } from '../db.ts';
import { assertEgress } from '../integrations/egress.ts';
import { readingSettings } from '../kb/reading.ts';
import { callClass, keyFor, ownThread, voiceSettings, type LiveKey } from './call.ts';

const MODEL = 'grok-voice-transcribe-2.0';
const RATE = 16_000;
const MAX_PIECE = RATE * 2 * 3; // a piece is about 0.1 s; three seconds is the most one may carry
const MAX_EARLY = RATE * 2 * 10; // sound kept while the service is still answering the door
const IDLE_MS = 30_000;
const MAX_MS = 16 * 60_000;
const PER_PERSON = 2;
const LANG = /^[a-z]{2,3}$/;

/** What the page is told, in the order it happened. */
export type LiveEvent =
  | { t: 'words'; text: string; final: boolean; end: boolean; start: number; dur: number }
  | { t: 'done'; text: string; language: string | null }
  | { t: 'error'; message: string };

interface Live {
  id: string;
  userId: string;
  ws: WebSocket;
  ready: boolean;
  early: Buffer[];
  earlyBytes: number;
  events: LiveEvent[];
  closed: boolean;
  failed: string | null;
  last: number;
  started: number;
  waiters: (() => void)[];
}

const streams = new Map<string, Live>();

/** The streaming service dictation would use for this person now, or null for the speech model on this computer. */
export function streamKey(u: { id: string }): LiveKey | null {
  if (voiceSettings().dictation === 'local') return null;
  if (readingSettings().speech === 'off') return null;
  return keyFor(u, 'xai');
}

const wake = (l: Live) => {
  const w = l.waiters;
  l.waiters = [];
  for (const fn of w) fn();
};
const settle = (l: Live, ms: number, until: () => boolean) =>
  until()
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        const check = () => {
          if (!until()) return void l.waiters.push(check);
          clearTimeout(timer);
          resolve();
        };
        l.waiters.push(check);
      });

function shut(l: Live) {
  l.closed = true;
  streams.delete(l.id);
  try {
    l.ws.close();
  } catch {
    /* already gone */
  }
  wake(l);
}

function open(userId: string, key: LiveKey, opts: { lang: string | null; name: string }): Live {
  const q = new URLSearchParams({ model: MODEL, sample_rate: String(RATE), encoding: 'pcm', interim_results: 'true', endpointing: '800' });
  if (opts.lang) {
    q.set('language', opts.lang);
    q.set('format', 'true');
  }
  if (opts.name) q.append('keyterm', opts.name.slice(0, 50));
  // The same rule for where Sullam may call as everywhere else (keyFor already passes over a refused service).
  assertEgress(key.base);
  const ws = new WebSocket(`${key.base.replace(/^http/, 'ws')}/v1/stt?${q}`, { headers: { Authorization: `Bearer ${key.key}` } } as any);
  const l: Live = { id: uid('dct'), userId, ws, ready: false, early: [], earlyBytes: 0, events: [], closed: false, failed: null, last: Date.now(), started: Date.now(), waiters: [] };
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (m) => {
    if (typeof m.data !== 'string') return;
    let e: any;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    if (e.type === 'transcript.created') {
      l.ready = true;
      for (const b of l.early) ws.send(b);
      l.early = [];
      l.earlyBytes = 0;
    } else if (e.type === 'transcript.partial') {
      if (e.channel_index) return;
      l.events.push({ t: 'words', text: String(e.text || ''), final: !!e.is_final, end: !!e.speech_final, start: Number(e.start) || 0, dur: Number(e.duration) || 0 });
    } else if (e.type === 'transcript.done') {
      if (e.channel_index) return;
      l.events.push({ t: 'done', text: String(e.text || ''), language: typeof e.language === 'string' ? e.language.slice(0, 2).toLowerCase() : null });
    } else if (e.type === 'error') {
      const message = String(e.message || e.error?.message || 'The speech service sent an error.').slice(0, 300);
      if (!l.ready) l.failed = message;
      l.events.push({ t: 'error', message });
    }
    wake(l);
  };
  ws.onerror = () => {
    if (!l.ready && !l.failed) l.failed = 'The speech service could not be reached.';
  };
  ws.onclose = (e) => {
    if (!l.ready && !l.failed) l.failed = e.code === 1008 || e.code === 4001 || e.code === 4003 ? 'The speech service refused the key.' : 'The speech service closed the connection.';
    l.closed = true;
    streams.delete(l.id);
    wake(l);
  };
  return l;
}

function take(l: Live) {
  const events = l.events;
  l.events = [];
  return { events, closed: l.closed };
}

let sweeper: ReturnType<typeof setInterval> | null = null;
function sweep() {
  sweeper ??= setInterval(() => {
    const now = Date.now();
    for (const l of streams.values()) if (now - l.last > IDLE_MS || now - l.started > MAX_MS) shut(l);
    if (!streams.size && sweeper) {
      clearInterval(sweeper);
      sweeper = null;
    }
  }, 5_000);
  sweeper.unref?.();
}

export const liveDictateRouter = new Hono<AppEnv>();
liveDictateRouter.use('*', requireUser);

const mine = (userId: string, id: string) => {
  const l = streams.get(id);
  return l && l.userId === userId ? l : null;
};

liveDictateRouter.post('/', async (c) => {
  const u = c.get('user');
  const key = streamKey(u);
  if (!key) return c.json({ error: 'Voice typing through Grok is not set up.', reason: 'none' }, 409);
  // A conversation that holds more than the service may receive is typed on this computer instead.
  const thread = ownThread(u, c.req.query('thread'));
  if (thread && classRank(callClass(thread)) > classRank(key.ceiling)) return c.json({ error: 'This conversation is typed on this computer.', reason: 'held' }, 409);
  const mineNow = [...streams.values()].filter((l) => l.userId === u.id).sort((a, b) => a.started - b.started);
  while (mineNow.length >= PER_PERSON) shut(mineNow.shift()!);
  const lang = c.req.query('lang') || '';
  const l = open(u.id, key, { lang: LANG.test(lang) ? lang : null, name: voiceSettings().name || 'Sullam' });
  streams.set(l.id, l);
  sweep();
  await settle(l, 8_000, () => l.ready || !!l.failed || l.closed);
  if (!l.ready) {
    const message = l.failed || 'The speech service did not answer.';
    shut(l);
    return c.json({ error: message, reason: /refused the key/.test(message) ? 'key' : 'failed' }, 502);
  }
  return c.json({ id: l.id, engine: 'Grok', ...take(l) });
});

liveDictateRouter.post('/:id', async (c) => {
  const l = mine(c.get('user').id, c.req.param('id'));
  if (!l) return c.json({ events: [], closed: true });
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.length > MAX_PIECE) return c.json({ error: 'Send at most three seconds at a time.' }, 413);
  l.last = Date.now();
  if (buf.length && !l.closed) {
    if (l.ready) l.ws.send(buf);
    else if (l.earlyBytes + buf.length <= MAX_EARLY) {
      l.early.push(buf);
      l.earlyBytes += buf.length;
    }
  }
  return c.json(take(l));
});

liveDictateRouter.post('/:id/done', async (c) => {
  const l = mine(c.get('user').id, c.req.param('id'));
  if (!l) return c.json({ events: [], closed: true });
  l.last = Date.now();
  if (!l.closed && l.ready) {
    try {
      l.ws.send(JSON.stringify({ type: 'audio.done' }));
    } catch {
      /* closing */
    }
    await settle(l, 5_000, () => l.closed || l.events.some((e) => e.t === 'done'));
  }
  const out = take(l);
  shut(l);
  return c.json({ ...out, closed: true });
});

liveDictateRouter.post('/:id/cancel', (c) => {
  const l = mine(c.get('user').id, c.req.param('id'));
  if (l) shut(l);
  return c.json({ ok: true });
});

/** Ends every stream (tests reset the server between cases). */
export function resetLiveDictation() {
  for (const l of [...streams.values()]) shut(l);
}
