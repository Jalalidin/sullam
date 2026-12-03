// G8: a meeting from a recorded conversation in a trial copy. Run after fake-mic.js with the recording:
//   node scripts/trial/cdp.mjs 9333 <meeting.wav> scripts/trial/fake-mic.js scripts/trial/meeting.js
// Starts a meeting (consent ticked, microphone only), lets the recording play, waits for the spoken
// request to be answered, ends the meeting and reports what the page shows.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms) => {
  for (let i = 0; i < ms / 250; i++) {
    if (ok()) return true;
    await sleep(250);
  }
  return false;
};
if (navigator.mediaDevices.getUserMedia.__fake !== true) return { error: 'the stand-in microphone is not in place' };
location.hash = '#/meeting/new';
if (!(await until(() => document.querySelector('.mt-start-go button[type=submit]'), 8000))) return { error: 'no start form' };
const go = document.querySelector('.mt-start-go button[type=submit]');
const disabledBefore = go.disabled;
document.querySelector('.mt-check input[type=checkbox]').click();
await sleep(200);
go.click();
if (!(await until(() => /#\/meeting\/(?!new)/.test(location.hash), 8000))) return { error: 'meeting did not open', hash: location.hash };
const id = location.hash.split('/').pop();
const text = (sel) => [...document.querySelectorAll(sel)].map((x) => x.textContent.trim().replace(/\s+/g, ' ').slice(0, 200));
// The recording is 19 s; speech is read phrase by phrase, and the request then runs as a task.
const t0 = performance.now();
await until(() => document.querySelectorAll('.mt-line').length >= 3, 60000);
const heardAfter = Math.round((performance.now() - t0) / 1000);
await until(() => document.querySelector('.mt-asked') && !document.querySelector('.mt-writing'), 90000);
await sleep(2000);
const live = { heardAfter, lines: text('.mt-line'), asked: text('.mt-asked'), chat: text('.mt-chat').slice(-2) };
const end = [...document.querySelectorAll('.mt-actions button')].find((b) => /End meeting|إنهاء الاجتماع/.test(b.textContent));
end?.click();
await sleep(800);
// A confirm dialog may ask first.
const confirm = [...document.querySelectorAll('[role=dialog] button')].find((b) => /End|إنهاء/.test(b.textContent));
confirm?.click();
await until(() => !document.querySelector('.mt-writing') && document.querySelector('.mt-notes, .mt-tabs'), 120000);
await sleep(1500);
const m = await (await fetch(`/api/meetings/${id}`)).json();
return {
  disabledBefore,
  id,
  live,
  after: {
    state: text('.mt-state'),
    tabs: text('.mt-tabs button'),
    notes: text('.mt-notes').slice(0, 3),
    summary: (m.meeting?.summary || m.summary || '').slice(0, 300),
    decisions: m.meeting?.decisions || m.decisions,
    actions: m.meeting?.actions || m.actions,
    lines: (m.lines || []).length,
  },
};
