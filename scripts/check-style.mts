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
//   6. Icons that point along the line (MIRROR in web/ui/icon-set.ts: arrows, chevrons, opening elsewhere, sign in
//      and out, send, side panels) are turned round in right to left by Icon itself, and every other icon is drawn
//      as it is: no page writes flip-rtl on an icon by hand, or gives an icon in MIRROR a class with a transform.
//   7. A live region (role status, alert or log, or aria-live other than off) holds no clock (Elapsed, Clock) and
//      not the model's thinking as it streams: a screen reader would read it out over and over (#273).
//   8. A scripted scroll glides only when the system allows motion: scrollBehavior() in web/lib/viewport.ts gives
//      'auto' under prefers-reduced-motion and 'smooth' otherwise, and no other file in web/ writes 'smooth'.
// Run: node --import tsx scripts/check-style.mts (--counts prints the current inline style counts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { textLang } from '../web/lib/i18n.tsx';
import { scrollBehavior } from '../web/lib/viewport.ts';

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

// 6: an icon turns round in right to left only through MIRROR. First the finders themselves, then every page. Each
// <Icon …> tag runs to the > outside every {…}. It is flagged when it says flip-rtl: Icon already turns an icon in
// MIRROR, and one left out of MIRROR is drawn as it is everywhere, so a flip written on one page made the same icon
// point two ways in Arabic (issue 566). It is flagged too when it names an icon in MIRROR beside a class that a style
// sheet gives a transform (rotate, scale, translate, none): the turn is a transform too, so one of the two is lost
// (the open chevron under "Cannot open it" in the Library still pointed along the line in Arabic). Only a class
// written in the tag and in the last part of a selector is seen: a transform on `.menu svg` or on a class passed in
// a variable is not.
const iconSet = readFileSync(join(root, 'web/ui/icon-set.ts'), 'utf8');
const MIRROR = new Set([...(iconSet.match(/export const MIRROR\b[^[]*\[([^\]]*)\]/)?.[1] || '').matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]));
check(['arrow-left', 'arrow-right', 'arrow-up-right', 'chevron-left', 'chevron-right', 'corner-down-right', 'external-link', 'log-in', 'log-out', 'panel-left', 'square-arrow-out-up-right'].every((n) => MIRROR.has(n)), 'icons: MIRROR in web/ui/icon-set.ts is missing or leaves out an arrow; run scripts/gen-icons.mts');
/** Each <Icon …> tag in a page: where it starts, the tag, its quoted words, and the icon names it may show. */
const iconTags = (src: string) =>
  [...src.matchAll(/<Icon\b/g)].map((m) => {
    let depth = 0;
    let i = m.index! + m[0].length;
    for (; i < src.length && !(src[i] === '>' && !depth); i++) depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
    const tag = src.slice(m.index!, i);
    const words = [...tag.matchAll(/['"`]([^'"`]*)['"`]/g)].flatMap((n) => n[1].split(/\s+/)).filter(Boolean);
    const names = [...tag.matchAll(/\bname=(?:"([a-z0-9-]+)"|\{([^}]*)\})/g)].flatMap((n) => (n[1] ? [n[1]] : [...n[2].matchAll(/['"]([a-z0-9-]+)['"]/g)].map((q) => q[1])));
    return { at: m.index!, tag, words, names };
  });
const handFlips = (src: string) =>
  iconTags(src)
    .filter((t) => t.words.includes('flip-rtl'))
    .map((t) => {
      const mirrored = t.words.find((w) => MIRROR.has(w));
      return { at: t.at, name: mirrored || t.names[0] || '?', mirrored: !!mirrored };
    });
/** The classes a style sheet gives a transform, from the last part of each selector (not a ::before or ::after). */
const transformClasses = (css: string) => {
  const found = new Set<string>();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?:^|;)\s*transform\s*:/.test(m[2])) continue;
    for (const sel of m[1].split(',')) {
      const last = sel.trim().split(/[\s>+~]+/).pop() || '';
      if (!last.includes('::')) for (const c of last.matchAll(/\.([\w-]+)/g)) if (c[1] !== 'flip-rtl') found.add(c[1]);
    }
  }
  return found;
};
const turnFights = (src: string, classes: Set<string>) =>
  iconTags(src).flatMap((t) => {
    const name = t.words.find((w) => MIRROR.has(w));
    const cls = t.words.find((w) => classes.has(w));
    return name && cls && !/\bmirror=\{false\}/.test(t.tag) ? [{ at: t.at, name, cls }] : [];
  });
check(handFlips('<Icon name="arrow-right" size={12} className="flip-rtl muted" />').map((f) => f.mirrored).join() === 'true', 'icons: a hand-written flip-rtl on arrow-right is not found');
check(handFlips(`<Icon name={open ? 'chevron-down' : 'chevron-right'} className={open ? undefined : 'flip-rtl'} />`).length === 1, 'icons: a hand-written flip-rtl on a chevron chosen in the tag is not found');
check(handFlips('<Icon name="play" className="flip-rtl" />').map((f) => `${f.name} ${f.mirrored}`).join() === 'play false', 'icons: a hand-written flip-rtl on an icon outside MIRROR (play) is not found');
check(handFlips(`<Icon name="arrow-right" /><Icon name="corner-down-right" mirror={false} /><Icon name="log-in" onClick={() => go(a > b)} /><Icon name="play" className="muted" />`).length === 0, 'icons: an icon with no flip-rtl is flagged');
const turnSample = transformClasses('.lib-disclose svg.open { transform: rotate(90deg); }\n.x:hover { color: red; }\n.a .b, .c > .d.e:hover { transform: none }\n.f::after { transform: scale(2) }\n/* .g { transform: none } */');
check([...turnSample].sort().join() === 'b,d,e,open', `icons: the classes given a transform are read wrong (${[...turnSample].sort().join()})`);
check(turnFights(`<Icon name="chevron-right" size={13} className={open ? 'open' : undefined} />`, turnSample).length === 1, 'icons: a transform class on an icon in MIRROR is not found');
check(turnFights(`<Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} /><Icon name="chevron-down" className="open" /><Icon name="arrow-right" className="open" mirror={false} />`, turnSample).length === 0, 'icons: an icon outside MIRROR, or one kept as drawn, is flagged for a transform class');
const TURN_CLASSES = new Set(files.filter((f) => f.endsWith('.css')).flatMap((f) => [...transformClasses(readFileSync(f, 'utf8'))]));
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const rel = relative(root, file);
  const src = readFileSync(file, 'utf8');
  for (const f of handFlips(src))
    check(
      false,
      f.mirrored
        ? `${rel}:${lineOf(src, f.at)} flip-rtl written by hand on “${f.name}”: Icon turns the icons in MIRROR (web/ui/icon-set.ts) round in right to left by itself, so take the class away (mirror={false} keeps one as drawn, beside text with its own direction)`
        : `${rel}:${lineOf(src, f.at)} flip-rtl written by hand on “${f.name}”, which is not in MIRROR: Icon draws it as it is wherever the class is not written, so the same icon would point two ways in Arabic. Take the class away, or add it to MIRROR in scripts/gen-icons.mts and run that, to turn it everywhere`,
    );
  for (const f of turnFights(src, TURN_CLASSES)) check(false, `${rel}:${lineOf(src, f.at)} “${f.name}” is in MIRROR and has the class ${f.cls}, which a style sheet gives a transform: in right to left the turn and that transform fight, so one is lost. Show another icon instead (chevron-down when open), or turn a wrapper`);
}

// 7: live regions stay calm. A region (role status, alert or log, or aria-live other than off) is read out each
// time its text changes, so a clock or the model's thinking as it streams inside one talks over the person
// without end. Each region's markup is searched, with what it pulls in from the same file, a few levels deep: a
// const or let it shows ({line}) and what a function or component defined there returns (<WorkChip />). The live
// thought is followed through every name given it, directly or through another (label = thought || …), and a
// name is looked up first in the top-level function or statement it is used in, then in the file. The search
// reads the text of one file at a time: a clock or thought passed in as a prop, or built in another file, is not
// seen, so a clean run means none was found, not that none is there.
const TICKING = /<(?:Elapsed|Clock)\b/;
const LIVE_ATTR = /\b(?:role=(?:"(?:status|alert|log)"|\{[^}]*'(?:status|alert|log)'[^}]*\})|aria-live=(?:"(?:polite|assertive)"|\{))/;
const OPENS = '"\'`({[';
/** Just past a comment that starts at i, or i itself when none does. */
const comment = (src: string, i: number): number => {
  if (src[i] !== '/' || (src[i + 1] !== '/' && src[i + 1] !== '*')) return i;
  const end = src[i + 1] === '/' ? src.indexOf('\n', i) : src.indexOf('*/', i + 2);
  return end < 0 ? src.length : src[i + 1] === '/' ? end : end + 2;
};
/** From an opening quote, brace or bracket at i, the index just past what it closes (strings and comments are skipped). */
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
  while (j < src.length && src[j] !== close) {
    const k = comment(src, j);
    j = k !== j ? k : OPENS.includes(src[j]) ? skip(src, j) : j + 1;
  }
  return j + 1;
};
/** From i, where the expression that starts there ends: at a ; or a closing bracket outside its own brackets. */
const exprEnd = (src: string, i: number): number => {
  let j = i;
  while (j < src.length && !';)}]'.includes(src[j])) {
    const k = comment(src, j);
    j = k !== j ? k : OPENS.includes(src[j]) ? skip(src, j) : j + 1;
  }
  return j;
};
/** The opening tag that starts at i (at "<"): where it ends and whether it closes itself. */
const tagAt = (src: string, i: number) => {
  let j = i + 1;
  while (j < src.length && src[j] !== '>') j = '"\'{'.includes(src[j]) ? skip(src, j) : j + 1;
  return { end: j + 1, self: src[j - 1] === '/' };
};
/** Where the whole element that opens at i ends, after its closing tag. */
const elementEnd = (src: string, i: number, name: string) => {
  const open = tagAt(src, i);
  if (open.self) return open.end;
  let depth = 1;
  const re = new RegExp(`<(/?)${name.replace('.', '\\.')}(?![\\w.])`, 'g');
  re.lastIndex = open.end;
  for (let m: RegExpExecArray | null; (m = re.exec(src)); ) {
    if (m[1]) depth--;
    else if (!tagAt(src, m.index).self) depth++;
    if (!depth) return src.indexOf('>', m.index) + 1;
    re.lastIndex = m[1] ? m.index + 2 : tagAt(src, m.index).end;
  }
  return src.length;
};
type Use = { name: string; at: number };
const IDENT = /[A-Za-z_$][\w$]*/y;
/** The names used in the code from `from` to `to`, where each is: not a property after a dot, not in a string or comment. */
const namesIn = (src: string, from: number, to: number): Use[] => {
  const out: Use[] = [];
  for (let j = from; j < to; ) {
    const k = comment(src, j);
    if (k !== j) j = k;
    else if (src[j] === '"' || src[j] === "'") j = skip(src, j);
    else if (src[j] === '`') {
      // A template string: only what is inside ${…} is code.
      let e = j + 1;
      while (e < to && src[e] !== '`') {
        if (src[e] === '\\') e += 2;
        else if (src[e] === '$' && src[e + 1] === '{') {
          const close = skip(src, e + 1);
          out.push(...namesIn(src, e + 2, close - 1));
          e = close;
        } else e++;
      }
      j = e + 1;
    } else {
      IDENT.lastIndex = j;
      const m = IDENT.exec(src);
      if (m && !/[\w$]/.test(src[j - 1] || '')) {
        if (src[j - 1] !== '.' || src[j - 2] === '.') out.push({ name: m[0], at: j });
        j += m[0].length;
      } else j++;
    }
  }
  return out;
};
/** What a region shows: the names in its {…} children (not in an attribute's value) and the components it holds. */
const shownBy = (src: string, from: number, to: number): Use[] => {
  const out: Use[] = [];
  for (const m of src.slice(from, to).matchAll(/<([A-Z][\w$]*)/g)) out.push({ name: m[1], at: from + m.index! + 1 });
  for (let j = from; j < to; ) {
    if (src[j] === '"') j = skip(src, j);
    else if (src[j] === '{') {
      const close = skip(src, j);
      if (!/=\s*$/.test(src.slice(Math.max(from, j - 4), j))) out.push(...namesIn(src, j + 1, close - 1));
      j = close;
    } else j++;
  }
  return out;
};
/** The names defined in a file, by the scope they are defined in, with what each shows: a const's or let's
 *  values, or a function's returned expressions; and which of them carry the live thought. */
const scopesOf = (src: string) => {
  // Each top-level statement is a scope; what comes before the first one is scope 0 too.
  const starts = [0, ...[...src.matchAll(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|const|let|var|class)\b/gm)].map((m) => m.index!).filter((i) => i > 0)];
  const scopeAt = (i: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= i) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // A name defined on a scope's own first line belongs to the file; any other belongs to its scope.
  const keyFor = (name: string, i: number) => {
    const k = scopeAt(i);
    return src.slice(starts[k], i).includes('\n') ? `${k}:${name}` : `:${name}`;
  };
  // The names a top-level function takes as parameters stand for themselves in it, not for the file's.
  const params = starts.map((s) => {
    const m = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\s*[\w$]*\s*(?:<[^>\n]*>)?|(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?)\(/.exec(src.slice(s, s + 300));
    return new Set(m ? namesIn(src, s + m[0].length, skip(src, s + m[0].length - 1) - 1).map((u) => u.name) : []);
  });
  const shown = new Map<string, [number, number][]>();
  const resolve = (name: string, at: number) => {
    const k = scopeAt(at);
    if (shown.has(`${k}:${name}`)) return `${k}:${name}`;
    return params[k].has(name) || !shown.has(`:${name}`) ? '' : `:${name}`;
  };
  /** What a function whose body starts at i returns (a block's return statements, or an arrow's expression). */
  const returns = (i: number): [number, number][] => {
    while (/\s/.test(src[i] || '')) i++;
    if (src[i] !== '{') return [[i, exprEnd(src, i)]];
    const end = skip(src, i);
    return [...src.slice(i, end).matchAll(/\breturn\b/g)].map((m) => i + m.index! + 6).map((a) => [a, exprEnd(src, a)] as [number, number]);
  };
  /** Where an assigned value starts: what it shows, as an arrow function's returns or as itself. */
  const value = (v: number): [number, number][] => {
    while (/\s/.test(src[v] || '')) v++;
    let j = src.startsWith('async', v) ? v + 5 : v;
    while (/\s/.test(src[j] || '')) j++;
    if (src[j] === '(') j = skip(src, j);
    else {
      IDENT.lastIndex = j;
      const m = IDENT.exec(src);
      j = m ? j + m[0].length : -1;
    }
    if (j >= 0) {
      while (/\s/.test(src[j] || '')) j++;
      if (src[j] === ':') j = src.indexOf('=>', j); // a return type
      if (j >= 0 && src.startsWith('=>', j) && j < exprEnd(src, v)) return returns(j + 2);
    }
    return [[v, exprEnd(src, v)]];
  };
  const add = (key: string, ranges: [number, number][]) => shown.set(key, [...(shown.get(key) || []), ...ranges]);
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(\s*(?::[^=;\n]+)?=(?![=>]))?/g))
    add(keyFor(m[1], m.index!), m[2] ? value(m.index! + m[0].length) : []);
  for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(/g)) {
    // The body is the first brace after the parameters that a new line or its own end follows (a return type's
    // braces are followed by what is in them).
    let j = skip(src, m.index! + m[0].length - 1);
    while (j < src.length && !(src[j] === '{' && /^\{\s*(?:\n|\})/.test(src.slice(j, j + 80)))) j = OPENS.includes(src[j]) ? skip(src, j) : j + 1;
    add(keyFor(m[1], m.index!), j < src.length ? returns(j) : []);
  }
  // A name given a value again later (label = …): the value counts for the name it reaches from there.
  for (const m of src.matchAll(/(?<![\w$.]|\b(?:const|let|var|type)\s+)([A-Za-z_$][\w$]*)\s+=\s+/g)) {
    const key = resolve(m[1], m.index!);
    if (key) add(key, value(m.index! + m[0].length));
  }
  // The live thought, and every name whose value mentions a name that carries it, until no more are found.
  const thoughts = new Set([...shown].filter(([, ranges]) => ranges.some(([a, b]) => src.slice(a, b).includes('useLiveThought('))).map(([key]) => key));
  for (let more = true; more; ) {
    more = false;
    for (const [key, ranges] of shown) {
      if (thoughts.has(key) || !ranges.some(([a, b]) => namesIn(src, a, b).some((u) => thoughts.has(resolve(u.name, u.at))))) continue;
      thoughts.add(key);
      more = true;
    }
  }
  return { shown, resolve, thoughts };
};
/** The region's markup with what it pulls in from the same file, searched for a clock or the live thought. */
const restless = (src: string, scope: ReturnType<typeof scopesOf>, from: number, to: number, uses: Use[], depth = 0, seen = new Set<string>()): string => {
  if (TICKING.test(src.slice(from, to))) return 'a clock (Elapsed or Clock)';
  for (const u of uses) if (scope.thoughts.has(scope.resolve(u.name, u.at))) return `the model's thinking as it streams ({${u.name}})`;
  if (depth >= 3) return '';
  for (const u of uses) {
    const key = scope.resolve(u.name, u.at);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    for (const [a, b] of scope.shown.get(key)!) {
      const why = restless(src, scope, a, b, namesIn(src, a, b), depth + 1, seen);
      if (why) return why;
    }
  }
  return '';
};
/** Every live region in a file: its line, and what restless thing it holds ('' for none). */
const liveRegions = (src: string) => {
  const scope = scopesOf(src);
  const found: { line: number; why: string }[] = [];
  for (const m of src.matchAll(/<([A-Za-z][\w.]*)(?=[\s>/])/g)) {
    const tag = src.slice(m.index!, tagAt(src, m.index!).end);
    if (!LIVE_ATTR.test(tag) || /aria-live="off"/.test(tag)) continue;
    const end = elementEnd(src, m.index!, m[1]);
    found.push({ line: lineOf(src, m.index!), why: restless(src, scope, m.index!, end, shownBy(src, m.index!, end)) });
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
check(restlessRegions('const thought = useLiveThought(l, id);\nlet label;\nlabel = thought || \'x\';\nreturn <span role="status">{label}</span>;').length === 1, 'live regions: the live thought reached through label = thought || … is not found');
check(restlessRegions('const thought = useLiveThought(l, id);\nconst state = writing ? \'w\' : \'Thinking\';\nlet label;\nlabel = thought ? thought : state;\nreturn <span><span role="status">{state}</span><b className={cx(label && \'x\')}>{label}</b></span>;').length === 0, 'live regions: a region that holds only a state worked out without the thought is taken for the thought');
check(restlessRegions('function Tick() {\n  return <b><Clock from={1} /></b>;\n}\nreturn <div role="status" aria-live="polite"><Tick /></div>;').length === 1, 'live regions: a clock inside a component of the same file is not found');
check(restlessRegions('function A() {\n  const line = \'x\';\n  return <i>{line}</i>;\n}\nfunction B() {\n  const line = <Elapsed from={a} />;\n  return <b role="status">{line}</b>;\n}').length === 1, 'live regions: a name is looked up in another component than the one around the region (a clock is missed)');
check(restlessRegions('function A() {\n  const line = <Elapsed from={a} />;\n  return <i>{line}</i>;\n}\nfunction B() {\n  const line = \'x\';\n  return <b role="status">{line}</b>;\n}').length === 0, 'live regions: a name is looked up in another component than the one around the region (a calm one is flagged)');
check(restlessRegions('return <span className="w"><span role="status">{said}</span> · <Elapsed from={a} /></span>;').length === 0, 'live regions: a clock beside a region, outside it, is taken for one inside');
check(restlessRegions('return <div aria-live="off"><Clock from={a} /></div>;').length === 0, 'live regions: aria-live="off" is taken for a live region');
check(restlessRegions('return <div role="status"><div role="status">x</div></div>;\nconst y = <Elapsed from={a} />;').length === 0, 'live regions: a region nested in one of the same tag runs past its own end');
for (const file of files.filter((f) => f.endsWith('.tsx'))) {
  const rel = relative(root, file);
  for (const { line, why } of liveRegions(readFileSync(file, 'utf8')))
    check(!why, `${rel}:${line} a live region holds ${why}; it would be read out over and over. Keep only the state in the region and show the rest beside it, outside it (as CallBar does with its clock)`);
}

// 8: scripted scrolls follow reduced motion. First the helper and the finder, then every page: a 'smooth' written
// anywhere but the helper glides even when the system asks for no motion.
const SCROLL_HELPER = 'web/lib/viewport.ts';
const smoothScrolls = (src: string) => [...src.matchAll(/(['"`])smooth\1/g)].map((m) => m.index!);
{
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const askFor = (reduce: boolean) => Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: (q: string) => ({ matches: reduce && q === '(prefers-reduced-motion: reduce)' }) } });
  askFor(true);
  const calm = scrollBehavior();
  askFor(false);
  const moving = scrollBehavior();
  if (had) Object.defineProperty(globalThis, 'window', had);
  else Reflect.deleteProperty(globalThis, 'window');
  check(calm === 'auto' && moving === 'smooth', `scrolls: scrollBehavior() gives ${calm} under reduced motion and ${moving} otherwise; it must be auto and smooth`);
}
check(smoothScrolls(`el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.scrollTo({ top: 0, behavior: smooth ? "smooth" : 'auto' })`).length === 2, 'scrolls: a smooth scroll written in a page is not found');
check(smoothScrolls(`el.scrollIntoView({ behavior: scrollBehavior() }); t('Keep it smooth', 'سلس'); const smooth = true;`).length === 0, 'scrolls: a scroll through scrollBehavior(), or the word smooth in a sentence or a name, is flagged');
for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
  const rel = relative(root, file);
  if (rel === SCROLL_HELPER) continue;
  const src = readFileSync(file, 'utf8');
  for (const at of smoothScrolls(src)) check(false, `${rel}:${lineOf(src, at)} a smooth scroll written by hand glides even when the system asks for reduced motion: use behavior: scrollBehavior() (${SCROLL_HELPER})`);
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
