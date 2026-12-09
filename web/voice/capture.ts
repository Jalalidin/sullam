// The microphone as a stream of 16 kHz mono samples. Shared by dictation, the voice call and
// meetings, so all three hear the same thing the same way. Opening it never waits in silence (stage 10):
// it gives up with a reason after a while, and says so when the microphone sends nothing but silence.
import { desktop, type MacAccess } from '../lib/desktop.ts';

export const RATE = 16_000;

export interface Mic {
  stream: MediaStream;
  /** The person's voice, before any resampling, for the presence's frequency bands. */
  analyser: AnalyserNode;
  rate: number;
  stop(): void;
}

export class MicError extends Error {
  /** timeout: macOS (or the browser) never answered; silent: the microphone opened but sends only silence. */
  kind: 'unsupported' | 'denied' | 'missing' | 'failed' | 'timeout' | 'silent';
  constructor(kind: MicError['kind']) {
    super(kind);
    this.kind = kind;
  }
}

/** How long opening the microphone may take before the person is told; longer while macOS shows its question. */
const WAIT_MS = 10_000;
const ASKING_WAIT_MS = 60_000;
/** A microphone that sends nothing but zeros this long is blocked or muted (a real one always hears some noise). */
const SILENT_MS = 3_500;

/** Whether the microphone can be opened, before trying: macOS's answer in the desktop app, null elsewhere. */
export async function micAccess(): Promise<MacAccess | null> {
  if (!desktop?.privacy) return null;
  try {
    return (await desktop.privacy.get())?.microphone ?? null;
  } catch {
    return null;
  }
}

/** Brings any sample rate down to 16 kHz by averaging; the browser usually delivers 16 kHz already. */
function resampler(from: number) {
  if (from === RATE) return (x: Float32Array) => x;
  const step = from / RATE;
  let carry = new Float32Array(0);
  let pos = 0;
  return (x: Float32Array) => {
    const all = new Float32Array(carry.length + x.length);
    all.set(carry);
    all.set(x, carry.length);
    const out: number[] = [];
    while (pos + step <= all.length) {
      const a = Math.floor(pos);
      const b = Math.max(a + 1, Math.floor(pos + step));
      let sum = 0;
      for (let i = a; i < b; i++) sum += all[i];
      out.push(sum / (b - a));
      pos += step;
    }
    const used = Math.floor(pos);
    carry = all.slice(used);
    pos -= used;
    return Float32Array.from(out);
  };
}

/**
 * Opens the microphone and calls `onSamples` with 16 kHz mono sound as it arrives.
 * Echo cancellation and noise suppression are on, so speech stays clear beside a speaker.
 * `extra`: another sound to hear with it (a meeting's computer sound); it is mixed in and stopped with it.
 * `ctx`: a context made inside the tap (a phone only starts sound then); `ownCtx` closes it on stop.
 * `onAsking`: macOS is about to show its question about the microphone. `onSilent`: nothing but silence
 * arrived in the first seconds (macOS blocking it without saying so, or a muted input).
 */
export async function openMic(
  onSamples: (s: Float32Array) => void,
  opts: { extra?: MediaStream | null; ctx?: AudioContext | null; ownCtx?: boolean; onAsking?: () => void; onSilent?: () => void } = {},
): Promise<Mic> {
  const AC: typeof AudioContext | undefined = window.AudioContext || (window as any).webkitAudioContext;
  const dropCtx = () => (opts.ctx && opts.ownCtx ? opts.ctx.close().catch(() => {}) : undefined);
  if (!navigator.mediaDevices?.getUserMedia || !AC) {
    dropCtx();
    throw new MicError('unsupported');
  }
  // In the desktop app macOS is asked first: a "no" is said at once, and its question gets time to be answered.
  // Elsewhere nothing is awaited before getUserMedia, so a phone still counts it as part of the tap.
  const access = desktop?.privacy ? await micAccess() : null;
  if (access === 'denied' || access === 'restricted') {
    dropCtx();
    throw new MicError('denied');
  }
  if (access === 'not-determined') opts.onAsking?.();
  let stream: MediaStream;
  try {
    stream = await new Promise<MediaStream>((resolve, reject) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        reject(new MicError('timeout'));
      }, access === 'not-determined' ? ASKING_WAIT_MS : WAIT_MS);
      navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(
        (s) => {
          clearTimeout(timer);
          // Opened after the person was told it did not: closed again, nobody is listening.
          if (late) s.getTracks().forEach((t) => t.stop());
          else resolve(s);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  } catch (e) {
    dropCtx();
    if (e instanceof MicError) throw e;
    const name = (e as DOMException)?.name;
    throw new MicError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'failed');
  }
  // A call brings the context it made inside the tap (audio.ts); dictation brings one too; meetings make their own.
  let ctx: AudioContext;
  if (opts.ctx) ctx = opts.ctx;
  else
    try {
      ctx = new AC({ sampleRate: RATE });
    } catch {
      ctx = new AC();
    }
  const ownsCtx = !opts.ctx || !!opts.ownCtx;
  // Whether anything but silence has arrived yet; the watch below reports a microphone that only sends zeros.
  let heard = false;
  let silentTimer = 0;
  const hear = (x: Float32Array) => {
    if (!heard) for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 1e-5) {
      heard = true;
      clearTimeout(silentTimer);
      break;
    }
    onSamples(x);
  };
  let src: MediaStreamAudioSourceNode;
  let node: AudioNode;
  let analyser: AnalyserNode;
  let more: MediaStreamAudioSourceNode | null = null;
  try {
    const to16k = resampler(ctx.sampleRate);
    src = ctx.createMediaStreamSource(stream);
    // Nothing is played back: the graph ends in a silent gain so the browser keeps pulling audio through it.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    /** A step the browser never finishes must not leave a call on "Connecting…": after `ms` it counts as failed. */
    const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => window.setTimeout(() => no(new Error('timed out')), ms))]);
    try {
      await within(ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url).href), 4_000);
      const w = new AudioWorkletNode(ctx, 'sullam-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      w.port.onmessage = (e) => hear(to16k(e.data as Float32Array));
      node = w;
    } catch {
      // Older engines: the same samples through the script node.
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => hear(to16k(new Float32Array(e.inputBuffer.getChannelData(0))));
      node = sp;
    }
    src.connect(node);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    src.connect(analyser);
    // Two sources into one input are added together: the room and the call on this computer, as one sound.
    more = opts.extra?.getAudioTracks().length ? ctx.createMediaStreamSource(opts.extra) : null;
    more?.connect(node);
    node.connect(sink);
    // A browser that wants a click first leaves resume() waiting; the sound starts when it lets go, and a
    // context that never starts is caught below as silence.
    if (ctx.state === 'suspended') await within(ctx.resume(), 1_500).catch(() => {});
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    opts.extra?.getTracks().forEach((t) => t.stop());
    if (ownsCtx) ctx.close().catch(() => {});
    throw new MicError('failed');
  }
  let stopped = false;
  // No samples at all (a context that never started) counts as silence too.
  if (opts.onSilent) silentTimer = window.setTimeout(() => !heard && !stopped && opts.onSilent?.(), SILENT_MS);
  return {
    stream,
    analyser,
    rate: ctx.sampleRate,
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(silentTimer);
      try {
        analyser.disconnect();
        src.disconnect();
        more?.disconnect();
        node.disconnect();
        if ('port' in node) (node as AudioWorkletNode).port.onmessage = null;
      } catch {
        /* already gone */
      }
      stream.getTracks().forEach((t) => t.stop());
      opts.extra?.getTracks().forEach((t) => t.stop());
      if (ownsCtx) ctx.close().catch(() => {});
    },
  };
}

/** A context for dictation, made inside the tap so a phone lets it start (at the phone's own rate there). */
export function micContext(phone: boolean): AudioContext | null {
  const AC: typeof AudioContext | undefined = typeof window !== 'undefined' ? window.AudioContext || (window as any).webkitAudioContext : undefined;
  if (!AC) return null;
  let ctx: AudioContext;
  try {
    ctx = phone ? new AC() : new AC({ sampleRate: RATE });
  } catch {
    ctx = new AC();
  }
  void ctx.resume().catch(() => {});
  return ctx;
}

/**
 * The computer's own sound (the other side of an online call), for a meeting. The browser or macOS
 * asks the person what to share; only the sound is kept. Null when nothing with sound was shared.
 */
export async function shareComputerSound(): Promise<MediaStream | null> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new MicError('unsupported');
  let s: MediaStream;
  try {
    s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as MediaTrackConstraints });
  } catch (e) {
    const name = (e as DOMException)?.name;
    throw new MicError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'failed');
  }
  s.getVideoTracks().forEach((t) => (t.stop(), s.removeTrack(t)));
  if (!s.getAudioTracks().length) return null;
  return s;
}

export const canShareComputerSound = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
