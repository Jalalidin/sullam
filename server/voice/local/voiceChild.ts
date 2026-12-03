// The voice helper: a process of its own that holds the speech models warm for calls on this computer
// (server/voice/local/helper.ts starts and stops it). Kept apart from the server so a native crash or
// its gigabyte of memory never touches the server, and so its memory goes back when calls stop.
//
// For each call ("ear"), 16 kHz sound arrives in small pieces and is fed to three models:
//   Nemotron streaming recognition  the words, while they are being said
//   Silero VAD                      someone is speaking (a stricter one while Sullam itself speaks)
//   Smart Turn v3.2                 they have finished: asked at once when speech stops, again at
//                                   400 and 800 ms a little readier to believe it; at 1.4 s it is over
// and Pocket TTS makes Sullam's English voice, sent back in pieces as it is made.
// Messages are the Msg types in helper.ts; sound travels as Int16Array (structured clone).
// The app runs this inside Electron, which forbids "external" buffers (memory handed over by a native
// library without a copy), so every call into the speech runtime asks for an ordinary copy.
import { createRequire } from 'node:module';
import path from 'node:path';
import { serverLink } from '../../parent.ts';

const require = createRequire(import.meta.url);
const RATE = 16_000;
/** Smart Turn sees the last 8 s, zeros before anything shorter: the way it was trained. */
const TURN_SAMPLES = 128_000;
/** [quiet ms, how sure Smart Turn must be]; at HARD_END ms of quiet the turn is over regardless. */
const STEPS: [number, number][] = [
  [0, 0.6],
  [400, 0.5],
  [800, 0.4],
];
const HARD_END = 1400;

let sherpa: any = null;
let ort: any = null;
let features: any = null;
let recognizer: any = null;
let turnModel: any = null;
let tts: any = null;
let vadModel = '';
const voices = new Map<string, any>();

const server = serverLink();
const send = (m: Record<string, unknown>): void => server.send(m);

async function load(dirs: Record<string, string>) {
  const t0 = performance.now();
  sherpa = require('sherpa-onnx-node');
  ort = require('onnxruntime-node');
  const { WhisperFeatureExtractor } = await import('@huggingface/transformers');
  features = new WhisperFeatureExtractor({ feature_size: 80, sampling_rate: RATE, hop_length: 160, chunk_length: 8, n_fft: 400, n_samples: TURN_SAMPLES, nb_max_frames: 800, padding_value: 0 } as any);
  const a = dirs.asr;
  recognizer = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 128 },
    modelConfig: { transducer: { encoder: `${a}/encoder.int8.onnx`, decoder: `${a}/decoder.int8.onnx`, joiner: `${a}/joiner.int8.onnx` }, tokens: `${a}/tokens.txt`, numThreads: 2, provider: 'cpu', debug: 0 },
  });
  vadModel = path.join(dirs.vad, 'silero_vad.onnx');
  turnModel = await ort.InferenceSession.create(path.join(dirs.turn, 'smart-turn-v3.2-cpu.onnx'), { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential', graphOptimizationLevel: 'all' });
  const p = dirs.pocket;
  tts = await sherpa.OfflineTts.createAsync({
    model: { pocket: { lmFlow: `${p}/lm_flow.int8.onnx`, lmMain: `${p}/lm_main.int8.onnx`, encoder: `${p}/encoder.onnx`, decoder: `${p}/decoder.int8.onnx`, textConditioner: `${p}/text_conditioner.onnx`, vocabJson: `${p}/vocab.json`, tokenScoresJson: `${p}/token_scores.json`, voiceEmbeddingCacheCapacity: 8 }, numThreads: 4, provider: 'cpu', debug: 0 },
    maxNumSentences: 1,
  });
  for (const v of ['loona', 'bria']) {
    const ref = sherpa.readWave(`${p}/test_wavs/${v}.wav`, false);
    voices.set(v, new sherpa.GenerationConfig({ speed: 1.0, referenceAudio: ref.samples, referenceSampleRate: ref.sampleRate, numSteps: 3, extra: { max_reference_audio_len: 12, seed: 42 } }));
  }
  // The first run of each model is slow; pay it now rather than on the first word of the call.
  await tts.generateAsync({ text: 'Warming up.', enableExternalBuffer: false, generationConfig: voices.get('loona') });
  await finished(new Float32Array(RATE));
  return { ms: Math.round(performance.now() - t0), mb: Math.round(process.memoryUsage().rss / 1048576), rate: tts.sampleRate };
}

/** Smart Turn's belief, 0..1, that the person has finished speaking. */
async function finished(samples: Float32Array): Promise<number> {
  const a = new Float32Array(TURN_SAMPLES);
  const tail = samples.length > TURN_SAMPLES ? samples.subarray(samples.length - TURN_SAMPLES) : samples;
  a.set(tail, TURN_SAMPLES - tail.length);
  let mean = 0;
  for (const v of a) mean += v;
  mean /= a.length;
  let v2 = 0;
  for (const v of a) v2 += (v - mean) ** 2;
  const sd = Math.sqrt(v2 / a.length + 1e-7);
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - mean) / sd;
  const f = await features(a, { max_length: TURN_SAMPLES });
  const out = await turnModel.run({ input_features: new ort.Tensor('float32', f.input_features.data, [1, 80, 800]) });
  return Number(out.logits.data[0]);
}

// ---- hearing -------------------------------------------------------------------------------------------
interface Ear {
  stream: any;
  vad: any;
  /** Stricter, used while Sullam is speaking: its own voice comes back through a loudspeaker. */
  strict: any;
  pending: Float32Array;
  echo: boolean;
  speaking: boolean;
  quietSince: number | null;
  checks: number;
  /** The last 8 s of sound, for Smart Turn. */
  ring: Float32Array;
  ringAt: number;
  ringFull: boolean;
  partial: string;
  partialAt: number;
  idleSince: number;
  chain: Promise<void>;
}
const ears = new Map<string, Ear>();
const newVad = (threshold: number) => new sherpa.Vad({ sileroVad: { model: vadModel, threshold, minSpeechDuration: 0.096, minSilenceDuration: 0.2, windowSize: 512 }, sampleRate: RATE, numThreads: 1, debug: 0 }, 30);

function open(sid: string) {
  ears.set(sid, {
    stream: recognizer.createStream(),
    vad: newVad(0.5),
    strict: newVad(0.75),
    pending: new Float32Array(0),
    echo: false,
    speaking: false,
    quietSince: null,
    checks: 0,
    ring: new Float32Array(TURN_SAMPLES),
    ringAt: 0,
    ringFull: false,
    partial: '',
    partialAt: 0,
    idleSince: performance.now(),
    chain: Promise.resolve(),
  });
}

function lastSeconds(e: Ear): Float32Array {
  if (!e.ringFull) return e.ring.slice(0, e.ringAt);
  const out = new Float32Array(TURN_SAMPLES);
  out.set(e.ring.subarray(e.ringAt));
  out.set(e.ring.subarray(0, e.ringAt), TURN_SAMPLES - e.ringAt);
  return out;
}

function endTurn(sid: string, e: Ear) {
  // Flush the recogniser: the last words now, not after its look-ahead.
  e.stream.acceptWaveform({ sampleRate: RATE, samples: new Float32Array(4800) });
  e.stream.inputFinished();
  while (recognizer.isReady(e.stream)) recognizer.decode(e.stream);
  const text = String(recognizer.getResult(e.stream).text || '').trim();
  e.stream = recognizer.createStream();
  e.speaking = false;
  e.quietSince = null;
  e.checks = 0;
  e.partial = '';
  e.idleSince = performance.now();
  send({ t: 'speech', sid, on: false });
  send({ t: 'turn', sid, text });
}

async function hear(sid: string, e: Ear, pcm: Int16Array) {
  const frame = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) frame[i] = pcm[i] / 32768;
  // Keep the last 8 s.
  for (let i = 0; i < frame.length; i++) {
    e.ring[e.ringAt++] = frame[i];
    if (e.ringAt === TURN_SAMPLES) {
      e.ringAt = 0;
      e.ringFull = true;
    }
  }
  e.stream.acceptWaveform({ sampleRate: RATE, samples: frame });
  while (recognizer.isReady(e.stream)) recognizer.decode(e.stream);

  const joined = new Float32Array(e.pending.length + frame.length);
  joined.set(e.pending);
  joined.set(frame, e.pending.length);
  let k = 0;
  for (; k + 512 <= joined.length; k += 512) {
    const w = joined.subarray(k, k + 512);
    e.vad.acceptWaveform(w);
    e.strict.acceptWaveform(w);
  }
  e.pending = joined.slice(k);
  while (!e.vad.isEmpty()) e.vad.pop();
  while (!e.strict.isEmpty()) e.strict.pop();
  const detected = (e.echo ? e.strict : e.vad).isDetected();
  const now = performance.now();

  if (detected) {
    if (!e.speaking) send({ t: 'speech', sid, on: true });
    e.speaking = true;
    e.quietSince = null;
    e.checks = 0;
  }
  if (e.speaking) {
    const text = String(recognizer.getResult(e.stream).text || '').trim();
    if (text && text !== e.partial && now - e.partialAt > 120) {
      e.partial = text;
      e.partialAt = now;
      send({ t: 'partial', sid, text });
    }
  }
  if (!e.speaking) {
    // Noise between turns can leave stray words in the recogniser; start clean after a quiet while.
    if (now - e.idleSince > 2500) {
      if (String(recognizer.getResult(e.stream).text || '').trim()) e.stream = recognizer.createStream();
      e.idleSince = now;
    }
    return;
  }
  if (detected) return;
  e.quietSince ??= now;
  const quiet = now - e.quietSince;
  let done = quiet >= HARD_END;
  if (!done && e.checks < STEPS.length && quiet >= STEPS[e.checks][0]) {
    const need = STEPS[e.checks][1];
    e.checks += 1;
    done = (await finished(lastSeconds(e))) >= need;
  }
  if (done) endTurn(sid, e);
}

// ---- speaking ------------------------------------------------------------------------------------------
const hushed = new Set<string>();
let speakChain: Promise<void> = Promise.resolve();
function speak(sid: string, rid: string, text: string, voice: string) {
  speakChain = speakChain.then(async () => {
    if (hushed.has(rid)) {
      hushed.delete(rid);
      return send({ t: 'said', sid, rid, ok: false });
    }
    const t0 = performance.now();
    let made = 0;
    let first: number | null = null;
    // A voice can run on past its words (seen once with "Okay." in the spike): cap it by the text's length.
    const cap = (2 + 0.11 * text.length) * tts.sampleRate;
    try {
      await tts.generateAsync({
        text,
        enableExternalBuffer: false,
        generationConfig: voices.get(voice) || voices.get('loona'),
        onProgress: ({ samples }: { samples: Float32Array }) => {
          if (hushed.has(rid)) return 0;
          if (samples?.length) {
            first ??= Math.round(performance.now() - t0);
            const pcm = new Int16Array(samples.length);
            for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
            made += samples.length;
            send({ t: 'pcm', sid, rid, rate: tts.sampleRate, pcm });
          }
          return made < cap ? 1 : 0;
        },
      });
      send({ t: 'said', sid, rid, ok: !hushed.has(rid), first, ms: Math.round(performance.now() - t0) });
    } catch (err) {
      send({ t: 'said', sid, rid, ok: false, error: (err as Error).message });
    } finally {
      hushed.delete(rid);
    }
  });
}

server.on(async (m: any) => {
  try {
    if (m.t === 'load') send({ t: 'loaded', ...(await load(m.dirs)) });
    else if (m.t === 'open') open(m.sid);
    else if (m.t === 'close') ears.delete(m.sid);
    else if (m.t === 'echo') {
      const e = ears.get(m.sid);
      if (e) e.echo = !!m.on;
    } else if (m.t === 'audio') {
      const e = ears.get(m.sid);
      if (!e) return;
      const pcm: Int16Array = m.pcm;
      e.chain = e.chain.then(() => hear(m.sid, e, pcm)).catch((err) => send({ t: 'error', sid: m.sid, message: (err as Error).message }));
    } else if (m.t === 'say') speak(m.sid, m.rid, String(m.text || ''), String(m.voice || 'loona'));
    else if (m.t === 'hush') for (const rid of m.rids || []) hushed.add(rid);
  } catch (err) {
    send({ t: 'error', sid: m?.sid, message: (err as Error).message, during: m?.t });
  }
});
server.onGone(() => process.exit(0));
