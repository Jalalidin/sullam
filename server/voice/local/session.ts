// One call on this computer, run on the server from end to end so nothing waits on a round trip to the
// page: the page sends its microphone (16 kHz, in small pieces) and plays what comes back; everything
// between happens here.
//
//   hearing      the voice helper's recogniser, its speech detector and Smart Turn (helper.ts)
//   the talker   one Claude process kept open for the call (talker.ts); it answers, and hands real
//                work to the agent with start_task, as the realtime engines do
//   speaking     each sentence goes to the voice as soon as it is written (Pocket for English, the
//                Mac's own voice for Arabic) and its sound is streamed to the page as it is made
//   cutting in   when the person starts talking over it, the voice is turned down at once; when real
//                words come that are not its own voice coming back, it stops and listens
//   the worker   when there is no talker (no Claude sign-in, or the conversation holds more than it may
//                receive), every turn goes to the agent itself and its answer is read as it streams
//
// What each side said goes into the conversation, as in a realtime call; a turn that started a task is
// left to the task's own messages.
import { subscribe } from '../../events.ts';
import type { User } from '../../policy.ts';
import { voiceHelper } from './helper.ts';
import type { LocalVoiceId, VoiceModelDirs } from './models.ts';
import { Talker, type TalkerTool } from './talker.ts';
import { forSpeech, isArabicText, isEcho, Sentences } from './text.ts';

/** What the page shows; sent as patches (the page's CallState fields). */
export interface CallView {
  status: 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking';
  heard: string;
  said: string;
  work: string;
  workAr: string;
  waiting: 'approval' | 'question' | null;
  jobId: string | null;
  threadId: string | null;
  note: string;
  pending: boolean;
}
export type Out = (event: string, data: unknown) => void;

/** The parts of the call record (server/voice/call.ts) this session reads and moves on. */
export interface CallRecord {
  id: string;
  threadId: string | null;
  jobId: string | null;
}

export interface LocalCallOptions {
  call: CallRecord;
  user: User;
  lang: 'en' | 'ar';
  cutIn: boolean;
  voice: LocalVoiceId;
  dirs: VoiceModelDirs;
  /** The talker's program and instructions, or null to send every turn to the agent itself. */
  talker: { bin: string; system: string } | null;
  /** The three talker tools, as the realtime engines run them (call.ts). */
  tool(name: TalkerTool, args: Record<string, string>): Promise<{ jobId?: string; threadId?: string; result: unknown }>;
  /** One thing that was said, kept in the conversation. Returns the conversation's id. */
  line(role: 'user' | 'assistant', text: string): string | null;
  /** The worker: a typed-style request in the call's conversation. */
  startWork(text: string): Promise<{ jobId: string; threadId: string }>;
  stopWork(jobId: string): void;
  /** Arabic, in the Mac's own voice: 24 kHz 16-bit WAV, or null when no Arabic voice is installed. */
  arabic(text: string): Promise<Buffer | null>;
  /** A finished task's answer as the talker may hear it (held back when above its data class). */
  taskAnswer(jobId: string): { status: string; answer: string; held: boolean };
}

const SAY = {
  approval: ['I need your decision before I go on. It is on your screen.', 'أحتاج قرارك قبل أن أكمل. تجده على الشاشة.'],
  question: ['I have a question for you. It is on your screen.', 'لديّ سؤال لك. تجده على الشاشة.'],
  failed: ['That did not work. The reason is on your screen.', 'لم ينجح ذلك. السبب معروض على الشاشة.'],
  later: ['One moment, I will take that next.', 'لحظة، سأنظر في ذلك بعد هذا.'],
  silent: ['It is done. The answer is on your screen.', 'تمّ. الإجابة على الشاشة.'],
  hello: ['I’m listening.', 'تفضّل، أنا أسمعك.'],
} as const;
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

interface Turn {
  /** What the person said (empty for news and the greeting). */
  user: string;
  sentences: Sentences;
  /** What has been sent to the voice; cut back to what was heard when they cut in. */
  said: string;
  /** It started a task, whose own messages carry the request and the answer. */
  task: boolean;
  /** Plain talk is kept in the conversation; news and the greeting are not. */
  record: boolean;
  interrupted: boolean;
  written?: boolean;
}

interface Spoken {
  text: string;
  rid: string | null;
  /** Sound made for it so far, in seconds. */
  seconds: number;
  done: boolean;
}

export class LocalCall {
  readonly sid: string;
  private out: Out | null = null;
  private view: CallView;
  private talker: Talker | null = null;
  private stopped = false;
  private muted = false;
  private lang: 'en' | 'ar';
  /** Sentences sent to the voice and not yet finished, and the page still playing. */
  private outstanding = 0;
  private playing = false;
  private ducked = false;
  private spoken: Spoken[] = [];
  private recent: { text: string; at: number }[] = [];
  private news: string[] = [];
  private watchOff: (() => void) | null = null;
  /** The current answer: its sentences, what has been said of it, and whether it started a task. */
  private turn: Turn | null = null;
  /** An answer still being heard: written into the conversation once its sound has finished or been cut. */
  private unwritten: Turn | null = null;
  private waitingToSend: string[] = [];
  private workTurn = -1;
  readonly stats = { turns: 0, cutIns: 0, firstSound: [] as number[], load: 0 };
  private turnEndAt = 0;
  private heardFirstSound = true;
  /** When the page will have played everything sent so far, as far as the server can tell. */
  private playEndsAt = 0;
  private playTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private o: LocalCallOptions) {
    this.sid = o.call.id;
    this.lang = o.lang;
    this.view = { status: 'connecting', heard: '', said: '', work: '', workAr: '', waiting: null, jobId: null, threadId: o.call.threadId, note: '', pending: false };
  }

  // ---- the page ------------------------------------------------------------------------------------------
  /** The page's event stream (re)connected: it gets the whole picture first. */
  attach(out: Out) {
    this.out = out;
    out('state', this.view);
  }
  detach(out: Out) {
    if (this.out === out) this.out = null;
  }
  private emit(event: string, data: unknown) {
    this.out?.(event, data);
  }
  private set(p: Partial<CallView>) {
    Object.assign(this.view, p);
    this.emit('state', p);
  }

  async start() {
    const t0 = Date.now();
    try {
      await voiceHelper.ensure(this.o.dirs);
    } catch (e) {
      this.set({ note: (e as Error).message });
      this.emit('end', { reason: 'failed', message: (e as Error).message });
      return;
    }
    if (this.stopped) return;
    this.stats.load = Date.now() - t0;
    voiceHelper.open(this.sid, {
      speech: (on) => this.onSpeech(on),
      partial: (t) => this.onPartial(t),
      turn: (t) => this.onTurn(t),
      error: (m) => this.set({ note: m }),
    });
    this.set({ status: 'listening' });
    if (this.talker) this.ask(this.greeting(), { record: false, user: '' });
    else this.utter(SAY.hello[this.lang === 'ar' ? 1 : 0]);
  }

  /** Starts the talker at once, while the voice models load: both take a few seconds. */
  warm() {
    if (!this.o.talker) return;
    this.talker = new Talker(this.o.talker.bin, this.o.talker.system);
    this.talker.start();
  }

  audio(pcm: Int16Array) {
    if (this.stopped || this.muted) return;
    voiceHelper.audio(this.sid, pcm);
  }

  control(b: { type?: string; text?: string; on?: boolean; ms?: number }) {
    if (this.stopped) return;
    if (b.type === 'interrupt') {
      this.cutOff();
      if (b.ms) this.trimToPlayed(b.ms);
    }
    else if (b.type === 'mute') this.muted = !!b.on;
    else if (b.type === 'text' && b.text?.trim()) {
      if (this.speaking) this.cutOff();
      this.heardUser(b.text.trim().slice(0, 4000));
    } else if (b.type === 'quiet') {
      // The page has played everything it was sent.
      if (this.outstanding === 0) this.quiet();
    } else if (b.type === 'played' && typeof b.ms === 'number') this.trimToPlayed(b.ms);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.playTimer);
    this.watchOff?.();
    this.talker?.stop();
    voiceHelper.hush(this.spoken.map((s) => s.rid).filter(Boolean) as string[]);
    voiceHelper.close(this.sid);
    if (this.unwritten) this.writeLines(this.unwritten);
  }

  // ---- hearing -------------------------------------------------------------------------------------------
  private get speaking() {
    return this.outstanding > 0 || this.playing;
  }
  /**
   * What could be coming back through a loudspeaker: only what it was saying a moment ago (the current
   * answer, and anything sent to the voice in the last 8 s), and only while its sound plays or just
   * after. Comparing with everything said lately would take the person's own words for an echo whenever
   * they repeat something Sullam said ("the budget file").
   */
  private spokenLately() {
    const now = Date.now();
    if (!this.speaking && now - this.lastSoundAt > 1500) return '';
    const recent = this.recent.filter((r) => now - r.at < 8000).map((r) => r.text);
    return [this.speaking ? this.turn?.said || '' : '', ...recent].join(' ');
  }
  private lastSoundAt = 0;

  private onSpeech(on: boolean) {
    if (this.muted || !on) return;
    if (this.speaking) {
      // Turned down at once; stopped only when real words come (its own voice can come back too).
      if (this.o.cutIn && !this.ducked) {
        this.ducked = true;
        this.emit('duck', { on: true });
      }
    } else this.set({ status: 'hearing' });
  }

  private onPartial(text: string) {
    if (this.muted) return;
    const echo = this.speaking && isEcho(text, this.spokenLately());
    if (echo) return;
    if (this.speaking && this.o.cutIn && words(text) >= 2) this.cutOff();
    if (!this.speaking) this.set({ heard: text, status: 'hearing' });
  }

  private onTurn(text: string) {
    if (this.muted) return;
    const real = !!text && !isEcho(text, this.spokenLately());
    if (!real) {
      // Noise, or its own voice coming back: carry on as before.
      if (this.ducked) {
        this.ducked = false;
        this.emit('duck', { on: false });
      }
      if (!this.speaking && this.view.status === 'hearing') this.set({ status: 'listening', heard: '' });
      return;
    }
    if (this.speaking) {
      if (!this.o.cutIn) return;
      this.cutOff();
    }
    this.heardUser(text);
  }

  // ---- turns ---------------------------------------------------------------------------------------------
  private heardUser(text: string) {
    if (this.unwritten) this.writeLines(this.unwritten);
    this.stats.turns += 1;
    if (isArabicText(text)) this.lang = 'ar';
    else if (/[a-z]/i.test(text)) this.lang = 'en';
    this.turnEndAt = Date.now();
    this.heardFirstSound = false;
    this.set({ heard: text, said: '', status: 'thinking', pending: true });
    if (this.talker && !this.talker.dead) {
      // A greeting or news still being written is not wanted any more.
      if (this.talker.busy) this.talker.drop();
      // What they heard of an answer they cut off, so the talker does not think they heard it all.
      const cut = this.lastCut;
      this.lastCut = null;
      this.ask(cut ? `[They cut you off; they heard only: "${cut}"]\n${text}` : text, { record: true, user: text });
    } else this.toWorker(text);
  }
  private lastCut: string | null = null;

  private greeting() {
    return `[From Sullam, not from the person] The call has just connected. Greet the person in one very short, casual line, like picking up the phone, in the language of your earlier conversation if there is one, otherwise ${this.lang === 'ar' ? 'Arabic' : 'English'}. At most one short question, such as "What can I do?".`;
  }

  private ask(text: string, o: { record: boolean; user: string }) {
    const turn: Turn = { user: o.user, sentences: new Sentences(), said: '', task: false, record: o.record, interrupted: false };
    this.turn = turn;
    this.talker!.ask(text, {
      text: (delta) => {
        if (this.turn !== turn || turn.interrupted) return;
        for (const s of turn.sentences.push(delta)) this.utter(s, turn);
      },
      tool: (name, arg) => {
        if (this.turn === turn) turn.task ||= name === 'start_task';
        void this.runTool(name, arg);
      },
      end: (full, ok, error) => {
        if (this.turn === turn && !turn.interrupted) for (const s of turn.sentences.flush()) this.utter(s, turn);
        if (!ok && !this.stopped && !this.talker?.busy && this.talker?.dead) {
          // The talker is gone: the person's words go to the agent instead, and the call carries on.
          console.warn('[voice] talker stopped:', error);
          this.set({ note: 'The quick voice stopped; your requests now go straight to the agent.' });
          if (turn.record && !turn.said) return this.toWorker(turn.user);
        }
        if (this.turn === turn && !turn.said && !full.trim()) this.set({ pending: false, status: this.speaking ? 'speaking' : 'listening' });
        // Written once it has been heard (or cut), so the conversation keeps what was actually said.
        if (this.speaking && this.turn === turn) this.unwritten = turn;
        else this.writeLines(turn);
        if (!this.speaking) this.deliver();
      },
    });
  }

  private writeLines(t: Turn) {
    if (!t.record || t.task || t.written) return;
    t.written = true;
    if (this.unwritten === t) this.unwritten = null;
    const tid = this.o.line('user', t.user);
    if (t.said.trim()) this.o.line('assistant', t.said.trim());
    if (tid && tid !== this.view.threadId) this.set({ threadId: tid });
  }

  /** News for the talker ("[From Sullam] …"), given at the next pause. */
  private tell(text: string) {
    this.news.push(`[From Sullam, not from the person] ${text}`);
    this.deliver();
  }
  private deliver() {
    if (this.stopped || !this.news.length || !this.talker || this.talker.dead || this.talker.busy || this.speaking || this.view.status === 'hearing') return;
    this.ask(this.news.splice(0).join('\n'), { record: false, user: '' });
  }

  private async runTool(name: TalkerTool, arg: string) {
    const r = await this.o.tool(name, name === 'start_task' ? { request: arg } : {}).catch((e) => ({ result: { error: (e as Error).message } }) as { jobId?: string; threadId?: string; result: unknown });
    if (this.stopped) return;
    if (name === 'start_task' && r.jobId) {
      this.o.call.jobId = r.jobId;
      if (r.threadId) this.o.call.threadId = r.threadId;
      this.set({ jobId: r.jobId, threadId: r.threadId || this.view.threadId, work: '', workAr: '', waiting: null });
      this.watch(r.jobId, 'talker');
      return;
    }
    this.tell(`${name} result: ${JSON.stringify(r.result).slice(0, 1500)} Tell them briefly.`);
  }

  // ---- the worker (no talker) ----------------------------------------------------------------------------
  private async toWorker(text: string) {
    if (this.view.jobId) {
      this.waitingToSend.push(text);
      this.utter(SAY.later[this.lang === 'ar' ? 1 : 0]);
      return;
    }
    const turn: Turn = { user: text, sentences: new Sentences(), said: '', task: true, record: false, interrupted: false };
    this.turn = turn;
    try {
      const r = await this.o.startWork(text);
      if (this.stopped) return;
      this.o.call.jobId = r.jobId;
      this.o.call.threadId = r.threadId;
      this.workTurn = -1;
      this.set({ jobId: r.jobId, threadId: r.threadId, work: '', workAr: '', waiting: null });
      this.watch(r.jobId, 'worker');
    } catch (e) {
      this.set({ note: (e as Error).message, pending: false });
      this.utter(SAY.failed[this.lang === 'ar' ? 1 : 0]);
    }
  }

  // ---- following a task ----------------------------------------------------------------------------------
  private watch(jobId: string, mode: 'talker' | 'worker') {
    this.watchOff?.();
    const say = (k: keyof typeof SAY) => SAY[k][this.lang === 'ar' ? 1 : 0];
    const off = subscribe([`job:${jobId}`], (ev) => {
      if (this.stopped) return;
      const d = ev.data || {};
      if (ev.type === 'job.step') {
        if (d.status === 'running') this.set({ work: String(d.title || ''), workAr: String(d.title_ar || '') });
      } else if (ev.type === 'job.delta' && mode === 'worker') {
        const t = this.turn;
        if (!t || t.interrupted) return;
        if (d.turn !== this.workTurn) {
          // A new turn of the model: what came before was said while it worked.
          for (const s of t.sentences.flush()) this.utter(s, t);
          t.sentences = new Sentences();
          this.workTurn = d.turn;
        }
        for (const s of t.sentences.push(String(d.delta || ''))) this.utter(s, t);
      } else if (ev.type === 'approval.requested') {
        this.set({ waiting: 'approval' });
        if (mode === 'talker') this.tell(`The task has stopped for a decision that is waiting on the person's screen${d.preview ? `: ${String(d.preview).slice(0, 200)}` : ''}. Tell them now, in one sentence, that it is on their screen.`);
        else this.utter(say('approval'));
      } else if (ev.type === 'question.asked') {
        this.set({ waiting: 'question' });
        if (mode === 'talker') this.tell(`The task has a question for the person, shown on their screen: ${String(d.question || '').slice(0, 300)} Ask them now and tell them to answer on screen.`);
        else this.utter(d.question ? String(d.question).slice(0, 300) : say('question'));
      } else if (ev.type === 'approval.decided' || ev.type === 'question.answered') this.set({ waiting: null });
      else if (ev.type === 'job.done') {
        off();
        if (this.watchOff === off) this.watchOff = null;
        this.taskDone(jobId, mode, String(d.status || 'done'));
      }
    });
    this.watchOff = off;
  }

  private taskDone(jobId: string, mode: 'talker' | 'worker', status: string) {
    if (this.view.jobId === jobId) this.set({ jobId: null, work: '', workAr: '', waiting: null, pending: false });
    if (this.o.call.jobId === jobId) this.o.call.jobId = null;
    const a = this.o.taskAnswer(jobId);
    if (mode === 'talker') {
      const result = {
        status: a.status || status,
        answer: a.answer.slice(0, 2400),
        note: a.held ? 'The answer is on the person’s screen. It holds material that may not be sent to you: tell them to read it there, without guessing what it says.' : 'The full answer is on the person’s screen.',
      };
      this.tell(`Task result: ${JSON.stringify(result)} Tell them the outcome briefly, in the language you are speaking with them.`);
      return;
    }
    // The worker's own answer was read as it streamed; read what of its first paragraph was missed.
    const t = this.turn;
    const say = (k: keyof typeof SAY) => SAY[k][this.lang === 'ar' ? 1 : 0];
    if (t && !t.interrupted) {
      for (const s of t.sentences.flush()) this.utter(s, t);
      if (status === 'failed') this.utter(say('failed'), t);
      else if (status !== 'stopped') {
        const plain = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
        const parts = (() => {
          const s = new Sentences();
          return [...s.push(a.answer), ...s.flush()];
        })();
        const missing = parts.filter((p) => !plain(t.said).includes(plain(p))).slice(0, 4);
        if (missing.length) missing.forEach((m) => this.utter(m, t));
        else if (!t.said) this.utter(say('silent'), t);
      }
    }
    const next = this.waitingToSend.splice(0).join(' ');
    if (next) void this.toWorker(next);
  }

  // ---- speaking ------------------------------------------------------------------------------------------
  /** One sentence to be heard. English goes to Pocket, Arabic to the Mac's own voice. */
  private utter(raw: string, turn: Turn | null = null) {
    const text = forSpeech(raw);
    if (this.stopped || !/[\p{L}\p{N}]/u.test(text)) return;
    if (turn) {
      turn.said += (turn.said ? ' ' : '') + text;
      if (this.turn === turn) this.set({ said: turn.said });
    }
    this.recent.push({ text, at: Date.now() });
    if (this.recent.length > 40) this.recent.shift();
    const s: Spoken = { text, rid: null, seconds: 0, done: false };
    this.spoken.push(s);
    if (this.spoken.length > 60) this.spoken.shift();
    this.outstanding += 1;
    if (this.outstanding === 1 && !this.playing) voiceHelper.echo(this.sid, true);
    this.set({ status: 'speaking', pending: false });
    const finished = () => {
      if (s.done) return;
      s.done = true;
      this.outstanding = Math.max(0, this.outstanding - 1);
    };
    const pcm = (p: Int16Array, rate: number) => {
      if (this.stopped || s.done) return;
      if (!this.heardFirstSound) {
        this.heardFirstSound = true;
        this.stats.firstSound.push(Date.now() - this.turnEndAt);
      }
      s.seconds += p.length / rate;
      this.playing = true;
      // The page says when it has played everything; if it never does (put away, connection lost), the
      // call goes back to listening once the sound would have ended.
      this.playEndsAt = Math.max(Date.now(), this.playEndsAt) + (p.length / rate) * 1000;
      clearTimeout(this.playTimer);
      this.playTimer = setTimeout(() => this.outstanding === 0 && this.playing && this.quiet(), this.playEndsAt - Date.now() + 1500);
      this.emit('audio', { pcm: Buffer.from(p.buffer, p.byteOffset, p.byteLength).toString('base64'), rate });
    };
    if (isArabicText(text)) {
      void this.o
        .arabic(text)
        .then((wav) => {
          if (!wav) {
            this.set({ note: 'No Arabic voice is installed on this computer, so the answer is on screen.' });
            return;
          }
          const pcmAll = wavPcm(wav);
          // In pieces of a tenth of a second, like the English voice, so a cut-in stops it as quickly.
          for (let i = 0; i < pcmAll.pcm.length && !s.done; i += pcmAll.rate / 10) pcm(pcmAll.pcm.subarray(i, i + pcmAll.rate / 10), pcmAll.rate);
        })
        .catch(() => {})
        .finally(finished);
    } else {
      s.rid = voiceHelper.say(this.sid, text, this.o.voice, { pcm, said: finished });
    }
  }

  /** Everything played and nothing left to make: back to listening. */
  private quiet() {
    this.lastSoundAt = Date.now();
    clearTimeout(this.playTimer);
    this.playEndsAt = 0;
    this.playing = false;
    this.ducked = false;
    voiceHelper.echo(this.sid, false);
    if (this.view.status === 'speaking') this.set({ status: this.view.jobId ? 'thinking' : 'listening', pending: !!this.view.jobId });
    if (this.unwritten) this.writeLines(this.unwritten);
    this.deliver();
  }

  /** Stop speaking now; the page stops its sound and tells us how much was heard. */
  private cutOff() {
    if (this.speaking || this.talker?.busy) this.stats.cutIns += 1;
    if (this.speaking) this.lastSoundAt = Date.now();
    clearTimeout(this.playTimer);
    this.playEndsAt = 0;
    voiceHelper.hush(this.spoken.filter((s) => !s.done && s.rid).map((s) => s.rid!) as string[]);
    for (const s of this.spoken) s.done = true;
    this.outstanding = 0;
    this.playing = false;
    this.ducked = false;
    voiceHelper.echo(this.sid, false);
    this.talker?.drop();
    if (this.turn) this.turn.interrupted = true;
    this.emit('hush', {});
    this.set({ status: 'listening', pending: false });
  }

  /** The page says how many ms of the last answer were heard: that is what the talker is told it said. */
  private trimToPlayed(ms: number) {
    let left = ms / 1000;
    const heard: string[] = [];
    const t = this.turn;
    if (!t) return;
    for (const s of this.spoken.filter((x) => t.said.includes(x.text))) {
      if (left <= 0) break;
      if (s.seconds <= left) heard.push(s.text);
      else heard.push(s.text.split(/\s+/).slice(0, Math.max(1, Math.round((left / Math.max(0.1, s.seconds)) * words(s.text)))).join(' ') + '…');
      left -= s.seconds;
    }
    this.lastCut = heard.join(' ').slice(-600) || null;
    t.said = heard.join(' ');
    if (this.unwritten === t) this.writeLines(t);
  }
}

/** The sound in a 16-bit PCM WAV file. */
export function wavPcm(b: Buffer): { pcm: Int16Array; rate: number } {
  let at = 12;
  let rate = 24000;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(at + 12);
    if (id === 'data') {
      const len = Math.min(size, b.length - at - 8) >> 1;
      const pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) pcm[i] = b.readInt16LE(at + 8 + i * 2);
      return { pcm, rate };
    }
    at += 8 + size + (size & 1);
  }
  return { pcm: new Int16Array(0), rate };
}
