// Colour gate for npm test: palette.css and the icon files match palette.ts, every text/background
// role pair reads (WCAG 2.2 AA) in both themes for every brand preset, no page hard-codes a colour
// literal, the few pages outside web/ use only palette colours, the spark stays rare, and no rule
// uses a token nobody defines.
// Run: node --import tsx scripts/check-colors.mts
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { paletteCss } from './gen-palette.mts';
import { faviconSvg, macIconSvg } from './gen-appicon.mts';
import { AGENT_TONES, BRAND_PRESETS, DEFAULT_BRAND, ICON_TILE, ROLES, SPARK_GLOW, avatarColors, contrast, primitives, resolveRoles, type Theme } from '../web/lib/palette.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const errors: string[] = [];
let checks = 0;
const check = (ok: boolean, msg: string) => {
  checks++;
  if (!ok) errors.push(msg);
};

// 1. The generated file is current.
check(readFileSync(join(root, 'web/styles/palette.css'), 'utf8') === paletteCss(), 'web/styles/palette.css is stale: run node --import tsx scripts/gen-palette.mts');
for (const [file, built] of [['web/public/favicon.svg', faviconSvg()], ['desktop/assets/icon.svg', macIconSvg()]] as const)
  check(readFileSync(join(root, file), 'utf8') === built, `${file} is stale: run node --import tsx scripts/gen-appicon.mts`);

// 2. Role pairs. Text needs 4.5:1; icons, dots and focus rings need 3:1 (WCAG 1.4.11). Solid danger
// fills always carry white text, so the text pair is what counts for them.
const TEXT: [string, string[]][] = [
  ['--ink', ['--paper', '--paper-2', '--surface', '--surface-2', '--surface-3']],
  ['--ink-2', ['--paper', '--paper-2', '--surface', '--surface-2', '--surface-3']],
  ['--ink-3', ['--paper', '--paper-2', '--surface', '--surface-2', '--surface-3']],
  ['--accent-ink', ['--accent']],
  ['--accent-text', ['--paper', '--surface', '--accent-soft']],
  ['--sullam-ink', ['--sullam']],
  ['--sullam-text', ['--paper', '--surface', '--surface-2', '--sullam-soft']],
  ['--spark-text', ['--paper', '--surface', '--surface-2', '--spark-soft']],
  ['--link', ['--paper', '--surface', '--surface-2']],
  ['--attention-ink', ['--surface', '--attention-soft']],
  ['--ok', ['--surface', '--ok-soft']],
  ['--danger', ['--surface', '--danger-soft']],
  ['--info', ['--surface', '--info-soft']],
  ['--on-solid', ['--danger-solid']],
];
const MARKS: [string, string[]][] = [
  ['--ink-4', ['--surface', '--paper']],
  ['--accent', ['--surface', '--paper']],
  ['--sullam', ['--surface', '--paper']],
  // The spark is a rung, a ring or a dot on any surface a control can sit on.
  ['--spark', ['--surface', '--paper', '--paper-2', '--surface-2', '--surface-3']],
];
// Status dots always sit beside a word, so they are decorative under 1.4.11.
const brands = [...new Set([DEFAULT_BRAND, ...BRAND_PRESETS.map((p) => p.hex)])];
for (const brand of brands)
  for (const theme of ['light', 'dark'] as Theme[]) {
    const r = resolveRoles(theme, brand);
    for (const [min, pairs] of [[4.5, TEXT], [3, MARKS]] as const)
      for (const [fg, bgs] of pairs)
        for (const bg of bgs) {
          const c = contrast(r[fg], r[bg]);
          check(c >= min, `${brand} ${theme}: ${fg} on ${bg} is ${c.toFixed(2)}:1 (needs ${min})`);
        }
    // The top rung on the black tile (icon, orb, sign-in). The tile is this step mixed towards black,
    // so the real pair is a little stronger than the one checked here.
    const p = primitives(theme, brand);
    const tile = p[theme === 'light' ? '--brand-12' : '--brand-1'];
    const glow = contrast(p['--spark-on-dark'], tile);
    check(glow >= 3, `${brand} ${theme}: --spark-on-dark on the brand tile is ${glow.toFixed(2)}:1 (needs 3)`);
  }
for (const a of avatarColors()) check(contrast('#ffffff', a) >= 4.5, `avatar ${a}: white initials only ${contrast('#ffffff', a).toFixed(2)}:1`);
for (const [id, x] of Object.entries(AGENT_TONES)) check(contrast(x.eye, x.fill) >= 3, `agent tone ${id}: its rungs only ${contrast(x.eye, x.fill).toFixed(2)}:1`);

// 3. No colour literals outside the palette layers. Masks may use #000 (it is an alpha, not a colour).
// Comments are left out: an issue number such as "(#791)" in a comment is not a colour (#983).
const ALLOWED = new Set(['web/styles/palette.css', 'web/styles/tokens.css', 'web/lib/palette.ts']);
const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;
const blank = (text: string, ranges: [number, number][]) => {
  const out = text.split('');
  for (const [from, to] of ranges) for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' ';
  return out.join('');
};
// The text with every comment turned to spaces, so line and column numbers stay. TypeScript's own
// parser finds the comments in .ts and .tsx, so a "//" in a string, a template or a regex is not one.
function withoutComments(text: string, file: string): string {
  if (file.endsWith('.css')) return blank(text, [...text.matchAll(/\/\*[\s\S]*?(?:\*\/|$)/g)].map((m) => [m.index, m.index + m[0].length]));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const ranges = new Map<number, number>();
  const visit = (node: ts.Node) => {
    for (const r of ts.getLeadingCommentRanges(text, node.pos) || []) ranges.set(r.pos, r.end);
    // A JSX child of {/* … */} holds nothing but its comment, and no token stands after it.
    if (ts.isJsxExpression(node) && !node.expression) ranges.set(node.pos, node.end);
    node.getChildren(source).forEach(visit);
  };
  visit(source);
  for (const r of ts.getTrailingCommentRanges(text, source.endOfFileToken.pos) || []) ranges.set(r.pos, r.end);
  return blank(text, [...ranges]);
}
function colourLiterals(text: string, file: string): { line: number; literal: string }[] {
  const found: { line: number; literal: string }[] = [];
  withoutComments(text, file)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(LITERAL)) {
        if (/mask/.test(line) && /^#0{3}(0{3})?$/.test(m[0])) continue;
        found.push({ line: i + 1, literal: m[0] });
      }
    });
  return found;
}
// The finder itself, on lines made up here: what a comment says is not counted, the same text in a rule is.
const literals = (text: string, file: string) => colourLiterals(text, file).map((f) => `${f.line}:${f.literal}`).join(' ');
const SAMPLES: [string, string, string][] = [
  ['// fixes (#791)\nconst a = 1;', 'x.ts', ''],
  ['/** The badge (#1234), see #983. */\nexport const a = 1; // was #fff', 'x.ts', ''],
  ["const c = '#791'; // #983", 'x.ts', '1:#791'],
  ["const u = 'https://example.org/#abc'; const r = /\\/\\//; const c = '#fff';", 'x.ts', '1:#abc 1:#fff'],
  ['const t = `// not a comment ${1} #fafafa`;', 'x.ts', '1:#fafafa'],
  ['<div>{/* #983 */}<b style={{ color: "#791" }} /></div>', 'x.tsx', '1:#791'],
  ['/* the ring (#791)\n   spans two lines */\n.a { color: #791 }', 'x.css', '3:#791'],
  ['.a { background: rgba(0, 0, 0, .2) } /* rgba( in a comment */', 'x.css', '1:rgba('],
];
for (const [text, file, want] of SAMPLES) check(literals(text, file) === want, `colour finder on ${JSON.stringify(text)} (${file}): found "${literals(text, file)}", expected "${want}"`);
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
for (const file of walk(join(root, 'web')).filter((f) => /\.(css|tsx|ts)$/.test(f))) {
  const rel = relative(root, file);
  if (ALLOWED.has(rel)) continue;
  for (const { line, literal } of colourLiterals(readFileSync(file, 'utf8'), rel)) check(false, `${rel}:${line}: colour literal ${literal} (use a role from palette.css)`);
  checks++;
}

// 4. The pages drawn outside web/ (before the app loads, or on someone else's site) cannot use the
// tokens, so they carry copies. Every colour in them must be one the default palette produces.
const KNOWN = new Set<string>(['#fff', '#ffffff', '#000', '#000000', '#00000000', SPARK_GLOW, ...ICON_TILE]);
for (const theme of ['light', 'dark'] as Theme[]) for (const v of Object.values(primitives(theme))) KNOWN.add(v);
for (const set of [ROLES.common, ROLES.light, ROLES.dark]) for (const v of Object.values(set)) if (v.startsWith('#')) KNOWN.add(v);
const COPIES = ['desktop/welcome.html', 'desktop/panel.html', 'desktop/main.mjs', 'server/embed.ts', 'server/accounts/index.ts', 'web/index.html', 'web/public/manifest.json'];
const HEX_IN_COPY = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g;
const TINTED_ALPHA = /\brgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g;
for (const rel of COPIES) {
  let text = '';
  try {
    text = readFileSync(join(root, rel), 'utf8');
  } catch {
    continue; // not every file exists on every branch
  }
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(HEX_IN_COPY)) check(KNOWN.has(m[0].toLowerCase()), `${rel}:${i + 1}: ${m[0]} is not a palette colour (see web/lib/palette.ts)`);
    // A shadow or a veil is black or white with an alpha; anything else is a colour in disguise.
    for (const m of line.matchAll(TINTED_ALPHA)) check(new Set([m[1], m[2], m[3]]).size === 1 && ['0', '255'].includes(m[1]), `${rel}:${i + 1}: ${m[0]}…) is a tinted alpha (use black or white)`);
  });
  checks++;
}

// 5. The spark is one small accent. Each stylesheet may use it only as often as it does today; a new
// use means raising its number here on purpose, with a reason a reviewer can read. The black tile's
// own rung (--spark-on-dark) and the tokens built from it are not counted.
const SPARK_BUDGET: Record<string, number> = {
  'web/styles/base.css': 1, // the keyboard focus ring
  'web/styles/components.css': 2, // the live dot; the top rung of the autonomy ladder
  'web/styles/shell.css': 2, // the sidebar dot while an agent works; the wash behind the orb
  'web/agent/agent.css': 2, // the step that is running now (ring and its tint)
  'web/pages/agent/agent.css': 1, // the pulse beside a running task
  'web/pages/desks/desks.css': 1, // the shimmer on the step in progress
  'web/pages/home/briefing.css': 3, // the tracking light and its halo; the ring on an armed approval
  'web/pages/home/home.css': 3, // the live icon on a home pill and on "jump to live"; the ring turning around a working agent on the phone's home
};
const SPARK_USE = /var\(--spark(?:-soft|-line|-text)?\)/g;
// 6. Every token a rule uses is defined somewhere (a use with a fallback is allowed to be optional).
const defined = new Set<string>();
const used: [string, number, string][] = [];
const webFiles = walk(join(root, 'web')).filter((f) => /\.(css|tsx|ts)$/.test(f));
for (const file of webFiles) {
  const rel = relative(root, file);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)) defined.add(m[1]);
  for (const m of text.matchAll(/['"`](--[a-zA-Z][\w-]*)['"`]/g)) defined.add(m[1]); // set from script: style objects and setProperty
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/var\((--[a-zA-Z][\w-]*)\s*\)/g)) used.push([rel, i + 1, m[1]]);
  });
  if (!rel.endsWith('.css') || ALLOWED.has(rel)) continue;
  const n = [...text.matchAll(SPARK_USE)].length;
  const max = SPARK_BUDGET[rel] || 0;
  check(n <= max, `${rel}: uses the spark ${n} time(s), its budget is ${max}. The spark is a rung, a ring or something moving; raise SPARK_BUDGET in scripts/check-colors.mts only for one of those.`);
}
for (const k of Object.keys(primitives('light'))) defined.add(k);
for (const [rel, line, name] of used) check(defined.has(name), `${rel}:${line}: var(${name}) is never defined`);

// --report prints the table in docs/DESIGN_SYSTEM.md §5 for the default look, so its numbers are never typed by hand.
if (process.argv.includes('--report')) {
  const [l, d] = (['light', 'dark'] as Theme[]).map((t) => ({ ...resolveRoles(t), ...primitives(t) }));
  const rows: [string, string, string, number][] = [
    ['ink on paper', '--ink', '--paper', 7],
    ['ink-3 on surface-3 (faintest text on the darkest card)', '--ink-3', '--surface-3', 4.5],
    ['ink-4 on surface (icons)', '--ink-4', '--surface', 3],
    ['accent-ink on accent (primary button)', '--accent-ink', '--accent', 4.5],
    ['sullam-ink on sullam (what Sullam did)', '--sullam-ink', '--sullam', 4.5],
    ['spark on surface (a rung, a ring, a dot)', '--spark', '--surface', 3],
    ['spark on surface-3 (the tightest pair)', '--spark', '--surface-3', 3],
    ['spark-text on spark-soft', '--spark-text', '--spark-soft', 4.5],
    ['attention-ink on attention-soft', '--attention-ink', '--attention-soft', 4.5],
    ['ok on ok-soft', '--ok', '--ok-soft', 4.5],
    ['danger on danger-soft', '--danger', '--danger-soft', 4.5],
    ['info on info-soft', '--info', '--info-soft', 4.5],
    ['white on danger-solid', '--on-solid', '--danger-solid', 4.5],
  ];
  console.log(`| Pair | Light | Dark | Minimum |\n|---|---|---|---|`);
  for (const [label, fg, bg, min] of rows) console.log(`| ${label} | ${contrast(l[fg], l[bg]).toFixed(2)} | ${contrast(d[fg], d[bg]).toFixed(2)} | ${min} |`);
  console.log(`| the spark on the black tile (icon, orb, sign-in) | ${contrast(SPARK_GLOW, ICON_TILE[0]).toFixed(2)} | ${contrast(SPARK_GLOW, ICON_TILE[0]).toFixed(2)} | 3 |`);
}

if (errors.length) {
  console.error(`check-colors: ${errors.length} problem(s)\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-colors: all ${checks} checks passed (${brands.length} brands × 2 themes)`);
