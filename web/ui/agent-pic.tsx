// An agent's picture: one soft shape in a tone, with a face of two short rungs for eyes (after the ladder
// mark). The person picks it when they add an agent; an agent without one gets a shape and tone from its
// id, so it always looks the same. Stored as "shape:tone" or "shape:tone:face" (server/resident/routes.ts).
// The first agent keeps Sullam's orb and mark instead (shell/Presence.tsx).
import { cx } from './index.tsx';

/** Every shape is drawn in a 0–40 box; `face` is where the eyes sit: the point between them, their gap, and the spark's height. */
export const SHAPES: Record<string, { en: string; ar: string; d: string; face: { x: number; y: number; gap: number; top: number } }> = {
  pebble: { en: 'Pebble', ar: 'حصاة', d: 'M21 6.5C30.5 6.5 36.5 12.5 35.5 21.5C34.6 29.8 28 34 19.5 34C10.5 34 4 29 4.5 20.5C5 12 11.5 6.5 21 6.5Z', face: { x: 20.3, y: 19.5, gap: 11, top: 12 } },
  arch: { en: 'Arch', ar: 'قوس', d: 'M9 35C7.3 35 6 33.7 6 32V19C6 11.3 12.3 5 20 5C27.7 5 34 11.3 34 19V32C34 33.7 32.7 35 31 35Z', face: { x: 20, y: 19.5, gap: 11, top: 11.5 } },
  drop: { en: 'Drop', ar: 'قطرة', d: 'M20 3.5C24.5 9.5 33 16 33 24C33 31.2 27.2 36.5 20 36.5C12.8 36.5 7 31.2 7 24C7 16 15.5 9.5 20 3.5Z', face: { x: 20, y: 25, gap: 10.5, top: 17 } },
  shield: { en: 'Shield', ar: 'درع', d: 'M8 7.5C8 6.1 9.1 5 10.5 5H29.5C30.9 5 32 6.1 32 7.5V19C32 26.5 27 32 21.2 35.4C20.5 35.8 19.5 35.8 18.8 35.4C13 32 8 26.5 8 19Z', face: { x: 20, y: 17, gap: 10.5, top: 10 } },
  bean: { en: 'Bean', ar: 'حبّة', d: 'M5 22C5 13 10 8 15.5 8C19.5 8 20.5 11 24 11C28 11 29 8.5 31 9.5C34.5 11.3 35.5 16 35.5 21C35.5 29.5 28.5 34 20 34C11 34 5 30 5 22Z', face: { x: 20.5, y: 21, gap: 11, top: 15.5 } },
  capsule: { en: 'Capsule', ar: 'كبسولة', d: 'M20 4C25.5 4 29.5 8.5 29.5 14V26C29.5 31.5 25.5 36 20 36C14.5 36 10.5 31.5 10.5 26V14C10.5 8.5 14.5 4 20 4Z', face: { x: 20, y: 17, gap: 9.5, top: 10 } },
  sprout: { en: 'Sprout', ar: 'برعم', d: 'M20 10.5C26.9 10.5 32.5 16.1 32.5 23C32.5 29.9 26.9 35.5 20 35.5C13.1 35.5 7.5 29.9 7.5 23C7.5 16.1 13.1 10.5 20 10.5ZM20.6 9.6C20.6 5.6 23.6 3 28.2 3C28.2 7 25.2 9.6 20.6 9.6Z', face: { x: 20, y: 22.5, gap: 10.5, top: 16 } },
  clover: { en: 'Clover', ar: 'برسيم', d: 'M11.5 11.5A8.5 8.5 0 0 1 28.5 11.5A8.5 8.5 0 0 1 28.5 28.5A8.5 8.5 0 0 1 11.5 28.5A8.5 8.5 0 0 1 11.5 11.5Z', face: { x: 20, y: 19.5, gap: 11, top: 9 } },
  hex: { en: 'Hex', ar: 'سداسي', d: 'M10.28 8.92Q12.5 5 17 5L23 5Q27.5 5 29.72 8.92L33.78 16.08Q36 20 33.78 23.92L29.72 31.08Q27.5 35 23 35L17 35Q12.5 35 10.28 31.08L6.22 23.92Q4 20 6.22 16.08Z', face: { x: 20, y: 19.5, gap: 11, top: 11.5 } },
  twins: { en: 'Twin peaks', ar: 'قمّتان', d: 'M6 22C6 14 7 7 11.5 6C15 5.3 16.5 9 20 9C23.5 9 25 5.3 28.5 6C33 7 34 14 34 22C34 30 28 35 20 35C12 35 6 30 6 22Z', face: { x: 20, y: 21, gap: 11, top: 14.5 } },
  bell: { en: 'Bell', ar: 'جرس', d: 'M20 7C25.8 7 29.5 11.5 29.5 18V24C29.5 27 31.5 29 34 30.5C35.3 31.3 34.8 34 33 34H7C5.2 34 4.7 31.3 6 30.5C8.5 29 10.5 27 10.5 24V18C10.5 11.5 14.2 7 20 7ZM17.8 4.2A2.2 2.2 0 1 0 22.2 4.2A2.2 2.2 0 1 0 17.8 4.2Z', face: { x: 20, y: 19.5, gap: 9.5, top: 12.5 } },
  leaf: { en: 'Leaf', ar: 'ورقة', d: 'M33 7C34 18 31 26 25 31C19.5 35.5 12 35.5 7 33C5 27 5.5 19 10.5 13C15.5 7 23 5.5 33 7Z', face: { x: 19.5, y: 20, gap: 10.5, top: 13 } },
  cloud: { en: 'Cloud', ar: 'غيمة', d: 'M10 33C6 33 3.5 30 3.5 26.5C3.5 23 6 20.5 9 20.2C9 14 13.5 9.5 19 9.5C22.8 9.5 26 11.5 27.6 14.6C28.4 14.3 29.2 14.2 30 14.2C33.6 14.2 36.5 17.4 36.5 21.5V27C36.5 30.3 34 33 30.8 33Z', face: { x: 20.5, y: 23.5, gap: 11, top: 16 } },
  squircle: { en: 'Square', ar: 'مربّع', d: 'M20 5C31 5 35 9 35 20C35 31 31 35 20 35C9 35 5 31 5 20C5 9 9 5 20 5Z', face: { x: 20, y: 19, gap: 11, top: 11.5 } },
  kite: { en: 'Kite', ar: 'طائرة ورقية', d: 'M15.76 7.24Q20 3 24.24 7.24L32.76 15.76Q37 20 32.76 24.24L24.24 32.76Q20 37 15.76 32.76L7.24 24.24Q3 20 7.24 15.76Z', face: { x: 20, y: 19.5, gap: 10.5, top: 12 } },
  peak: { en: 'Peak', ar: 'قمّة', d: 'M17.03 9.71Q20 4.5 22.97 9.71L34.03 29.15Q36.5 33.5 31.5 33.5L8.5 33.5Q3.5 33.5 5.97 29.15Z', face: { x: 20, y: 25, gap: 9.5, top: 17.5 } },
};

/**
 * Tones: the palette's agent tones (web/lib/palette.ts), the same in both themes. The last two follow the
 * theme, for anyone who wants the agents in black and white like the rest.
 */
export const TONES: { id: string; en: string; ar: string; fill: string; eye: string; theme?: boolean }[] = [
  { id: 'graphite', en: 'Graphite', ar: 'رصاصي', fill: 'var(--agent-graphite)', eye: 'var(--agent-graphite-eye)' },
  { id: 'stone', en: 'Stone', ar: 'حجري', fill: 'var(--agent-stone)', eye: 'var(--agent-stone-eye)' },
  { id: 'sand', en: 'Sand', ar: 'رملي', fill: 'var(--agent-sand)', eye: 'var(--agent-sand-eye)' },
  { id: 'ochre', en: 'Ochre', ar: 'مغري', fill: 'var(--agent-ochre)', eye: 'var(--agent-ochre-eye)' },
  { id: 'clay', en: 'Clay', ar: 'طيني', fill: 'var(--agent-clay)', eye: 'var(--agent-clay-eye)' },
  { id: 'olive', en: 'Olive', ar: 'زيتوني', fill: 'var(--agent-olive)', eye: 'var(--agent-olive-eye)' },
  { id: 'moss', en: 'Moss', ar: 'طحلبي', fill: 'var(--agent-moss)', eye: 'var(--agent-moss-eye)' },
  { id: 'teal', en: 'Teal', ar: 'فيروزي', fill: 'var(--agent-teal)', eye: 'var(--agent-teal-eye)' },
  { id: 'slate', en: 'Slate blue', ar: 'أزرق أردوازي', fill: 'var(--agent-slate)', eye: 'var(--agent-slate-eye)' },
  { id: 'dusk', en: 'Dusk', ar: 'غسقي', fill: 'var(--agent-dusk)', eye: 'var(--agent-dusk-eye)' },
  { id: 'plum', en: 'Plum', ar: 'برقوقي', fill: 'var(--agent-plum)', eye: 'var(--agent-plum-eye)' },
  { id: 'mist', en: 'Mist', ar: 'ضبابي', fill: 'var(--agent-mist)', eye: 'var(--agent-mist-eye)' },
  { id: 'ink', en: 'Ink', ar: 'حبر', fill: 'var(--ink)', eye: 'var(--surface)', theme: true },
  { id: 'paper', en: 'Paper', ar: 'ورق', fill: 'var(--surface-3)', eye: 'var(--ink)', theme: true },
];

/** The faces a picture can wear: two rungs; with a rung for a mouth; with a spark above. */
export const FACES = ['rungs', 'mouth', 'spark'] as const;
export type Face = (typeof FACES)[number];

export interface Pic {
  shape: string;
  tone: string;
  face: Face;
}

const SHAPE_IDS = Object.keys(SHAPES);
const COLOURED = TONES.filter((x) => !x.theme);
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** A stored picture, or one chosen from the agent's id when it has none (or one this version does not know). */
export function readPic(pic: string | null | undefined, id: string): Pic {
  const [shape, tone, face] = (pic || '').split(':');
  if (SHAPES[shape] && TONES.some((x) => x.id === tone)) return { shape, tone, face: (FACES as readonly string[]).includes(face) ? (face as Face) : 'rungs' };
  const h = hash(id || 'agent');
  return { shape: SHAPE_IDS[h % SHAPE_IDS.length], tone: COLOURED[(h >>> 5) % COLOURED.length].id, face: 'rungs' };
}
export const writePic = (p: Pic) => (p.face === 'rungs' ? `${p.shape}:${p.tone}` : `${p.shape}:${p.tone}:${p.face}`);

/** The bars of the face in the 0–40 box. Small (18 px or less): thicker rungs, no mouth or spark, so they stay readable. */
function bars(shape: string, kind: Face, small: boolean) {
  const f = SHAPES[shape].face;
  const w = small ? 8.6 : 7.2;
  const h = small ? 4.8 : 3.8;
  const gap = small ? f.gap + 1 : f.gap;
  const bar = (part: string, cx: number, cy: number, bw: number, bh: number) => ({ part, x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh });
  const out = [bar('eye', f.x - gap / 2, f.y, w, h), bar('eye', f.x + gap / 2, f.y, w, h)];
  if (small) return out;
  if (kind === 'mouth') out.push(bar('mouth', f.x, f.y + 6.6, 5.4, 3));
  if (kind === 'spark') out.push(f.top ? bar('spark', f.x, f.top, 5, 3) : bar('spark', f.x, f.y + 6.6, 5, 3));
  return out;
}

/** working: the rungs scan slowly (still when the person asked for less motion). paused: faded. */
export function AgentPic({ pic, id, size = 22, working, paused, className, title }: { pic?: string | null; id: string; size?: number; working?: boolean; paused?: boolean; className?: string; title?: string }) {
  const p = readPic(pic, id);
  const tone = TONES.find((x) => x.id === p.tone)!;
  return (
    <svg className={cx('agent-pic', working && 'working', paused && 'paused', className)} width={size} height={size} viewBox="0 0 40 40" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path d={SHAPES[p.shape].d} fill={tone.fill} />
      <g className="agent-pic-face" fill={tone.eye}>
        {bars(p.shape, p.face, size <= 18).map((b, i) => (
          <rect key={i} className={b.part} x={b.x} y={b.y} width={b.w} height={b.h} rx={b.h / 2} />
        ))}
      </g>
    </svg>
  );
}
