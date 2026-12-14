// Sorting a record list by a column (issue 756). The list route takes order=field:asc|desc and sorts on the
// field's value: numbers as numbers (1,200 after 950), days as days, text without regard to case, a choice in
// the order of its options (New before Approved, not alphabetically). Empty values come last either way, and
// the id breaks ties, so paging never shows a record twice. In the browser the table's headers sort, with
// aria-sort, and the phone list has a "Sort by" menu; the order stays in the address. The browser part runs on
// the built page (`npm run build`) where this computer has Chrome, Edge or Chromium; otherwise it is skipped.
// Usage: node --import tsx scripts/list-sort-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login } = k;
const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');
const browsing = !!REAL && fs.existsSync(path.join(webDir, 'index.html'));
// The page and the API from one server, as the production entry serves them; added before the first request.
if (browsing) {
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  k.app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDir) }));
  k.app.get('*', (c) => c.html(indexHtml));
}
const { listRecords } = await import('../server/records.ts');
const { updateRecordAs } = await import('../server/modules/registry.ts');
const { getUserById } = await import('../server/auth.ts');
const khalid = getUserById('u_khalid')!;

const list = (order: string, extra: Record<string, any> = {}) => listRecords(khalid, { module: 'licensing', entity: 'application', order, limit: 500, ...extra });
const fees = list('fee_aed:asc').map((r) => r.data.fee_aed);
const filled = fees.filter((v) => v != null && v !== '');
const numeric = filled.every((v, i) => i === 0 || Number(filled[i - 1]) <= Number(v));
check('a money column sorts as numbers, lowest first', numeric && filled.length > 5, filled.slice(0, 12));
const down = list('fee_aed:desc').map((r) => r.data.fee_aed).filter((v) => v != null && v !== '');
check('…and highest first the other way', down.every((v, i) => i === 0 || Number(down[i - 1]) >= Number(v)), down.slice(0, 8));
const emptyAt = fees.findIndex((v) => v == null || v === '');
check('records with no fee come last, either way', emptyAt === -1 || fees.slice(emptyAt).every((v) => v == null || v === ''), fees.slice(-6));

const days = list('submitted_at:asc').map((r) => r.data.submitted_at).filter(Boolean);
check('a date column sorts oldest first', days.every((v, i) => i === 0 || days[i - 1] <= v) && days.length > 5, days.slice(0, 6));

const order = ['new', 'in_review', 'needs_info', 'drafted', 'approved', 'rejected', 'closed'];
const st = list('status:asc').map((r) => r.data.status);
check('a choice sorts in the order of its options, not of its letters', st.every((v, i) => i === 0 || order.indexOf(st[i - 1]) <= order.indexOf(v)) && st[0] === 'new', [...new Set(st)]);
const stDown = list('status:desc').map((r) => r.data.status);
check('…and the other way', [...new Set(stDown)][0] === [...new Set(st)].at(-1), [...new Set(stDown)]);

// Text without regard to case: give one name a lower-case start.
const one = list('business_name:asc')[3];
updateRecordAs({ kind: 'user', user: khalid }, one.id, { business_name: `aaa ${one.data.business_name}` });
const names = list('business_name:asc').map((r) => String(r.data.business_name || ''));
check('text sorts without regard to case', names[0].startsWith('aaa ') && names.slice(1).every((v, i) => i === 0 || names[i].localeCompare(v, 'en', { sensitivity: 'base' }) <= 0 || names[i].toLowerCase() <= v.toLowerCase()), names.slice(0, 5));

// Paging through a sorted list shows each record once.
const paged: string[] = [];
for (let off = 0; off < 40; off += 7) paged.push(...listRecords(khalid, { module: 'licensing', entity: 'application', order: 'status:asc', limit: 7, offset: off }).map((r) => r.id));
check('pages of a sorted list never repeat or skip a record', new Set(paged).size === paged.length && paged.length === list('status:asc').length, { paged: paged.length, all: list('status:asc').length });
check('an order that is not a field of the list keeps the newest change first', list('nope:asc').map((r) => r.id).join() === list('updated').map((r) => r.id).join() && list("fee_aed:asc; DROP TABLE records").length > 0);
const viaRoute = (await k.raw('u_khalid', 'GET', '/api/modules/licensing/application/records?order=fee_aed:desc')).body?.records?.map((r: any) => r.data.fee_aed).filter((v: any) => v != null);
check('the list route sorts by the order it is given', viaRoute?.length && viaRoute.every((v: any, i: number) => i === 0 || Number(viaRoute[i - 1]) >= Number(v)), viaRoute?.slice(0, 6));

if (!REAL) k.skip('sorting in a real browser', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) k.skip('sorting in a real browser', 'the page is not built: run npm run build first');
else {
  const { serve } = await import('@hono/node-server');
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const as = async (lang: 'en' | 'ar', width: number) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const [name, ...rest] = (await login('u_khalid')).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    await ctx.addInitScript(`localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f;`);
    return ctx.newPage();
  };
  const page = await as('en', 1280);
  await page.goto(`${origin}/#/apps/licensing/application`, { waitUntil: 'load' });
  await page.waitForSelector('.apps-table tbody tr', { timeout: 20_000 }).catch(() => {});
  const header = page.getByRole('button', { name: 'Submitted on' });
  const hasHeader = (await header.count()) === 1;
  check('a column header is a button that sorts', hasHeader);
  if (hasHeader) {
    await header.click();
    await page.waitForTimeout(700);
    const firstUp = await page.locator('.apps-table tbody tr').first().locator('.apps-rec-link').textContent();
    const sortAttr = await page.locator('th[aria-sort]').evaluateAll((els) => els.map((e) => `${e.textContent?.trim()}=${e.getAttribute('aria-sort')}`));
    check('pressed once it sorts up, says so with aria-sort, and keeps the order in the address', firstUp?.trim() === list('submitted_at:asc')[0].title && sortAttr.length === 1 && /Submitted on=ascending/.test(sortAttr[0]) && /sort=submitted_at(%3A|:)asc/.test(page.url()), { firstUp, sortAttr, url: page.url() });
    await header.click();
    await page.waitForTimeout(700);
    const firstDown = await page.locator('.apps-table tbody tr').first().locator('.apps-rec-link').textContent();
    check('pressed again it sorts down', firstDown?.trim() === list('submitted_at:desc')[0].title && (await page.locator('th[aria-sort="descending"]').count()) === 1, firstDown);
    await header.click();
    await page.waitForTimeout(700);
    check('a third time goes back to the newest change first', (await page.locator('th[aria-sort]').count()) === 0 && !/sort=/.test(page.url()), page.url());
  }
  const phone = await as('ar', 390);
  await phone.goto(`${origin}/#/apps/licensing/application?sort=fee_aed:desc`, { waitUntil: 'load' });
  await phone.waitForSelector('.apps-mlist li', { timeout: 20_000 }).catch(() => {});
  await phone.waitForTimeout(500);
  const menu = phone.getByRole('combobox', { name: 'الترتيب حسب' });
  const shown = (await menu.count()) === 1 && (await menu.isVisible());
  check('on a phone, in Arabic, a «الترتيب حسب» menu shows the order from the address', shown && (await menu.inputValue()) === 'fee_aed:desc' && (await phone.locator('.apps-mlist li').first().textContent())?.includes(list('fee_aed:desc')[0].title) === true, shown ? await menu.inputValue() : null);
  await browser.close();
  server.close();
}

k.done('list-sort-check');
