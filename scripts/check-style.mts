// Style gate (stage 9D): the design keeps to its own scales.
//   1. Every corner size is a token (--r-2xs … --r-pill), 0, 50% or inherit: no corner in pixels.
//   2. Every screen width is one of the four: max-width 560, 720, 980 or 1120 (min-width one more), and the
//      one very wide rule at min-width 1500. Container queries are left alone.
//   3. Inline styles are held to a count per file (STYLE_MAX), so new ones go into a class instead; Settings
//      as a whole stays under 30. A file that has fewer than its count says so, to lower it.
//   4. Keyboard focus stays the outline from base.css: no :focus-visible rule swaps it for the soft field halo
//      var(--focus) (under 3:1, WCAG 1.4.11) or sets the outline to none (Windows high contrast drops shadows,
//      so nothing would show), except on the few elements that only take focus from script. Nor does one
//      draw its outline in a line colour (var(--accent-line), var(--line…)): those reach only about 2:1 too.
// Run: node --import tsx scripts/check-style.mts (--counts prints the current inline style counts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const errors: string[] = [];
let checks = 0;
const check = (ok: boolean, msg: string) => {
  checks++;
  if (!ok) errors.push(msg);
};
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (f === 'node_modules' ? [] : statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(join(root, 'web'));
const lineOf = (text: string, i: number) => text.slice(0, i).split('\n').length;

// 1 and 2: the style sheets.
const WIDTHS_MAX = new Set([560, 720, 980, 1120]);
const WIDTHS_MIN = new Set([561, 721, 981, 1121, 1500]);
for (const file of files.filter((f) => f.endsWith('.css'))) {
  const rel = relative(root, file);
  const css = readFileSync(file, 'utf8');
  if (!rel.endsWith('tokens.css'))
    for (const m of css.matchAll(/border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius:\s*([^;}]+)/g)) {
      const bad = m[1].match(/\d+(?:\.\d+)?px/);
      check(!bad, `${rel}:${lineOf(css, m.index!)} corner of ${bad?.[0]}: use a corner token (--r-2xs 4, --r-xs 8, --r-s 12, --r 16, --r-l 24, --r-pill)`);
    }
  for (const m of css.matchAll(/@media[^{]*?\((max|min)-width:\s*(\d+)px\)/g)) {
    const n = Number(m[2]);
    check((m[1] === 'max' ? WIDTHS_MAX : WIDTHS_MIN).has(n), `${rel}:${lineOf(css, m.index!)} screen width ${m[1]}-width ${n}px: use 560, 720, 980 or 1120`);
  }
}

// 4: keyboard focus. Comments are blanked first (keeping their line breaks); then each innermost rule is read
// as "selector { body }", which also finds the rules inside @media.
const SCRIPT_FOCUS_ONLY = new Set([
  'web/styles/base.css [role="dialog"]:focus-visible', // a dialog that focuses itself; its own shadow shows it
  'web/styles/shell.css .main:focus-visible, .page-head h1:focus-visible', // where focus lands after moving to a page
]);
for (const file of files.filter((f) => f.endsWith('.css'))) {
  const rel = relative(root, file);
  const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    if (!sel.includes(':focus-visible')) continue;
    const at = `${rel}:${lineOf(css, m.index! + m[0].length - m[0].trimStart().length)}`;
    check(!/var\(--focus\)/.test(m[2]), `${at} ${sel} uses the soft field halo var(--focus) for keyboard focus; it reaches only about 2:1. Keep the outline from base.css (move it with outline-offset if it is clipped)`);
    const none = /(?:^|;)\s*outline(?:-style)?\s*:\s*(?:none|0)\s*(?:!important\s*)?(?:;|$)|(?:^|;)\s*outline-width\s*:\s*0(?:px)?\s*(?:;|$)/.test(m[2]);
    check(!none || SCRIPT_FOCUS_ONLY.has(`${rel} ${sel}`), `${at} ${sel} removes the keyboard focus outline; Windows high contrast drops shadows, so nothing would show. Keep the outline from base.css (or use outline: 2px solid transparent beside your own ring)`);
    const faint = /(?:^|;)\s*outline(?:-color)?\s*:[^;]*var\(--(?:accent-line|line[\w-]*)\)/.test(m[2]);
    check(!faint, `${at} ${sel} draws the keyboard focus outline in a line colour; lines reach only about 2:1. Keep the outline from base.css`);
  }
}

// 3: inline styles in the pages.
const STYLE_MAX: Record<string, number> = {};
const counts: Record<string, number> = {};
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const n = (readFileSync(file, 'utf8').match(/style=\{\{/g) || []).length;
  if (n) counts[relative(root, file)] = n;
}
if (process.argv.includes('--counts')) {
  console.log(JSON.stringify(counts, null, 2));
  process.exit(0);
}
const LIMITS: Record<string, number> = JSON.parse(readFileSync(join(root, 'scripts/style-limits.json'), 'utf8'));
Object.assign(STYLE_MAX, LIMITS);
for (const [rel, n] of Object.entries(counts)) check(n <= (STYLE_MAX[rel] ?? 0), `${rel}: ${n} inline styles (at most ${STYLE_MAX[rel] ?? 0}); use a class (styles/base.css has small helpers)`);
const settings = Object.entries(counts).filter(([rel]) => rel.startsWith('web/pages/admin/')).reduce((s, [, n]) => s + n, 0);
check(settings < 30, `Settings has ${settings} inline styles; keep it under 30`);
const lower = Object.entries(STYLE_MAX).filter(([rel, n]) => (counts[rel] || 0) < n);

if (errors.length) {
  console.error(`check-style: ${errors.length} problem(s)\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-style: all ${checks} checks passed${lower.length ? ` (lower the limit for ${lower.map(([r]) => r).join(', ')})` : ''}`);
