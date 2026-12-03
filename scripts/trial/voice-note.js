const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const info = await fetch('/api/dictate', { credentials: 'same-origin' }).then((x) => x.json());
document.querySelector('.ag-plus').click();
await sleep(300);
const items = [...document.querySelectorAll('.pm-pop [role="menuitem"]')].map((b) => b.textContent.trim());
const row = [...document.querySelectorAll('.pm-pop [role="menuitem"]')].find((b) => /Record a voice note/.test(b.textContent));
if (!row) return { error: 'no voice note item', items };
row.click();
await sleep(8500);
const bar = document.querySelector('.cm-rec')?.innerText;
[...document.querySelectorAll('.cm-rec button')].find((b) => /Attach/.test(b.textContent))?.click();
let chip = '';
const seen = [];
for (let i = 0; i < 120; i++) {
  await sleep(250);
  chip = document.querySelector('.att-tray')?.innerText || '';
  if (seen[seen.length - 1] !== chip) seen.push(chip);
  if (chip && !/Uploading|Reading|…/.test(chip) && i > 8) break;
}
const names = [...document.querySelectorAll('.att-tray [title], .att-tray .att-name')].map((e) => e.getAttribute('title') || e.textContent).slice(0, 6);
return { convert: info.convert, items, bar, seen, names, toasts: [...document.querySelectorAll('.toast')].map((x) => x.textContent) };
