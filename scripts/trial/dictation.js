const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ta = document.querySelector('.ag-composer textarea');
const secs = Number(window.__secs || 16);
const log = [];
const t0 = performance.now();
if (!window.__of) window.__of = window.fetch;
window.fetch = async (...a) => {
  const u = String(a[0]?.url || a[0]);
  if (!u.includes('/api/dictate')) return window.__of(...a);
  const s = performance.now();
  const r = await window.__of(...a);
  let body = null;
  try { body = await r.clone().json(); } catch {}
  log.push({ at: Math.round(s - t0), ms: Math.round(performance.now() - s), q: u.replace(/^.*\/api\/dictate/, '') || '/', audioS: a[1]?.body?.byteLength ? +(a[1].body.byteLength / 32000).toFixed(2) : undefined, text: body?.text, lang: body?.language, serverMs: body?.ms, ok: r.status });
  return r;
};
const before = ta.value;
document.querySelector('.ag-mic').click();
let last = ta.value;
const changes = [];
const labels = [];
let lastLabel = '';
for (let i = 0; i < secs * 20; i++) {
  await sleep(50);
  if (ta.value !== last) { last = ta.value; changes.push({ at: Math.round(performance.now() - t0), text: last }); }
  const l = document.querySelector('.cm-dict [aria-live]')?.textContent || (document.querySelector('.cm-dict') ? '?' : 'no bar');
  if (l !== lastLabel) { lastLabel = l; labels.push({ at: Math.round(performance.now() - t0), label: l }); }
}
const how = window.__end || 'done';
if (how === 'done') [...document.querySelectorAll('.cm-dict button')].find((b) => /Done|تم/.test(b.textContent))?.click();
if (how === 'esc') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
if (how === 'enter') ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(2500);
window.fetch = window.__of;
const toasts = [...document.querySelectorAll('.toast')].map((x) => x.textContent);
return { before, final: ta.value, barGone: !document.querySelector('.cm-dict'), micBack: !!document.querySelector('.ag-mic'), labels, changes, log, toasts, composerClass: document.querySelector('.ag-composer').className };
