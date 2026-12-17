// Markdown with citations. [1] style markers become small chips; clicking one calls onCite(n).
// Code blocks get a copy button, the name of their language and, for known languages, their parts
// told apart (by weight and shade: Sullam has no colour). Maths written as TeX is typeset.
// Both of those are fetched the first time an answer needs them, never before.
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { textLang, useI18n } from '../lib/i18n.tsx';
import { isolateRuns } from '../../server/create/bidi.ts';
import { isDesktop, openOutside } from '../lib/desktop.ts';
import { ICONS } from './icon-set.ts';
import { useCitePeek } from './cite-peek.tsx';
import { stableSplit, type Scan } from './md-stable.ts';
import type { Citation } from '../lib/types.ts';

marked.setOptions({ gfm: true, breaks: true });
// A task list's boxes are drawn as characters: an answer carries no form fields of its own (see below).
marked.use({ renderer: { checkbox: ({ checked }) => (checked ? '☑ ' : '☐ ') } });

/**
 * A web address on another site (not a route inside this app), however it is written: `//host` and `/\host`
 * lead elsewhere as surely as `https://host` does.
 */
const isOutside = (href: string | null) => {
  if (!href) return false;
  try {
    const u = new URL(href, location.href);
    return /^https?:$/.test(u.protocol) && u.origin !== location.origin;
  } catch {
    return false;
  }
};

// What an answer may contain. Answers are written by a model and carry outside text (a document, a page, a
// mail), so they may say anything but change nothing around them: what markdown makes is kept (headings,
// paragraphs, lists, quotes, tables, code, links, pictures, emphasis), and nothing else. No forms, fields or
// buttons; no style, as an element or an attribute; no drawing in code (svg, MathML), players or frames; no
// classes, ids or data of the answer's own, so nothing in it can take the look of Sullam's own controls or
// cover them. A code block keeps the name of its language. Maths is typeset after this, from TeX alone.
const purify = DOMPurify(window);
const ANSWER_TAGS = ['a', 'abbr', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul'];
const ANSWER_ATTRS = ['href', 'title', 'alt', 'src', 'align', 'start', 'colspan', 'rowspan', 'lang', 'dir', 'class'];
purify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'class') data.keepAttr = node.nodeName === 'CODE' && /^language-[\w#+.-]{1,40}$/.test(data.attrValue);
});
const clean = (html: string) => purify.sanitize(html, { ALLOWED_TAGS: ANSWER_TAGS, ALLOWED_ATTR: ANSWER_ATTRS, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true });

const CITE = /\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;

// ---- code and maths, fetched when first needed -----------------------------------------------------
type Highlighter = typeof import('highlight.js/lib/common').default;
type Typesetter = typeof import('katex').default;
let hljs: Highlighter | null = null;
let katex: Typesetter | null = null;
let richVersion = 0;
const richSubs = new Set<() => void>();
const richReady = () => {
  richVersion++;
  for (const f of richSubs) f();
};
const onRich = (f: () => void) => {
  richSubs.add(f);
  return () => richSubs.delete(f);
};
let wantedCode = false;
let wantedMath = false;
function wantHighlighter() {
  if (wantedCode) return;
  wantedCode = true;
  import('highlight.js/lib/common').then(
    (m) => {
      hljs = m.default;
      richReady();
    },
    () => (wantedCode = false),
  );
}
function wantMath() {
  if (wantedMath) return;
  wantedMath = true;
  // @ts-expect-error a stylesheet has no types: the bundler loads it with the typesetter
  Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
    ([m]) => {
      katex = m.default;
      richReady();
    },
    () => (wantedMath = false),
  );
}

/** Names models give a language that the highlighter knows under another. */
const LANG_ALIAS: Record<string, string> = { sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', yml: 'yaml', html: 'xml', svg: 'xml', vue: 'xml', md: 'markdown', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', golang: 'go', rs: 'rust', kt: 'kotlin', rb: 'ruby', objc: 'objectivec', tex: 'latex', text: 'plaintext', txt: 'plaintext', plain: 'plaintext' };
const langOf = (code: Element) => (/(?:^|\s)language-([\w#+.-]+)/.exec(code.className)?.[1] || '').toLowerCase();

/**
 * A small store of finished work, oldest dropped first: the same code or formula is not coloured or
 * typeset again when an answer is drawn again (a new source count, the typesetter arriving, the answer
 * finishing).
 */
class Kept<V> {
  private map = new Map<string, V>();
  private size = 0;
  constructor(
    private most: number,
    private bytes: number,
    private weigh: (v: V) => number,
  ) {}
  get(key: string) {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }
  set(key: string, v: V) {
    if (this.map.has(key)) return;
    this.map.set(key, v);
    this.size += key.length + this.weigh(v);
    for (const [k, old] of this.map) {
      if (this.map.size <= this.most && this.size <= this.bytes) break;
      this.map.delete(k);
      this.size -= k.length + this.weigh(old);
    }
  }
}
const coloured = new Kept<string>(100, 4_000_000, (v) => v.length);
// null: the typesetter could not read it, so it is shown as written.
const typeset = new Kept<string | null>(300, 2_000_000, (v) => v?.length || 0);

/**
 * Tells the parts of a code block apart, when its language is named and known. `open`: the last block's
 * fence is still open (the answer is still writing it), so it is coloured once it is finished.
 */
function paintCode(frag: DocumentFragment, open = false) {
  const blocks = Array.from(frag.querySelectorAll('pre > code'));
  if (open) blocks.pop();
  for (const code of blocks) {
    const named = langOf(code);
    if (!named) continue;
    const lang = LANG_ALIAS[named] || named;
    if (lang === 'plaintext') continue;
    if (!hljs) {
      wantHighlighter();
      continue;
    }
    if (!hljs.getLanguage(lang)) continue;
    try {
      // The highlighter escapes the code itself: what it returns is spans around escaped text.
      const text = code.textContent || '';
      const key = `${lang}\n${text}`;
      let html = coloured.get(key);
      if (html === undefined) coloured.set(key, (html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value));
      code.innerHTML = html;
      code.classList.add('hljs');
    } catch {
      /* the code stays as plain text */
    }
  }
}

interface MathItem {
  tex: string;
  display: boolean;
  /** As it was written, shown until the typesetter has loaded or when it cannot read the TeX. */
  raw: string;
}
const OPEN = '\uE000';
const CLOSE = '\uE001';
// $$…$$ and \[…\] on their own; \(…\) and $…$ within a line. A lone $ is money far more often than
// maths, so $…$ counts only when it hugs its content on both sides and no digit follows it:
// "$5 and $10" stays as it is.
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|(^|[^\\$\w])\$(?!\s)((?:\\.|[^$\\\n]){1,300}?)\$(?![\w$])/g;
const CODE_SPANS = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;

/** Takes maths out of the text before Markdown reads it (it would eat the backslashes and underscores), leaving a mark for each. */
function extractMath(text: string): { text: string; items: MathItem[] } {
  if (!text.includes('$') && !text.includes('\\(') && !text.includes('\\[')) return { text, items: [] };
  const items: MathItem[] = [];
  const out = text
    .split(CODE_SPANS)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(MATH, (raw, block1, block2, inline1, before, inline2) => {
            const display = block1 != null || block2 != null;
            const tex = String(block1 ?? block2 ?? inline1 ?? inline2 ?? '').trim();
            if (!tex || (inline2 != null && /\s$/.test(inline2))) return raw;
            items.push({ tex, display, raw: inline2 != null ? raw.slice(String(before).length) : raw });
            const mark = `${OPEN}${items.length - 1}${CLOSE}`;
            return display ? `\n\n${mark}\n\n` : `${inline2 != null ? before : ''}${mark}`;
          }),
    )
    .join('');
  return { text: out, items };
}

function mathNode(item: MathItem): HTMLElement {
  const el = document.createElement(item.display ? 'div' : 'span');
  el.className = item.display ? 'md-math block' : 'md-math';
  el.dir = 'ltr';
  if (katex) {
    const key = `${item.display ? 'D' : 'I'}${item.tex}`;
    let html = typeset.get(key);
    if (html === undefined) {
      try {
        // trust stays off: no links, no raw HTML, no classes or ids from the text.
        html = katex.renderToString(item.tex, { displayMode: item.display, throwOnError: true, strict: 'ignore', trust: false, maxSize: 20, maxExpand: 500 });
      } catch {
        html = null; // not TeX after all: it is shown as it was written
      }
      typeset.set(key, html);
    }
    if (html != null) {
      el.innerHTML = html;
      return el;
    }
  } else wantMath();
  el.classList.add('raw');
  el.textContent = item.raw;
  return el;
}

/** Puts each piece of maths back where its mark is. */
function placeMath(root: DocumentFragment, items: MathItem[]) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(OPEN)) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    const parts = node.data.split(new RegExp(`${OPEN}(\\d+)${CLOSE}`));
    const out: (string | Node)[] = [];
    parts.forEach((part, i) => {
      if (i % 2 === 0) return void (part && out.push(part));
      const item = items[Number(part)];
      if (item) out.push(mathNode(item));
    });
    const p = node.parentElement;
    // Maths set on its own line takes the place of the paragraph that held its mark.
    if (p?.tagName === 'P' && p.childNodes.length === 1 && out.length === 1 && out[0] instanceof HTMLElement && out[0].classList.contains('block')) p.replaceWith(out[0]);
    else node.replaceWith(...out);
  }
}

/** [1] or [1, 2] → chips, but only for numbers that exist, and never inside code or links (so arr[1] stays code). */
function addCites(root: DocumentFragment, citeCount: number) {
  if (!citeCount) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    if (!node.data.includes('[') || node.parentElement?.closest('pre, code, a, .md-math')) continue;
    const out: (string | Node)[] = [];
    let at = 0;
    for (const m of node.data.matchAll(CITE)) {
      const ns = m[1].split(',').map((s) => Number(s.trim()));
      if (ns.some((n) => n < 1 || n > citeCount)) continue;
      const start = m.index ?? 0;
      out.push(node.data.slice(at, start));
      for (const n of ns) {
        const a = document.createElement('a');
        a.className = 'cite';
        a.setAttribute('href', '#');
        a.dataset.cite = String(n);
        a.textContent = String(n);
        out.push(a);
      }
      at = start + m[0].length;
    }
    if (!out.length) continue;
    out.push(node.data.slice(at));
    node.replaceWith(...out);
  }
}

// Phone numbers written in an answer become tap-to-call links. Only numbers that look like phone numbers:
// an international one (+971 50 123 4567), or a local one that starts with 0 and is split into groups
// (04 123 4567, 050-123-4567). Plain long numbers (amounts, years, references) are left alone.
const PHONE = /(\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{2,4}){1,4}|\b0\d{1,2}[\s.-]\d{3,4}[\s.-]?\d{3,4}\b)/g;
function linkPhones(root: DocumentFragment) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    if (!/\d{2}/.test(node.data) || node.parentElement?.closest('pre, code, a, .md-math')) continue;
    const out: (string | Node)[] = [];
    let at = 0;
    for (const m of node.data.matchAll(PHONE)) {
      const start = m.index ?? 0;
      const before = start > 0 ? node.data[start - 1] : '';
      const digits = m[0].replace(/[^\d+]/g, '');
      // Part of a longer word or number, or too short or long for a phone number: left as it is.
      if (/[\w+/]/.test(before) || digits.replace('+', '').length < 8 || digits.replace('+', '').length > 15) continue;
      out.push(node.data.slice(at, start));
      const a = document.createElement('a');
      a.className = 'md-tel';
      a.setAttribute('href', `tel:${digits}`);
      a.textContent = m[0];
      out.push(a);
      at = start + m[0].length;
    }
    if (!out.length) continue;
    out.push(node.data.slice(at));
    node.replaceWith(...out);
  }
}

const FSI = '\u2068';
const PDI = '\u2069';
const LRO = '\u202D';
const PDF = '\u202C';
const BIDI_MARK = new Set([FSI, PDI, LRO, PDF]);

/** The direction dir="auto" will settle on: the first strong letter, or the answer's direction when there is none. */
function blockReadsRtl(text: string, answerRtl: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x0660 && c <= 0x0669) || (c >= 0x06f0 && c <= 0x06f9)) continue;
    if ((c >= 0x0590 && c <= 0x08ff) || (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff)) return true;
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) return false;
  }
  return answerRtl;
}

/**
 * One phrase split by bold or italic is still one phrase: the isolates are written back into the text
 * nodes, so a name of several words is not reversed word by word (issue 219).
 */
function isolateBlock(block: Element) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const t = n as Text;
    if (!t.data || t.parentElement?.closest('pre, code, a, .md-math')) continue;
    nodes.push(t);
  }
  if (!nodes.length) return;
  const joined = nodes.map((t) => t.data).join('');
  const isolated = isolateRuns(joined);
  if (isolated === joined) return;
  const parts: string[] = [];
  let at = 0;
  for (let i = 0; i < nodes.length; i++) {
    const raw = nodes[i].data;
    let out = '';
    let r = 0;
    while (r < raw.length && at < isolated.length) {
      const ch = isolated[at];
      if (ch === raw[r]) {
        out += ch;
        at += 1;
        r += 1;
      } else if (BIDI_MARK.has(ch)) {
        out += ch;
        at += 1;
      } else return;
    }
    if (r !== raw.length) return;
    if (i === nodes.length - 1) {
      out += isolated.slice(at);
      at = isolated.length;
    } else {
      while (at < isolated.length && (isolated[at] === PDI || isolated[at] === PDF)) {
        out += isolated[at];
        at += 1;
      }
    }
    parts.push(out);
  }
  if (at !== isolated.length) return;
  nodes.forEach((t, i) => (t.data = parts[i]));
}

/**
 * Each paragraph, heading, list item and table cell follows its own language. Numbers inside Arabic
 * text keep the order they were written in. Code, links and maths stay left to right (issue 209, issue 738).
 * Direction is "auto", so a paragraph still being written does not flip until its first letter does.
 */
function markAnswerDirection(frag: DocumentFragment, answerRtl: boolean) {
  for (const el of frag.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, ul, ol')) {
    if (el.closest('pre')) {
      el.setAttribute('dir', 'ltr');
      continue;
    }
    const lang = textLang(el.textContent || '').lang;
    el.setAttribute('dir', 'auto');
    if (lang) el.setAttribute('lang', lang);
  }
  for (const el of frag.querySelectorAll('pre, code, a')) el.setAttribute('dir', 'ltr');
  for (const el of frag.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th')) {
    if (el.closest('pre')) continue;
    if (blockReadsRtl(el.textContent || '', answerRtl)) isolateBlock(el);
  }
}

/**
 * Parses, sanitises, turns [n] into chips, and marks outside links. `copy` wraps code blocks with a slot
 * for the copy button; `open`: the text ends inside a code block still being written.
 */
function build(text: string, citeCount: number, copy: boolean, open = false): DocumentFragment {
  const math = extractMath(text || '');
  const html = marked.parse(math.text, { async: false }) as string;
  const frag = clean(html);
  if (math.items.length) placeMath(frag, math.items);
  addCites(frag, citeCount);
  linkPhones(frag);
  paintCode(frag, open);
  markAnswerDirection(frag, textLang(text).dir === 'rtl');
  for (const a of frag.querySelectorAll('a[href]:not(.cite)')) {
    if (isOutside(a.getAttribute('href'))) a.setAttribute('target', '_blank');
    if (a.hasAttribute('target')) a.setAttribute('rel', 'noopener noreferrer');
  }
  // Short cells (a reference number, a date, an amount) stay on one line. A short phrase of several
  // words is also marked "nbw": it may wrap when the table would otherwise not fit (see fitTables).
  for (const cell of frag.querySelectorAll('td, th')) {
    const words = (cell.textContent || '').trim();
    if (words.length > 22) continue;
    cell.classList.add('nb');
    if (words.length > 12 && /\s/.test(words)) cell.classList.add('nbw');
  }
  if (copy) {
    for (const pre of frag.querySelectorAll('pre')) {
      const box = document.createElement('div');
      box.className = 'md-pre';
      // The language a block names is shown above it, as written.
      const lang = pre.firstElementChild ? langOf(pre.firstElementChild) : '';
      if (lang && lang.length <= 20) box.dataset.lang = lang;
      const slot = document.createElement('span');
      slot.className = 'md-copy-slot';
      pre.replaceWith(box);
      box.append(slot, pre);
    }
  }
  return frag;
}

export function renderMarkdown(text: string, citeCount = 0): string {
  const box = document.createElement('div');
  box.append(build(text, citeCount, false));
  return box.innerHTML;
}

// What each block on screen was built from, so an update can tell which blocks changed.
const srcOf = new WeakMap<Node, string>();
const src = (n: Node) => (n.nodeType === 1 ? (n as Element).outerHTML : `#${n.textContent}`);
const codeBox = (n: Node | undefined): n is Element => !!n && n.nodeType === 1 && (n as Element).classList.contains('md-pre');

/**
 * Puts the new blocks into el from child `from` on, keeping every top-level block that did not change, so
 * earlier text keeps its selection and nothing flickers. Returns the elements put in.
 */
function morph(el: HTMLElement, next: Node[], from = 0): Element[] {
  const old = Array.from(el.childNodes).slice(from);
  const added: Element[] = [];
  next.forEach((n, i) => {
    const o = old[i];
    const s = src(n);
    if (o && srcOf.get(o) === s) return;
    // A code block still being written: swap the code and keep its copy button.
    if (codeBox(o) && codeBox(n)) {
      const was = o.querySelector(':scope > pre');
      const now = n.querySelector(':scope > pre');
      if (was && now) {
        was.replaceWith(now);
        // The language's name arrives letter by letter too: the label follows it.
        const lang = (n as HTMLElement).dataset.lang;
        if (lang) (o as HTMLElement).dataset.lang = lang;
        else delete (o as HTMLElement).dataset.lang;
        srcOf.set(o, s);
        return;
      }
    }
    srcOf.set(n, s);
    if (o) el.replaceChild(n, o);
    else el.appendChild(n);
    if (n.nodeType === 1) added.push(n as Element);
  });
  for (let i = old.length - 1; i >= next.length; i--) old[i].remove();
  return added;
}

/**
 * A table wider than its column lets short phrases wrap before it falls back to scrolling sideways.
 * Measuring forces a layout, so only tables just put in are measured (and all of them when the
 * column's width changes).
 */
function fitTables(roots: Iterable<Element>) {
  for (const root of roots)
    for (const table of root.tagName === 'TABLE' ? [root as HTMLElement] : root.querySelectorAll<HTMLElement>('table')) {
      table.classList.remove('fit');
      if (table.scrollWidth > table.clientWidth + 1) table.classList.add('fit');
    }
}

/** The finished part of an answer being written, already on screen as the first `count` children. */
interface Frozen {
  src: string;
  count: number;
  scan: Scan;
  rich: number;
  cites: number;
}

/**
 * An answer being written: the blocks before its last blank line that later words cannot change
 * (md-stable.ts) are built once and kept; only what follows, usually the paragraph being written, is
 * built again. Per paint the work follows the length of that last part, not of the whole answer.
 */
function paintLive(el: HTMLElement, text: string, citeCount: number, rich: number, kept: { current: Frozen | null }): Element[] {
  const { cut, open, scan } = stableSplit(text, kept.current?.scan);
  let k = kept.current;
  // Drawn differently now (the code painter arrived, the source count changed) or not an addition to
  // what was shown (a new turn): everything is built again.
  if (!k || k.rich !== rich || k.cites !== citeCount || cut < k.src.length || !text.startsWith(k.src) || el.childNodes.length < k.count) k = null;
  const done = k?.src.length ?? 0;
  const nodes = cut > done ? Array.from(build(text.slice(done, cut), citeCount, true).childNodes) : [];
  const count = (k?.count ?? 0) + nodes.length;
  nodes.push(...Array.from(build(text.slice(cut), citeCount, true, open).childNodes));
  const added = morph(el, nodes, k?.count ?? 0);
  kept.current = { src: text.slice(0, cut), count, scan, rich, cites: citeCount };
  return added;
}

/** Paint timing for scripts/measure-stream.mts: nothing is timed unless that page sets the object. */
const timing = () => (window as { __sullamMdPerf?: { n: number; ms: number; max: number } }).__sullamMdPerf;

let slotSeq = 0;
const slotKeys = new WeakMap<Element, string>();
const slotKey = (s: Element) => {
  let k = slotKeys.get(s);
  if (!k) slotKeys.set(s, (k = `c${++slotSeq}`));
  return k;
};

function CopyCode({ slot }: { slot: HTMLElement }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  const C = done ? ICONS.check : ICONS.copy;
  const label = done ? t('Copied', 'تم النسخ') : t('Copy code', 'نسخ الكود');
  return (
    <button
      type="button"
      className={`md-copy${done ? ' done' : ''}`}
      title={label}
      aria-label={label}
      onClick={async () => {
        const code = (slot.parentElement?.querySelector('pre')?.textContent || '').replace(/\n$/, '');
        await navigator.clipboard?.writeText(code).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      <C size={14} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

/**
 * `cites`: the answer's sources, so pointing at a numbered citation shows where it comes from (cite-peek.tsx).
 * `live`: the text is an answer still being written, so its finished blocks are kept between paints.
 */
export function Markdown({ text, citeCount = 0, onCite, cites, className, autoDir = true, live = false }: { text: string; citeCount?: number; onCite?: (n: number) => void; cites?: Citation[]; className?: string; autoDir?: boolean; live?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const peek = useCitePeek(cites);
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  const frozen = useRef<Frozen | null>(null);
  // Drawn again once the code painter or the typesetter has arrived.
  const rich = useSyncExternalStore(onRich, () => richVersion);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const perf = timing();
    const t0 = perf ? performance.now() : 0;
    let added: Element[];
    if (live) added = paintLive(el, text, citeCount, rich, frozen);
    else {
      // Finished: built whole once, which also settles anything that reads across blocks (a link defined below).
      frozen.current = null;
      added = morph(el, Array.from(build(text, citeCount, true).childNodes));
    }
    fitTables(added);
    const found = Array.from(el.querySelectorAll<HTMLElement>('.md-copy-slot'));
    setSlots((cur) => (cur.length === found.length && cur.every((s, i) => s === found[i]) ? cur : found));
    if (perf) {
      const ms = performance.now() - t0;
      perf.n++;
      perf.ms += ms;
      perf.max = Math.max(perf.max, ms);
    }
  }, [text, citeCount, rich, live]);
  // The column got wider or narrower: every table is fitted again.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitTables([el]);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null;
    if (!a) return;
    if (a.classList.contains('cite')) {
      // Always cancel: the chip's "#" would otherwise send the hash router home.
      e.preventDefault();
      onCite?.(Number(a.dataset.cite));
    } else if (isDesktop && isOutside(a.getAttribute('href'))) {
      // The desktop app hands other sites to the system browser.
      e.preventDefault();
      openOutside(a.href);
    }
  };
  // An answer in the other language carries its own direction and language, so a screen reader switches voice.
  const own = autoDir ? textLang(text) : undefined;
  return (
    <>
      <div className={`md ${className || ''}`} dir={own?.dir} lang={own?.lang} onClick={onClick} ref={ref} {...peek.handlers} />
      {slots.map((s) => createPortal(<CopyCode slot={s} />, s, slotKey(s)))}
      {peek.node}
    </>
  );
}
