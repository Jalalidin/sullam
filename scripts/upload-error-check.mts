// A failed Library upload on a phone (issue 689). The error sits with the buttons, so it is on
// screen without scrolling, and a screen reader hears it. Runs in a real browser on the built page
// where this computer has Chrome, Edge or Chromium; otherwise it says what it skipped.
// Usage: node --import tsx scripts/upload-error-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login, skip } = k;

const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');
const pdf = path.join(os.tmpdir(), `sullam-not-a-pdf-${process.pid}.pdf`);
fs.writeFileSync(pdf, '%PDF-1.1\nthis is not a real pdf\n');

if (!REAL) skip('a failed upload on a phone', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) skip('a failed upload on a phone', 'the page is not built: run npm run build first');
else {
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

  const openFailed = async (lang: 'en' | 'ar', width: number, height: number) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 720, deviceScaleFactor: width < 720 ? 2 : 1 });
    const [name, ...rest] = (await login('u_aisha')).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    await ctx.addInitScript(`localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f;`);
    const page = await ctx.newPage();
    await page.goto(`${origin}/#/library`, { waitUntil: 'load' });
    const add = lang === 'ar' ? 'إضافة مستند' : 'Add document';
    const submit = lang === 'ar' ? 'إضافة إلى المكتبة' : 'Add to library';
    await page.getByRole('button', { name: add }).first().click();
    await page.locator('.lib-upload input[type=file]').setInputFiles(pdf);
    await page.waitForFunction(
      (label) => {
        const btn = [...document.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
        return !!btn && !(btn as HTMLButtonElement).disabled;
      },
      submit,
      { timeout: 10_000 },
    );
    // Click in the page. Playwright's own click would scroll the button into view and hide the bug.
    await page.evaluate((label) => {
      const btn = [...document.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
      (btn as HTMLButtonElement | undefined)?.click();
    }, submit);
    await page.locator('.lib-error').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(200);
    const seen = await page.evaluate(() => {
      const err = document.querySelector('.lib-error');
      const body = document.querySelector('.sheet-body');
      const box = err?.getBoundingClientRect();
      return {
        text: (err?.textContent || '').replace(/\s+/g, ' ').trim(),
        role: err?.getAttribute('role') || '',
        focused: document.activeElement === err,
        inFoot: !!err?.closest('.lib-upload-foot'),
        scroll: body ? Math.round(body.scrollTop) : -1,
        y: box ? Math.round(box.y) : -1,
        bottom: box ? Math.round(box.bottom) : -1,
        overflow: err ? (err as HTMLElement).scrollWidth - (err as HTMLElement).clientWidth : 99,
        pageWide: document.documentElement.scrollWidth,
      };
    });
    return { page, seen };
  };

  const fits = (seen: { y: number; bottom: number; scroll: number }, height: number) => seen.scroll === 0 && seen.y >= 0 && seen.bottom <= height && seen.bottom > 0;

  const en = await openFailed('en', 375, 812);
  check(
    'at 375 the English error is on screen, and the sheet was not scrolled',
    /The file could not be read/.test(en.seen.text) && fits(en.seen, 812),
    en.seen,
  );
  check('the error is announced to a screen reader', en.seen.role === 'alert', en.seen.role);
  check('the error takes the focus', en.seen.focused, en.seen);
  check('the English error fits the phone width', en.seen.overflow <= 2 && en.seen.pageWide <= 383, en.seen);
  await en.page.close();

  const ar = await openFailed('ar', 375, 812);
  check(
    'at 375 the Arabic error is on screen, and the sheet was not scrolled',
    /تعذّر/.test(ar.seen.text) && /could not be read/.test(ar.seen.text) && fits(ar.seen, 812),
    ar.seen,
  );
  check('the Arabic error is announced and focused', ar.seen.role === 'alert' && ar.seen.focused, ar.seen);
  check('the Arabic error fits the phone width', ar.seen.overflow <= 2 && ar.seen.pageWide <= 383, ar.seen);
  await ar.page.close();

  const wide = await openFailed('en', 1280, 900);
  check('on a wide screen the same error is on screen beside the button', /The file could not be read/.test(wide.seen.text) && fits(wide.seen, 900) && wide.seen.inFoot, wide.seen);
  await wide.page.close();

  await browser.close();
  server.close();
  fs.rmSync(pdf, { force: true });
}

k.done('upload-error-check');
