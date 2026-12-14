// A person's own work and a team's open work in a record list (issue 579). The list's person field ("Assigned
// to") is always the first filter; a "Mine" chip narrows the list to the reader's records and stays in the
// address; an "Open" chip takes every status that is not an end state, with its count; and the board can be
// grouped by person. Runs in a real browser on the built page (`npm run build`) where this computer has Chrome,
// Edge or Chromium; otherwise it says what it skipped.
// Usage: node --import tsx scripts/list-mine-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login } = k;
const { isFinalStatus } = await import('../server/modules/tone.ts');

const ends = ['approved', 'rejected', 'closed', 'answered'];
const open = ['new', 'in_review', 'needs_info', 'drafted', 'escalated'];
check('approved, rejected, closed and answered are end states; new, in review, needs information, drafted and escalated are open work', typeof isFinalStatus === 'function' && ends.every(isFinalStatus) && !open.some(isFinalStatus));

const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');

if (!REAL) k.skip('lists in a real browser', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) k.skip('lists in a real browser', 'the page is not built: run npm run build first');
else {
  const { serve } = await import('@hono/node-server');
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  k.app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDir) }));
  k.app.get('*', (c) => c.html(indexHtml));
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;

  const count = async (who: string, qs: string) => (await k.raw(who, 'GET', `/api/modules/${qs}`)).body?.records?.length ?? -1;
  const saras = await count('u_sara', 'inquiries/inquiry/records?f.assigned_to=u_sara');
  const counts = (await k.raw('u_khalid', 'GET', '/api/modules/licensing')).body?.entities?.find((e: any) => e.id === 'application')?.statusCounts || {};
  const openIds = ['new', 'in_review', 'needs_info', 'drafted'];
  const openN = openIds.reduce((n, id) => n + (counts[id] || 0), 0);

  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const as = async (who: string, lang: 'en' | 'ar', width = 1280) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const [name, ...rest] = (await login(who)).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    await ctx.addInitScript(`localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f;`);
    return ctx.newPage();
  };
  const rows = (page: any) => page.locator('.apps-table tbody tr').count();
  const settle = (page: any) => page.waitForTimeout(700);
  // Waits until the list shows `n` rows (it reloads after a chip is pressed), up to 15 seconds under load.
  const rowsBecome = async (page: any, n: number) => {
    for (let i = 0; i < 150 && (await rows(page)) !== n; i++) await page.waitForTimeout(100);
    return rows(page);
  };

  // Sara, a new officer: her inquiries in one click from the list.
  const sara = await as('u_sara', 'en');
  await sara.goto(`${origin}/#/apps/inquiries/inquiry`, { waitUntil: 'load' });
  await sara.waitForSelector('.apps-table tbody tr', { timeout: 20_000 }).catch(() => {});
  const first = await sara.locator('.apps-toolbar select.apps-filter').first().getAttribute('aria-label').catch(() => null);
  check('the person field is the first filter of the list', first === 'Assigned to', first);
  const mineBtn = sara.getByRole('button', { name: 'Mine' });
  const hasMine = (await mineBtn.count()) === 1;
  check('the list offers a "Mine" chip', hasMine);
  if (hasMine) {
    await mineBtn.click();
    await rowsBecome(sara, saras);
    check('"Mine" shows only the reader’s records, and the address keeps it', (await rows(sara)) === saras && saras > 0 && /f\.assigned_to=u_sara/.test(sara.url()) && (await mineBtn.getAttribute('aria-pressed')) === 'true', { rows: await rows(sara), saras, url: sara.url() });
    await sara.reload({ waitUntil: 'load' });
    await sara.waitForSelector('.apps-table tbody tr', { timeout: 20_000 }).catch(() => {});
    await rowsBecome(sara, saras);
    check('…and it is still on after a reload', (await rows(sara)) === saras && (await sara.getByRole('button', { name: 'Mine' }).getAttribute('aria-pressed')) === 'true', await rows(sara));
  }

  // Khalid, a section head: the open work, then who has it.
  const khalid = await as('u_khalid', 'en');
  await khalid.goto(`${origin}/#/apps/licensing/application`, { waitUntil: 'load' });
  await khalid.waitForSelector('.apps-table tbody tr', { timeout: 20_000 }).catch(() => {});
  const openChip = khalid.getByRole('radio', { name: /^Open/ });
  const hasOpen = (await openChip.count()) === 1;
  check('the status chips offer "Open" with how many are open', hasOpen && (await openChip.textContent())?.replace(/\D/g, '') === String(openN), hasOpen ? await openChip.textContent() : null);
  if (hasOpen) {
    await openChip.click();
    await rowsBecome(khalid, openN);
    check('"Open" lists every record not yet decided', (await rows(khalid)) === openN && /status=new%2Cin_review%2Cneeds_info%2Cdrafted|status=new,in_review,needs_info,drafted/.test(khalid.url()), { rows: await rows(khalid), openN, url: khalid.url() });
  }
  await khalid.getByRole('radio', { name: 'Board' }).click();
  await settle(khalid);
  const group = khalid.getByRole('radiogroup', { name: 'Group by' });
  const hasGroup = (await group.count()) === 1;
  check('the board can be grouped by the person field', hasGroup);
  if (hasGroup) {
    await group.getByRole('radio', { name: 'Assigned to' }).click();
    await khalid.waitForSelector('.apps-board .apps-col header .avatar, .apps-board .apps-col header img', { timeout: 15_000 }).catch(() => {});
    await settle(khalid);
    const cols = await khalid.locator('.apps-board .apps-col').evaluateAll((els) => els.map((e) => ({ who: e.querySelector('header b')?.textContent, n: Number(e.querySelector('.apps-col-n')?.textContent) })));
    check('grouped by person, each person has a column with their open records, and the columns add up', cols.length >= 2 && cols.some((c) => /Noura/.test(c.who || '')) && cols.reduce((n, c) => n + c.n, 0) === openN && /group=person/.test(khalid.url()), cols);
  }

  // The same in Arabic on a phone.
  const ar = await as('u_khalid', 'ar', 390);
  await ar.goto(`${origin}/#/apps/licensing/application?view=board&group=person`, { waitUntil: 'load' });
  await ar.waitForSelector('.apps-board', { timeout: 20_000 }).catch(() => {});
  await settle(ar);
  check(
    'in Arabic: «المسندة إليّ», «المفتوحة» and the grouping are labelled',
    (await ar.getByRole('button', { name: 'المسندة إليّ' }).count()) === 1 && (await ar.getByRole('radio', { name: /^المفتوحة/ }).count()) === 1 && (await ar.getByRole('radiogroup', { name: 'تجميع حسب' }).count()) === 1,
  );
  await browser.close();
  server.close();
}

k.done('list-mine-check');
