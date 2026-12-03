// S3: streaming speech recognition (NVIDIA Nemotron 3.5, 560 ms chunks) on this Mac.
// Measures loading, real-time factor, how soon words appear while someone is still talking, how
// long the last words take once they stop (the "flush"), and whether the words are right.
import { fixture, has, mb, median, modelDir, ms, report, sherpa, sleep } from './common.mjs';

if (!has('nemotron-3.5-asr-560ms')) {
  console.log('SKIP  S3: models/voice/nemotron-3.5-asr-560ms is not downloaded yet');
  process.exit(0);
}
const dir = modelDir('nemotron-3.5-asr-560ms');
const threads = Number(process.env.ASR_THREADS || 2);
const t0 = performance.now();
const recognizer = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 128 },
  modelConfig: {
    transducer: { encoder: `${dir}/encoder.int8.onnx`, decoder: `${dir}/decoder.int8.onnx`, joiner: `${dir}/joiner.int8.onnx` },
    tokens: `${dir}/tokens.txt`,
    numThreads: threads,
    provider: 'cpu',
    debug: 0,
  },
});
report('S3', 'load ms', ms(t0), undefined, { threads, rssMB: mb() });

const FRAME = 320; // 20 ms at 16 kHz, what the page sends
const cases = [
  { file: 'dictation-en.wav', lang: 'en', expect: /open the budget file/i },
  { file: 'dictation-ar.wav', lang: 'ar', expect: /الميزانية/ },
  { file: 'dictation-ar.wav', lang: undefined, expect: /الميزانية/, label: 'ar, language left to the model' },
  { file: 'dictation-mixed.wav', lang: undefined, expect: /./ },
];

/** As fast as the machine can: compute cost per second of speech. */
function fast(c) {
  const w = fixture(c.file);
  const stream = recognizer.createStream();
  if (c.lang) stream.setOption('language', c.lang);
  const t = performance.now();
  for (let i = 0; i < w.samples.length; i += FRAME) {
    stream.acceptWaveform({ sampleRate: 16000, samples: w.samples.subarray(i, i + FRAME) });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
  }
  const body = performance.now() - t;
  // The flush: a little silence and "that's all", decoded at once instead of waited for.
  const f = performance.now();
  stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(16000 * 0.4) });
  stream.inputFinished();
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const flush = performance.now() - f;
  const text = recognizer.getResult(stream).text.trim();
  return { rtf: (body + flush) / 1000 / w.seconds, flush: Math.round(flush), text, seconds: w.seconds };
}

/** In real time, frame by frame, as a call delivers it: when do the first words show? */
async function live(c) {
  const w = fixture(c.file);
  const stream = recognizer.createStream();
  if (c.lang) stream.setOption('language', c.lang);
  // Where speech starts in the recording (first frame above a small level).
  let speechAt = 0;
  for (let i = 0; i < w.samples.length; i += FRAME) {
    let s = 0;
    for (let j = i; j < Math.min(i + FRAME, w.samples.length); j++) s += w.samples[j] * w.samples[j];
    if (Math.sqrt(s / FRAME) > 0.02) {
      speechAt = (i / 16000) * 1000;
      break;
    }
  }
  const start = performance.now();
  let first = null;
  let last = '';
  let revisions = 0;
  for (let i = 0; i < w.samples.length; i += FRAME) {
    const due = start + (i / 16000) * 1000;
    const wait = due - performance.now();
    if (wait > 1) await sleep(wait);
    stream.acceptWaveform({ sampleRate: 16000, samples: w.samples.subarray(i, i + FRAME) });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const text = recognizer.getResult(stream).text.trim();
    if (text && first === null) first = performance.now() - start - speechAt;
    if (text && last && !text.startsWith(last)) revisions++;
    if (text) last = text;
  }
  return { firstWordsAfterSpeechStartsMs: first === null ? null : Math.round(first), revisions };
}

for (const c of cases) {
  const label = c.label || `${c.file.replace('dictation-', '').replace('.wav', '')}${c.lang ? ` (language ${c.lang})` : ''}`;
  const runs = [fast(c), fast(c), fast(c)];
  const r = runs[2];
  report('S3', `${label}: real-time factor`, +median(runs.map((x) => x.rtf)).toFixed(3), median(runs.map((x) => x.rtf)) <= 0.5, { seconds: +r.seconds.toFixed(1) });
  report('S3', `${label}: last words after stopping (flush) ms`, median(runs.map((x) => x.flush)), median(runs.map((x) => x.flush)) <= 250);
  report('S3', `${label}: words right`, r.text.slice(0, 160), c.expect.test(r.text));
  if (c.file !== 'dictation-mixed.wav') {
    const l = await live(c);
    report('S3', `${label}: first words appear (after speech starts) ms`, l.firstWordsAfterSpeechStartsMs, l.firstWordsAfterSpeechStartsMs !== null && l.firstWordsAfterSpeechStartsMs <= 900, { revisions: l.revisions });
  }
}
report('S3', 'memory after recognising, MB', mb());
