// The Ladder look: Sullam's own mark, alive. The person's voice climbs the rungs from the bottom;
// when Sullam speaks, each rung widens with its part of the voice and the top rung carries the spark;
// while it thinks, a light climbs the ladder. Plain SVG whose shapes are moved by transform and
// opacity only, so it costs the phone almost nothing; it is also the small size of every look.
import { ICON } from '../../lib/mark.ts';
import type { Signal } from '../signal.ts';
import { asleep, type PresenceVisual } from './types.ts';

const NS = 'http://www.w3.org/2000/svg';
const TILE = ICON.tile;
// Within the round tile the ladder fills 62% of the width, centred.
const SCALE = 0.62;

export function ladder(): PresenceVisual {
  let svg: SVGSVGElement | null = null;
  let group: SVGGElement | null = null;
  let rails: SVGRectElement[] = [];
  let rungs: SVGRectElement[] = [];
  let compact = false;
  let climb = 0;
  let climbPause = 0;
  const cx = ICON.rung.x + ICON.rung.width / 2;

  const make = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };

  function place(s: Signal, still: boolean) {
    if (!group) return;
    const sleeping = asleep(s.pose);
    const e = s.energy;
    // The whole mark breathes, leans in to listen, draws breath before speaking, swells as it speaks.
    const breathe = still ? 0 : s.breath * 0.012 * (0.6 + 0.4 * e);
    const swell = s.pose === 'speaking' ? 0.06 * s.outSlow : 0;
    const k = SCALE * (1 + breathe + s.lean * 0.03 + s.lift * 0.035 + swell);
    const dy = still ? 0 : (s.lean * 0.015 + s.drift[1] * 0.012) * TILE;
    const dx = still ? 0 : s.drift[0] * 0.012 * TILE;
    group.setAttribute('transform', `translate(${TILE / 2 + dx} ${TILE / 2 + dy}) scale(${k.toFixed(4)}) translate(${-TILE / 2} ${-TILE / 2})`);

    for (const r of rails) r.style.opacity = String(sleeping ? 0.12 : ICON.rail.opacity * (0.75 + 0.25 * e));

    // Which rungs the moment lights: the person's voice climbs from the bottom; thinking climbs alone.
    if (s.pose === 'thinking' && !still) {
      if (climbPause > 0) climbPause -= s.dt;
      else {
        climb += s.dt / 0.38;
        if (climb >= 4) {
          climb = 0;
          climbPause = 0.3 + ((s.seed + Math.floor(s.t)) % 5) * 0.1;
        }
      }
    } else {
      climb = 0;
      climbPause = 0;
    }
    for (let i = 0; i < 4; i++) {
      const fromBottom = 3 - i;
      const base: number = ICON.rungs[i].opacity;
      let w = 1;
      let op = base;
      if (sleeping) {
        op = 0.3;
      } else if (s.pose === 'speaking') {
        // Bottom rung: the body of the voice; then low voice, vowels; the top rung, the voice itself.
        const band = i === 3 ? (s.bands[0] + s.bands[1]) / 2 : i === 2 ? s.bands[2] : i === 1 ? s.bands[3] : s.out;
        w = 0.62 + 0.5 * band + (i === 0 ? 0.08 * s.onset : 0);
        op = Math.min(1, base + 0.2 * band);
      } else if (s.pose === 'hearing' || s.pose === 'listening') {
        const lit = Math.min(1, Math.max(0, s.inSlow * 4.5 - fromBottom));
        w = 0.9 + 0.1 * lit;
        op = Math.min(1, base * 0.85 + 0.45 * lit);
      } else if (s.pose === 'thinking') {
        const near = Math.max(0, 1 - Math.abs(climbPause > 0 ? -1 : climb - fromBottom));
        op = base * 0.7 + 0.5 * near;
        w = 0.92 + 0.08 * near;
      } else if (s.pose === 'connecting') {
        const p = still ? 1 : Math.min(1, Math.max(0, ((s.since * 1.6) % 2.4) - fromBottom * 0.35));
        op = base * (0.25 + 0.75 * p);
      }
      if (!still && !sleeping) w += 0.015 * Math.sin(s.t * 0.7 + i * 1.3) * e;
      const r = rungs[i];
      r.style.opacity = op.toFixed(3);
      r.setAttribute('transform', `translate(${cx} 0) scale(${w.toFixed(4)} 1) translate(${-cx} 0)`);
      if (i === 0) r.classList.toggle('dim', sleeping);
    }
  }

  return {
    mount(host, o) {
      compact = o.size < 64;
      svg = make('svg', { viewBox: `0 0 ${TILE} ${TILE}`, class: 'presence-svg', 'aria-hidden': 'true' }) as SVGSVGElement;
      group = make('g', {}) as SVGGElement;
      rails = compact ? [] : ICON.rail.xs.map((x) => make('rect', { x, y: ICON.rail.y, width: ICON.rail.width, height: ICON.rail.height, rx: ICON.rail.width / 2, class: 'presence-rail' }) as SVGRectElement);
      rungs = ICON.rungs.map(
        (r, i) =>
          make('rect', {
            x: ICON.rung.x,
            y: compact ? 173 + i * 135 : r.y,
            width: ICON.rung.width,
            height: compact ? 70 : ICON.rung.height,
            rx: (compact ? 70 : ICON.rung.height) / 2,
            class: i === 0 ? 'presence-rung top' : 'presence-rung',
          }) as SVGRectElement,
      );
      for (const r of [...rails, ...rungs]) group.appendChild(r);
      svg.appendChild(group);
      host.appendChild(svg);
    },
    frame: (s) => place(s, false),
    still: (s) => place(s, true),
    resize() {},
    unmount() {
      svg?.remove();
      svg = null;
      group = null;
      rails = [];
      rungs = [];
    },
  };
}
