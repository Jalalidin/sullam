// S5: speech out. Three open voices and the Mac's own, on this Mac: how long until the first sound
// of a sentence, how fast against real time, and a recording of each for the owner to listen to
// (scripts/spike/voice/out/*.wav). Run: node scripts/spike/voice/tts.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OUT, has, mb, median, modelDir, ms, report, sherpa, writeWav } from './common.mjs';

const EN = [
  'Okay.',
  "Sure, I've added that to your reminders for Thursday at three.",
  'The budget file is open, and the total for March is twelve thousand four hundred dirhams.',
  "Hmm, I couldn't find a meeting with the finance team this week. Do you want me to book one?",
];
const AR = ['حسنًا، أضفت التذكير ليوم الخميس الساعة الثالثة.', 'لم أجد اجتماعًا مع فريق المالية هذا الأسبوع. هل تريد أن أحجز واحدًا؟'];
const threads = Number(process.env.TTS_THREADS || 4);

async function measure(engine, voice, tts, texts, gen, lang = 'en') {
  // The first generation of a fresh model is slower; a call warms up before anyone hears it.
  await tts.generateAsync({ text: texts[0], enableExternalBuffer: true, generationConfig: gen });
  const firsts = [];
  const rtfs = [];
  for (const [i, text] of texts.entries()) {
    let first = null;
    const t = performance.now();
    const audio = await tts.generateAsync({
      text,
      enableExternalBuffer: true,
      generationConfig: gen,
      onProgress: ({ samples }) => {
        if (first === null && samples?.length) first = performance.now() - t;
        return 1;
      },
    });
    const total = performance.now() - t;
    const seconds = audio.samples.length / audio.sampleRate;
    firsts.push(first ?? total);
    rtfs.push(total / 1000 / seconds);
    writeWav(`${engine}-${voice}-${lang}-${i + 1}.wav`, audio.samples, audio.sampleRate);
  }
  // The first piece Sullam says is a short clause, so the short sentences decide how soon it speaks.
  const firstShort = Math.round(median(firsts.slice(0, 2)));
  report('S5', `${engine} ${voice} ${lang}: first sound, short sentence (ms)`, firstShort, firstShort <= 400, {
    longest: Math.round(Math.max(...firsts)),
    rtf: +median(rtfs).toFixed(3),
    rate: tts.sampleRate,
  });
}

const make = async (model, label) => {
  const t = performance.now();
  const tts = await sherpa.OfflineTts.createAsync({ model: { ...model, numThreads: threads, provider: 'cpu', debug: 0 }, maxNumSentences: 1 });
  report('S5', `${label} load ms`, ms(t), undefined, { speakers: tts.numSpeakers, rssMB: mb() });
  return tts;
};

// ---- Kyutai Pocket TTS: voices come from a short reference recording -------------------------------
if (has('pocket-tts')) {
  const d = modelDir('pocket-tts');
  const tts = await make(
    {
      pocket: {
        lmFlow: `${d}/lm_flow.int8.onnx`,
        lmMain: `${d}/lm_main.int8.onnx`,
        encoder: `${d}/encoder.onnx`,
        decoder: `${d}/decoder.int8.onnx`,
        textConditioner: `${d}/text_conditioner.onnx`,
        vocabJson: `${d}/vocab.json`,
        tokenScoresJson: `${d}/token_scores.json`,
        voiceEmbeddingCacheCapacity: 8,
      },
    },
    'pocket',
  );
  for (const voice of ['bria', 'loona']) {
    const ref = sherpa.readWave(`${d}/test_wavs/${voice}.wav`);
    for (const steps of [5, 3]) {
      const gen = new sherpa.GenerationConfig({ speed: 1.0, referenceAudio: ref.samples, referenceSampleRate: ref.sampleRate, numSteps: steps, extra: { max_reference_audio_len: 12, seed: 42 } });
      await measure('pocket', `${voice}-steps${steps}`, tts, EN, gen);
    }
  }
}

// ---- Kokoro v1.0 (Apache-2.0): 28 English voices ----------------------------------------------------
if (has('kokoro-v1.0')) {
  const d = modelDir('kokoro-v1.0');
  const tts = await make({ kokoro: { model: `${d}/model.int8.onnx`, voices: `${d}/voices.bin`, tokens: `${d}/tokens.txt`, lexicon: `${d}/lexicon-us-en.txt,${d}/lexicon-zh.txt` } }, 'kokoro');
  // Speaker numbers in this release (sherpa-onnx's list): 2 af_bella, 3 af_heart, 16 am_michael, 21 bf_emma, 26 bm_george.
  for (const [sid, name] of [[3, 'af_heart'], [2, 'af_bella'], [16, 'am_michael'], [21, 'bf_emma'], [26, 'bm_george']]) {
    const gen = new sherpa.GenerationConfig({ sid, speed: 1.0, silenceScale: 0.2 });
    await measure('kokoro', `${sid}-${name}`, tts, EN, gen);
  }
}

// ---- Supertonic 3: 31 languages including Arabic -----------------------------------------------------
if (has('supertonic-3')) {
  const d = modelDir('supertonic-3');
  const tts = await make(
    {
      supertonic: {
        durationPredictor: `${d}/duration_predictor.int8.onnx`,
        textEncoder: `${d}/text_encoder.int8.onnx`,
        vectorEstimator: `${d}/vector_estimator.int8.onnx`,
        vocoder: `${d}/vocoder.int8.onnx`,
        ttsJson: `${d}/tts.json`,
        unicodeIndexer: `${d}/unicode_indexer.bin`,
        voiceStyle: `${d}/voice.bin`,
      },
    },
    'supertonic',
  );
  for (const sid of [0, 6]) {
    for (const steps of [8, 5]) {
      await measure('supertonic', `${sid}-steps${steps}`, tts, EN, new sherpa.GenerationConfig({ sid, speed: 1.1, numSteps: steps, extra: { lang: 'en' } }), 'en');
      await measure('supertonic', `${sid}-steps${steps}`, tts, AR, new sherpa.GenerationConfig({ sid, speed: 1.1, numSteps: steps, extra: { lang: 'ar' } }), 'ar');
    }
  }
}

// ---- The Mac's own voice (today's fallback), for comparison -----------------------------------------
for (const [voice, texts, lang] of [['Majed', AR, 'ar'], ['Samantha', EN, 'en']]) {
  const times = [];
  for (const [i, text] of texts.entries()) {
    const file = path.join(OUT, `say-${voice}-${lang}-${i + 1}.wav`);
    const t = performance.now();
    try {
      execFileSync('/usr/bin/say', ['-v', voice, '--data-format=LEI16@24000', '-o', file, text], { stdio: 'ignore' });
      times.push(ms(t));
    } catch {
      fs.rmSync(file, { force: true });
    }
  }
  if (times.length) report('S5', `say ${voice} ${lang}: whole sentence ready (ms)`, median(times.slice(0, 2)), median(times.slice(0, 2)) <= 400, { longest: Math.max(...times) });
}
report('S5', 'memory with all voices loaded, MB', mb());
