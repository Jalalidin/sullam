// First run on an empty profile: "Just for me", a name, then stop at step 2 (connect a model).
// Prints what step 2 shows. Account names from the tools are never printed.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const btn = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent));
const type = (el, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
// "Just for me" is the first choice, in either language.
const mine = btn(/Just for me/) || (!document.querySelector('.connect, .signin-card input') && document.querySelector('.signin-card .setup-choice'));
if (mine) {
  mine.click();
  await sleep(400);
  const name = document.querySelector('.signin-card input');
  type(name, 'Trial Owner');
  await sleep(100);
  document.querySelector('.signin-card form').requestSubmit();
}
// Step 2 looks for the AI tools on this computer; that takes a few seconds.
for (let i = 0; i < 40 && (!document.querySelector('.connect') || document.querySelector('.connect-found [role=status]')); i++) await sleep(500);
const card = document.querySelector('.signin-card');
return {
  heading: card?.querySelector('h2')?.textContent,
  sub: card?.querySelector('.signin-org')?.textContent,
  wide: card?.classList.contains('wide'),
  rows: [...document.querySelectorAll('.connect-row')].map((r) => ({ name: r.querySelector('b')?.textContent, state: r.querySelector('.connect-state')?.textContent, action: r.querySelector('button')?.textContent || null })),
  primary: document.querySelector('.connect-use')?.textContent || null,
  note: document.querySelector('.connect-note')?.textContent || null,
  choices: [...document.querySelectorAll('.setup-choice')].map((b) => ({ text: b.querySelector('b')?.textContent, primary: b.classList.contains('primary') })),
  skip: document.querySelector('.connect-skip')?.textContent || null,
  size: card ? [Math.round(card.getBoundingClientRect().width), Math.round(card.getBoundingClientRect().height)] : null,
  fits: card ? card.getBoundingClientRect().bottom <= innerHeight : null,
  errors: [...document.querySelectorAll('.toast')].map((x) => x.textContent),
};
