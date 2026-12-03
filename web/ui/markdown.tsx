// Markdown with citations. [1] style markers become small chips; clicking one calls onCite(n).
// Code blocks get a copy button, the name of their language and, for known languages, their parts
// told apart (by weight and shade: Sullam has no colour). Maths written as TeX is typeset.
// Both of those are fetched the first time an answer needs them, never before.
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { isArabic, useI18n } from '../lib/i18n.tsx';
import { isDesktop, openOutside } from '../lib/desktop.ts';
import { ICONS } from './icon-set.ts';
import { useCitePeek } from './cite-peek.tsx';
import type { Citation } from '../lib/types.ts';

marked.setOptions({ gfm: true, breaks: true });

/** A web address on another site (not a route inside this app). */
const isOutside = (href: string | null) => !!href && /^https?:\/\//i.test(href) && !href.startsWith(`${location.origin}/`);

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

/** Tells the parts of a code block apart, when its language is named and known. */
function paintCode(frag: DocumentFragment) {
  for (const code of frag.querySelectorAll('pre > code')) {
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
      code.innerHTML = hljs.highlight(code.textContent || '', { language: lang, ignoreIllegals: true }).value;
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
    try {
      // trust stays off: no links, no raw HTML, no classes or ids from the text.
      el.innerHTML = katex.renderToString(item.tex, { displayMode: item.display, throwOnError: true, strict: 'ignore', trust: false, maxSize: 20, maxExpand: 500 });
      return el;
    } catch {
      /* not TeX after all: it is shown as it was written */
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

/** Parses, sanitises, turns [n] into chips, and marks outside links. `copy` wraps code blocks with a slot for the copy button. */
function build(text: string, citeCount: number, copy: boolean): DocumentFragment {
  const math = extractMath(text || '');
  const html = marked.parse(math.text, { async: false }) as string;
  const frag = DOMPurify.sanitize(html, { ADD_ATTR: ['target'], RETURN_DOM_FRAGMENT: true });
  if (math.items.length) placeMath(frag, math.items);
  addCites(frag, citeCount);
  linkPhones(frag);
  paintCode(frag);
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
 * Puts the new content into el, keeping every top-level block that did not change. While an answer
 * streams only its last block is touched, so earlier text keeps its selection and nothing flickers.
 */
function morph(el: HTMLElement, frag: DocumentFragment) {
  const old = Array.from(el.childNodes);
  const next = Array.from(frag.childNodes);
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
  });
  for (let i = old.length - 1; i >= next.length; i--) old[i].remove();
}

/** A table wider than its column lets short phrases wrap before it falls back to scrolling sideways. */
function fitTables(el: HTMLElement) {
  for (const table of el.querySelectorAll<HTMLElement>('table')) {
    table.classList.remove('fit');
    if (table.scrollWidth > table.clientWidth + 1) table.classList.add('fit');
  }
}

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

/** `cites`: the answer's sources, so pointing at a numbered citation shows where it comes from (cite-peek.tsx). */
export function Markdown({ text, citeCount = 0, onCite, cites, className, autoDir = true }: { text: string; citeCount?: number; onCite?: (n: number) => void; cites?: Citation[]; className?: string; autoDir?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const peek = useCitePeek(cites);
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  // Drawn again once the code painter or the typesetter has arrived.
  const rich = useSyncExternalStore(onRich, () => richVersion);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    morph(el, build(text, citeCount, true));
    fitTables(el);
    const found = Array.from(el.querySelectorAll<HTMLElement>('.md-copy-slot'));
    setSlots((cur) => (cur.length === found.length && cur.every((s, i) => s === found[i]) ? cur : found));
  }, [text, citeCount, rich]);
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
  return (
    <>
      <div className={`md ${className || ''}`} dir={autoDir ? (isArabic(text) ? 'rtl' : 'ltr') : undefined} onClick={onClick} ref={ref} {...peek.handlers} />
      {slots.map((s) => createPortal(<CopyCode slot={s} />, s, slotKey(s)))}
      {peek.node}
    </>
  );
}
