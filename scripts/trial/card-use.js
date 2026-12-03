// Under an offline answer: press the card's "Use ..." button, then "Ask again" in the notice,
// and wait for the same question to be answered by the model that was just connected.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const card = document.querySelector('.connect-card');
if (!card) return { error: 'no card under the answer' };
// Finding the tools takes a few seconds the first time.
for (let i = 0; i < 60 && !card.querySelector('.connect-card-use'); i++) await sleep(500);
const use = card.querySelector('.connect-card-use');
if (!use) return { error: 'no tool is signed in on this computer', card: card.innerText };
const before = document.querySelectorAll('.chat-answer').length;
use.click();
const t0 = performance.now();
let toast = null;
for (let i = 0; i < 240 && !toast; i++) {
  await sleep(500);
  toast = [...document.querySelectorAll('.toast')].find((x) => /Connected/.test(x.textContent));
}
const connectSecs = Math.round((performance.now() - t0) / 100) / 10;
if (!toast) return { error: 'no "Connected" notice', failures: [...document.querySelectorAll('.connect-err')].map((x) => x.textContent.slice(0, 160)) };
const notice = toast.textContent;
const again = [...toast.querySelectorAll('button')].find((b) => /Ask again/.test(b.textContent));
const cardGone = !document.querySelector('.connect-card');
again?.click();
const t1 = performance.now();
for (let i = 0; i < 240; i++) {
  await sleep(500);
  if (document.querySelectorAll('.chat-answer:not(.streaming)').length > before && !document.querySelector('.chat-answer.streaming')) break;
}
await sleep(800);
return {
  connectSecs,
  notice,
  askAgain: !!again,
  cardGone,
  answerSecs: Math.round((performance.now() - t1) / 100) / 10,
  answers: document.querySelectorAll('.chat-answer').length,
  last: [...document.querySelectorAll('.chat-answer-body')].pop()?.innerText.slice(0, 300),
  tag: [...document.querySelectorAll('.chat-block')].pop()?.querySelector('.chat-model')?.textContent || null,
  cardNow: !!document.querySelector('.connect-card'),
  box: [...document.querySelectorAll('.composer button, .cmp button, .chat-foot button')].map((b) => b.textContent.trim()).filter((x) => x && x.length < 30).slice(0, 5),
};
