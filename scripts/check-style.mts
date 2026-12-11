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
//   6. A live region (role status, alert or log, or aria-live other than off) holds no clock (Elapsed, Clock) and
//      not the model's thinking as it streams: a screen reader would read it out over and over (#273).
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

// 6: live regions stay calm. A region (role status, alert or log, or aria-live other than off) is read out each
// time its text changes, so a clock or the model's thinking as it streams inside one talks over the person
// without end. Each region's markup is searched, with the JSX it pulls in from the same file: a const it
// shows ({line}) and a component defined there (<WorkChip />), a few levels deep.
const TICKING = /<(?:Elapsed|Clock)\b/;
const LIVE_ATTR = /\b(?:role=(?:"(?:status|alert|log)"|\{[^}]*'(?:status|alert|log)'[^}]*\})|aria-live=(?:"(?:polite|assertive)"|\{))/;
/** From an opening quote, brace or bracket at i, the index just past what it closes (strings are skipped). */
const skip = (src: string, i: number): number => {
  const q = src[i];
  if (q === '"' || q === "'" || q === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === q) return j + 1;
    }
    return src.length;
  }
  const close = ({ '(': ')', '{': '}', '[': ']' } as Record<string, string>)[q];
  let j = i + 1;
  while (j < src.length && src[j] !== close) j = '"\'`({['.includes(src[j]) ? skip(src, j) : j + 1;
  return j + 1;
};
/** The opening tag that starts at i (at "<"): where it ends and whether it closes itself. */
const tagAt = (src: string, i: number) => {
  let j = i + 1;
  while (j < src.length && src[j] !== '>') j = '"\'{'.includes(src[j]) ? skip(src, j) : j + 1;
  return { end: j + 1, self: src[j - 1] === '/' };
};
/** The whole element that opens at i, up to its closing tag. */
const elementAt = (src: string, i: number, name: string) => {
  const open = tagAt(src, i);
  if (open.self) return src.slice(i, open.end);
  let depth = 1;
  const re = new RegExp(`<(/?)${name.replace('.', '\\.')}(?![\\w.])`, 'g');
  re.lastIndex = open.end;
  for (let m: RegExpExecArray | null; (m = re.exec(src)); ) {
    if (m[1]) depth--;
    else if (!tagAt(src, m.index).self) depth++;
    if (!depth) return src.slice(i, src.indexOf('>', m.index) + 1);
    re.lastIndex = m[1] ? m.index + 2 : tagAt(src, m.index).end;
  }
  return src.slice(i);
};
/** The text of a const or component of this name defined in the file, if any. */
const defined = (src: string, name: string) => {
  const m = new RegExp(`(?:const|let)\\s+${name}\\s*(?::[^=;\\n]+)?=\\s*|function\\s+${name}\\s*(?=\\()`).exec(src);
  if (!m) return '';
  let j = m.index + m[0].length;
  if (src.startsWith('function', m.index)) {
    j = skip(src, j); // the parameters
    while (j < src.length && src[j] !== '{') j = src[j] === '(' ? skip(src, j) : j + 1; // a return type
    return src.slice(j, skip(src, j));
  }
  const start = j;
  while (j < src.length && src[j] !== ';' && src[j] !== '\n') j = '"\'`({['.includes(src[j]) ? skip(src, j) : j + 1;
  return src.slice(start, j);
};
/** The region's markup with what it pulls in from the same file, searched for a clock or the live thought. */
const restless = (src: string, region: string, thoughts: string[], depth = 0, seen = new Set<string>()): string => {
  if (TICKING.test(region)) return 'a clock (Elapsed or Clock)';
  for (const name of thoughts) if (new RegExp(`\\{\\s*${name}\\s*\\}`).test(region)) return `the model's thinking as it streams ({${name}})`;
  if (depth >= 3) return '';
  const names = new Set([...region.matchAll(/\{\s*([a-z]\w*)\s*\}/g)].map((m) => m[1]).concat([...region.matchAll(/<([A-Z]\w*)\b/g)].map((m) => m[1])));
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const why = restless(src, defined(src, name), thoughts, depth + 1, seen);
    if (why) return why;
  }
  return '';
};
/** Every live region in a file: its line, and what restless thing it holds ('' for none). */
const liveRegions = (src: string) => {
  const thoughts = [...src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*useLiveThought\(/g)].map((m) => m[1]);
  const found: { line: number; why: string }[] = [];
  for (const m of src.matchAll(/<([A-Za-z][\w.]*)(?=[\s>/])/g)) {
    const tag = src.slice(m.index!, tagAt(src, m.index!).end);
    if (!LIVE_ATTR.test(tag) || /aria-live="off"/.test(tag)) continue;
    found.push({ line: lineOf(src, m.index!), why: restless(src, elementAt(src, m.index!, m[1]), thoughts) });
  }
  return found;
};
const restlessRegions = (src: string) => liveRegions(src).filter((r) => r.why);
// First the search itself, on the shapes it must catch and the ones it must let be.
const before = `const thought = useLiveThought(liveText, id);
  const line = (
    <>
      <span className="chat-work-label">{label}</span>
      {active && <span className="chat-work-more">· <Elapsed from={job.started_at} /></span>}
    </>
  );
  return <span className="chat-work-line" role={active ? 'status' : undefined}>{line}</span>;`;
check(restlessRegions(before).length === 1, 'live regions: a clock reached through {line} inside a role={… \'status\' …} region is not found');
check(restlessRegions('const thought = useLiveThought(l, id);\nreturn <p aria-live="polite">{thought}</p>;').length === 1, 'live regions: the live thought shown in an aria-live region is not found');
check(restlessRegions('function Tick() {\n  return <b><Clock from={1} /></b>;\n}\nreturn <div role="status" aria-live="polite"><Tick /></div>;').length === 1, 'live regions: a clock inside a component of the same file is not found');
check(restlessRegions('return <span className="w"><span role="status">{said}</span> · <Elapsed from={a} /></span>;').length === 0, 'live regions: a clock beside a region, outside it, is taken for one inside');
check(restlessRegions('return <div aria-live="off"><Clock from={a} /></div>;').length === 0, 'live regions: aria-live="off" is taken for a live region');
check(restlessRegions('return <div role="status"><div role="status">x</div></div>;\nconst y = <Elapsed from={a} />;').length === 0, 'live regions: a region nested in one of the same tag runs past its own end');
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const rel = relative(root, file);
  for (const { line, why } of liveRegions(readFileSync(file, 'utf8')))
    check(!why, `${rel}:${line} a live region holds ${why}; it would be read out over and over. Keep only the state in the region and show the rest beside it, outside it (as CallBar does with its clock)`);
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
