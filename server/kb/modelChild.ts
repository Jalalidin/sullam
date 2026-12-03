// The helper process that runs Sullam's local AI models: Whisper (speech to text) and the optional
// local text and image embedding models. They run here rather than in the server so a long
// recording never stalls the web app, the memory they use goes back to the system when the helper
// stops, and the ONNX runtime's native threads never outlive the server. Started and stopped by
// modelHost.ts; talks only over the IPC channel and never opens the network.
import path from 'node:path';
import { serverLink } from '../parent.ts';

const modelsDir = process.env.SULLAM_MODELS_DIR || path.resolve('models');
const RATE = 16_000;

let tf: any = null;
async function transformers() {
  if (tf) return tf;
  tf = await import('@huggingface/transformers');
  // Offline only: read from the models folder, never fetch.
  tf.env.allowRemoteModels = false;
  tf.env.allowLocalModels = true;
  tf.env.localModelPath = modelsDir.endsWith(path.sep) ? modelsDir : modelsDir + path.sep;
  tf.env.useBrowserCache = false;
  return tf;
}

const unit = (v: Float32Array) => {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
};

type ModelSpec = { id: string; dtype: string };
type TextSpec = ModelSpec & { pooling: string };

let asr: { id: string; p: any } | null = null;
let text: Promise<{ id: string; extractor: any }> | null = null;
let image: Promise<{ id: string; tokenizer: any; processor: any; textModel: any; visionModel: any }> | null = null;

function textModel(spec: TextSpec) {
  if (!text)
    text = transformers()
      .then((t) => t.pipeline('feature-extraction', spec.id, { dtype: spec.dtype, local_files_only: true }))
      .then((extractor: any) => ({ id: spec.id, extractor }));
  text.catch(() => (text = null));
  return text;
}

function imageModel(spec: ModelSpec) {
  if (!image)
    image = transformers().then(async (t) => {
      const opts = { dtype: spec.dtype, local_files_only: true };
      const [tokenizer, processor, textModel, visionModel] = await Promise.all([
        t.AutoTokenizer.from_pretrained(spec.id, opts),
        t.AutoProcessor.from_pretrained(spec.id, opts),
        t.SiglipTextModel.from_pretrained(spec.id, opts),
        t.SiglipVisionModel.from_pretrained(spec.id, opts),
      ]);
      return { id: spec.id, tokenizer, processor, textModel, visionModel };
    });
  image.catch(() => (image = null));
  return image;
}

/**
 * Transformers.js does not detect the language: left alone it assumes English and turns Arabic
 * into English-sounding nonsense. Whisper itself can tell: after the start-of-transcript token its
 * next token is a language tag, so one decoder step on the first 30 s scores every candidate.
 */
async function detectLanguage(p: any, samples: Float32Array, candidates: string[]): Promise<string> {
  const t = await transformers();
  const ids: Map<string, number> = p.tokenizer.model.tokens_to_ids;
  const sot = ids.get('<|startoftranscript|>');
  if (sot == null) return 'en';
  const feats = await p.processor(samples.subarray(0, RATE * 30));
  const out = await p.model({ input_features: feats.input_features, decoder_input_ids: new t.Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]) });
  const logits = out.logits.data as Float32Array;
  let best = 'en';
  let score = -Infinity;
  for (const l of candidates) {
    const i = ids.get(`<|${l}|>`);
    if (i != null && logits[i] > score) [best, score] = [l, logits[i]];
  }
  return best;
}

/** How far ahead (in logits) another language must be before dictation leaves the one spoken a moment ago. */
const STICKY = 2;
let warned = false;

async function speechModel(spec: ModelSpec) {
  if (asr?.id !== spec.id) {
    await asr?.p.dispose?.().catch(() => {});
    const t = await transformers();
    asr = { id: spec.id, p: await t.pipeline('automatic-speech-recognition', spec.id, { dtype: { encoder_model: spec.dtype, decoder_model_merged: spec.dtype }, local_files_only: true }) };
  }
  return asr.p;
}

const ops: Record<string, (a: any) => Promise<any>> = {
  /** One window of 16 kHz mono audio → language and timed chunks. */
  async 'asr.run'({ spec, samples, language, candidates }: { spec: ModelSpec; samples: Float32Array; language: string | null; candidates: string[] }) {
    const p = await speechModel(spec);
    const lang = language || (await detectLanguage(p, samples, candidates));
    const r = await p(samples, { language: lang, task: 'transcribe', return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 });
    return { language: lang, text: String(r.text || ''), chunks: (r.chunks || null)?.map((c: any) => ({ timestamp: c.timestamp, text: String(c.text || '') })) ?? null };
  },

  /** Loads the speech model ahead of the first phrase, so dictation starts without a wait. */
  async 'asr.load'({ spec }: { spec: ModelSpec }) {
    await speechModel(spec);
    return {};
  },

  /**
   * Up to 30 s of speech for dictation: text only. The sound is listened to once (one encoder pass)
   * and that is used both to tell the language and to write the words, so telling the language costs
   * almost nothing. `language` is used as given; otherwise the language is detected, and `last` (the
   * language of the phrase before) is kept unless another one is clearly ahead, which keeps a short
   * or unclear phrase from jumping to another language.
   */
  async 'asr.dictate'({ spec, samples, language, last, candidates }: { spec: ModelSpec; samples: Float32Array; language: string | null; last: string | null; candidates: string[] }) {
    const p = await speechModel(spec);
    const t = await transformers();
    const ids: Map<string, number> = p.tokenizer.model.tokens_to_ids;
    const sot = ids.get('<|startoftranscript|>');
    const clip = samples.subarray(0, RATE * 30);
    try {
      if (sot == null) throw new Error('no start token');
      const feats = await p.processor(clip);
      // The encoder is run by hand so that its output can be given to both steps below.
      const heard = (await p.model.sessions.model.run({ input_features: feats.input_features.ort_tensor })).last_hidden_state;
      if (!heard) throw new Error('no encoder output');
      const enc = new t.Tensor(heard);
      let lang = language;
      if (!lang) {
        const first = await p.model({ encoder_outputs: enc, decoder_input_ids: new t.Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]) });
        const logits = first.logits.data as Float32Array;
        const score = (l: string) => {
          const i = ids.get(`<|${l}|>`);
          return i == null ? -Infinity : logits[i];
        };
        lang = 'en';
        for (const l of candidates) if (score(l) > score(lang)) lang = l;
        if (last && last !== lang && candidates.includes(last) && score(lang) - score(last) < STICKY) lang = last;
      }
      // The library takes ready encoder output only when the model lists it among its inputs.
      if (!p.model.forward_params.includes('encoder_outputs')) p.model.forward_params.push('encoder_outputs');
      const out = await p.model.generate({ inputs: feats.input_features, encoder_outputs: enc, language: lang, task: 'transcribe', return_timestamps: false });
      const text = p.tokenizer.batch_decode(out.sequences ?? out, { skip_special_tokens: true })[0];
      return { language: lang, text: String(text || '') };
    } catch (e) {
      // The plain way: the library's own call, with the language found by a pass of its own.
      if (!warned) console.error('[sullam] dictation: the one-pass path failed, using the plain one:', (e as Error).message);
      warned = true;
      const lang = language || (await detectLanguage(p, clip, candidates));
      return { language: lang, text: String((await p(clip, { language: lang, task: 'transcribe', return_timestamps: false })).text || '') };
    }
  },

  async 'text.load'({ spec }: { spec: TextSpec }) {
    const probe = await (await textModel(spec)).extractor(['probe'], { pooling: spec.pooling, normalize: true });
    return { dims: probe.dims[probe.dims.length - 1] };
  },
  // Every call names its model, so a restarted helper loads it again by itself.
  async 'text.embed'({ spec, texts, prefix }: { spec: TextSpec; texts: string[]; prefix: string }) {
    const text = await textModel(spec);
    const out = await text.extractor(
      texts.map((x) => prefix + x),
      { pooling: spec.pooling, normalize: true },
    );
    const d = out.dims[out.dims.length - 1];
    const data = out.data as Float32Array;
    return texts.map((_, i) => data.slice(i * d, (i + 1) * d));
  },

  /** SigLIP image and text towers for text → image search. */
  async 'image.load'({ spec }: { spec: ModelSpec }) {
    await imageModel(spec);
    return {};
  },
  async 'image.embedImage'({ spec, file }: { spec: ModelSpec; file: string }) {
    const image = await imageModel(spec);
    const t = await transformers();
    const inputs = await image.processor(await t.RawImage.read(file));
    const { pooler_output } = await image.visionModel(inputs);
    return unit(new Float32Array(pooler_output.data));
  },
  async 'image.embedText'({ spec, text: q }: { spec: ModelSpec; text: string }) {
    const image = await imageModel(spec);
    // SigLIP text towers expect short, lower-cased prompts.
    const inputs = image.tokenizer([q.toLowerCase()], { padding: 'max_length', truncation: true, max_length: 64 });
    const { pooler_output } = await image.textModel(inputs);
    return unit(new Float32Array(pooler_output.data));
  },
};

const server = serverLink();
server.on(async (m: { id: number; op: string; args: any }) => {
  try {
    const fn = ops[m.op];
    if (!fn) throw new Error(`Unknown model operation: ${m.op}`);
    server.send({ id: m.id, ok: true, result: await fn(m.args) });
  } catch (e) {
    server.send({ id: m.id, ok: false, error: (e as Error)?.message || String(e) });
  }
});
// If the server goes away, go with it at once: no native clean-up left to trip over.
server.onGone(() => process.kill(process.pid, 'SIGKILL'));
