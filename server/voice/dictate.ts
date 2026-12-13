// Dictation: speech typed into the message box.
//
//   GET  /api/dictate        what the microphone can do here (engine, limits, and whether Grok streams it)
//   POST /api/dictate/ready  load the speech model before the first words
//   POST /api/dictate        one stretch of speech → its text
//
// `?thread=id` (one of the person's own conversations, a meeting's included): the speech is as sensitive as that
// conversation, so only a speech model approved for its class hears it.
//
// The page sends 16 kHz mono 16-bit sound it captured itself, so nothing is converted on the way and
// nothing is stored: the words go back to the page and the sound is dropped.
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { ffmpeg } from '../kb/reading.ts';
import { DICTATION_MAX_S, SpeechError, dictate, dictationEngine, warmDictation } from '../kb/transcribe.ts';
import { streamKey } from './live-dictate.ts';
import { ownThread } from './call.ts';
import { threadClass } from '../agent/store.ts';

export const dictateRouter = new Hono<AppEnv>();
dictateRouter.use('*', requireUser);

const RATE = 16_000;
const LANG = /^[a-z]{2,3}$/;

/** Who is speaking, and the class of the conversation the words go into (none: an ordinary message box). */
const speechCtx = (c: any) => {
  const u = c.get('user');
  const thread = ownThread(u, c.req.query('thread'));
  return { userId: u.id, ...(thread ? { dataClass: threadClass(thread) } : {}) };
};

dictateRouter.get('/', (c) => {
  const u = c.get('user');
  const e = dictationEngine(speechCtx(c));
  // `stream`: voice typing goes through Grok's streaming transcription (live-dictate.ts); `ok` and `reason`
  // stay about the speech model on this computer, which meetings use and typing falls back to.
  // `convert`: the page turns voice notes into plain WAV itself, because this server has no converter.
  const stream = streamKey(u) ? { engine: 'Grok' } : null;
  return c.json({ ...e, stream, maxSeconds: DICTATION_MAX_S, convert: !ffmpeg() });
});

dictateRouter.post('/ready', async (c) => {
  try {
    return c.json(await warmDictation(speechCtx(c)));
  } catch (e) {
    console.error('[sullam] dictation could not start:', e);
    return c.json({ ok: false, reason: 'failed', error: 'The speech model could not start. Try again.' }, 503);
  }
});

dictateRouter.post('/', async (c) => {
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.length > (DICTATION_MAX_S + 1) * RATE * 2) return c.json({ error: `Send at most ${DICTATION_MAX_S} seconds at a time.` }, 413);
  // Under a fifth of a second there is no word to find.
  if (buf.length < RATE * 2 * 0.2) return c.json({ text: '', language: null, ms: 0 });
  const samples = new Float32Array(Math.floor(buf.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
  const lang = c.req.query('lang') || '';
  const last = c.req.query('last') || '';
  try {
    const r = await dictate(samples, { language: LANG.test(lang) ? lang : null, last: LANG.test(last) ? last : null }, speechCtx(c));
    return c.json({ text: r.text, language: r.language, engine: r.engine, ms: r.ms });
  } catch (e) {
    if (e instanceof SpeechError) return c.json({ error: e.message }, 409);
    console.error('[sullam] dictation failed:', e);
    return c.json({ error: 'That could not be turned into text. Try again.' }, 500);
  }
});
