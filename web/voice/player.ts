// Plays the assistant's voice in a call. Sound goes out through the page's own audio graph, so the
// microphone's echo cancellation knows what is being played and removes it from what it hears.
export class Player {
  private ctx: AudioContext | null = null;
  /** The call's own context (audio.ts), made inside the tap; closed by the call, not by the player. */
  private shared: AudioContext | null;
  constructor(ctx?: AudioContext | null) {
    this.shared = ctx || null;
  }
  private gain: GainNode | null = null;
  private meter: AnalyserNode | null = null;
  private data: Float32Array<ArrayBuffer> | null = null;
  private live = new Set<AudioBufferSourceNode>();
  private cursor = 0;
  private gen = 0;
  /** When the first sound since mark() starts playing, in the audio clock; -1 before any. */
  private first = -1;
  private waiters: (() => void)[] = [];
  /** Called when the last queued sound has finished. */
  onIdle: (() => void) | null = null;

  /** Start counting a new utterance: played() measures from its first sound. */
  mark() {
    this.first = -1;
  }
  /** How much of the utterance since mark() the person has actually heard, in milliseconds. */
  played() {
    if (!this.ctx || this.first < 0) return 0;
    return Math.max(0, Math.round((Math.min(this.ctx.currentTime, this.cursor) - this.first) * 1000));
  }
  /** Resolves once nothing is playing or queued. */
  idle(): Promise<void> {
    return this.live.size ? new Promise((r) => this.waiters.push(r)) : Promise.resolve();
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  private graph() {
    if (!this.ctx) {
      const AC: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = this.shared || new AC();
      this.gain = this.ctx.createGain();
      this.meter = this.ctx.createAnalyser();
      // 1024 points for the presence's frequency bands; no smoothing of its own (it would lag ~100 ms).
      this.meter.fftSize = 1024;
      this.meter.smoothingTimeConstant = 0;
      this.data = new Float32Array(this.meter.fftSize);
      this.gain.connect(this.meter);
      this.meter.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  get busy() {
    return this.live.size > 0;
  }

  /** The voice's analyser and how late the speaker is behind it, for the presence (signal.ts). */
  analyser(): { node: AnalyserNode; rate: number; latency: number } | null {
    if (!this.ctx || !this.meter) return null;
    const c = this.ctx as AudioContext & { outputLatency?: number };
    return { node: this.meter, rate: this.ctx.sampleRate, latency: (c.outputLatency || 0) + (c.baseLatency || 0) };
  }
  /** The call's context, made now if this player has none yet. */
  context() {
    return this.graph();
  }

  /** Loudness of what is playing, 0..1, for the call bar. */
  level() {
    if (!this.meter || !this.data || !this.live.size) return 0;
    this.meter.getFloatTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) sum += this.data[i] * this.data[i];
    return Math.min(1, Math.sqrt(Math.sqrt(sum / this.data.length)) * 2.4);
  }

  private schedule(buf: AudioBuffer, done?: () => void) {
    const ctx = this.graph();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain!);
    const at = Math.max(ctx.currentTime + 0.03, this.cursor);
    if (this.first < 0) this.first = at;
    this.cursor = at + buf.duration;
    this.live.add(src);
    src.onended = () => {
      this.live.delete(src);
      done?.();
      if (!this.live.size) {
        this.onIdle?.();
        this.wake();
      }
    };
    src.start(at);
  }

  /** Raw 16-bit sound, as a realtime speech model sends it. */
  pcm(samples: Int16Array, rate: number) {
    if (!samples.length) return;
    const buf = this.graph().createBuffer(1, samples.length, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
    this.schedule(buf);
  }

  /** A whole sound file (speech made on this computer). Files play in the order they were asked for. */
  private chain: Promise<void> = Promise.resolve();
  file(bytes: Promise<ArrayBuffer | null>, done?: () => void) {
    const gen = this.gen;
    const ready = bytes.then((b) => (b ? this.graph().decodeAudioData(b) : null)).catch(() => null);
    this.chain = this.chain.then(async () => {
      const buf = await ready;
      if (buf && gen === this.gen) this.schedule(buf, done);
      else done?.();
    });
  }

  /** Turned down while the person may be cutting in (60 ms), back up if they were not (150 ms). */
  duck(on: boolean) {
    const ctx = this.ctx;
    const gain = this.gain;
    if (!ctx || !gain) return;
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(on ? 0.3 : 1, now + (on ? 0.06 : 0.15));
  }

  /** Silence now: the person cut in, or the call ended. A 40 ms fade, so it stops without a click. */
  stop() {
    this.gen += 1;
    const ctx = this.ctx;
    const gain = this.gain;
    const live = [...this.live];
    this.live.clear();
    this.cursor = 0;
    this.wake();
    if (!ctx || !gain || !live.length) return;
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.04);
    for (const s of live) {
      s.onended = null;
      try {
        s.stop(now + 0.045);
      } catch {
        /* not started yet */
      }
    }
    // Back to full volume for whatever is said next.
    gain.gain.setValueAtTime(1, now + 0.05);
  }

  close() {
    this.stop();
    if (!this.shared) void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
