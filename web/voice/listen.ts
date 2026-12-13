// Hears a person in a call: the microphone's sound is cut into utterances at pauses and each one is
// turned into text on this computer (POST /api/dictate, the same speech model dictation uses).
import { errorText } from '../lib/errors.ts';
import { Segmenter } from './segmenter.ts';
import { pcm16 } from './wav.ts';

export interface ListenerEvents {
  /** The words so far, while the person is still speaking. */
  interim(text: string): void;
  /** The person paused: everything they just said. */
  utterance(text: string, language: string | null): void;
  level(v: number): void;
  /** Speech started or stopped. */
  speaking(on: boolean): void;
  failed?(message: string): void;
}

interface Pass {
  utt: number;
  rev: number;
  audio: Float32Array;
}

export class Listener {
  private seg: Segmenter;
  private queue: Pass[] = [];
  private busy = false;
  private texts = new Map<number, { rev: number; text: string; lang: string | null }>();
  private settled = new Map<number, number>();
  private abort = new AbortController();
  private last: string | null = null;
  private stopped = false;
  /** While true the microphone is ignored (muted, or the assistant is speaking and cut-in is off). */
  deaf = false;

  /** `thread`: the conversation the words go into, so the speech is heard only by a model approved for its class. */
  constructor(
    private on: ListenerEvents,
    private thread?: () => string | null | undefined,
  ) {
    this.seg = new Segmenter(
      {
        pass: (utt, rev, audio) => this.add({ utt, rev, audio }),
        settle: (utt, rev) => {
          this.settled.set(utt, rev);
          this.finish(utt);
        },
        level: (v) => this.on.level(this.deaf ? 0 : v),
        speaking: (on) => this.on.speaking(on),
      },
      { endSeconds: 0.9 },
    );
  }

  feed(samples: Float32Array) {
    if (this.stopped) return;
    // A muted microphone still moves through the segmenter as silence, so an utterance in progress ends.
    this.seg.push(this.deaf ? new Float32Array(samples.length) : samples);
  }

  /** Forget what is being said right now (it was the assistant's own voice, or the call moved on). */
  drop() {
    this.seg.flush();
    this.queue = [];
    this.texts.clear();
    this.settled.clear();
    this.abort.abort();
    this.abort = new AbortController();
  }

  stop() {
    this.stopped = true;
    this.queue = [];
    this.abort.abort();
  }

  private add(p: Pass) {
    // A newer pass of the same utterance replaces one that has not been sent yet.
    this.queue = this.queue.filter((q) => q.utt !== p.utt);
    this.queue.push(p);
    void this.pump();
  }

  private async pump() {
    if (this.busy || this.stopped) return;
    const p = this.queue.shift();
    if (!p) return;
    this.busy = true;
    const signal = this.abort.signal;
    try {
      const q = new URLSearchParams();
      if (this.last) q.set('last', this.last);
      const thread = this.thread?.();
      if (thread) q.set('thread', thread);
      const res = await fetch(`/api/dictate${q.size ? `?${q}` : ''}`, { method: 'POST', body: pcm16(p.audio), headers: { 'content-type': 'application/octet-stream' }, credentials: 'same-origin', signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'The speech model did not answer.');
      if (!signal.aborted) {
        if (data.language) this.last = data.language;
        this.texts.set(p.utt, { rev: p.rev, text: String(data.text || ''), lang: data.language || null });
        if (!this.finish(p.utt)) this.on.interim(String(data.text || ''));
      }
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') {
        this.settled.delete(p.utt);
        this.on.failed?.(errorText(e));
      }
    } finally {
      this.busy = false;
      void this.pump();
    }
  }

  /** Hands the utterance over once it has ended and its last pass has come back. */
  private finish(utt: number) {
    const rev = this.settled.get(utt);
    const t = this.texts.get(utt);
    if (rev === undefined || !t || t.rev !== rev) return false;
    this.settled.delete(utt);
    this.texts.delete(utt);
    this.on.utterance(t.text.trim(), t.lang);
    return true;
  }
}
