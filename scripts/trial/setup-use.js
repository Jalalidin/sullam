// Step 2: press the "Use ..." button, wait for the app to open, and report where the person lands.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const use = document.querySelector('.connect-use');
if (!use) return { error: 'no Use button' };
const t0 = performance.now();
use.click();
await sleep(300);
const during = { label: use.textContent, disabled: use.disabled, skipDisabled: document.querySelector('.connect-skip')?.disabled };
for (let i = 0; i < 240 && document.querySelector('.connect'); i++) await sleep(500);
const secs = Math.round((performance.now() - t0) / 100) / 10;
await sleep(1500);
return {
  during,
  secs,
  stillOnSetup: !!document.querySelector('.connect'),
  failures: [...document.querySelectorAll('.connect-err')].map((x) => x.textContent.slice(0, 160)),
  hash: location.hash,
  toast: [...document.querySelectorAll('.toast')].map((x) => x.textContent.slice(0, 200)),
  model: document.querySelector('.composer-model, [class*=model-pick], .cmp-model')?.textContent || null,
  composer: !!document.querySelector('textarea'),
  hint: document.querySelector('.home-connect, .home-hint')?.textContent?.slice(0, 120) || null,
};
