// Sullam inside a system the organisation already runs. That system adds one line to its pages:
//   <script src="https://<this server>/embed.js" data-system="Leasing System" defer></script>
// and a Sullam button appears; it opens a side panel (this same app, in a frame) that knows what the
// person has on screen. The panel is the signed-in person's own Sullam: same access, same trust rules,
// same ledger. Only the origins named in SULLAM_EMBED_ORIGINS (embedOrigins in the config file) may frame it.
import { Hono } from 'hono';
import { config } from './config.ts';

/** Origins allowed to show Sullam in a frame ("https://leasing.example.com, http://localhost:4400"). */
export const embedOrigins = () =>
  config.embedOrigins
    .map((s) => s.replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\/[^\s/]+$/i.test(s));

/** The frame-ancestors part of the page's content-security policy. */
export const frameAncestors = () => {
  const o = embedOrigins();
  return o.length ? `frame-ancestors 'self' ${o.join(' ')}` : "frame-ancestors 'none'";
};

// Runs in the host system's page. No dependencies, no access to the host page beyond the context it is given.
const SCRIPT = String.raw`(function () {
  if (window.Sullam && window.Sullam.__loaded) return;
  var tag = document.currentScript;
  var base = new URL(tag.src).origin;
  var system = tag.getAttribute('data-system') || document.title || '';
  var side = tag.getAttribute('data-side') === 'left' ? 'left' : 'right';
  var ctx = { system: system, label: '', detail: '' };
  var open = false, ready = false, frame = null;

  var css = document.createElement('style');
  css.textContent =
    '.sullam-launch{position:fixed;bottom:22px;' + side + ':22px;z-index:2147483000;display:flex;align-items:center;gap:9px;height:46px;padding:0 18px 0 14px;border:0;border-radius:23px;background:#191919;color:#fff;font:600 14.5px/1 system-ui,-apple-system,"Segoe UI",sans-serif;cursor:pointer;box-shadow:0 6px 22px rgba(0,0,0,.28);transition:transform .16s ease,box-shadow .16s ease}' +
    '.sullam-launch:hover{transform:translateY(-1px);box-shadow:0 9px 26px rgba(0,0,0,.34)}' +
    '.sullam-launch svg{width:20px;height:20px}' +
    '.sullam-panel{position:fixed;top:12px;bottom:12px;' + side + ':12px;width:min(440px,calc(100vw - 24px));z-index:2147483001;border:1px solid rgba(0,0,0,.16);border-radius:14px;overflow:hidden;background:#fbfbfb;box-shadow:0 18px 60px rgba(0,0,0,.28);transform:translateX(' + (side === 'left' ? '-' : '') + '110%);transition:transform .26s cubic-bezier(.2,.8,.2,1)}' +
    '.sullam-panel.open{transform:none}' +
    '.sullam-panel iframe{width:100%;height:100%;border:0;display:block}' +
    '.sullam-close{position:absolute;top:9px;' + (side === 'left' ? 'left' : 'right') + ':10px;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:#666666;font:400 20px/1 system-ui;cursor:pointer}' +
    '.sullam-close:hover{background:rgba(0,0,0,.08)}';
  document.head.appendChild(css);

  var btn = document.createElement('button');
  btn.className = 'sullam-launch';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Ask Sullam');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 20h5v-5h5v-5h6"/></svg><span>Ask Sullam</span>';
  var panel = document.createElement('div');
  panel.className = 'sullam-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Sullam');
  var close = document.createElement('button');
  close.className = 'sullam-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Close Sullam');
  close.textContent = '×';
  panel.appendChild(close);

  function send() {
    if (frame && ready) frame.contentWindow.postMessage({ type: 'sullam:context', system: ctx.system, label: ctx.label, detail: ctx.detail }, base);
  }
  function show(on) {
    open = on;
    if (on && !frame) {
      frame = document.createElement('iframe');
      frame.title = 'Sullam';
      frame.allow = 'clipboard-write';
      frame.src = base + '/?embed=1#/';
      panel.insertBefore(frame, close);
    }
    panel.classList.toggle('open', on);
    btn.style.display = on ? 'none' : '';
    if (on) send();
  }
  btn.addEventListener('click', function () { show(true); });
  close.addEventListener('click', function () { show(false); });
  window.addEventListener('message', function (e) {
    if (e.origin !== base || !e.data) return;
    if (e.data.type === 'sullam:ready') { ready = true; send(); }
    if (e.data.type === 'sullam:close') show(false);
  });
  function mount() { document.body.appendChild(btn); document.body.appendChild(panel); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

  window.Sullam = {
    __loaded: true,
    /** Tell Sullam what the person is looking at: setContext('Contract LC-2026-0142', 'optional detail'). */
    setContext: function (label, detail) { ctx.label = String(label || '').slice(0, 160); ctx.detail = String(detail || '').slice(0, 400); send(); },
    open: function () { show(true); },
    close: function () { show(false); }
  };
})();`;

export const embedRouter = new Hono();
embedRouter.get('/embed.js', (c) => {
  c.header('content-type', 'text/javascript; charset=utf-8');
  c.header('cache-control', 'public, max-age=300');
  c.header('cross-origin-resource-policy', 'cross-origin');
  return c.body(SCRIPT);
});
