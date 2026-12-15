// The call that needs no key. The microphone is turned into text on this computer, the text is sent
// as an ordinary message (so the person's own model, tools, approvals and ledger are exactly those of
// a typed request), and the answer is read aloud sentence by sentence as it arrives.
import { errorText } from '../../lib/errors.ts';
import { api } from '../../lib/api.ts';
import type { CallCtx, Engine } from '../call.ts';
import { Listener } from '../listen.ts';
import { isArabicText, isEcho, Sentences } from '../speech.ts';
import { chatOnlyBody } from '../../shell/workMode.ts';

const STOP = /^(stop|stop it|stop that|cancel|cancel that|never ?mind|forget it|be quiet|quiet|enough|توقف|توقفي|قف|إلغاء|الغاء|ألغ|يكفي|خلاص|اسكت)[.!؟?]*$/i;
/** Speech has to last this long before it cuts the assistant off; a cough does not. */
const CUT_IN_MS = 320;

const SAY = {
  hello: ['I’m listening.', 'تفضّل، أنا أسمعك.'],
  approval: ['I need your decision before I go on. It is on your screen.', 'أحتاج قرارك قبل أن أكمل. تجده على الشاشة.'],
  question: ['I have a question for you. It is on your screen.', 'لديّ سؤال لك. تجده على الشاشة.'],
  failed: ['That did not work. The reason is on your screen.', 'لم ينجح ذلك. السبب معروض على الشاشة.'],
  stopped: ['Stopped.', 'توقفت.'],
  busy: ['Too many tasks are running. Try again in a moment.', 'هناك مهام كثيرة قيد التنفيذ. حاول بعد قليل.'],
  later: ['One moment, I will take that next.', 'لحظة، سأنظر في ذلك بعد هذا.'],
  silent: ['It is done. The answer is on your screen.', 'تمّ. الإجابة على الشاشة.'],
} as const;

interface Job {
  id: string;
  off(): void;
  sentences: Sentences;
  turn: number;
  /** The person cut in: the rest of this answer stays on screen and is not read out. */
  hush: boolean;
}

export function startLocal(ctx: CallCtx): Engine {
  const { player, session } = ctx;
  const pageSpeech = session.speech !== 'system' && typeof speechSynthesis !== 'undefined';
  let lang: 'en' | 'ar' = ctx.lang;
  let muted = false;
  let stopped = false;
  let job: Job | null = null;
  let waitingToSend: string[] = [];
  let failures = 0;

  // What is being read aloud: the sentences of the current answer, how many have finished, and how
  // many are still to come. `round` changes whenever speech is cut off, so late sounds are ignored.
  let answer: string[] = [];
  let finished = 0;
  let outstanding = 0;
  let round = 0;
  /** Where to pick up if what cut the assistant off turns out not to have been the person speaking. */
  let resumeFrom: number | null = null;
  const spoken: { text: string; at: number }[] = [];
  let cutTimer: number | null = null;

  // A long answer arrives as many sentences at once. The computer makes speech for at most two at a
  // time, and a busy reply waits its turn: falling back to the page's own voice there would read
  // that sentence early, over the others, in a different voice.
  let making = 0;
  const queued: (() => void)[] = [];
  const slot = () => (making < 2 ? ((making += 1), Promise.resolve()) : new Promise<void>((r) => queued.push(r)));
  const free = () => {
    const nextOne = queued.shift();
    if (nextOne) nextOne();
    else making = Math.max(0, making - 1);
  };
  async function makeSpeech(text: string, my: number): Promise<Response | null> {
    await slot();
    try {
      for (let i = 0; i < 6; i++) {
        if (my !== round || stopped) return null;
        const r = await fetch('/api/voice/speak', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, lang: isArabicText(text) ? 'ar' : 'en' }) });
        if (r.status !== 429) return r;
        await new Promise((res) => setTimeout(res, 300 * (i + 1)));
      }
      return null;
    } finally {
      free();
    }
  }

  const say = (key: keyof typeof SAY) => SAY[key][lang === 'ar' ? 1 : 0];
  const deaf = () => muted || (!session.cutIn && outstanding > 0);
  const settle = () => {
    listener.deaf = deaf();
    if (stopped) return;
    if (outstanding > 0) ctx.set({ status: 'speaking', pending: false });
    else {
      ctx.set({ status: job ? 'thinking' : 'listening', pending: !!job });
      if (!job) next();
    }
  };

  function speak(text: string) {
    if (stopped || !text.trim()) return;
    const my = round;
    answer.push(text);
    spoken.push({ text, at: Date.now() });
    if (spoken.length > 40) spoken.shift();
    outstanding += 1;
    const done = () => {
      if (my !== round) return;
      finished += 1;
      outstanding = Math.max(0, outstanding - 1);
      settle();
    };
    ctx.set({ said: answer.join(' ') });
    const aloud = () => {
      if (typeof speechSynthesis === 'undefined') return done();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = isArabicText(text) ? 'ar' : 'en';
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    };
    if (pageSpeech) aloud();
    else {
      let fellBack = false;
      let noVoice = false;
      const bytes = makeSpeech(text, my)
        .then((r) => {
          if (!r) return null;
          if (r.status === 422) noVoice = true;
          return r.ok ? r.arrayBuffer() : null;
        })
        .catch(() => null)
        .then((b) => {
          // No voice for this language on this computer: the words stay on screen, and the bar says why.
          if (!b && noVoice) {
            if (my === round) ctx.set({ note: lang === 'ar' ? 'لا يوجد صوت عربي على هذا الحاسوب، فالإجابة على الشاشة.' : 'No Arabic voice is installed on this computer, so the answer is on screen.' });
            return b;
          }
          // This computer could not make the sound: the page reads the sentence itself.
          if (!b && my === round) {
            fellBack = true;
            aloud();
          }
          return b;
        });
      player.file(bytes, () => !fellBack && done());
    }
    settle();
  }

  /** Silence now. Returns where the answer was, so it can be picked up again. */
  function hushNow() {
    const at = finished;
    round += 1;
    outstanding = 0;
    player.stop();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    return at;
  }

  function freshAnswer() {
    answer = [];
    finished = 0;
    resumeFrom = null;
  }

  async function send(text: string) {
    freshAnswer();
    ctx.set({ status: 'thinking', heard: text, said: '', work: '', workAr: '', waiting: null });
    let started: { threadId: string; jobId: string };
    try {
      started = await api<{ threadId: string; jobId: string }>('chat', { body: { prompt: text, threadId: ctx.get().threadId || undefined, aliasId: ctx.aliasId || undefined, voice: true, ...chatOnlyBody() } });
    } catch (e) {
      if (stopped) return;
      speak((e as any)?.status === 429 ? say('busy') : say('failed'));
      ctx.set({ note: errorText(e) });
      return;
    }
    if (stopped) return;
    ctx.thread(started.threadId);
    const j: Job = { id: started.jobId, off: () => {}, sentences: new Sentences(), turn: -1, hush: false };
    job = j;
    ctx.set({ jobId: j.id });
    j.off = ctx.watch(j.id, {
      step: (row) => row?.status === 'running' && ctx.set({ work: row.title || '', workAr: row.title_ar || '' }),
      delta: (turn, delta) => {
        if (job !== j || j.hush) return;
        if (turn !== j.turn) {
          // A new turn of the model: what came before was said while it worked.
          for (const s of j.sentences.flush()) speak(s);
          j.sentences = new Sentences();
          j.turn = turn;
        }
        for (const s of j.sentences.push(delta)) speak(s);
      },
      approval: () => {
        ctx.set({ waiting: 'approval' });
        if (!j.hush) speak(say('approval'));
      },
      question: (row) => {
        ctx.set({ waiting: 'question' });
        if (!j.hush) speak(row?.question ? String(row.question).slice(0, 300) : say('question'));
      },
      decided: () => ctx.set({ waiting: null }),
      done: (brief) => void finish(j, brief),
    });
  }

  const plain = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
  async function finish(j: Job, brief: any) {
    if (job !== j) return;
    j.off();
    if (!j.hush) for (const s of j.sentences.flush()) speak(s);
    const status = String(brief?.status || '');
    if (!j.hush && status === 'failed') speak(say('failed'));
    else if (!j.hush && status !== 'stopped') {
      // Read whatever of the answer's first paragraph was not heard as it streamed (all of it, when
      // the model answered in one piece).
      let parts: string[] = [];
      try {
        const full = await api<{ job: { final_text?: string } }>(`jobs/${j.id}`);
        const s = new Sentences();
        parts = [...s.push(String(full.job.final_text || '')), ...s.flush()];
      } catch {
        /* what streamed is what was said */
      }
      if (job !== j || stopped) return;
      const already = plain(answer.join(' '));
      const missing = parts.filter((p) => !already.includes(plain(p))).slice(0, 4);
      if (!j.hush) {
        if (missing.length) missing.forEach(speak);
        else if (!answer.length) speak(say('silent'));
      }
    }
    if (job !== j) return;
    job = null;
    ctx.set({ jobId: null, work: '', workAr: '', waiting: null, heard: '' });
    settle();
  }

  /** What the person said while a task was running goes next. */
  function next() {
    if (job || stopped || !waitingToSend.length) return;
    const text = waitingToSend.join(' ');
    waitingToSend = [];
    void send(text);
  }

  function heard(text: string, language: string | null) {
    if (stopped) return;
    const cut = resumeFrom;
    resumeFrom = null;
    const lately = spoken.filter((s) => Date.now() - s.at < 30_000).map((s) => s.text).join(' ');
    if (!text || isEcho(text, lately)) {
      // Not the person: a noise, or the assistant's own voice. Carry on from where it stopped.
      ctx.set({ heard: '' });
      if (cut !== null) {
        const rest = answer.slice(cut);
        answer = answer.slice(0, cut);
        finished = cut;
        rest.forEach(speak);
      }
      return;
    }
    failures = 0;
    if (language === 'ar' || language === 'en') lang = language;
    else lang = isArabicText(text) ? 'ar' : 'en';
    ctx.set({ heard: text });
    if (STOP.test(text.trim())) {
      hushNow();
      waitingToSend = [];
      if (job) {
        const j = job;
        j.hush = true;
        void api(`jobs/${j.id}/stop`, { body: {} }).catch(() => {});
        freshAnswer();
        speak(say('stopped'));
      } else settle();
      return;
    }
    const talkedOver = cut !== null || outstanding > 0;
    if (job) {
      // The task carries on and this is asked when it ends. If they spoke over the answer, the rest
      // of it stays on screen.
      waitingToSend.push(text);
      if (talkedOver) {
        hushNow();
        job.hush = true;
        freshAnswer();
      }
      speak(say('later'));
      return;
    }
    if (talkedOver) hushNow();
    void send(text);
  }

  const listener = new Listener({
    interim: (text) => {
      if (outstanding > 0 && isEcho(text, spoken.slice(-6).map((s) => s.text).join(' '))) return;
      ctx.set({ heard: text });
    },
    utterance: heard,
    level: (v) => ctx.level(v),
    speaking: (on) => {
      if (cutTimer) window.clearTimeout(cutTimer);
      cutTimer = null;
      if (!on || !session.cutIn || outstanding === 0) return;
      cutTimer = window.setTimeout(() => {
        cutTimer = null;
        if (outstanding > 0 && !stopped) {
          resumeFrom = hushNow();
          settle();
        }
      }, CUT_IN_MS);
    },
    failed: (message) => {
      failures += 1;
      if (failures >= 3) ctx.fail('failed', message);
      else ctx.set({ note: message });
    },
  }, () => ctx.get().threadId);

  player.onIdle = null;
  ctx.set({ status: 'listening' });
  // The speech model takes a few seconds to load the first time; start that before the first words.
  void api('dictate/ready', { method: 'POST' }).catch(() => {});
  speak(say('hello'));

  return {
    samples: (s) => listener.feed(s),
    mute(on) {
      muted = on;
      listener.deaf = deaf();
      if (on) listener.drop();
    },
    interrupt() {
      if (job) job.hush = true;
      hushNow();
      freshAnswer();
      settle();
    },
    // Typed instead of said: the same path as words heard (it waits for a task that is running).
    text: (t) => heard(t, null),
    stop() {
      stopped = true;
      if (cutTimer) window.clearTimeout(cutTimer);
      job?.off();
      job = null;
      listener.stop();
      hushNow();
    },
  };
}
