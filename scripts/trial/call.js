// Drives one voice call in a trial copy and reports what the call bar showed, what was fetched and what was played.
//   window.__plan = [{ at: ms, do: 'speak' | 'click' | 'js', arg }]   window.__secs = how long to watch
// Needs call-mic.js first: the microphone must be the stand-in before Talk is clicked.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (navigator.mediaDevices.getUserMedia.__fake !== true || !window.__speak) return { error: 'the microphone is not the stand-in; load call-mic.js first' };
const t0 = performance.now();
const at = () => Math.round(performance.now() - t0);
const fetches = [];
if (!window.__of) window.__of = window.fetch;
window.fetch = async (...a) => {
  const u = String(a[0]?.url || a[0]);
  if (!/\/api\/(voice|chat|dictate|jobs)/.test(u)) return window.__of(...a);
  const s = at();
  const r = await window.__of(...a);
  let body = null;
  try { if ((r.headers.get('content-type') || '').includes('json')) body = await r.clone().json(); } catch {}
  let sent = null;
  try { sent = typeof a[1]?.body === 'string' ? JSON.parse(a[1].body) : null; } catch {}
  const brief = (o) => (o ? JSON.stringify(o, (k, v) => (k === 'token' ? '***' : typeof v === 'string' && v.length > 140 ? v.slice(0, 140) + '…' : v)).slice(0, 420) : undefined);
  fetches.push({ at: s, ms: at() - s, path: u.replace(/^.*\/api\//, ''), status: r.status, sent: brief(sent), got: brief(body) });
  return r;
};
const plays = [];
if (!window.__os) window.__os = AudioBufferSourceNode.prototype.start;
AudioBufferSourceNode.prototype.start = function (...a) {
  // Sounds the test itself plays into the stand-in microphone are not the assistant speaking.
  if (!this.__mic) plays.push({ at: at(), secs: +(this.buffer?.duration || 0).toFixed(2) });
  return window.__os.apply(this, a);
};
// Sound cut off before its end (cut-in, Interrupt, "stop").
const cuts = [];
if (!window.__ostop) window.__ostop = AudioBufferSourceNode.prototype.stop;
AudioBufferSourceNode.prototype.stop = function (...a) {
  if (!this.__mic) cuts.push(at());
  return window.__ostop.apply(this, a);
};
const speak = (name) => {
  const buf = window.__sounds[name || 'en'];
  const dest = window.__mics[window.__mics.length - 1];
  const src = window.__actx.createBufferSource();
  src.__mic = true;
  src.buffer = buf;
  src.connect(dest);
  src.start();
};
const seen = [];
let last = '';
const snap = () => {
  const bar = document.querySelector('.call-bar');
  return bar ? `${bar.innerText.replace(/\s+/g, ' ').trim()} [${bar.className.replace('call-bar', '').trim()}]` : 'no bar';
};
if (window.__start !== false) document.querySelector('.ag-talk').click();
const plan = (window.__plan || []).slice().sort((a, b) => a.at - b.at);
const secs = Number(window.__secs || 30);
const done = [];
for (let i = 0; i < secs * 10; i++) {
  await sleep(100);
  while (plan.length && plan[0].at <= at()) {
    const p = plan.shift();
    try {
      if (p.do === 'speak') speak(p.arg);
      else if (p.do === 'click') {
        const b = [...document.querySelectorAll('.call-bar button, .ag-talk')].find((x) => `${x.getAttribute('aria-label') || ''} ${x.textContent || ''}`.includes(p.arg));
        if (!b) throw new Error('no such button');
        b.click();
      }
      else if (p.do === 'js') await new Function(`return (async () => { ${p.arg} })()`)();
      done.push({ at: at(), did: p.do, arg: String(p.arg || '').slice(0, 60) });
    } catch (e) {
      done.push({ at: at(), failed: p.do, why: String(e.message || e) });
    }
  }
  const s = snap();
  const k = s.replace(/\d+:\d\d/, '');
  if (k !== last) {
    last = k;
    seen.push({ at: at(), bar: s });
  }
}
window.fetch = window.__of;
AudioBufferSourceNode.prototype.start = window.__os;
AudioBufferSourceNode.prototype.stop = window.__ostop;
const text = (sel) => [...document.querySelectorAll(sel)].map((x) => x.innerText.replace(/\s+/g, ' ').trim().slice(0, 220));
return { hash: location.hash, done, seen, plays, cuts, fetches, toasts: text('.toast'), page: (document.querySelector('main') || document.body).innerText.replace(/\s+/g, ' ').slice(-700), talkOn: !!document.querySelector('.ag-talk.on'), micsOpen: window.__mics.filter((d) => d.stream.getTracks().some((t) => t.readyState === 'live')).length };
