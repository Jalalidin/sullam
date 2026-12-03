// Types a question into the message box, sends it and waits for the answer.
// Set window.__ask first to change the question.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const box = document.querySelector('textarea');
if (!box) return { error: 'no message box' };
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, window.__ask || 'Reply with exactly: ready');
box.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(150);
box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const t0 = performance.now();
for (let i = 0; i < 240; i++) {
  await sleep(500);
  const a = document.querySelector('.chat-answer:not(.streaming) .chat-answer-body');
  if (a && !document.querySelector('.chat-answer.streaming')) break;
}
await sleep(800);
return {
  secs: Math.round((performance.now() - t0) / 100) / 10,
  hash: location.hash.replace(/[a-z0-9_]{12,}/gi, '***'),
  answer: [...document.querySelectorAll('.chat-answer-body')].pop()?.innerText.slice(0, 400) || null,
  tag: document.querySelector('.chat-model')?.textContent || null,
  card: document.querySelector('.connect-card')?.innerText.slice(0, 400) || null,
  cardButtons: [...document.querySelectorAll('.connect-card button')].map((b) => b.textContent.trim()),
  footer: document.querySelector('.chat-note')?.textContent.trim() || null,
  error: document.querySelector('.chat-error, .turn-error')?.textContent.slice(0, 200) || null,
};
