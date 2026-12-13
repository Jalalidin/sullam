// A link can fill the message box, never act. Opening an address with a prompt and `send=1`, or with
// `talk=1`, as a link from another site, a mail or the desktop app's sullam:// link would, sends nothing
// and starts no call: the prompt waits in the box, and a call is asked about first. A click inside Sullam
// (an idea in the embedded panel, the search box's "Ask") still sends at once.
// Runs in a real browser on the built page (`npm run build`), where this computer has Chrome, Edge or
// Chromium; otherwise it says what it skipped.
//
//   node --import tsx scripts/link-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, as, login } = k;
const WHO = 'u_noura';

const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');

if (!REAL) console.log('SKIP  links in a real browser (no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it)');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) console.log('SKIP  links in a real browser (the page is not built: run npm run build first)');
else {
  // The page and the API from one server, as the production entry serves them (server/index.ts).
  const { serve } = await import('@hono/node-server');
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  k.app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDir) }));
  k.app.get('*', (c) => c.html(indexHtml));
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;

  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, ...rest] = (await login(WHO)).split('=');
  await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
  await ctx.addInitScript(() => {
    localStorage.setItem('sullam.lang', 'en');
    // A call starts by asking for the microphone: count each time the page does.
    const md = navigator.mediaDevices;
    if (md?.getUserMedia) {
      const ask = md.getUserMedia.bind(md);
      md.getUserMedia = (c) => {
        (window as any).__mic = ((window as any).__mic || 0) + 1;
        return ask(c);
      };
    }
  });

  const threads = async () => ((await as(WHO, 'GET', '/api/threads')).threads || []).length;
  // Opens an address in a new tab, as a link from outside opens it, and lets the page settle.
  const visit = async (to: string) => {
    const page = await ctx.newPage();
    const calls: string[] = [];
    page.on('request', (q) => void (/\/api\/(voice|chat)\b/.test(new URL(q.url()).pathname) && q.method() === 'POST' && calls.push(new URL(q.url()).pathname)));
    await page.goto(`${origin}${to}`, { waitUntil: 'load' });
    await page.waitForSelector('textarea', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    return { page, calls };
  };
  const PROMPT = 'Draft a short note to the vendor about the late invoice';

  // 1. A link with a prompt and send=1 fills the box and sends nothing.
  const before = await threads();
  const home = await visit(`/#/?prompt=${encodeURIComponent(PROMPT)}&send=1`);
  const boxed = await home.page.locator('textarea').first().inputValue().catch(() => '');
  check('a link with a prompt and send=1 sends nothing', (await threads()) === before && !home.calls.length, { before, after: await threads(), calls: home.calls });
  check('the prompt waits in the message box', boxed === PROMPT, boxed);
  await home.page.close();

  // 2. The same in the embedded panel.
  const embed = await visit(`/?embed=1#/?prompt=${encodeURIComponent(PROMPT)}&send=1`);
  const embedBoxed = await embed.page.locator('textarea').first().inputValue().catch(() => '');
  check('in the embedded panel, a link with send=1 sends nothing either', (await threads()) === before && !embed.calls.length, { calls: embed.calls });
  check('and its prompt waits in the box', embedBoxed === PROMPT, embedBoxed);

  // 3. A click inside Sullam still sends at once: an idea in the embedded panel.
  await embed.page.locator('.embed-ideas button').first().click({ timeout: 5000 }).catch(() => {});
  await embed.page.waitForURL(/#\/chat\//, { timeout: 15_000 }).catch(() => {});
  check('an idea clicked in the embedded panel is sent at once', (await threads()) === before + 1 && /#\/chat\//.test(embed.page.url()), { url: embed.page.url(), threads: await threads() });
  await embed.page.close();

  // 4. A click on the search box's "Ask" sends at once too.
  const palette = await visit('/#/');
  await palette.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k').catch(() => {});
  const field = palette.page.locator('.palette [role=combobox]');
  await field.fill('What is the fee for a shop licence renewal', { timeout: 5000 }).catch(() => {});
  await palette.page.waitForTimeout(400);
  await palette.page.keyboard.press('Tab'); // Tab asks Sullam with what was typed
  await palette.page.waitForURL(/#\/chat\//, { timeout: 15_000 }).catch(() => {});
  check('a question asked from the search box is sent at once', (await threads()) === before + 2 && /#\/chat\//.test(palette.page.url()), { url: palette.page.url(), threads: await threads() });
  await palette.page.close();

  // 5. talk=1 does not start a call; the page asks first.
  const talk = await visit('/#/?talk=1');
  const asked = await talk.page.getByRole('button', { name: /^Start the call$/ }).count();
  const mic = await talk.page.evaluate(() => (window as any).__mic || 0);
  const live = /Connecting…|Listening/.test(await talk.page.locator('body').innerText());
  check('a link with talk=1 starts no call', !talk.calls.length && !mic && !live, { calls: talk.calls, mic, live });
  check('it asks first, with a button that starts it', asked === 1, asked);
  check('and the address no longer says talk=1', !/talk=1/.test(talk.page.url()), talk.page.url());
  await talk.page.getByRole('button', { name: /^Start the call$/ }).click({ timeout: 5000 }).catch(() => {});
  await talk.page.waitForTimeout(2000);
  const pressed = { mic: await talk.page.evaluate(() => (window as any).__mic || 0), calls: talk.calls };
  check('pressing it starts the call', pressed.mic > 0 || pressed.calls.some((c) => c.startsWith('/api/voice')), pressed);
  await talk.page.close();

  await browser.close();
  server.close();
}

k.done('link');
