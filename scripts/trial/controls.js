// The expectation check (docs/TEST_PLAN.md, the ten rules): visits every page and lists what a person
// would trip over. Run after lib.js:
//   node scripts/trial/cdp.mjs 9333 scripts/trial/lib.js scripts/trial/controls.js
// Reports, per page:
//   unlabeled   controls with an icon and no name (rule 1, 9)
//   pointers    sentences that send the person somewhere and are not a button or link (rule 2)
//   teamWords   wording for an organisation, shown in one person's own assistant (rule 3)
//   mute        disabled controls that do not say why (rule 3)
//   deadEnds    empty or failed states with nothing to press (rule 4)
//   small       click targets under 24 px (rule 9, 10)
const personal = !!window.__personal;
const POINTER = /(under|from|open|go to|see)\s+(Settings|the Library|Models|My AI accounts)\b|Settings\s*(→|>|←)|الإعدادات\s*(←|→)/i;
const TEAM = /\b(organisation|organization|colleague|administrator|named person|clearance|library owner|library gap|your team|IT team|classification|workspace owner)\b/i;
// Pages that are about a team by design: how people sign in, who they are, and what an organisation looks like.
const TEAM_PAGES = /settings\/(identity|users|branding)/;
const text = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.getAttribute('placeholder') || [...(el.labels || [])].map((l) => l.innerText).join(' ') || el.closest('.field')?.querySelector('label, .label')?.innerText || '').trim().replace(/\s+/g, ' ');
// A button that is off until the field beside it has something in it explains itself.
const waitsForField = (el) => [...(el.closest('form, .ag-composer, .read-try, .field, .row, .col')?.querySelectorAll('input:not([type=checkbox]):not([type=hidden]), textarea') || [])].some((f) => !f.value);
const sel = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) { const c = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''; p.unshift(e.tagName.toLowerCase() + (c ? '.' + c : '')); } return p.join(' > '); };
const seen = (el) => el.checkVisibility && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
const Q = 'a[href], button, input, select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=switch], [role=checkbox]';
const out = [];
const look = (state) => {
  const r = { state, controls: 0, unlabeled: [], pointers: [], teamWords: [], mute: [], deadEnds: [], small: [] };
  for (const el of document.querySelectorAll(Q)) {
    if (!seen(el)) continue;
    r.controls++;
    const label = text(el);
    const icon = el.querySelector('svg')?.getAttribute('class')?.match(/lucide-([a-z0-9-]+)/)?.[1] || null;
    if (!label && el.type !== 'hidden' && el.type !== 'file') r.unlabeled.push({ el: sel(el), icon });
    if ((el.disabled || el.getAttribute('aria-disabled') === 'true') && !el.getAttribute('title') && !el.closest('[title]') && !/…$/.test(label) && !waitsForField(el)) r.mute.push({ label: label.slice(0, 50), el: sel(el) });
    const b = el.getBoundingClientRect();
    if ((el.tagName === 'BUTTON' || el.tagName === 'A') && (b.width < 24 || b.height < 24) && !(parseFloat(getComputedStyle(el, '::before').top) < 0) && !el.closest('p, .md, li, td, span.tiny, .tiny') && getComputedStyle(el).display !== 'inline') r.small.push({ label: label.slice(0, 40), size: `${Math.round(b.width)}x${Math.round(b.height)}`, el: sel(el) });
  }
  const walker = document.createTreeWalker(document.querySelector('main') || document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s = n.nodeValue.trim(); if (s.length < 8) continue;
    const host = n.parentElement; if (!host || !seen(host) || host.closest('.md, .chat-answer, pre, code, textarea')) continue;
    if (POINTER.test(s) && !host.closest('a, button')) r.pointers.push(s.slice(0, 140));
    if (personal && TEAM.test(s) && !TEAM_PAGES.test(state) && !/whole organisation/.test(s)) r.teamWords.push({ word: s.match(TEAM)[0], text: s.slice(0, 140) });
  }
  // An empty or failed state is a dead end when neither it nor the page around it offers a next step.
  const way = (e) => e.querySelector('a, button') || (document.querySelector('main') || document.body).querySelector('.btn.primary, .btn.danger, form button, .page-head .btn, .page-head a');
  for (const e of document.querySelectorAll('.empty, .error-note, [class*=empty-state]')) if (seen(e) && !way(e)) r.deadEnds.push(e.innerText.trim().replace(/\s+/g, ' ').slice(0, 120));
  out.push(r);
};
await __side(false); await __go('#/');
const first = async (list, q) => { await __go(list, 800); return document.querySelector(q)?.getAttribute('href'); };
const chat = document.querySelector('.side-chat')?.getAttribute('href') || null;
await __go('#/settings');
const settings = [...new Set([...document.querySelectorAll('a[href^="#/settings/"]')].map((a) => a.getAttribute('href')))];
const details = [await first('#/library', 'a[href^="#/library/doc/"]'), await first('#/routines', 'main a[href^="#/routines/"]')];
const pages = ['#/', '#/agent', chat, '#/library', '#/routines', '#/activity', '#/skills', '#/memory', '#/ledger', '#/desks', '#/apps', ...details, '#/settings', ...settings, '#/nowhere'].filter(Boolean);
for (const p of pages) { await __go(p, 900); look(p); }
await __go('#/');
const flagged = out.map((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => k === 'state' || k === 'controls' || (Array.isArray(v) && v.length))));
return { personal, pages: pages.length, controls: out.reduce((n, r) => n + r.controls, 0), totals: Object.fromEntries(['unlabeled', 'pointers', 'teamWords', 'mute', 'deadEnds', 'small'].map((k) => [k, out.reduce((n, r) => n + r[k].length, 0)])), flagged: flagged.filter((r) => Object.keys(r).length > 2) };
