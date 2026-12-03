// The Face look: two white eyes and the amber rung as a mouth, nothing more. The eyes blink at
// irregular moments (less while listening closely), look up and to one side while thinking, drift in
// tiny saccades, and the face nods now and then when the person finishes a phrase; the mouth opens with
// Sullam's voice and widens with its vowels. Plain SVG, moved by transform and opacity only.
import { SPRINGS, blinkGap, rng, spring } from '../dsp.ts';
import type { Signal } from '../signal.ts';
import { asleep, type PresenceVisual } from './types.ts';

const NS = 'http://www.w3.org/2000/svg';

export function face(): PresenceVisual {
  let svg: SVGSVGElement | null = null;
  let head: SVGGElement | null = null;
  let eyes: SVGRectElement[] = [];
  let mouth: SVGRectElement | null = null;
  let r = rng(1);
  // Lids: 1 open, 0 closed.
  const lid = spring(2400, 78, 0);
  const gazeX = spring(...SPRINGS.gesture, 0);
  const gazeY = spring(...SPRINGS.gesture, 0);
  const nod = spring(...SPRINGS.gesture, 0);
  const mouthH = spring(...SPRINGS.mouth, 1.6);
  const mouthW = spring(...SPRINGS.mouth, 22);
  let nextBlink = 2;
  let blinking = 0;
  let nextSaccade = 1;
  let sacc: [number, number] = [0, 0];
  let lastNod = -10;
  let nodUntil = 0;
  let side = 1;
  let wasThinking = false;

  const make = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };

  function draw(s: Signal, still: boolean) {
    if (!head || !mouth) return;
    const dt = still ? 1 : s.dt;
    const sleeping = asleep(s.pose);
    const listening = s.pose === 'hearing' || s.pose === 'listening';
    // Blinks: close in about 55 ms, open in about 105 ms.
    if (!still) {
      nextBlink -= dt;
      if (nextBlink <= 0 && blinking <= 0) {
        blinking = 0.16;
        nextBlink = blinkGap(r, listening);
      }
      // Blinks fall at the end of Sullam's phrases rather than in the middle of a word.
      if (s.pose === 'speaking' && s.onset > 0.5 && blinking <= 0 && nextBlink < 0.5) nextBlink += 0.4;
    }
    const closing = blinking > 0.105;
    blinking = Math.max(0, blinking - dt);
    const open = sleeping ? 0.35 : s.pose === 'connecting' ? Math.min(1, s.since * 1.5) : 1;
    lid.target = blinking > 0 ? (closing ? 0.08 : open) : open;
    const lidY = still ? lid.target : lid.step(dt);

    // Where the eyes look: up and aside while thinking, at the person otherwise, with tiny saccades.
    if (s.pose === 'thinking' && !wasThinking) side = r() < 0.5 ? -1 : 1;
    wasThinking = s.pose === 'thinking';
    if (!still) {
      nextSaccade -= dt;
      if (nextSaccade <= 0) {
        nextSaccade = 0.8 + r() * 1.7;
        sacc = [(r() - 0.5) * 1.2, (r() - 0.5) * 0.8];
      }
    }
    gazeX.target = s.pose === 'thinking' ? 5 * side : sacc[0] + s.drift[0] * 0.8;
    gazeY.target = s.pose === 'thinking' ? -4 : sacc[1] + (s.pose === 'hearing' ? 1 : 0);
    const gx = still ? gazeX.target : gazeX.step(dt);
    const gy = still ? gazeY.target : gazeY.step(dt);

    // A nod when the person finishes a phrase, at most every 2.2 s and only half the time.
    if (!still && s.phraseEnd > 0.95 && s.t - lastNod > 2.2) {
      lastNod = s.t;
      if (r() < 0.5) nodUntil = s.t + 0.19;
    }
    nod.target = s.t < nodUntil ? 2.6 : 0;
    const ny = still ? 0 : nod.step(dt);

    const eyeScale = listening ? 1.08 : 1;
    const squint = s.pose === 'thinking' ? 0.82 : 1;
    const breathe = still ? 0 : s.breath * 0.8;
    const k = 1 + (still ? 0 : s.lean * 0.03 + s.lift * 0.035);
    head.setAttribute('transform', `translate(50 ${50 + ny + breathe * 0.4 + (still ? 0 : s.lean * 1.5)}) scale(${k.toFixed(4)}) translate(-50 -50)`);
    for (const e of eyes) {
      const cx = Number(e.dataset.cx);
      e.setAttribute('transform', `translate(${cx + gx} ${44 + gy}) scale(${eyeScale.toFixed(3)} ${(eyeScale * lidY * squint).toFixed(3)}) translate(${-cx} -44)`);
      e.style.opacity = sleeping ? '0.55' : '1';
    }
    // The mouth: opens with the voice, widens with the vowels (vowel band against the low voice band).
    const speaking = s.pose === 'speaking';
    mouthH.target = speaking ? 1.6 + 6 * Math.min(1, s.out * 1.2) : sleeping ? 1.2 : 1.6;
    mouthW.target = speaking ? 20 + 8 * Math.max(-0.5, Math.min(1, s.bands[2] - s.bands[1] + 0.3)) : listening ? 18 : 22;
    const h = still ? mouthH.target : mouthH.step(dt);
    const w = still ? mouthW.target : mouthW.step(dt);
    mouth.setAttribute('x', (50 - w / 2).toFixed(2));
    mouth.setAttribute('width', w.toFixed(2));
    mouth.setAttribute('y', (67 - h / 2).toFixed(2));
    mouth.setAttribute('height', h.toFixed(2));
    mouth.setAttribute('rx', Math.min(h, w) / 2 + '');
    mouth.classList.toggle('dim', sleeping);
  }

  return {
    mount(host, o) {
      r = rng((Math.random() * 1e9) | 0);
      svg = make('svg', { viewBox: '0 0 100 100', class: 'presence-svg', 'aria-hidden': 'true' }) as SVGSVGElement;
      head = make('g', {}) as SVGGElement;
      eyes = [36, 64].map((cx) => {
        const e = make('rect', { x: cx - 4.5, y: 36, width: 9, height: 16, rx: 4.5, class: 'presence-rung' }) as SVGRectElement;
        e.dataset.cx = String(cx);
        return e;
      });
      mouth = make('rect', { x: 39, y: 66, width: 22, height: 1.6, rx: 0.8, class: 'presence-rung top' }) as SVGRectElement;
      for (const el of [...eyes, mouth]) head.appendChild(el);
      svg.appendChild(head);
      host.appendChild(svg);
      void o;
    },
    frame: (s) => draw(s, false),
    still: (s) => draw(s, true),
    resize() {},
    unmount() {
      svg?.remove();
      svg = null;
      head = null;
      eyes = [];
      mouth = null;
    },
  };
}
