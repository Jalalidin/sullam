// S6, S7, S9: the whole local loop with every model loaded, in real time. A recording is played into
// it 20 ms at a time, as a call delivers it; the clock runs from the person's last word to the first
// sound of Sullam's answer. The brain is scripted (0 ms), so this is the voice's own share.
// S7 plays Sullam's own voice back into the microphone, quietly, as a phone's loudspeaker would.
import { createRequire } from 'node:module';
import { fixture, mb, median, MODELS, modelDir, report, sherpa, sleep } from './common.mjs';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-node');
const { WhisperFeatureExtractor } = await import('@huggingface/transformers');
const RUNS = Number(process.env.RUNS || 8);

// ---- models ---------------------------------------------------------------------------------------------
const asrDir = modelDir('nemotron-3.5-asr-560ms');
const recognizer = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 128 },
  modelConfig: { transducer: { encoder: `${asrDir}/encoder.int8.onnx`, decoder: `${asrDir}/decoder.int8.onnx`, joiner: `${asrDir}/joiner.int8.onnx` }, tokens: `${asrDir}/tokens.txt`, numThreads: 2, provider: 'cpu', debug: 0 },
});
const newVad = (threshold) =>
  new sherpa.Vad({ sileroVad: { model: `${MODELS}/silero-vad/silero_vad.onnx`, threshold, minSpeechDuration: 0.096, minSilenceDuration: 0.2, windowSize: 512 }, sampleRate: 16000, numThreads: 1, debug: 0 }, 30);
const turnSession = await ort.InferenceSession.create(`${MODELS}/smart-turn-v3.2/smart-turn-v3.2-cpu.onnx`, { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential', graphOptimizationLevel: 'all' });
const fx = new WhisperFeatureExtractor({ feature_size: 80, sampling_rate: 16000, hop_length: 160, chunk_length: 8, n_fft: 400, n_samples: 128000, nb_max_frames: 800, padding_value: 0 });
async function finished(samples) {
  const a = new Float32Array(128000);
  const tail = samples.length > 128000 ? samples.subarray(samples.length - 128000) : samples;
  a.set(tail, 128000 - tail.length);
  let mean = 0;
  for (const v of a) mean += v;
  mean /= a.length;
  let v2 = 0;
  for (const v of a) v2 += (v - mean) ** 2;
  const sd = Math.sqrt(v2 / a.length + 1e-7);
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - mean) / sd;
  const feats = await fx(a, { max_length: 128000 });
  const out = await turnSession.run({ input_features: new ort.Tensor('float32', feats.input_features.data, [1, 80, 800]) });
  return out.logits.data[0];
}

const voices = {};
const supDir = modelDir('supertonic-3');
voices.supertonic = {
  tts: await sherpa.OfflineTts.createAsync({
    model: { supertonic: { durationPredictor: `${supDir}/duration_predictor.int8.onnx`, textEncoder: `${supDir}/text_encoder.int8.onnx`, vectorEstimator: `${supDir}/vector_estimator.int8.onnx`, vocoder: `${supDir}/vocoder.int8.onnx`, ttsJson: `${supDir}/tts.json`, unicodeIndexer: `${supDir}/unicode_indexer.bin`, voiceStyle: `${supDir}/voice.bin` }, numThreads: 4, provider: 'cpu', debug: 0 },
    maxNumSentences: 1,
  }),
  gen: new sherpa.GenerationConfig({ sid: 6, speed: 1.1, numSteps: 5, extra: { lang: 'en' } }),
};
const pocDir = modelDir('pocket-tts');
const ref = sherpa.readWave(`${pocDir}/test_wavs/loona.wav`);
voices.pocket = {
  tts: await sherpa.OfflineTts.createAsync({
    model: { pocket: { lmFlow: `${pocDir}/lm_flow.int8.onnx`, lmMain: `${pocDir}/lm_main.int8.onnx`, encoder: `${pocDir}/encoder.onnx`, decoder: `${pocDir}/decoder.int8.onnx`, textConditioner: `${pocDir}/text_conditioner.onnx`, vocabJson: `${pocDir}/vocab.json`, tokenScoresJson: `${pocDir}/token_scores.json`, voiceEmbeddingCacheCapacity: 8 }, numThreads: 4, provider: 'cpu', debug: 0 },
    maxNumSentences: 1,
  }),
  gen: new sherpa.GenerationConfig({ speed: 1.0, referenceAudio: ref.samples, referenceSampleRate: ref.sampleRate, numSteps: 3, extra: { max_reference_audio_len: 12, seed: 42 } }),
};
for (const v of Object.values(voices)) await v.tts.generateAsync({ text: 'Warming up.', enableExternalBuffer: true, generationConfig: v.gen });
report('S9', 'memory with recognition, turn-taking and two voices loaded, MB', mb(), mb() <= 2048);

// ---- one turn, in real time ------------------------------------------------------------------------------
const FRAME = 320;
const ANSWER = 'Sure, the budget file is open.';
async function turn(voice, recording) {
  const w = fixture(recording);
  // Half a second of room before, two seconds after: the call goes on after they stop.
  const audio = new Float32Array(8000 + w.samples.length + 32000);
  audio.set(w.samples, 8000);
  // The person's last word: the last 20 ms with real sound in it.
  let lastWord = 0;
  for (let i = 0; i < audio.length; i += FRAME) {
    let s = 0;
    for (let j = i; j < Math.min(i + FRAME, audio.length); j++) s += audio[j] * audio[j];
    if (Math.sqrt(s / FRAME) > 0.02) lastWord = i + FRAME;
  }
  const vad = newVad(0.5);
  const stream = recognizer.createStream();
  const heard = [];
  let speaking = false;
  let quietSince = null;
  let checks = 0;
  const start = performance.now();
  const at = (sample) => start + (sample / 16000) * 1000;
  let pending = new Float32Array(0);
  for (let i = 0; i < audio.length; i += FRAME) {
    const wait = at(i) - performance.now();
    if (wait > 1) await sleep(wait);
    const frame = audio.subarray(i, i + FRAME);
    heard.push(frame);
    stream.acceptWaveform({ sampleRate: 16000, samples: frame });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const joined = new Float32Array(pending.length + frame.length);
    joined.set(pending);
    joined.set(frame, pending.length);
    let k = 0;
    for (; k + 512 <= joined.length; k += 512) vad.acceptWaveform(joined.subarray(k, k + 512));
    pending = joined.slice(k);
    while (!vad.isEmpty()) vad.pop();
    if (vad.isDetected()) {
      speaking = true;
      quietSince = null;
      continue;
    }
    if (!speaking) continue;
    quietSince ??= performance.now();
    const quiet = performance.now() - quietSince;
    // Silero already waited its 200 ms of quiet before saying "no speech", so ask at once, again at
    // 400 and 800 ms more, each time a little readier to believe it; at 1400 ms the turn is over anyway.
    const steps = [[0, 0.6], [400, 0.5], [800, 0.4]];
    let done = quiet >= 1400;
    if (!done && checks < steps.length && quiet >= steps[checks][0]) {
      const all = new Float32Array(heard.length * FRAME);
      heard.forEach((f, n) => all.set(f, n * FRAME));
      done = (await finished(all)) >= steps[checks][1];
      checks++;
    }
    if (!done) continue;
    // Flush the recogniser: the last words now, not after its look-ahead.
    stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(4800) });
    stream.inputFinished();
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const text = recognizer.getResult(stream).text.trim();
    // The scripted brain answers at once; the first sound is the first audio the voice hands back.
    let firstSound = null;
    await voice.tts.generateAsync({
      text: ANSWER,
      enableExternalBuffer: true,
      generationConfig: voice.gen,
      onProgress: ({ samples }) => {
        if (firstSound === null && samples?.length) firstSound = performance.now();
        return 0; // stop: only the first sound is timed here
      },
    });
    return { text, wait: Math.round((firstSound ?? performance.now()) - at(lastWord)), checks };
  }
  return { text: '', wait: null, checks };
}

for (const [name, voice] of Object.entries(voices)) {
  const waits = [];
  let text = '';
  for (let r = 0; r < RUNS; r++) {
    const t = await turn(voice, 'dictation-en.wav');
    if (t.wait !== null) waits.push(t.wait);
    text = t.text;
  }
  const m = median(waits);
  report('S6', `${name}: last word to first sound (ms, scripted brain)`, m, m <= 900, { worst: Math.max(...waits), runs: waits.length, heard: text });
}
const ar = await turn(voices.supertonic, 'dictation-ar.wav');
report('S6', 'Arabic turn (supertonic answering in English): last word to first sound (ms)', ar.wait, ar.wait !== null && ar.wait <= 1100, { heard: ar.text, checks: ar.checks });

// ---- S7: its own voice through a phone's loudspeaker, back into the microphone ----------------------------
{
  const said = await voices.supertonic.tts.generateAsync({ text: "Hmm, I couldn't find a meeting with the finance team this week. Do you want me to book one?", enableExternalBuffer: true, generationConfig: voices.supertonic.gen });
  // 44.1 kHz to 16 kHz, then -20 dB, as what leaks past the phone's echo cancelling.
  const rs = new sherpa.LinearResampler(said.sampleRate, 16000);
  const echo = rs.resample(said.samples).map((v) => v * 0.1);
  for (const [threshold, label] of [[0.5, 'normal'], [0.75, 'raised while Sullam speaks']]) {
    const vad = newVad(threshold);
    let speechMs = 0;
    for (let i = 0; i + 512 <= echo.length; i += 512) {
      vad.acceptWaveform(echo.subarray(i, i + 512));
      if (vad.isDetected()) speechMs += 32;
      while (!vad.isEmpty()) vad.pop();
    }
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples: echo });
    stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(4800) });
    stream.inputFinished();
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const words = recognizer.getResult(stream).text.trim();
    // Speech alone is not enough to stop it: the words must not be its own (the plan's echo check).
    report('S7', `echo at -20 dB, VAD ${label}: speech detected (ms)`, speechMs, undefined, { recognised: words.slice(0, 80) });
  }
}
