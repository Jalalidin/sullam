// Cuts a stream of speech into utterances at pauses, with no model: loudness against the room's own
// background level. While someone speaks, the words so far are asked for every second or so; a short
// pause asks for them again, and a long pause ends the utterance.
import { RATE } from './capture.ts';

const FRAME = 320; // 20 ms
const PRE_FRAMES = 15; // 300 ms kept from before the first word
const START_FRAMES = 3; // 60 ms of sound starts an utterance
const PASS_FRAMES = 15; // a 300 ms pause: work out the words so far
const STREAM_FRAMES = 60; // and every 1.2 s while the person keeps speaking
const END_FRAMES = 80; // a 1.6 s pause: the utterance is over
const TAIL_FRAMES = 10; // 200 ms of quiet kept after the last word
const SOFT_MAX_S = 24; // from here the next short pause ends the utterance
const HARD_MAX_S = 28; // the speech model reads 30 s at a time
const FLOOR_FRAMES = 100; // the quietest of the last 2 s is the room

export interface SegmenterEvents {
  /**
   * The utterance so far. `rev` grows each time more of the same utterance is ready. `interim` passes
   * come mid-speech and may be skipped; the pass at a pause is the one that counts.
   */
  pass(utt: number, rev: number, audio: Float32Array, interim: boolean): void;
  /** The utterance is over; its words are those of pass `rev`. */
  settle(utt: number, rev: number): void;
  /** Loudness 0..1 for the meter, 50 times a second. */
  level?(v: number): void;
  /** Speech started or stopped (for "cut in" during a call). */
  speaking?(on: boolean): void;
}

export class Segmenter {
  private rest = new Float32Array(0);
  private pre: Float32Array[] = [];
  private frames: Float32Array[] = [];
  private recent: number[] = [];
  private inUtt = false;
  private voiced = 0;
  private quiet = 0;
  private dirty = false;
  private sincePass = 0;
  private utt = 0;
  private rev = 0;
  /** Seconds since speech was last heard (for "nobody is talking, let the microphone go"). */
  silentFor = 0;

  private endFrames: number;

  /** `endSeconds`: how long a pause ends the utterance. Dictation waits 1.6 s; a call answers sooner. */
  constructor(
    private on: SegmenterEvents,
    opts: { endSeconds?: number } = {},
  ) {
    this.endFrames = opts.endSeconds ? Math.max(PASS_FRAMES + 5, Math.round((opts.endSeconds * RATE) / FRAME)) : END_FRAMES;
  }

  push(samples: Float32Array) {
    let buf = samples;
    if (this.rest.length) {
      buf = new Float32Array(this.rest.length + samples.length);
      buf.set(this.rest);
      buf.set(samples, this.rest.length);
    }
    let at = 0;
    for (; at + FRAME <= buf.length; at += FRAME) this.frame(buf.slice(at, at + FRAME));
    this.rest = buf.slice(at);
  }

  /** Ends whatever is being said now (the person pressed Done). */
  flush() {
    if (this.inUtt) this.end();
  }

  private frame(f: Float32Array) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const rms = Math.sqrt(sum / f.length);
    this.recent.push(rms);
    if (this.recent.length > FLOOR_FRAMES) this.recent.shift();
    let floor = Infinity;
    for (const r of this.recent) if (r < floor) floor = r;
    const loud = rms > Math.max(0.01, floor * 3.2);
    this.on.level?.(Math.min(1, Math.sqrt(rms) * 2.4));
    this.silentFor = loud ? 0 : this.silentFor + FRAME / RATE;

    if (!this.inUtt) {
      this.pre.push(f);
      if (this.pre.length > PRE_FRAMES) this.pre.shift();
      this.voiced = loud ? this.voiced + 1 : 0;
      if (this.voiced >= START_FRAMES) {
        this.inUtt = true;
        this.frames = this.pre;
        this.pre = [];
        this.quiet = 0;
        this.dirty = true;
        this.sincePass = 0;
        this.utt++;
        this.rev = 0;
        this.on.speaking?.(true);
      }
      return;
    }
    this.frames.push(f);
    this.sincePass++;
    if (loud) {
      this.quiet = 0;
      this.dirty = true;
    } else this.quiet++;
    const secs = (this.frames.length * FRAME) / RATE;
    if (this.quiet >= this.endFrames || (secs >= SOFT_MAX_S && this.quiet >= PRE_FRAMES) || secs >= HARD_MAX_S) this.end();
    else if (this.dirty && this.quiet === PASS_FRAMES) this.emit(false);
    else if (this.dirty && this.quiet < PASS_FRAMES && this.sincePass >= STREAM_FRAMES) this.emit(true);
  }

  private emit(interim: boolean) {
    // Words spoken after an interim pass still need the pass at the next pause.
    if (!interim) this.dirty = false;
    this.sincePass = 0;
    this.rev++;
    const keep = this.frames.length - Math.max(0, this.quiet - TAIL_FRAMES);
    const audio = new Float32Array(keep * FRAME);
    for (let i = 0; i < keep; i++) audio.set(this.frames[i], i * FRAME);
    this.on.pass(this.utt, this.rev, audio, interim);
  }

  private end() {
    if (this.dirty) this.emit(false);
    this.on.settle(this.utt, this.rev);
    this.on.speaking?.(false);
    this.inUtt = false;
    this.frames = [];
    this.pre = [];
    this.voiced = 0;
    this.quiet = 0;
  }
}
