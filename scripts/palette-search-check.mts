// The ⌘K palette's search (issues 727 and 728). Documents are listed only when a passage answers the words, by
// the Library's own test, so a made-up word finds none and the palette can say so. A type tab asks for that kind
// alone, up to 50, rather than filtering the eight of "All", and the answer names the kinds with more than it
// shows, so "All" can offer "See all" where there is more to see. In the browser: the no-match line for a made-up
// word, and "See all records" opening the Records tab with further records, in English and in Arabic. The
// browser part runs on the built page (`npm run build`) where this computer has Chrome, Edge or Chromium;
// otherwise it is skipped.
// Usage: node --import tsx scripts/palette-search-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login, raw } = k;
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
const { getRecord } = await import('../server/records.ts');

const NONSENSE = 'zorblquint vexmarrow';
const WORD = 'licence';
const find = async (who: string, q: string, extra = '') => (await raw(who, 'GET', `/api/search?q=${encodeURIComponent(q)}${extra}`)).body || {};

// ---- 727: no document rows for a word nothing answers --------------------------------------------------------
const lib = (await raw('u_khalid', 'POST', '/api/library/search', { q: NONSENSE })).body || {};
check('the Library says nothing answers a made-up word', lib.answered === false, { answered: lib.answered, results: lib.results?.length });
const odd = await find('u_khalid', NONSENSE);
const oddDocs = (odd.hits || []).filter((h: any) => h.kind === 'document');
check('…and the palette lists no documents for it', oddDocs.length === 0, oddDocs.map((h: any) => h.title).slice(0, 4));
const real = await find('u_khalid', WORD);
const realDocs = (real.hits || []).filter((h: any) => h.kind === 'document');
check('a real word still lists the passages that answer it', realDocs.length > 0, (real.hits || []).map((h: any) => h.kind));

// ---- 728: a kind alone, more than eight, and which kinds have more --------------------------------------------
const recsAll = (real.hits || []).filter((h: any) => h.kind === 'record');
check('"All" shows at most eight records and says there are more', recsAll.length === 8 && (real.more || []).includes('record'), { shown: recsAll.length, more: real.more });
const tab = await find('u_khalid', WORD, '&kind=record&limit=50');
const recs = tab.hits || [];
check('the Records tab asks for records alone and gets further ones', recs.length > 8 && recs.every((h: any) => h.kind === 'record'), { n: recs.length, kinds: [...new Set(recs.map((h: any) => h.kind))] });
const mods = new Set(recs.map((h: any) => getRecord(h.id)?.module));
check('…from every app that has them, not only the first app', mods.has('licensing') && mods.has('inquiries'), [...mods]);
check('…and they are not the same eight', recs.filter((h: any) => !recsAll.some((x: any) => x.id === h.id)).length > 0);
const few = await find('u_khalid', WORD, '&kind=project&limit=50');
check('a kind with nothing further is not offered "See all"', !(few.more || []).includes('project') && (few.hits || []).every((h: any) => h.kind === 'project'), few.more);
const junk = await find('u_khalid', WORD, '&kind=drop%20table');
check('a kind the search does not know is ignored, not an error', Array.isArray(junk.hits) && junk.hits.length > 0 && new Set(junk.hits.map((h: any) => h.kind)).size > 1);
// A tab sees only what the person may see, as "All" does: a record Noura finds, then kept to Khalid alone.
{
  const { run } = await import('../server/db.ts');
  const ids = async (who: string) => ((await find(who, WORD, '&kind=record&limit=50')).hits || []).map((h: any) => h.id);
  const before = await ids('u_noura');
  const kept = recs.find((h: any) => before.includes(h.id))!;
  run('UPDATE records SET acl_json = ? WHERE id = ?', JSON.stringify(['user:u_khalid']), kept?.id);
  const after = await ids('u_noura');
  check('the Records tab keeps each record\u2019s own rules', !!kept && (await ids('u_khalid')).includes(kept.id) && !after.includes(kept.id), { kept: kept?.id, before: before.length, after: after.length });
}

if (!REAL) k.skip('the palette in a real browser', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!browsing) k.skip('the palette in a real browser', 'the page is not built: run npm run build first');
else {
  const { serve } = await import('@hono/node-server');
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const open = async (lang: 'en' | 'ar', width: number) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const [name, ...rest] = (await login('u_khalid')).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    await ctx.addInitScript(`localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f;`);
    const page = await ctx.newPage();
    await page.goto(`${origin}/#/activity`, { waitUntil: 'load' });
    await page.waitForSelector('nav', { timeout: 20_000 }).catch(() => {});
    await page.keyboard.press('ControlOrMeta+k');
    await page.waitForSelector('.palette input', { timeout: 10_000 });
    return page;
  };
  // Waits until the palette has answered the words typed (the spinner gone and a list drawn).
  const settle = async (page: any) => {
    await page.waitForTimeout(400);
    await page.waitForFunction(() => !document.querySelector('.palette-input .spinner, .palette-input [role="progressbar"]'), null, { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(300);
  };
  const groups = (page: any) => page.locator('.palette-group').allTextContents();

  const en = await open('en', 1280);
  await en.locator('.palette input').fill(NONSENSE);
  await settle(en);
  const g1 = await groups(en);
  check('a made-up word shows no Documents and the no-match line', !g1.includes('Documents') && g1.includes('No matches you can see.'), g1);
  await en.locator('.palette input').fill(WORD);
  await settle(en);
  const seeAll = en.getByRole('option', { name: 'See all records' });
  const offered = (await seeAll.count()) === 1;
  check('"All" ends the Records group with "See all records"', offered, await groups(en));
  if (offered) {
    await seeAll.click();
    await settle(en);
    const sel = await en.locator('.palette [role="tab"][aria-selected="true"]').textContent();
    const n = await en.locator('.palette-item').count();
    check('…which opens the Records tab, with further records and the words kept', sel?.trim() === 'Records' && n > 9 && (await en.locator('.palette input').inputValue()) === WORD, { sel, n });
  }

  const ar = await open('ar', 390);
  await ar.locator('.palette input').fill(WORD);
  await settle(ar);
  const seeAllAr = ar.getByRole('option', { name: 'عرض كل السجلات' });
  const offeredAr = (await seeAllAr.count()) === 1;
  check('in Arabic on a phone, «عرض كل السجلات» is offered too', offeredAr, await groups(ar));
  if (offeredAr) {
    await seeAllAr.click();
    await settle(ar);
    check('…and opens the Records tab with further records', (await ar.locator('.palette [role="tab"][aria-selected="true"]').textContent())?.trim() === 'السجلات' && (await ar.locator('.palette-item').count()) > 9);
  }
  await browser.close();
  server.close();
}

k.done('palette-search-check');
