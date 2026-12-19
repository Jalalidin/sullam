// The web app in a real browser (issue 106): an approval card, the composer menus, a failed
// request, a request that never answers, the language switch, and the phone width. No model key.
// The page is given 40 seconds to say a request that never answers could not reach the server.
// Code that waits forever fails that one. Runs where this computer has Chrome, Edge or Chromium
// and the page is built; otherwise it says what it skipped.
// Usage: node --import tsx scripts/ui-check.mts
import fs from 'node:fs';
import path from 'node:path';
import type { Driver, Page } from '../server/browser/driver.ts';
import { bootKit } from './kit.mts';

process.env.SULLAM_HANDOVER_MS = '5000';
const k = await bootKit();
const { check, login, skip } = k;

const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? (fs.existsSync(NAMED) ? NAMED : '') : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');

if (!REAL) skip('the web app in a browser', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) skip('the web app in a browser', 'the page is not built: run npm run build first');
else {
  const { Hono } = await import('hono');
  const { serve } = await import('@hono/node-server');
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const { setDriverForTests } = await import('../server/browser/driver.ts');
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');

  // A page that never leaves this computer, so "I'll do it myself" has a window to offer.
  const SHOP = { title: 'Shop', url: 'https://shop.example/', text: 'Welcome.', items: [{ ref: 1, kind: 'button', label: 'Next' }] };
  const fakePage = (): Page => {
    let url = 'about:blank';
    const listeners = new Map<string, Set<(p: any) => void>>();
    const emit = (m: string) => setTimeout(() => listeners.get(m)?.forEach((fn) => fn({})), 20);
    const page: Page = {
      id: 'fake',
      closed: false,
      async send(method, params: any = {}) {
        if (method === 'Page.navigate') {
          if (params.url !== SHOP.url) return { errorText: 'net::ERR_NAME_NOT_RESOLVED' };
          url = params.url;
          emit('Page.loadEventFired');
          return {};
        }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'doc1', url } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.evaluate') {
          if (String(params.expression).includes('items.push')) return { result: { value: { ...SHOP, url } } };
          return { result: { value: null } };
        }
        return {};
      },
      on(method, fn) {
        if (!listeners.has(method)) listeners.set(method, new Set());
        listeners.get(method)!.add(fn);
        return () => listeners.get(method)?.delete(fn);
      },
      async close() {
        page.closed = true;
      },
      async show() {},
      async hide() {},
    };
    return page;
  };
  const fake: Driver = {
    kind: 'test',
    canShow: true,
    async open() {
      return fakePage();
    },
    async forget() {},
    async stop() {},
  };
  setDriverForTests(fake);
  await k.as('u_aisha', 'PUT', '/api/browser/settings', { mode: 'act' });

  const web = new Hono();
  web.all('/api/*', (c) => k.app.fetch(c.req.raw));
  web.use('/*', serveStatic({ root: path.relative(process.cwd(), webDir) }));
  web.get('*', (c) => c.html(indexHtml));
  const server = serve({ fetch: web.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;

  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });

  const open = async (lang: 'en' | 'ar', width: number, height: number, hash: string, init = '', touch = false) => {
    // touch: a phone's screen, where web/lib/viewport.ts watches for the on-screen keyboard.
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const [name, ...rest] = (await login('u_aisha')).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    // A later choice in the account menu has to survive a reload, so this only sets the language when the page has none yet.
    await ctx.addInitScript(`if (!localStorage.getItem('sullam.lang')) localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f; ${init}`);
    const page = await ctx.newPage();
    await page.goto(`${origin}/#${hash}`, { waitUntil: 'load' });
    return page;
  };
  const text = (page: { evaluate: (fn: () => string) => Promise<string> }) => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const seen = (page: { waitForFunction: Function }, s: string, ms: number) =>
    page.waitForFunction((want: string) => document.body.innerText.includes(want), s, { timeout: ms }).then(() => true).catch(() => false);
  const click = (page: { evaluate: Function }, label: string) =>
    page.evaluate((want: string) => {
      const buttons = [...document.querySelectorAll('button')];
      const btn = buttons.find((el) => (el.getAttribute('aria-label') || '') === want) || buttons.find((el) => (el.textContent || '').replace(/\s+/g, ' ').includes(want));
      (btn as HTMLButtonElement | undefined)?.click();
      return !!btn;
    }, label);
  const press = async (page: any, key: string) => page.keyboard.press(key);

  const ask = async (tag: string, calls: { name: string; arguments: any }[]) => {
    k.script(tag, calls);
    const started = (await k.as('u_aisha', 'POST', '/api/chat', { prompt: `[K:${tag}] do this` })) as { jobId: string; threadId: string };
    const detail = await k.until(
      () => k.as('u_aisha', 'GET', `/api/jobs/${started.jobId}`),
      (x: any) => x.approvals?.some((a: any) => a.status === 'pending') || ['done', 'failed', 'stopped'].includes(x.job?.status),
      `an approval for ${tag}`,
    );
    const card = detail.approvals?.find((a: any) => a.status === 'pending');
    return { ...started, detail, card };
  };
  const task = (title: string) => [{ name: 'schedule_task', arguments: { title, schedule: 'every weekday at 9:00', instructions: 'Say good morning.' } }];

  try {
    // ---- composer: "/" and "@" ------------------------------------------------------------------------
    const home = await open('en', 1280, 900, '/');
    await home.waitForSelector('textarea', { timeout: 15_000 });
    await home.evaluate(() => {
      const el = [...document.querySelectorAll('textarea')].find((t) => t.getBoundingClientRect().width > 0) as HTMLTextAreaElement | undefined;
      el?.focus();
    });
    await home.keyboard.type('/');
    const skillsOpen = await home.waitForSelector('[role="listbox"]', { timeout: 10_000 }).then(() => true).catch(() => false);
    check('typing / opens the skills menu', skillsOpen && /Skills/.test(await text(home)));
    if (skillsOpen) {
      const n = await home.locator('[role="option"]').count();
      const first = n ? await home.locator('[role="option"]').first().innerText() : '';
      await press(home, 'ArrowDown');
      const sel = n ? await home.locator('[role="option"][aria-selected="true"]').innerText() : '';
      const slug = sel.match(/\/[a-z0-9-]+/)?.[0] || '';
      await press(home, 'Enter');
      const chip = await home.locator('.cm-skill').innerText().catch(() => '');
      check('the skills menu answers the down arrow and Enter inserts the skill', (n < 2 || sel !== first) && !!slug && chip.includes(slug), { n, first, sel, chip });
    } else check('the skills menu answers the down arrow and Enter inserts the skill', false, 'the menu did not open');

    // The skill insert puts the caret back on the next frame. Typing before that drops the "@".
    await home.waitForTimeout(400);
    await home.evaluate(() => {
      const el = [...document.querySelectorAll('textarea')].find((t) => t.getBoundingClientRect().width > 0) as HTMLTextAreaElement | undefined;
      el?.focus();
    });
    await home.keyboard.type('@TL-2026-0411');
    const mentionOpen = await home.waitForSelector('[role="listbox"]', { timeout: 10_000 }).then(() => true).catch(() => false);
    const mentionHit = mentionOpen && (await home.waitForSelector('[role="listbox"] [role="option"]', { timeout: 10_000 }).then(() => true).catch(() => false));
    check('typing @ opens the mention menu', !!mentionHit && /Mention a record/.test(await text(home)), mentionHit ? '' : await text(home));
    if (mentionHit) {
      const n = await home.locator('[role="listbox"] [role="option"]').count();
      const first = await home.locator('[role="listbox"] [role="option"]').first().innerText();
      await press(home, 'ArrowDown');
      const sel = await home.locator('[role="listbox"] [role="option"][aria-selected="true"]').innerText();
      const token = sel.split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 16);
      await press(home, 'Enter');
      await home.waitForTimeout(200);
      const after = await home.evaluate(() => ({
        text: (document.querySelector('textarea') as HTMLTextAreaElement | null)?.value || '',
        tray: document.querySelector('.att-tray')?.textContent || '',
      }));
      check('the mention menu answers the down arrow and Enter inserts the item', (n < 2 || sel !== first) && (after.text.includes(token) || after.tray.includes(token)), { n, first, sel, after });
    } else check('the mention menu answers the down arrow and Enter inserts the item', false, 'the menu did not open');
    await home.close();

    // ---- approvals: Decline, Approve, I'll do it myself ----------------------------------------------
    const decline = await ask('uidecline', task('Morning note'));
    check('a card is waiting to be declined', decline.card?.tool === 'schedule_task', decline.card?.tool || decline.detail.job?.status);
    const card = await open('en', 1280, 900, `/chat/${decline.threadId}`);
    const hasDecline = await seen(card, 'Decline', 15_000);
    check('the card shows Decline and Approve', hasDecline && (await text(card)).includes('Approve'));
    const openedMenu = await click(card, 'Account');
    const sawArabic = await seen(card, 'العربية', 5_000);
    const picked = sawArabic ? await click(card, 'العربية') : false;
    const arabic = await card.waitForFunction(() => document.documentElement.dir === 'rtl' && document.body.innerText.includes('رفض'), { timeout: 8_000 }).then(() => true).catch(() => false);
    check('the account menu switches the card to Arabic, right to left', arabic, arabic ? '' : { openedMenu, sawArabic, picked, text: await text(card).catch(() => '') });
    await card.reload({ waitUntil: 'load' });
    const kept = await card.waitForFunction(() => document.documentElement.getAttribute('lang') === 'ar' && document.documentElement.dir === 'rtl' && document.body.innerText.includes('رفض'), { timeout: 15_000 }).then(() => true).catch(() => false);
    check('Arabic survives a reload', kept);
    await click(card, 'رفض');
    const declined = await k.until(() => k.as('u_aisha', 'GET', `/api/jobs/${decline.jobId}`), (x: any) => x.approvals?.some((a: any) => a.status === 'rejected'), 'the decline').catch((e: Error) => e);
    const declinedOk = !(declined instanceof Error) && declined.approvals.some((a: any) => a.status === 'rejected');
    check('رفض declines the card', declinedOk, declined instanceof Error ? declined.message : declined.approvals?.map((a: any) => a.status));
    await card.close();

    const approve = await ask('uiapprove', task('Evening note'));
    const yes = await open('en', 1280, 900, `/chat/${approve.threadId}`);
    await seen(yes, 'Approve', 15_000);
    await click(yes, 'Approve');
    const approved = await k.until(() => k.as('u_aisha', 'GET', `/api/jobs/${approve.jobId}`), (x: any) => x.approvals?.some((a: any) => a.status === 'approved'), 'the approval').catch((e: Error) => e);
    check('Approve lets the step go on', !(approved instanceof Error) && approved.approvals.some((a: any) => a.status === 'approved'), approved instanceof Error ? approved.message : approved.approvals?.map((a: any) => a.status));
    await yes.close();

    const mine = await ask('uitake', [
      { name: 'browser_open', arguments: { url: SHOP.url } },
      { name: 'browser_click', arguments: { ref: 1 } },
    ]);
    check('a browser card offers to do the step yourself', mine.card?.tool === 'browser_click' && mine.card?.canTakeOver === true, { tool: mine.card?.tool, can: mine.card?.canTakeOver, status: mine.detail.job?.status });
    const hand = await open('en', 1280, 900, `/chat/${mine.threadId}`);
    const offered = await seen(hand, 'do it myself', 15_000);
    check('I’ll do it myself is on the card', offered);
    if (offered) {
      await click(hand, 'do it myself');
      const question = await k
        .until(
          () => k.as('u_aisha', 'GET', `/api/jobs/${mine.jobId}`),
          (x: any) => x.questions?.some((q: any) => q.status === 'pending') || ['done', 'failed', 'stopped'].includes(x.job?.status),
          'the hand-over question',
        )
        .catch((e: Error) => e);
      const waiting = !(question instanceof Error) && question.questions?.some((q: any) => q.status === 'pending');
      if (waiting && !(await seen(hand, 'Done', 3_000))) await hand.reload({ waitUntil: 'load' });
      const doneBtn = await hand.waitForSelector('.ag-question', { timeout: 10_000 }).then(() => true).catch(() => false);
      if (doneBtn) {
        await hand.evaluate(() => {
          const q = document.querySelector('.ag-question');
          const btn = [...(q?.querySelectorAll('button') || [])].find((el) => (el.textContent || '').includes('Done'));
          (btn as HTMLButtonElement | undefined)?.click();
        });
      }
      const taken = await k.until(() => k.as('u_aisha', 'GET', `/api/jobs/${mine.jobId}`), (x: any) => x.approvals?.some((a: any) => a.tool === 'browser_click' && a.status === 'taken'), 'the card taken').catch((e: Error) => e);
      check('Done marks the card as done by the person', !(taken instanceof Error) && taken.approvals.some((a: any) => a.status === 'taken'), taken instanceof Error ? taken.message : { waiting, doneBtn, statuses: taken.approvals?.map((a: any) => [a.tool, a.status]) });
    } else check('Done marks the card as done by the person', false, 'the button was not on the card');
    await hand.close();

    // ---- a request that fails, and Retry --------------------------------------------------------------
    const failed = async (lang: 'en' | 'ar') => {
      const page = await open(lang, 1280, 900, '/projects');
      let once = true;
      await page.route('**/api/projects**', async (route) => {
        const url = route.request().url();
        if (once && route.request().method() === 'GET' && url.includes('archived=1')) {
          once = false;
          await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Something went wrong on the server.' }) });
          return;
        }
        await route.continue();
      });
      await page.goto(`${origin}/#/projects`, { waitUntil: 'load' });
      const title = lang === 'ar' ? 'تعذّر تحميل هذا المحتوى' : 'This did not load';
      const button = lang === 'ar' ? 'إعادة المحاولة' : 'Retry';
      const showed = await seen(page, title, 10_000);
      const hasRetry = showed && (await text(page)).includes(button);
      check(lang === 'ar' ? 'in Arabic a failed load shows the error and Retry' : 'a failed load shows the error and Retry', hasRetry);
      let loaded = false;
      if (hasRetry) {
        await click(page, button);
        loaded = await page
          .waitForFunction(() => {
            const t = document.body.innerText;
            const err = document.querySelector('.load-error');
            return !err && (!!document.querySelector('.pj-row') || t.includes('No projects yet') || t.includes('لا مشاريع بعد'));
          }, { timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
      }
      check(lang === 'ar' ? 'Retry loads the projects in Arabic' : 'Retry loads the projects', loaded);
      await page.close();
    };
    await failed('en');
    await failed('ar');

    // ---- a request that never answers ------------------------------------------------------------------
    const hung = await open('en', 1280, 900, '/');
    const hold: { release: (() => void) | null } = { release: null };
    let held = false;
    await hung.route('**/api/projects**', async (route) => {
      if (!held && route.request().method() === 'GET' && route.request().url().includes('archived=1')) {
        held = true;
        await new Promise<void>((r) => {
          hold.release = r;
        });
      }
      try {
        await route.continue();
      } catch {
        /* the page stopped waiting */
      }
    });
    await hung.goto(`${origin}/#/projects`, { waitUntil: 'load' });
    const hang = await seen(hung, 'Could not reach the server', 40_000);
    check('a request that never answers shows that the server could not be reached', hang);
    hold.release?.();
    let retried = false;
    if (hang) {
      await click(hung, 'Retry');
      retried = await hung
        .waitForFunction(() => {
          const t = document.body.innerText;
          return !document.querySelector('.load-error') && (!!document.querySelector('.pj-row') || t.includes('No projects yet'));
        }, { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
    }
    check('Retry after a request that never answers loads the projects', retried);
    await hung.close();

    // ---- phone width -----------------------------------------------------------------------------------
    const wideOf = async (lang: 'en' | 'ar') => {
      const page = await open(lang, 390, 844, '/');
      const over: string[] = [];
      for (const hash of ['/', '/agent', '/activity', '/library']) {
        await page.goto(`${origin}/#${hash}`, { waitUntil: 'load' });
        await page.waitForSelector('.tabbar', { timeout: 15_000 }).catch(() => {});
        await page.waitForTimeout(300);
        const box = await page.evaluate(() => ({
          hash: location.hash,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          body: document.body.scrollWidth - document.body.clientWidth,
        }));
        if (box.page > 1 || box.body > 1) over.push(`${box.hash} ${box.page}/${box.body}`);
      }
      await page.close();
      return over;
    };
    const enWide = await wideOf('en');
    check('at 390 the main pages do not scroll sideways', enWide.length === 0, enWide);
    const arWide = await wideOf('ar');
    check('at 390 the main pages do not scroll sideways in Arabic', arWide.length === 0, arWide);

    // ---- the iPhone app (docs/PHONE.md) -------------------------------------------------------------------
    // Home's box rests at the bottom on a phone (quick chat). A stand-in for the app's bridge, put on the page
    // before it loads as the app does, records what the page asks of it; events are sent as the app sends them.
    const bridge = `window.__app = []; window.sullamPhone = { haptic: (k) => __app.push(['haptic', k]), setBadge: (n) => __app.push(['badge', n]), share: (i) => __app.push(['share', i]), openExternal: (u) => __app.push(['open', u]), call: (s) => __app.push(['call', s]), ready: () => __app.push(['ready']) };`;
    const fromApp = (page: Page | any, detail: unknown) => page.evaluate((d: unknown) => window.dispatchEvent(new CustomEvent('sullam:native', { detail: d })), detail);
    const asked = (page: any, what: string, value?: unknown) =>
      page
        .waitForFunction(([w, v]: [string, unknown]) => (window as any).__app.some((x: unknown[]) => x[0] === w && (v === undefined || x[1] === v)), [what, value] as const, { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
    const app = await open('en', 390, 844, '/', bridge);
    await app.waitForSelector('.home-dock textarea', { timeout: 15_000 }).catch(() => {});
    await app.waitForSelector('.tabbar', { timeout: 15_000 }).catch(() => {});
    const dock = await app.evaluate(() => {
      const box = document.querySelector('.home-dock .ag-composer')?.getBoundingClientRect();
      const bar = document.querySelector('.tabbar')?.getBoundingClientRect();
      return { bottom: box?.bottom ?? null, barTop: bar?.top ?? null, height: innerHeight };
    });
    check(
      "on a phone, Home's message box rests at the bottom, just above the tab bar",
      dock.bottom !== null && dock.barTop !== null && dock.bottom <= dock.barTop + 1 && dock.bottom > dock.height - 220,
      dock,
    );
    check('the page tells the iPhone app it is listening', await asked(app, 'ready'));
    check("the iPhone app's icon gets the number of things that need the person", await asked(app, 'badge'));
    await fromApp(app, { kind: 'open', path: '/activity' });
    const opened = await app.waitForFunction(() => location.hash === '#/activity', null, { timeout: 10_000 }).then(() => true).catch(() => false);
    check('the iPhone app can open a page of Sullam ("New chat" from Siri or the Action button)', opened);
    await fromApp(app, { kind: 'open', path: '//elsewhere.example/x' });
    await fromApp(app, { kind: 'open', path: 'javascript:alert(1)' });
    await app.waitForTimeout(300);
    check('…but never another site or a script', opened && (await app.evaluate(() => location.hash)) === '#/activity');
    // Shared from Safari or Photos while another page is open: Home opens with it in the box, and nothing is sent.
    await fromApp(app, { kind: 'share', text: 'Read this for me', url: 'https://example.com/report', files: [{ name: 'notes.txt', type: 'text/plain', data: Buffer.from('Quarterly notes').toString('base64') }] });
    const shared = await app
      .waitForFunction(
        () => {
          const ta = document.querySelector('.home-dock textarea') as HTMLTextAreaElement | null;
          return location.hash === '#/' && !!ta && ta.value.includes('Read this for me') && ta.value.includes('https://example.com/report') && document.body.innerText.includes('notes.txt');
        },
        null,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("something shared from another app waits in Home's box with its file", shared, (await text(app)).slice(0, 400));
    await app.waitForTimeout(500);
    check('…and is not sent by itself', (await app.evaluate(() => location.hash)) === '#/');
    // A second share is added to what is already there, like its files: the first note is not lost.
    await fromApp(app, { kind: 'share', text: 'And this one too' });
    const both = await app
      .waitForFunction(
        () => {
          const v = (document.querySelector('.home-dock textarea') as HTMLTextAreaElement | null)?.value || '';
          return v.includes('Read this for me') && v.includes('And this one too') && v.indexOf('Read this for me') < v.indexOf('And this one too');
        },
        null,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("a second share is added under the first in Home's box, which loses nothing", both, await app.evaluate(() => (document.querySelector('.home-dock textarea') as HTMLTextAreaElement | null)?.value));
    // Talk from the Action button, the Lock Screen or Siri: the call starts without a tap, and the app is told
    // so it can set the phone's audio up for talking.
    await fromApp(app, { kind: 'talk' });
    check('Talk from the iPhone app starts a call at once', await asked(app, 'call', 'start'));
    await app.close();

    // A call that could not start says why in Home's box. On a phone the empty box rests as a pill one line
    // high, which would squeeze the reason into a narrow column: while it shows, the box is the full one.
    const failing = await open('en', 390, 844, '/', bridge);
    await failing.waitForSelector('.home-dock .ag-composer.one', { timeout: 15_000 }).catch(() => {});
    await failing.evaluate(() => window.dispatchEvent(new CustomEvent('sullam:native', { detail: { kind: 'talk' } })));
    const problem = await failing
      .waitForSelector('.home-dock .call-bar.problem', { timeout: 25_000 })
      .then(() => true)
      .catch(() => false);
    if (problem) {
      const box = await failing.evaluate(() => {
        const c = document.querySelector('.home-dock .ag-composer');
        const p = document.querySelector('.home-dock .call-problem-text')?.getBoundingClientRect();
        return { pill: !!c?.classList.contains('one'), width: Math.round(p?.width || 0) };
      });
      check("a call's problem opens Home's box on a phone instead of squeezing into the pill", !box.pill && box.width > 200, box);
    } else check("a call's problem opens Home's box on a phone instead of squeezing into the pill", false, 'the stand-in call did not end with a problem');
    await failing.close();

    // The on-screen keyboard. Safari keeps the page its full height under it; the iPhone app's web view is made
    // shorter instead. Either way the tab bar goes while the keyboard is up, so it never sits on the box.
    const typing = await open('en', 390, 844, '/', bridge, true);
    await typing.waitForSelector('.tabbar', { timeout: 15_000 }).catch(() => {});
    await typing.setViewportSize({ width: 390, height: 470 });
    const kbUp = await typing
      .waitForFunction(() => document.documentElement.classList.contains('kb-open') && getComputedStyle(document.querySelector('.tabbar')!).display === 'none', null, { timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    check("in the iPhone app's web view, which the keyboard makes shorter, the tab bar steps aside for the keyboard", kbUp, await typing.evaluate(() => ({ ih: innerHeight, vv: visualViewport?.height, kb: document.documentElement.className })));
    await typing.setViewportSize({ width: 390, height: 844 });
    const kbDown = await typing
      .waitForFunction(() => !document.documentElement.classList.contains('kb-open') && getComputedStyle(document.querySelector('.tabbar')!).display !== 'none', null, { timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    check('…and comes back when the keyboard goes', kbDown);
    await typing.close();

    const arHome = await open('ar', 1280, 900, '/');
    await arHome.waitForSelector('textarea', { timeout: 15_000 });
    await arHome.evaluate(() => (document.querySelector('textarea') as HTMLTextAreaElement | null)?.focus());
    await arHome.keyboard.type('/');
    const arMenu = await seen(arHome, 'المهارات', 10_000);
    check('in Arabic, typing / opens the skills menu in Arabic', arMenu);
    await arHome.close();

    await browser.close();
    server.close();
  } catch (e) {
    console.log('FAIL  the browser check stopped', (e as Error).stack || e);
    check('the browser check ran to the end', false, (e as Error).message);
    await browser.close().catch(() => {});
    server.close();
  }
}

k.done('ui-check');
