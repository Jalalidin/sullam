// The answer being written. Tokens arrive many times a second. They collect here and reach the screen
// at most once per frame, and only the answer being written listens (by job id), so the rest of the
// page stays still.
//
// Every piece of text the server sends says where it goes (`at`: how much of the turn's text came
// before it) and in which model turn. So nothing is guessed:
// - a piece already shown (sent again after a reconnect, or already in the text the page loaded) is skipped;
// - a piece that starts past the end of what is shown means some were missed: the page reloads the
//   conversation quietly, and pieces arriving meanwhile wait here, then go on top of the loaded text;
// - a piece from a turn before the one shown is dropped.

type Op = { k: 'delta'; jobId: string; delta: string; at?: number; turn?: number } | { k: 'turn'; jobId: string; turn?: number; clear?: boolean };

interface Stream {
  text: string;
  turn: number;
  /** The text is the turn before's, still shown until the first words of this turn replace it (no empty gap). */
  stale: boolean;
}

/** How a frame is asked for: requestAnimationFrame in the page, a stand-in in the checks. */
export interface Frames {
  request: (fn: (now: number) => void) => number;
  cancel: (id: number) => void;
}
const browserFrames: Frames = { request: (fn) => requestAnimationFrame(fn), cancel: (id) => cancelAnimationFrame(id) };

/** A reload that brings nothing new is not asked for more than this many times in a row. */
const GAP_TRIES = 3;

export class LiveText {
  private streams = new Map<string, Stream>();
  private shown = new Map<string, string>();
  private dirty = new Set<string>();
  private subs = new Map<string, Set<() => void>>();
  private frame = 0;
  /** What the model thinks before it writes, for models that show it: the latest part only. */
  private thoughts = new Map<string, string>();
  private thinking = new Set<string>();
  /** Pieces waiting for the conversation to load: the page starts out loading. */
  private holding = true;
  private queue: Op[] = [];
  private tries = 0;
  /** Asks the page to load the conversation again (quietly); set by the page. */
  onGap: (() => void) | null = null;

  constructor(private frames: Frames = browserFrames) {}

  get(jobId: string) {
    return this.shown.get(jobId) || '';
  }

  thought(jobId: string) {
    return this.thoughts.get(jobId) || '';
  }

  think(jobId: string, delta: string) {
    this.thoughts.set(jobId, ((this.thoughts.get(jobId) || '') + delta).slice(-600));
    this.thinking.add(jobId);
    this.ask();
  }

  subscribe(jobId: string, fn: () => void) {
    let set = this.subs.get(jobId);
    if (!set) this.subs.set(jobId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  /** A new model turn began (`message.turn`). With `clear`, what was written so far was a working note and leaves now. */
  turn(jobId: string, turn?: number, clear?: boolean) {
    if (clear) this.thoughts.delete(jobId);
    this.run({ k: 'turn', jobId, turn, clear });
  }

  /** A piece of the answer (`message.delta`). */
  push(jobId: string, delta: string, at?: number, turn?: number) {
    this.run({ k: 'delta', jobId, delta, at, turn });
  }

  /** The text the server had written when the page loaded (or reloaded) the conversation mid-answer. */
  seed(jobId: string, text: string, turn?: number) {
    const s = this.streams.get(jobId);
    if (s && turn != null && turn < s.turn) return;
    if (s && (turn == null || turn === s.turn) && !s.stale && s.text.length >= text.length) return;
    if (!text) {
      // A newer turn with nothing written yet: the words shown stay until its first ones arrive.
      if (s && turn != null && turn > s.turn) Object.assign(s, { turn, stale: true });
      return;
    }
    this.set(jobId, { text, turn: turn ?? s?.turn ?? 0, stale: false });
  }

  /** The page is loading the conversation: pieces wait until it has (see settle). */
  hold() {
    this.holding = true;
  }

  /**
   * The conversation has loaded (after its seeds), or failed to (`ok` false): what waited is put on
   * top. A piece that still leaves a gap asks for another load, a few times at most.
   */
  settle(ok = true) {
    this.holding = false;
    const waiting = this.queue;
    this.queue = [];
    for (let i = 0; i < waiting.length; i++) {
      if (this.apply(waiting[i])) continue;
      this.queue = waiting.slice(i);
      this.wait();
      return;
    }
    if (ok) this.tries = 0;
  }

  /** The finished message arrived, so the live text is no longer needed. */
  clear(jobId: string) {
    this.streams.delete(jobId);
    this.thoughts.delete(jobId);
    this.dirty.delete(jobId);
    this.queue = this.queue.filter((op) => op.jobId !== jobId);
    if (this.shown.delete(jobId)) this.emit(jobId);
  }

  dispose() {
    this.frames.cancel(this.frame);
    this.frame = 0;
    this.onGap = null;
  }

  private run(op: Op) {
    if (this.holding) return void this.queue.push(op);
    if (this.apply(op)) return;
    this.queue.push(op);
    this.wait();
  }

  /** Missed pieces: hold what comes next and load the conversation again. */
  private wait() {
    this.holding = true;
    this.tries++;
    this.onGap?.();
  }

  /** Puts one event into the text. False when it starts past what is known (a gap). */
  private apply(op: Op): boolean {
    const s = this.streams.get(op.jobId);
    if (op.k === 'turn') {
      if (s && op.turn != null && op.turn < s.turn) return true;
      const turn = op.turn ?? (s ? s.turn + 1 : 0);
      if (op.clear) this.set(op.jobId, { text: '', turn, stale: true });
      else if (s) {
        s.turn = turn;
        s.stale = true;
      } else this.streams.set(op.jobId, { text: '', turn, stale: true });
      return true;
    }
    const { jobId, delta, at, turn } = op;
    if (!delta) return true;
    if (s && turn != null && turn < s.turn) return true; // from a turn already replaced
    if (at == null) {
      // No position (an older server): added on, as before.
      this.set(jobId, { text: (s && !s.stale ? s.text : '') + delta, turn: turn ?? s?.turn ?? 0, stale: false });
      return true;
    }
    const newer = !!s && turn != null && turn > s.turn;
    if (!s || s.stale || newer) {
      if (at === 0) return this.set(jobId, { text: delta, turn: turn ?? s?.turn ?? 0, stale: false }), true;
      // An answer cut at the model's length limit goes on in the next turn, after the text so far.
      if (s && newer && !s.stale && at === s.text.length) return this.set(jobId, { text: s.text + delta, turn: turn!, stale: false }), true;
      return this.gap(jobId, s, delta, turn);
    }
    if (at > s.text.length) return this.gap(jobId, s, delta, turn);
    if (at + delta.length <= s.text.length) return true; // shown already
    this.set(jobId, { text: s.text.slice(0, at) + delta, turn: s.turn, stale: false });
    return true;
  }

  /**
   * Words were missed. Normally false: the conversation is loaded again. When loading again has not
   * brought them a few times over, the piece is added after what is shown; the finished answer
   * replaces it all when it comes.
   */
  private gap(jobId: string, s: Stream | undefined, delta: string, turn?: number) {
    if (this.tries < GAP_TRIES) return false;
    this.set(jobId, { text: (s && !s.stale ? s.text : '') + delta, turn: turn ?? s?.turn ?? 0, stale: false });
    return true;
  }

  private set(jobId: string, s: Stream) {
    this.streams.set(jobId, s);
    this.dirty.add(jobId);
    this.ask();
  }

  private ask() {
    if (!this.frame) this.frame = this.frames.request(this.paint);
  }

  private paint = () => {
    this.frame = 0;
    for (const jobId of this.dirty) {
      const s = this.streams.get(jobId);
      if (!s) continue;
      if (this.shown.get(jobId) !== s.text) {
        if (s.text) this.shown.set(jobId, s.text);
        else this.shown.delete(jobId);
        this.emit(jobId);
      }
      this.thinking.delete(jobId);
    }
    this.dirty.clear();
    for (const jobId of this.thinking) this.emit(jobId);
    this.thinking.clear();
  };

  private emit(jobId: string) {
    this.subs.get(jobId)?.forEach((fn) => fn());
  }
}
