// Sullam colour engine. One brand colour in, two themes out.
// Scales are built in OKLCH so equal steps look equally far apart, then mapped back into sRGB.
// The frame is true neutral (ChatGPT, Linear and Vercel style) and so is Sullam's own identity: ink.
// Sullam's own look is black, white and grey. What is alive (the top rung of the ladder, Sullam's
// presence, keyboard focus) is marked by ink at full strength, not by a colour; red is kept for what
// has stopped, failed or is about to be destroyed. A client's brand colour, when one is set, replaces
// the identity and the spark with its own hue.
// Shared by the browser (tenant branding), scripts/gen-palette.mts (writes web/styles/palette.css)
// and scripts/check-colors.mts (the contrast gate in npm test). See docs/DESIGN_SYSTEM.md.

export type Theme = 'light' | 'dark';
export interface Oklch { l: number; c: number; h: number }

export const DEFAULT_BRAND = '#191919';
const HEX = /^#[0-9a-fA-F]{6}$/;
export const isHex = (s: unknown): s is string => typeof s === 'string' && HEX.test(s);

// ---------- conversions ----------
const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGam = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

export function hexToOklch(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.hypot(A, B), h: h < 0 ? h + 360 : h };
}

function oklchToLinear({ l: L, c, h }: Oklch): [number, number, number] {
  const A = c * Math.cos((h * Math.PI) / 180);
  const B = c * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (rgb: number[]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** OKLCH → #rrggbb. Out-of-gamut colours keep their lightness and hue and lose chroma. */
export function oklchToHex(o: Oklch): string {
  let col = { ...o, l: Math.min(1, Math.max(0, o.l)) };
  if (!inGamut(oklchToLinear(col))) {
    let lo = 0;
    let hi = col.c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear({ ...col, c: mid }))) lo = mid;
      else hi = mid;
    }
    col = { ...col, c: lo };
  }
  return '#' + oklchToLinear(col).map((v) => Math.round(Math.min(1, Math.max(0, toGam(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, '0')).join('');
}

/** WCAG 2 relative luminance and contrast ratio. */
export function luminance(hex: string) {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// ---------- scales ----------
// Twelve steps per hue, in the Radix order: 1–2 app backgrounds, 3–5 component backgrounds,
// 6–8 borders, 9–10 solid fills, 11–12 text. Lightness is fixed per step so every hue lines up.
const LIGHT_L = [0.988, 0.975, 0.962, 0.948, 0.93, 0.908, 0.868, 0.78, 0.64, 0.51, 0.405, 0.215];
const DARK_L = [0.19, 0.212, 0.238, 0.258, 0.28, 0.31, 0.355, 0.435, 0.565, 0.705, 0.825, 0.95];
// True neutrals: no tint, so the brand never muddies the frame and photos and documents look right.
const GRAY_C = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const HUE_LIGHT_L = [0.985, 0.968, 0.94, 0.912, 0.88, 0.835, 0.765, 0.68];
const HUE_DARK_L = [0.205, 0.23, 0.27, 0.3, 0.335, 0.385, 0.455, 0.55];
const TINT_K = [0.1, 0.2, 0.36, 0.5, 0.64, 0.8, 0.93, 1.0];
const TINT_CAP = [0.012, 0.022, 0.036, 0.048, 0.06, 0.075, 0.095, 0.12];

/** Below this chroma a brand has no hue to speak of: it is ink, and the spark carries the colour. */
export const NEUTRAL_C = 0.02;
export const isNeutral = (o: Oklch) => o.c < NEUTRAL_C;

/** The neutral scale. The hue is kept in the signature so a client could add a faint tint later. */
export function grayScale(hue: number, theme: Theme): string[] {
  const L = theme === 'light' ? LIGHT_L : DARK_L;
  return L.map((l, i) => oklchToHex({ l, c: GRAY_C[i], h: hue }));
}

/**
 * A twelve-step scale for one hue. In the light theme step 9 is the colour itself (the brand
 * stays exactly the brand); in the dark theme it is lifted so it reads on dark surfaces.
 * Step 11 is always dark/light enough for body text.
 */
export function hueScale(anchor: Oklch, theme: Theme, opts: { pin?: string } = {}): string[] {
  const { c, h } = anchor;
  const tints = (theme === 'light' ? HUE_LIGHT_L : HUE_DARK_L).map((l, i) => oklchToHex({ l, c: Math.min(c * TINT_K[i] * (theme === 'dark' ? 0.9 : 1), TINT_CAP[i]), h }));
  if (theme === 'light') {
    const s9 = opts.pin || oklchToHex(anchor);
    const l9 = hexToOklch(s9).l;
    return [
      ...tints,
      s9,
      // The hover step is darker, except on a near-black ink, which has nowhere darker to go and lightens.
      oklchToHex({ l: isNeutral(anchor) && l9 < 0.3 ? 0.3 : Math.max(0.2, l9 - 0.05), c, h }),
      oklchToHex({ l: Math.min(l9, 0.47), c: c * 0.95, h }),
      oklchToHex({ l: 0.28, c: c * 0.7, h }),
    ];
  }
  // A neutral brand (ink) is the text colour itself on dark surfaces, so what Sullam did reads as
  // firmly as a primary button; anything else is lifted enough to read on dark surfaces.
  if (isNeutral(anchor)) return [...tints, ...[0.95, 0.88, 0.95, 0.97].map((l) => oklchToHex({ l, c: 0, h }))];
  const cs = Math.min(Math.max(c * 1.2, 0.06), 0.16);
  return [...tints, oklchToHex({ l: 0.72, c: cs, h }), oklchToHex({ l: 0.77, c: cs * 0.95, h }), oklchToHex({ l: 0.8, c: cs * 0.85, h }), oklchToHex({ l: 0.93, c: cs * 0.35, h })];
}

/**
 * The spark: what marks "alive" (the top rung of the ladder, Sullam's presence, what is running now,
 * keyboard focus). Sullam's own look is black, white and grey, so its spark has no hue: it is ink at
 * full strength, the darkest ink on paper and pure white on the black tile. A client's brand colour,
 * when one is set, is its own spark.
 */
export const SPARK_GLOW = '#ffffff';
/** The app icon's black tile, top to bottom. The orb and the welcome window draw the same tile. */
export const ICON_TILE = ['#1f1f1f', '#0a0a0a'] as const;
export function sparkScale(theme: Theme, hue = 0): string[] {
  const g = grayScale(hue, theme);
  const s = [...g];
  // The solid mark (9, 10) is the strongest ink; the soft fill (3), the line (6) and the text (11, 12) are the greys' own.
  s[8] = g[11];
  s[9] = g[10];
  return s;
}

/** The emergency-stop red: one fill for both themes, always with white text. */
export const DANGER_SOLID = oklchToHex({ l: 0.5, c: 0.18, h: 27 });

/**
 * The one status hue. Red means stopped, failed, overdue or about to be destroyed, and nothing else;
 * it is the same for every client. Done, waiting and "for your information" have no colour of their
 * own: they are told apart by their words and icons, in greys (ROLES below).
 */
export const STATUS = {
  red: { l: 0.53, c: 0.19, h: 27 },
} satisfies Record<string, Oklch>;

const scaleVars = (name: string, s: string[]) => Object.fromEntries(s.map((v, i) => [`--${name}-${i + 1}`, v]));

/** Text colour to put on a solid fill: white when it reads, otherwise the darkest grey. */
export function onSolid(fill: string, dark: string) {
  return contrast('#ffffff', fill) >= 4.5 ? '#ffffff' : dark;
}

/**
 * Brand-dependent primitives for one theme: the brand scale, the neutrals, the ink on the brand and
 * the spark. With Sullam's own ink the spark is amber; a client's colour is its own spark, so a
 * branded installation still shows exactly one colour.
 */
export function brandVars(brand: string, theme: Theme): Record<string, string> {
  const b = isHex(brand) ? brand.toLowerCase() : DEFAULT_BRAND;
  const o = hexToOklch(b);
  const gray = grayScale(o.h, theme);
  const scale = hueScale(o, theme, { pin: theme === 'light' ? b : undefined });
  const ink = isNeutral(o);
  return {
    ...scaleVars('gray', gray),
    ...scaleVars('brand', scale),
    '--brand-on': onSolid(scale[8], gray[theme === 'light' ? 11 : 0]),
    ...scaleVars('spark', ink ? sparkScale(theme, o.h) : scale),
    '--spark-on-dark': ink ? SPARK_GLOW : scale[theme === 'light' ? 6 : 8],
    // The soft light at the top of the black tile: a grey lift for ink, the brand itself for a colour.
    '--brand-deep-wash': ink ? oklchToHex({ l: 0.34, c: 0, h: o.h }) : scale[8],
  };
}

/** Status primitives for one theme (do not depend on the brand). */
export function statusVars(theme: Theme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, o] of Object.entries(STATUS)) Object.assign(out, scaleVars(name, hueScale(o, theme)));
  return out;
}

/** Eight avatar greys, dark enough for white initials. People are told apart by their initials and names, not by a colour. */
export function avatarColors(): string[] {
  return [0.3, 0.46, 0.36, 0.52, 0.4, 0.26, 0.49, 0.33].map((l) => oklchToHex({ l, c: 0, h: 0 }));
}

/**
 * The tones of an agent's picture (web/ui/agent-pic.tsx), the same in both themes, each with the colour
 * its rungs take on it (at least 3:1). Muted and earthy, none near the red that means stopped or failed:
 * they tell the agents apart and say nothing about state. The one use of hue outside red, and only there.
 */
export const AGENT_TONES: Record<string, { fill: string; eye: string }> = {
  graphite: { fill: '#4b4d50', eye: '#f6f5f1' },
  stone: { fill: '#a9a49b', eye: '#22211f' },
  sand: { fill: '#d9c8a5', eye: '#2b2620' },
  ochre: { fill: '#bc8d43', eye: '#231d14' },
  clay: { fill: '#9c6b4e', eye: '#fbf7f2' },
  olive: { fill: '#77754a', eye: '#f8f6ee' },
  moss: { fill: '#5b7656', eye: '#f4f7f1' },
  teal: { fill: '#3d716d', eye: '#f1f7f6' },
  slate: { fill: '#566c8a', eye: '#f3f5f9' },
  dusk: { fill: '#4b4d78', eye: '#f3f3fa' },
  plum: { fill: '#775270', eye: '#faf4f8' },
  mist: { fill: '#c6ccd0', eye: '#1f2326' },
};

// ---------- roles ----------
// The semantic layer the components use. Names are stable; values point at scale steps.
// A value is either a primitive name ("gray-2" → var(--gray-2)) or a literal colour.
export const ROLES: { common: Record<string, string>; light: Record<string, string>; dark: Record<string, string> } = {
  common: {
    '--ink': 'gray-12', '--ink-2': 'gray-11', '--ink-3': 'gray-10', '--ink-4': 'gray-9',
    '--line': 'gray-6', '--line-2': 'gray-7', '--line-3': 'gray-8',
    // Controls: primary buttons, switches, selected tabs and counters are ink, never the brand.
    '--accent': 'gray-12', '--accent-2': 'gray-11', '--accent-line': 'gray-8',
    '--accent-text': 'gray-12', '--accent-strong': 'gray-12',
    // Identity: the logo, Sullam's presence, its drafts and actions, citations and the autonomy ladder.
    '--sullam': 'brand-9', '--sullam-2': 'brand-10', '--sullam-soft': 'brand-3', '--sullam-line': 'brand-6',
    '--sullam-text': 'brand-11', '--sullam-ink': 'brand-on',
    // Alive: the top rung of the ladder, Sullam's presence, what is running now and keyboard focus.
    // There is no ink-on-spark role on purpose: nothing is ever filled with it and written on.
    '--spark': 'spark-9', '--spark-soft': 'spark-3', '--spark-line': 'spark-6', '--spark-text': 'spark-11',
    // A link is ink with an underline (styles/base.css). Waiting, done and "for your information" are greys:
    // waiting is the strongest, because it is the one that asks for the person.
    '--link': 'gray-12',
    '--attention': 'gray-12', '--attention-line': 'gray-9', '--attention-ink': 'gray-12',
    '--ok': 'gray-11', '--ok-line': 'gray-7',
    '--danger-line': 'red-6', '--danger-solid': 'red-solid',
    '--info-line': 'gray-7',
    '--on-solid': '#ffffff',
  },
  light: {
    '--paper': 'gray-1', '--paper-2': 'gray-2', '--surface': '#ffffff', '--surface-2': 'gray-2', '--surface-3': 'gray-4',
    '--accent-soft': 'gray-4', '--accent-ink': '#ffffff', '--danger': 'red-11', '--info': 'gray-11',
    // Status tints are a hint, not a wash.
    '--attention-soft': 'gray-4', '--ok-soft': 'gray-3', '--danger-soft': 'red-2', '--info-soft': 'gray-3',
  },
  dark: {
    '--paper': 'gray-2', '--paper-2': 'gray-1', '--surface': 'gray-3', '--surface-2': 'gray-4', '--surface-3': 'gray-5',
    '--accent-soft': 'gray-5', '--accent-ink': 'gray-1', '--danger': 'red-10', '--info': 'gray-11',
    '--attention-soft': 'gray-6', '--ok-soft': 'gray-5', '--danger-soft': 'red-3', '--info-soft': 'gray-5',
  },
};

/** Every primitive for one theme and brand: --gray-*, --brand-*, --spark-*, --red-*. */
export function primitives(theme: Theme, brand = DEFAULT_BRAND): Record<string, string> {
  return { ...brandVars(brand, theme), ...statusVars(theme), '--red-solid': DANGER_SOLID };
}

/** Resolve every role to a hex for one theme and brand (used by the contrast gate and previews). */
export function resolveRoles(theme: Theme, brand = DEFAULT_BRAND): Record<string, string> {
  const p = primitives(theme, brand);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...ROLES.common, ...ROLES[theme] })) out[k] = v.startsWith('#') ? v : p[`--${v}`];
  return out;
}

/** Brand presets offered in Settings → Branding. Ink on each is picked by onSolid(), so all reach 4.5:1. */
export const BRAND_PRESETS = [
  { hex: '#191919', en: 'Sullam ink', ar: 'حبر سُلّم' },
  { hex: '#127c82', en: 'Lagoon (classic Sullam)', ar: 'فيروزي (سُلّم الأول)' },
  { hex: '#1f4e79', en: 'Civic blue', ar: 'أزرق مدني' },
  { hex: '#2f5d3a', en: 'Palm green', ar: 'أخضر النخيل' },
  { hex: '#6b2c3e', en: 'Maroon', ar: 'عنابي' },
  { hex: '#4a3b7a', en: 'Indigo', ar: 'نيلي' },
  { hex: '#3d4a57', en: 'Slate', ar: 'أردوازي' },
  { hex: '#92722a', en: 'Gold (AE Gold 600)', ar: 'ذهبي (AE Gold 600)' },
];

/** Inline variables that re-skin the app (or one preview) for a client's brand colour. */
export function brandStyle(brand: string, theme: Theme): Record<string, string> {
  return brandVars(brand, theme);
}
