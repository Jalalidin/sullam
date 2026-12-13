// How Sullam reads a page: the script that runs inside it. It returns the visible text in reading order and
// the things on the page a person could use, each given a number (kept on the element as data-sullam-ref so
// a later step finds it again). On a real Chrome it runs once in every frame, numbering on from frame to
// frame, and looks inside components (open shadow roots) as well.
import { SECRET } from '../agent/words.ts';

export interface Item {
  ref: number;
  kind: string;
  label: string;
  href?: string;
  value?: string;
  checked?: boolean;
  options?: string[];
  /** A password, card or one-time-code field: Sullam never types there. */
  secret?: boolean;
  /** A file field. */
  file?: boolean;
  disabled?: boolean;
  /** The frame inside the page this is in, by its name, when it is not the page itself. */
  frame?: string;
  /** That frame's site, when it is another site than the page's. */
  host?: string;
  /**
   * A control that sends a form, read from the page itself rather than its words: the form's method, the
   * fields that say what sending it does (a card, a password, a one-time code, a file chosen to send), and the
   * site it goes to when that is another one.
   */
  submits?: Submits;
}
export interface Submits {
  method: 'get' | 'post' | 'dialog';
  fields: ('card' | 'password' | 'code' | 'file')[];
  to?: string;
}

export interface Snapshot {
  title: string;
  url: string;
  text: string;
  items: Item[];
  /** What happened on the page since it was last read that its text does not show: a question it asked, a new tab. */
  notes?: string[];
}

export const MAX_ITEMS = 120;

/** The site given to a frame whose origin is opaque (a sandboxed frame): never one on any list. */
export const NO_SITE = 'a frame with no site';

/** The control that has the focus in one frame, read in Sullam's own world (chrome.ts, page.ts), for a key press. */
export interface Focused {
  kind: string;
  label: string;
  href?: string;
  /** The frame's real origin ('null' for a sandboxed one). */
  origin?: string;
  /** The focus is inside a frame in this document. */
  inFrame?: boolean;
}
/** Finds the focused control (inside components too); its kind comes from its real tag first, then its role. */
export const focusedJs = `(() => {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const tag = el.tagName.toLowerCase();
  if (tag === 'iframe' || tag === 'frame') return { inFrame: true };
  const type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || '';
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const label = clean(el.getAttribute('aria-label') || el.getAttribute('title') || (tag === 'input' ? (['submit', 'button', 'reset', 'image'].includes(type) ? el.value : '') : el.innerText) || el.getAttribute('name')).slice(0, 90);
  const kind = tag === 'a' ? 'link' : tag === 'select' ? 'choice' : tag === 'textarea' ? 'text box' : tag === 'summary' || tag === 'button' ? 'button'
    : tag === 'input' ? (['submit', 'button', 'reset', 'image'].includes(type) ? 'button' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'option' : type === 'file' ? 'file' : type === 'password' ? 'password box' : 'text box')
    : role ? role.replace('menuitem', 'menu item') : el.isContentEditable ? 'text box' : 'element';
  return { kind, label, href: tag === 'a' ? el.href : undefined, origin: self.origin };
})()`;

/**
 * The reading script. `start` is the last number already used (a frame numbers on from the page around it),
 * `max` how many things it may still number, `deep` whether to look inside components.
 */
export const readingJs = (start = 0, max = MAX_ITEMS, deep = false) => `(() => {
  const SECRET = new RegExp(${JSON.stringify(SECRET.source)}, 'i');
  const DEEP = ${deep ? 'true' : 'false'};
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], [contenteditable=""], [contenteditable=true], summary';
  // Every element, components included, in the order the page lays them out.
  const every = (root, out) => {
    for (const el of root.querySelectorAll('*')) {
      out.push(el);
      if (el.shadowRoot) every(el.shadowRoot, out);
    }
    return out;
  };
  const all = DEEP ? every(document, []) : null;
  (all ? all.filter((e) => e.hasAttribute('data-sullam-ref')) : document.querySelectorAll('[data-sullam-ref]')).forEach((e) => e.removeAttribute('data-sullam-ref'));
  const found = all ? all.filter((e) => e.matches(sel)) : document.querySelectorAll(sel);
  const items = [];
  let n = ${Math.max(0, Math.round(start))};
  for (const el of found) {
    if (items.length >= ${Math.max(0, Math.round(max))} || !visible(el)) continue;
    const ref = ++n;
    el.setAttribute('data-sullam-ref', String(ref));
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    const named = clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt'));
    const label = (named || clean(tag === 'input' && ['submit', 'button', 'reset'].includes(type) ? el.value : el.innerText) || clean(el.getAttribute('name'))).slice(0, 90);
    const kind = tag === 'a' ? 'link' : tag === 'select' ? 'choice' : tag === 'textarea' ? 'text box' : tag === 'summary' ? 'button'
      : tag === 'input' ? (['submit', 'button', 'reset', 'image'].includes(type) ? 'button' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'option' : type === 'file' ? 'file' : type === 'password' ? 'password box' : 'text box')
      : role ? role.replace('menuitem', 'menu item') : tag === 'button' ? 'button' : 'text box';
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    const it = { ref, kind, label };
    if (tag === 'a') it.href = el.href;
    if (type === 'password' || /^cc-|one-time-code/.test(auto) || ((tag === 'input' || tag === 'textarea') && SECRET.test(label + ' ' + (el.getAttribute('name') || '') + ' ' + (el.id || '')))) it.secret = true;
    if (type === 'file') it.file = true;
    if (el.disabled) it.disabled = true;
    if (type === 'checkbox' || type === 'radio') it.checked = !!el.checked;
    else if ((tag === 'input' || tag === 'textarea') && !it.secret && el.value) it.value = String(el.value).slice(0, 80);
    if (tag === 'select') {
      it.options = Array.from(el.options).slice(0, 12).map((o) => clean(o.text).slice(0, 50));
      it.value = clean(el.options[el.selectedIndex] && el.options[el.selectedIndex].text);
    }
    // What pressing it sends, from the form itself: its method, the fields in it that pay, sign in, confirm or
    // upload, and where it goes. Its words are judged separately.
    const form = el.form || null;
    if (form && ((tag === 'button' && (!type || type === 'submit')) || (tag === 'input' && (type === 'submit' || type === 'image')))) {
      const fields = new Set();
      for (const f of Array.from(form.elements)) {
        const ft = (f.getAttribute('type') || '').toLowerCase();
        const fa = (f.getAttribute('autocomplete') || '').toLowerCase();
        const fl = [f.getAttribute('name'), f.id, f.getAttribute('placeholder'), f.getAttribute('aria-label'), f.labels && f.labels[0] && f.labels[0].innerText].join(' ');
        if (/^cc-/.test(fa) || /card.?(number|no)|cc.?num|(^|[^a-z])(cvv|cvc|csc)([^a-z]|$)|expir/i.test(fl)) fields.add('card');
        else if (ft === 'password' || /current-password|new-password/.test(fa)) fields.add('password');
        else if (/one-time-code/.test(fa) || /(^|[^a-z])otp([^a-z]|$)|one.?time|verification.?code/i.test(fl)) fields.add('code');
        if (ft === 'file' && f.files && f.files.length) fields.add('file');
      }
      const m = String(el.getAttribute('formmethod') || form.getAttribute('method') || 'get').toLowerCase();
      it.submits = { method: m === 'post' ? 'post' : m === 'dialog' ? 'dialog' : 'get', fields: Array.from(fields) };
      try {
        const to = new URL(el.getAttribute('formaction') || form.getAttribute('action') || location.href, location.href);
        if (to.host !== location.host) it.submits.to = to.host;
      } catch (e) {}
    }
    items.push(it);
  }
  // The text as a person sees it. Where the page is built from components, their insides are walked too
  // (innerText stops at a component's edge).
  const flat = (top) => {
    let out = '';
    const walk = (node, shown) => {
      if (node.nodeType === 3) {
        if (shown) out += node.nodeValue;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE' || tag === 'IFRAME') return;
      const s = getComputedStyle(node);
      if (s.display === 'none') return;
      const see = s.visibility !== 'hidden';
      const block = !/^(inline|inline-block|inline-flex|contents)$/.test(s.display);
      if (block || tag === 'BR') out += '\\n';
      if (node.shadowRoot) for (const c of node.shadowRoot.childNodes) walk(c, see);
      else if (tag === 'SLOT') {
        const given = node.assignedNodes({ flatten: true });
        for (const c of given.length ? given : node.childNodes) walk(c, see);
      } else for (const c of node.childNodes) walk(c, see);
      if (block) out += '\\n';
    };
    walk(top, true);
    return out.replace(/[ \\t\\u00a0]+/g, ' ').replace(/ ?\\n ?/g, '\\n');
  };
  const body = document.body;
  const raw = !body ? '' : all && all.some((e) => e.shadowRoot) ? flat(body) : body.innerText || '';
  return { title: document.title || '', url: location.href, text: raw.replace(/\\n{3,}/g, '\\n\\n').trim(), items, next: n };
})()`;
