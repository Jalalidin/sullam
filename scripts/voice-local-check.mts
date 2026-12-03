// The voice helper for calls on this computer (server/voice/local): it loads the speech models, hears a
// recorded phrase played into it in real time, says when the turn is over, and speaks a sentence.
// Then a whole call through the session (server/voice/local/session.ts) with a stand-in agent.
// Skipped, and passing, when the models are not downloaded (they are about 580 MB).
//   node --import tsx scripts/voice-local-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { publish } from '../server/events.ts';
import { voiceHelper } from '../server/voice/local/helper.ts';
import { voiceModelDirs } from '../server/voice/local/models.ts';
import { LocalCall } from '../server/voice/local/session.ts';

let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info === undefined ? '' : `  ${JSON.stringify(info)}`}`);
};

/** A 16-bit PCM WAV file's samples (the fixtures are 16 kHz mono). */
function wav(file: string): { pcm: Int16Array; rate: number } {
  const b = fs.readFileSync(file);
  let at = 12;
  let rate = 16000;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(at + 12);
    if (id === 'data') {
      const len = Math.min(size, b.length - at - 8);
      const copy = new Int16Array(len >> 1);
      for (let i = 0; i < copy.length; i++) copy[i] = b.readInt16LE(at + 8 + i * 2);
      return { pcm: copy, rate };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no sound in it`);
}

const dirs = voiceModelDirs();
if (!dirs) {
  console.log('SKIP  the voice models are not downloaded (Settings → General → Voice, or sh scripts/spike/voice/fetch.sh)');
  process.exit(0);
}

const t0 = performance.now();
const info = await voiceHelper.ensure(dirs);
check('the helper loads every model', info.rate > 0, { ms: info.ms, mb: info.mb, wall: Math.round(performance.now() - t0) });

// ---- hearing: the phrase, then two seconds of room, 100 ms at a time as a page sends it -------------------
const { pcm, rate } = wav(path.resolve('scripts/fixtures/dictation-en.wav'));
check('the fixture is 16 kHz', rate === 16000, rate);
const audio = new Int16Array(8000 + pcm.length + 32000);
audio.set(pcm, 8000);
let speechOn = 0;
let partials = 0;
let lastSound = 0;
const turn = new Promise<{ text: string; after: number }>((resolve) => {
  voiceHelper.open('t1', {
    speech: (on) => on && speechOn++,
    partial: () => partials++,
    turn: (text) => text && resolve({ text, after: Math.round(performance.now() - lastSound) }),
    error: (m) => console.log('error', m),
  });
});
const start = performance.now();
const CHUNK = 1600;
const lastWordAt = 8000 + pcm.length;
for (let i = 0; i < audio.length; i += CHUNK) {
  const wait = start + (i / 16000) * 1000 - performance.now();
  if (wait > 1) await new Promise((r) => setTimeout(r, wait));
  voiceHelper.audio('t1', audio.slice(i, i + CHUNK));
  if (i <= lastWordAt) lastSound = performance.now();
}
const heard = await Promise.race([turn, new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
check('the phrase is heard', !!heard && /budget/i.test(heard.text), heard?.text);
check('speech was noticed and words came while it was said', speechOn >= 1 && partials >= 1, { speechOn, partials });
check('the turn ends within 1.5 s of the last word', !!heard && heard.after <= 1500, heard?.after);
voiceHelper.close('t1');

// ---- speaking: the first sound, and every piece arrives -------------------------------------------------
const said = await new Promise<{ ok: boolean; first?: number | null; samples: number; rate: number }>((resolve) => {
  let samples = 0;
  let r = 0;
  voiceHelper.say('t1', 'Sure, the budget file is open.', 'loona', {
    pcm: (p, rr) => {
      samples += p.length;
      r = rr;
    },
    said: (x) => resolve({ ok: x.ok, first: x.first, samples, rate: r }),
  });
});
check('a sentence is spoken', said.ok && said.samples > said.rate * 0.8, { seconds: +(said.samples / (said.rate || 1)).toFixed(2), first: said.first });
check('its first sound comes within 400 ms', (said.first ?? 9999) <= 400, said.first);

// ---- hush: a long sentence stopped early makes less sound than it would have -----------------------------
const hushed = await new Promise<{ ok: boolean; samples: number }>((resolve) => {
  let samples = 0;
  const rid = voiceHelper.say('t1', 'This is a much longer sentence that would take several seconds to say aloud from beginning to end.', 'loona', {
    pcm: (p) => {
      samples += p.length;
      if (samples > 4000) voiceHelper.hush([rid]);
    },
    said: (x) => resolve({ ok: x.ok, samples }),
  });
});
check('hush stops the voice mid-sentence', !hushed.ok && hushed.samples < 24000 * 3, hushed);

// ---- a whole call, without a talker: the agent gets each turn and its answer is spoken --------------------
{
  const events: { at: number; e: string; d: any }[] = [];
  const started: string[] = [];
  const lines: string[] = [];
  const call = { id: 'call_check', threadId: null as string | null, jobId: null as string | null };
  const lc = new LocalCall({
    call,
    user: { id: 'u_check', name: 'Check' } as any,
    lang: 'en',
    cutIn: true,
    voice: 'loona',
    dirs,
    talker: null,
    tool: async () => ({ result: {} }),
    line: (role, text) => (lines.push(`${role}: ${text}`), 't_check'),
    startWork: async (text) => (started.push(text), { jobId: 'job_check', threadId: 't_check' }),
    stopWork: () => {},
    arabic: async () => null,
    taskAnswer: () => ({ status: 'done', answer: 'The budget file is open on your screen.', held: false }),
  });
  lc.attach((e, d) => events.push({ at: performance.now(), e, d }));
  await lc.start();
  const audioAfter = (t: number) => events.some((x) => x.e === 'audio' && x.at > t);
  await new Promise((r) => setTimeout(r, 1500));
  check('the call greets with sound', audioAfter(0));
  lc.control({ type: 'quiet' });
  const t1 = performance.now();
  for (let i = 0; i < audio.length; i += CHUNK) {
    const wait = t1 + (i / 16000) * 1000 - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    lc.audio(audio.slice(i, i + CHUNK));
  }
  await new Promise((r) => setTimeout(r, 300));
  check('what was said goes to the agent', started.length === 1 && /budget/i.test(started[0]), started);
  check('the page is told it is thinking, with the task', events.some((x) => x.e === 'state' && x.d.jobId === 'job_check'));
  const t2 = performance.now();
  publish('job:job_check', 'job.done', { status: 'done' });
  await new Promise((r) => setTimeout(r, 1200));
  check('the finished answer is spoken', audioAfter(t2) && events.some((x) => x.e === 'state' && /budget file is open/i.test(x.d.said || '')));
  lc.control({ type: 'interrupt', ms: 300 });
  check('interrupt tells the page to stop at once', events.some((x) => x.e === 'hush' && x.at > t2));
  lc.stop();
}

voiceHelper.stop();
console.log(failed ? `\n${failed} voice check(s) failed` : '\nAll local voice checks passed');
process.exit(failed ? 1 : 0);
