// Visits every page in each sidebar state, opens menus, dialogs, sheets and panels, and gathers what would not take a click.
// window.__cfg: { sizes: [[w,h]…] | null (keep the current size), layers: bool, legacy: bool }
const cfg = window.__cfg || { sizes: [[1200, 780]], layers: true };
const LAYER = '.popover, .menu, [role=menu], [role=dialog], .overlay, .sheet-overlay, .palette-overlay';
const issues = new Map(); const visited = []; const skipped = [];
const note = (state, inLayer, inSide, inPanel) => {
  const a = __audit(); visited.push(`${state} (${a.checked})`);
  for (const k of ['inDrag', 'covered', 'noPointer', 'underLights', 'dead']) for (const i of a[k]) {
    if (k === 'covered' && ((inLayer && !i.layer) || (inSide && !i.side) || (inPanel && !i.panel))) continue;
    const key = [k, i.el, i.label, i.by || '', i.part || ''].join('|');
    const e = issues.get(key) || { kind: k, el: i.el, label: i.label, by: i.by, part: i.part, at: `${i.x},${i.y} ${i.w}x${i.h}`, states: [] };
    e.states.push(state); issues.set(key, e);
  }
  return a;
};
const key = (k) => { for (const t of [document.activeElement || document.body, document]) t.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); };
const layerUp = () => [...document.querySelectorAll(LAYER)].some((e) => e.checkVisibility && e.checkVisibility());
const closeAll = async () => {
  for (let i = 0; i < 4 && layerUp(); i++) {
    key('Escape'); await __settle(260);
    if (!layerUp()) break;
    const x = [...document.querySelectorAll('.overlay button, .sheet-overlay button, .popover button')].find((b) => /^(Close|Cancel|إغلاق|إلغاء)$/.test((b.getAttribute('aria-label') || b.innerText || '').trim()));
    if (x) { x.click(); await __settle(260); } else { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.click(); await __settle(200); }
  }
};
const byLabel = (root, re) => [...document.querySelectorAll(root)].find((b) => b.checkVisibility() && re.test(((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' + (b.innerText || '')).trim()));
const open = async (state, el, inner) => {
  if (!el) { skipped.push(state); return; }
  el.click(); await __settle(380);
  if (!layerUp()) { skipped.push(state + ' (nothing opened)'); return; }
  note(state, true);
  if (cfg.legacy) { __legacy(true); const a = __audit(); __legacy(false); const bad = a.inDrag.filter((i) => i.layer); if (bad.length) visited.push(`BEFORE-FIX ${state}: ${bad.length} in drag, e.g. ${bad[0].label || bad[0].el} @${bad[0].x},${bad[0].y} by ${bad[0].by}`); }
  if (inner) await inner();
  await closeAll();
};
// What the build was like before the layer rule: layers carry no value of their own.
window.__legacy = (on) => { let st = document.getElementById('__legacy'); if (on && !st) { st = document.createElement('style'); st.id = '__legacy'; st.textContent = 'html.desktop :is(.overlay, .sheet-overlay, .palette-overlay, .side-scrim, .prs-scrim, .popover, .menu, [role="dialog"], [role="menu"], [role="listbox"]) { -webkit-app-region: inherit !important; }'; document.head.append(st); } else if (!on && st) st.remove(); };
const side = async (collapsed) => { if (document.querySelector('.side-toggle')?.checkVisibility() || document.querySelector('.side-reveal button')?.checkVisibility()) await __side(collapsed); };

await closeAll(); await side(false); await __go('#/');
const first = async (list, sel) => { await __go(list, 800); return document.querySelector(sel)?.getAttribute('href'); };
const chat = document.querySelector('.side-chat')?.getAttribute('href') || await first('#/', 'a[href^="#/chat/"]');
await __go('#/settings');
// The personal edition folds the rarer settings under "Advanced"; open it so its pages are visited too.
const more = document.querySelector('.side-more[aria-expanded="false"]'); if (more) { more.click(); await __settle(300); }
const settings =[...new Set([...document.querySelectorAll('a[href^="#/settings/"]')].map((a) => a.getAttribute('href')))];
const details = [await first('#/library', 'a[href^="#/library/doc/"]'), await first('#/routines', 'main a[href^="#/routines/"]'), await first('#/desks', 'main a[href^="#/desk/"]'), await first('#/apps', 'main a[href^="#/apps/"]')];
const pages = ['#/', '#/agent', chat, '#/library', '#/routines', '#/activity', '#/skills', '#/memory', '#/ledger', '#/desks', '#/apps', ...details, '#/settings', ...settings, '#/nowhere'].filter(Boolean);
const narrow = () => innerWidth <= 980;

for (const size of cfg.sizes || [null]) {
  if (size) { window.resizeTo(size[0], size[1]); await __settle(400); }
  const W = `${innerWidth}w`;
  for (const p of pages) for (const collapsed of narrow() ? [false] : [false, true]) {
    await __go(p, 700); await side(collapsed);
    // Some addresses open a sheet themselves (#/settings/models?add=1): check it as a layer, then the page under it.
    if (layerUp()) { note(`${W} ${p} ${collapsed ? 'side hidden' : 'side shown'} + opened by its address`, true); await closeAll(); }
    note(`${W} ${p} ${narrow() ? '' : collapsed ? 'side hidden' : 'side shown'}`);
    if (narrow()) { // the drawer, opened from the bar at the top
      const m = byLabel('.mobile-bar button', /^(Menu|القائمة)/); if (m) { m.click(); await __settle(350); note(`${W} ${p} + drawer`, false, true); document.querySelector('.side-scrim')?.click(); await __settle(250); }
    }
    if (cfg.layers && !collapsed) { // sheets and dialogs opened from the page itself
      const text = (b) => (b.innerText || b.getAttribute('aria-label') || '').trim();
      // "Add a folder" opens the system's folder picker, a window of its own that the page cannot close.
      const cand = () => [...document.querySelectorAll('main button')].filter((b) => b.checkVisibility() && !b.disabled && !b.closest('.mobile-bar, .ag-composer') && /^(Add|New|Invite|Create|Upload|Import|أضف|إضافة|جديد)/.test(text(b)) && !/folder|مجلد/i.test(text(b)));
      const labels = [...new Set(cand().map(text))].slice(0, 3);
      for (const label of labels) { const b = cand().find((x) => text(x) === label); const before = location.hash; await open(`${W} ${p} + "${label.slice(0, 30)}"`, b); if (location.hash !== before) await __go(p, 600); }
    }
  }
  await side(false);
  if (!cfg.layers) continue;
  for (const p of ['#/', chat].filter(Boolean)) for (const collapsed of narrow() ? [false] : [false, true]) {
    await __go(p, 700); await side(collapsed);
    const tag = `${W} ${p} ${narrow() ? '' : collapsed ? 'side hidden' : 'side shown'}`;
    if (!collapsed && !narrow()) {
      await open(`${tag} + search`, byLabel('.side-nav button, .side-top button', /Search|بحث/));
      await open(`${tag} + updates`, byLabel('.side-foot button', /Updates|التنبيهات/));
      await open(`${tag} + account menu`, document.querySelector('.side-me'));
      await open(`${tag} + status`, document.querySelector('.side-brand'));
      // A ⋯ button beside a chat row, where the shell has one (the personal sidebar keeps chat options in the chat's top bar).
      const more = document.querySelector('a.side-chat')?.parentElement?.querySelector(':scope > button:not(.side-chat)');
      if (more) await open(`${tag} + history row menu`, more);
    }
    if (narrow()) await open(`${tag} + updates (bar)`, byLabel('.mobile-bar button', /Updates|التنبيهات/));
    await open(`${tag} + composer plus`, document.querySelector('.ag-composer .ag-plus'));
    await open(`${tag} + model picker`, document.querySelector('.ag-composer .mp-trigger'));
    if (p === chat) {
      await open(`${tag} + conversation options`, byLabel('.topbar button', /Conversation options|خيارات المحادثة/), async () => {
        const del = byLabel('.menu button, [role=menu] button, [role=menuitem]', /Delete|حذف/); if (!del) return;
        del.click(); await __settle(380); if (document.querySelector('.overlay')) note(`${tag} + delete confirmation`, true);
      });
      const cite = document.querySelector('.chat button[class*="cite"], .chat a[class*="cite"], .md .cite');
      if (cite) await open(`${tag} + source`, cite);
      // Under 1120 px the panel lies over the page like a drawer (shell.css): then only its own controls must be uncovered.
      const over = () => getComputedStyle(document.querySelector('.app > .panel') || document.body).position === 'fixed';
      for (const re of [/Side panel|اللوحة الجانبية/, /^Side chat|محادثة جانبية/]) {
        const b = byLabel('.topbar button', re); if (!b) continue; b.click(); await __settle(450); note(`${tag} + ${re.source.split('|')[0]}`, false, false, over());
        for (const tab of document.querySelectorAll('.dock-tabs button')) { tab.click(); await __settle(350); note(`${tag} + panel tab ${tab.innerText.trim()}`, false, false, over());
          const rowB = document.querySelector('.dock-row'); if (rowB && /Side chat|محادثة/.test(tab.innerText)) { rowB.click(); await __settle(500); note(`${tag} + open side chat`, false, false, over()); byLabel('.dock-sub button', /Back|العودة|Side chats/)?.click(); await __settle(300); } }
        const x = byLabel('.dock-head button', /Close the panel|إغلاق اللوحة/); if (x) { x.click(); await __settle(300); }
      }
    }
  }
  await side(false);
}
if (cfg.sizes) { window.resizeTo(1200, 780); await __settle(300); }
await closeAll(); await __go('#/');
return { win: [innerWidth, innerHeight], dir: document.documentElement.dir, pages: pages.length, states: visited.filter((v) => !v.startsWith('BEFORE-FIX')).length, beforeFix: visited.filter((v) => v.startsWith('BEFORE-FIX')), lowCounts: visited.filter((v) => / \((0|1|2)\)$/.test(v)), skipped, issues: [...issues.values()].map((i) => ({ ...i, n: i.states.length, states: i.states.slice(0, 3) })) };
