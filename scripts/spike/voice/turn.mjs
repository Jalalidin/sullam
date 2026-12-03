// S2 and S4: is someone speaking (Silero VAD), and have they finished their turn (pipecat Smart Turn
// v3.2, which listens to how the sentence ends, not only to the silence after it).
import { createRequire } from 'node:module';
import { fixture, has, mb, median, MODELS, ms, report, sherpa } from './common.mjs';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-node');
const { WhisperFeatureExtractor } = await import('@huggingface/transformers');

// ---- S2: voice activity -------------------------------------------------------------------------------
if (has('silero-vad')) {
  const vad = new sherpa.Vad(
    { sileroVad: { model: `${MODELS}/silero-vad/silero_vad.onnx`, threshold: 0.5, minSpeechDuration: 0.1, minSilenceDuration: 0.2, windowSize: 512 }, sampleRate: 16000, numThreads: 1, debug: 0 },
    30,
  );
  const w = fixture('dictation-mixed.wav');
  const per = [];
  let onAt = null;
  let segments = 0;
  for (let i = 0; i + 512 <= w.samples.length; i += 512) {
    const t = performance.now();
    vad.acceptWaveform(w.samples.subarray(i, i + 512));
    per.push(performance.now() - t);
    if (vad.isDetected() && onAt === null) onAt = (i / 16000) * 1000;
    while (!vad.isEmpty()) {
      vad.pop();
      segments++;
    }
  }
  const p50 = +median(per).toFixed(3);
  report('S2', 'Silero VAD per 32 ms window (ms)', p50, p50 < 1, { worst: +Math.max(...per).toFixed(2), firstSpeechAtMs: Math.round(onAt), segments });
}

// ---- S4: end of turn ------------------------------------------------------------------------------------
if (has('smart-turn-v3.2')) {
  const t0 = performance.now();
  const session = await ort.InferenceSession.create(`${MODELS}/smart-turn-v3.2/smart-turn-v3.2-cpu.onnx`, { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential', graphOptimizationLevel: 'all' });
  const fx = new WhisperFeatureExtractor({ feature_size: 80, sampling_rate: 16000, hop_length: 160, chunk_length: 8, n_fft: 400, n_samples: 128000, nb_max_frames: 800, padding_value: 0 });
  report('S4', 'Smart Turn load ms', ms(t0));

  /** Probability that the speaker has finished, from the last 8 s of their audio (as pipecat does:
   *  the last 8 s, zeros added at the start when shorter, then normalised, then Whisper features). */
  async function finished(samples) {
    let a = samples.length >= 128000 ? samples.subarray(samples.length - 128000) : (() => {
      const padded = new Float32Array(128000);
      padded.set(samples, 128000 - samples.length);
      return padded;
    })();
    // do_normalize: zero mean, unit variance, before the features.
    let mean = 0;
    for (const v of a) mean += v;
    mean /= a.length;
    let v2 = 0;
    for (const v of a) v2 += (v - mean) ** 2;
    const sd = Math.sqrt(v2 / a.length + 1e-7);
    const norm = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) norm[i] = (a[i] - mean) / sd;
    const feats = await fx(norm, { max_length: 128000 });
    const input = new ort.Tensor('float32', feats.input_features.data, [1, 80, 800]);
    const out = await session.run({ input_features: input });
    return out.logits.data[0];
  }

  // The pipeline asks after a short silence, so every case ends with 300 ms of quiet room noise.
  const room = (n) => Float32Array.from({ length: n }, () => (Math.random() - 0.5) * 0.002);
  const thenQuiet = (x) => {
    const out = new Float32Array(x.length + 4800);
    out.set(x);
    out.set(room(4800), x.length);
    return out;
  };
  const cut = (w, frac) => thenQuiet(w.samples.subarray(0, Math.floor(w.samples.length * frac)));
  const en = fixture('dictation-en.wav');
  const ar = fixture('dictation-ar.wav');
  const mixed = fixture('dictation-mixed.wav');
  const cases = [
    ['en, whole sentence ("Open the budget file")', thenQuiet(en.samples), true],
    ['en, cut mid-sentence', cut(en, 0.55), false],
    ['ar, whole sentence', thenQuiet(ar.samples), true],
    ['ar, cut mid-sentence', cut(ar, 0.5), false],
    ['mixed, cut at 10.5 s', cut({ samples: mixed.samples.subarray(0, 16000 * 10.5) }, 1), false],
    ['mixed, whole 32 s', thenQuiet(mixed.samples), true],
  ];
  await finished(en.samples); // warm-up
  const times = [];
  let right = 0;
  for (const [label, samples, done] of cases) {
    const t = performance.now();
    const p = await finished(samples);
    times.push(performance.now() - t);
    const ok = done ? p >= 0.5 : p < 0.5;
    if (ok) right++;
    report('S4', `${label}: finished?`, +p.toFixed(3), ok);
  }
  report('S4', 'Smart Turn time per check (ms)', Math.round(median(times)), median(times) <= 80, { worst: Math.round(Math.max(...times)) });
  report('S4', 'Smart Turn right', `${right} of ${cases.length}`, right >= cases.length - 1);
}
report('S4', 'memory, MB', mb());
