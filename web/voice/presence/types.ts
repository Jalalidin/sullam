// What every presence look implements. A look is only a skin: the motion that makes it feel alive
// (breath, leaning in, the inhale before speaking, yielding when interrupted) comes in the Signal.
import type { Pose } from '../dsp.ts';
import type { Signal } from '../signal.ts';

export type Look = 'ember' | 'ladder' | 'face';
export const LOOKS: Look[] = ['ember', 'ladder', 'face'];
export const DEFAULT_LOOK: Look = 'ember';
export const isLook = (v: unknown): v is Look => typeof v === 'string' && (LOOKS as string[]).includes(v);

export interface PresenceVisual {
  /** Build inside host (a square), at this size in CSS pixels and device pixel ratio. */
  mount(host: HTMLElement, o: { size: number; dpr: number }): void;
  /** Once per animation frame. Must not allocate. */
  frame(s: Signal): void;
  /** Reduced motion: one picture per pose; only brightness may follow the voice, gently. */
  still(s: Signal): void;
  resize(size: number, dpr: number): void;
  unmount(): void;
}

/** Poses in which Sullam is not alive to the conversation: the spark goes out. */
export const asleep = (p: Pose) => p === 'muted' || p === 'paused';
