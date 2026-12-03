// Shared helpers: go to a page and let every animation and transition reach its end state.
window.__settle = async (ms = 500) => { await new Promise((r) => setTimeout(r, ms)); for (let i = 0; i < 3; i++) { document.getAnimations().forEach((a) => { try { a.finish(); } catch {} }); await new Promise((r) => setTimeout(r, 60)); } };
window.__go = async (hash, ms = 900) => { if (location.hash !== hash) location.hash = hash; await window.__settle(ms); };
window.__side = async (collapsed) => { const app = document.querySelector('.app'); if (app.classList.contains('side-collapsed') !== collapsed) { (collapsed ? document.querySelector('.side-toggle') : document.querySelector('.side-reveal button')).click(); await window.__settle(300); } };


// Defines window.__audit(): which controls on screen would not take a click.
// Window-drag areas follow the browser engine's rule: boxes are read in document order, a "drag" box
// adds its rectangle, a "no-drag" box removes its rectangle; inline boxes and hidden boxes are skipped.
window.__audit = () => {
  const sel = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
      parts.unshift(e.tagName.toLowerCase() + (cls ? '.' + cls : ''));
    }
    return parts.join(' > ');
  };
  const val = (cs) => cs.getPropertyValue('-webkit-app-region') || cs.webkitAppRegion || '';
  const regs = [];
  const push = (drag, x, y, w, h, who) => { if (w > 0 && h > 0) regs.push({ drag, x, y, w, h, who }); };
  const pseudo = (el, which) => {
    const cs = getComputedStyle(el, which);
    if (!cs.content || cs.content === 'none' || cs.content === 'normal' || cs.display === 'none' || cs.display === 'inline' || cs.visibility !== 'visible') return;
    const v = val(cs); if (v !== 'drag' && v !== 'no-drag') return;
    const b = el.getBoundingClientRect(); const p = getComputedStyle(el);
    const w = parseFloat(cs.width) || 0, h = parseFloat(cs.height) || 0;
    let x = b.left + parseFloat(p.borderLeftWidth), y = b.top + parseFloat(p.borderTopWidth);
    if (cs.position === 'absolute' || cs.position === 'fixed') { x += parseFloat(cs.left) || 0; y += parseFloat(cs.top) || 0; }
    else { x += parseFloat(p.paddingLeft); if (cs.position !== 'sticky') y += parseFloat(p.paddingTop) - el.scrollTop; }
    push(v === 'drag', x, y, w, h, sel(el) + which);
  };
  const walk = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const v = val(cs);
    if ((v === 'drag' || v === 'no-drag') && cs.visibility === 'visible' && cs.display !== 'inline' && cs.display !== 'contents') {
      const b = el.getBoundingClientRect(); push(v === 'drag', b.left, b.top, b.width, b.height, sel(el));
    }
    pseudo(el, '::before');
    for (const c of el.children) walk(c);
    pseudo(el, '::after');
  };
  walk(document.body);
  const dragAt = (x, y) => { let d = false, by = ''; for (const r of regs) if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) { d = r.drag; by = r.who; } return d ? by : ''; };

  const reactClick = (el) => { const k = Object.keys(el).find((n) => n.startsWith('__reactProps')); return !!(k && el[k] && typeof el[k].onClick === 'function'); };
  const Q = 'a[href], button, input, select, textarea, summary, label, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], [role=checkbox], [role=link], [contenteditable=""], [contenteditable=true], [tabindex]:not([tabindex="-1"])';
  const all = new Set(document.querySelectorAll(Q));
  for (const el of document.querySelectorAll('body *')) if (!all.has(el) && reactClick(el)) all.add(el);
  const inDrag = [], covered = [], noPointer = [], underLights = [], dead = [];
  // macOS window buttons sit over the page at about 8..78 x 10..38 (placed at 16,19 by the main process).
  const mac = document.documentElement.classList.contains('desktop-darwin');
  const L = { x: 8, y: 10, r: 78, b: 38 };
  const handlers = ['onClick', 'onMouseDown', 'onPointerDown', 'onMouseUp', 'onPointerUp', 'onChange', 'onSubmit'];
  const props = (el) => { const k = Object.keys(el).find((n) => n.startsWith('__reactProps')); return (k && el[k]) || {}; };
  const alive = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const p = props(e); if (handlers.some((h) => typeof p[h] === 'function')) return true;
      if (e !== el && (e.tagName === 'A' && e.getAttribute('href') || e.tagName === 'LABEL' || e.tagName === 'SUMMARY')) return true;
    }
    if (el.tagName === 'BUTTON') return !!el.closest('form') && (el.type === 'submit' || el.type === 'reset');
    if (el.tagName === 'A') return !!el.getAttribute('href');
    return true;
  };
  let checked = 0;
  for (const el of all) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) continue;
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
    // Skip what a scrolling ancestor has scrolled out of view.
    let clipped = false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const o = getComputedStyle(a); if (!/auto|scroll|hidden|clip/.test(o.overflowX + o.overflowY)) continue;
      const r = a.getBoundingClientRect(); if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) { clipped = true; break; }
    }
    if (clipped) continue;
    checked++;
    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.getAttribute('placeholder') || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const at = { el: sel(el), label, side: !!el.closest('.side'), panel: !!el.closest('.app > .panel'), layer: !!el.closest('.popover, .menu, [role=menu], [role=dialog], .overlay, .sheet-overlay, .palette-overlay, .toasts'), x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) };
    if (mac && b.width < 400 && b.left < L.r && b.right > L.x && b.top < L.b && b.bottom > L.y) underLights.push(at);
    if ((el.tagName === 'BUTTON' || el.tagName === 'A') && !alive(el)) dead.push(at);
    const top = document.elementFromPoint(cx, cy);
    const mine = top && (el.contains(top) || top.contains(el) && top.closest(Q) === el.closest(Q));
    if (!top || (!mine && !(el.tagName === 'LABEL' || top.closest('label') && top.closest('label').contains(el)))) {
      if (getComputedStyle(el).pointerEvents === 'none') noPointer.push(at);
      else if (top && !top.closest('[inert]') ) covered.push({ ...at, by: sel(top) });
      continue;
    }
    // Centre and four inset points: any of them inside a drag area means part of the control drags the window.
    const pts = [[cx, cy], [b.left + 3, b.top + 3], [b.right - 3, b.top + 3], [b.left + 3, b.bottom - 3], [b.right - 3, b.bottom - 3]];
    const hits = pts.map(([x, y]) => dragAt(x, y));
    if (hits[0]) inDrag.push({ ...at, part: 'all', by: hits[0] });
    else if (hits.some(Boolean)) inDrag.push({ ...at, part: 'edge', by: hits.find(Boolean) });
  }
  return { page: location.hash, win: [innerWidth, innerHeight], app: document.querySelector('.app')?.className, regions: regs.filter((r) => r.drag).map((r) => `${r.who} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)}`), checked, inDrag, covered, noPointer, underLights, dead };
};

