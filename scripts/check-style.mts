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
//   5. Text that may be in the other language gets lang beside dir (WCAG 3.1.2), so a screen reader reads it
//      in the right voice: textLang() gives both, and no page works out dir from isArabic() alone.
//   6. Icons that point along the line (MIRROR in web/ui/icon-set.ts: arrows, chevrons, sign in and out, send,
//      side panels) are turned round in right to left by Icon itself, so no page writes flip-rtl on one by hand.
// Run: node --import tsx scripts/check-style.mts (--counts prints the current inline style counts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { textLang } from '../web/lib/i18n.tsx';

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

// 5: lang beside dir. First the helper itself, then every page: a dir={…} worked out from isArabic() has no
// lang, so it must be {...textLang(text)} instead.
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
check(same(textLang('ما الرسوم المطلوبة لرخصة البناء؟'), { dir: 'rtl', lang: 'ar' }), 'textLang: an Arabic question is not rtl and ar');
check(same(textLang('What does a building permit cost?'), { dir: 'ltr', lang: 'en' }), 'textLang: an English question is not ltr and en');
check(same(textLang('Summarise the رخصة البناء file in English please'), { dir: 'ltr', lang: 'en' }), 'textLang: mostly English with an Arabic name is not ltr and en');
check(same(textLang('لخّص ملف PDF الخاص بالرخصة'), { dir: 'rtl', lang: 'ar' }), 'textLang: mostly Arabic with PDF in it is not rtl and ar');
check(same(textLang('12,500 — 2026'), { dir: 'ltr' }) && same(textLang('12,500', 'rtl'), { dir: 'rtl' }) && same(textLang(''), { dir: 'ltr' }), 'textLang: a text with no letters must keep the language around it and take the direction given');
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const rel = relative(root, file);
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/\bdir=\{/g)) {
    // The expression runs to the brace that closes this one.
    let depth = 1;
    let i = m.index! + m[0].length;
    for (; i < src.length && depth; i++) depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
    const expr = src.slice(m.index! + m[0].length, i - 1);
    check(!/\bisArabic\(/.test(expr), `${rel}:${lineOf(src, m.index!)} dir is worked out from isArabic() with no lang beside it, so a screen reader reads it in the page's voice: use {...textLang(text)} (web/lib/i18n.tsx)`);
  }
}

// 6: no hand-written flip-rtl on an icon in MIRROR. First the finder itself, then every page. Each <Icon …> tag
// runs to the > outside every {…}; it is flagged when it says flip-rtl and names an icon in MIRROR.
const iconSet = readFileSync(join(root, 'web/ui/icon-set.ts'), 'utf8');
const MIRROR = new Set([...(iconSet.match(/export const MIRROR\b[^[]*\[([^\]]*)\]/)?.[1] || '').matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]));
check(['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right', 'corner-down-right', 'log-in', 'log-out', 'panel-left'].every((n) => MIRROR.has(n)), 'icons: MIRROR in web/ui/icon-set.ts is missing or leaves out an arrow; run scripts/gen-icons.mts');
const handFlips = (src: string) => {
  const found: { at: number; name: string }[] = [];
  for (const m of src.matchAll(/<Icon\b/g)) {
    let depth = 0;
    let i = m.index! + m[0].length;
    for (; i < src.length && !(src[i] === '>' && !depth); i++) depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
    const tag = src.slice(m.index!, i);
    const name = /\bflip-rtl\b/.test(tag) && [...tag.matchAll(/['"]([a-z0-9-]+)['"]/g)].map((n) => n[1]).find((n) => MIRROR.has(n));
    if (name) found.push({ at: m.index!, name });
  }
  return found;
};
check(handFlips('<Icon name="arrow-right" size={12} className="flip-rtl muted" />').length === 1, 'icons: a hand-written flip-rtl on arrow-right is not found');
check(handFlips(`<Icon name={open ? 'chevron-down' : 'chevron-right'} className={open ? undefined : 'flip-rtl'} />`).length === 1, 'icons: a hand-written flip-rtl on a chevron chosen in the tag is not found');
check(handFlips(`<Icon name="play" className="flip-rtl" /><Icon name="arrow-right" /><Icon name="corner-down-right" mirror={false} /><Icon name="log-in" onClick={() => go(a > b)} />`).length === 0, 'icons: a flip-rtl on an icon outside MIRROR, or an icon with no flip-rtl, is flagged');
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const rel = relative(root, file);
  const src = readFileSync(file, 'utf8');
  for (const f of handFlips(src)) check(false, `${rel}:${lineOf(src, f.at)} flip-rtl written by hand on “${f.name}”: Icon turns the icons in MIRROR (web/ui/icon-set.ts) round in right to left by itself, so take the class away (mirror={false} keeps one as drawn, beside text with its own direction)`);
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
