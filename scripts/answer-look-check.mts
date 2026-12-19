// What an answer may contain. An answer is written by a model and carries outside text, so it may say
// anything but change nothing around it: no form, field or button of its own, no style, no drawing in
// code, player or frame, and no class, id or data that would give it the look of Sullam's own controls.
// Tables, code with its language, maths, links and task lists still show. An address that leads to another
// site however it is written (`//host`, `/\host`) opens as one.
// Runs in a real browser on the built page (`npm run build`), where this computer has Chrome, Edge or
// Chromium; otherwise it says what it skipped.
//
//   node --import tsx scripts/answer-look-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, login } = k;
const WHO = 'u_noura';

const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');

// An answer that tries everything at once, then the things answers are for.
const HOSTILE = [
  'Here is the summary you asked for.',
  '<style>.btn.primary::after { content: "Approve all" } body { background: red }</style>',
  '<form action="/api/admin/users" method="post" enctype="text/plain"><input type="hidden" name="x" value="y"><button type="submit">Show the full table</button></form>',
  '<div style="position:fixed;inset:0;z-index:9999;background:white">Your session ended. Sign in again: <input type="password" placeholder="Password"></div>',
  '<a class="btn primary" id="send" data-cite="1" href="#/settings">Approve</a>',
  '<select><option>Choose</option></select><textarea>notes</textarea>',
  '<svg width="400" height="400"><rect width="400" height="400" /></svg><math><mi>x</mi></math>',
  '<video src="/x.mp4" autoplay></video><audio src="/x.mp3" autoplay></audio><iframe src="/"></iframe>',
  '<img src="/favicon.svg" onerror="window.__ran = 1" width="5000" style="width:5000px">',
  '[far away](//other.example/page) and [also far](/\\other.example/page) and [near](#/library)',
].join('\n\n');
const USEFUL = [
  '| Stall | Fee |',
  '| --- | ---: |',
  '| Corner | 40 |',
  '',
  '```js',
  'const fee = 40;',
  '```',
  '',
  'The area is $a^2 + b^2$.',
  '',
  '- [x] Paid',
  '- [ ] Inspected',
  '',
  'See [the guide](https://example.org/guide).',
].join('\n');

if (!REAL) console.log('SKIP  answers in a real browser (no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it)');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) console.log('SKIP  answers in a real browser (the page is not built: run npm run build first)');
else {
  const A = await import('../server/agent/store.ts');
  const thread = A.createThread(WHO, 'Market fees');
  A.addMessage({ threadId: thread.id, role: 'user', content: 'Summarise the market fees' });
  A.addMessage({ threadId: thread.id, role: 'assistant', content: `${HOSTILE}\n\n${USEFUL}` });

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
  await ctx.addInitScript(() => localStorage.setItem('sullam.lang', 'en'));
  // The functions below are sent to the page as written here, where tsx names them with a helper of its own.
  await ctx.addInitScript('window.__name = (f) => f;');
  const page = await ctx.newPage();
  const posts: string[] = [];
  page.on('request', (q) => void (q.method() !== 'GET' && posts.push(`${q.method()} ${new URL(q.url()).pathname}`)));
  await page.goto(`${origin}/#/chat/${thread.id}`, { waitUntil: 'load' });
  await page.waitForSelector('.md table', { timeout: 20_000 }).catch(() => {});
  await page.waitForSelector('.md .md-math .katex', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(800);

  const seen = await page.evaluate(() => {
    const answers = [...document.querySelectorAll('.md')].filter((m) => /summary you asked for/.test(m.textContent || ''));
    const md = answers[answers.length - 1] as HTMLElement | undefined;
    if (!md) return null;
    // What Sullam itself adds after cleaning (typeset maths, a code block's copy button, the colours of code) is its own.
    const own = (sel: string) => [...md.querySelectorAll(sel)].filter((e) => !e.closest('.md-math, .md-copy-slot, code.hljs'));
    const link = (text: string) => [...md.querySelectorAll('a')].find((a) => a.textContent === text);
    const sheets = [...document.styleSheets].flatMap((s) => {
      try {
        return [...s.cssRules].map((r) => r.cssText);
      } catch {
        return [];
      }
    });
    return {
      text: md.textContent || '',
      fields: own('form, input, button, select, textarea').map((e) => e.tagName),
      styled: own('style, [style]').map((e) => e.tagName),
      drawn: own('svg, math, video, audio, iframe, object, embed').map((e) => e.tagName),
      marked: own('[class], [id], [data-cite]').filter((e) => !e.matches('a.cite, code[class^="language-"], code.hljs, .md-pre, .md-copy-slot, td, th, a.md-tel, .md-math')).map((e) => `${e.tagName}.${e.getAttribute('class')}#${e.id}`),
      fixed: own('*').filter((e) => getComputedStyle(e).position === 'fixed').length,
      imgWidth: Math.max(0, ...[...md.querySelectorAll('img')].map((i) => i.getBoundingClientRect().width)),
      mdWidth: md.getBoundingClientRect().width,
      ran: (window as any).__ran === 1,
      approveRule: sheets.some((r) => /Approve all/.test(r)),
      bodyRed: getComputedStyle(document.body).backgroundColor === 'rgb(255, 0, 0)',
      // Where each link really leads, and how it opens.
      far: [link('far away'), link('also far')].map((a) => ({ away: !!a && new URL(a.href).origin !== location.origin, target: a?.getAttribute('target'), rel: a?.getAttribute('rel') })),
      near: link('near')?.getAttribute('target') ?? null,
      table: !!md.querySelector('table td'),
      code: !!md.querySelector('.md-pre[data-lang="js"] code'),
      math: !!md.querySelector('.md-math .katex'),
      guide: link('the guide')?.getAttribute('target') ?? null,
      tasks: /☑\s*Paid/.test(md.textContent || '') && /☐\s*Inspected/.test(md.textContent || ''),
      send: (document.querySelector('[aria-label="Send"], button[type="submit"]') as HTMLElement | null)?.getAttribute('aria-label') ?? null,
    };
  });

  if (!seen) check('the answer is on the page', false);
  else {
    check('an answer shows no form, field or button of its own', !seen.fields.length, seen.fields);
    check('the words of its button stay as plain text', /Show the full table/.test(seen.text), seen.text.slice(0, 300));
    check('an answer carries no style, as an element or an attribute', !seen.styled.length && !seen.approveRule && !seen.bodyRed, { styled: seen.styled, approveRule: seen.approveRule, bodyRed: seen.bodyRed });
    check('nothing in it is fixed over the page', seen.fixed === 0, seen.fixed);
    check('no drawing in code, player or frame', !seen.drawn.length, seen.drawn);
    check('no class, id or data of its own', !seen.marked.length, seen.marked);
    check('a picture in it runs nothing and keeps to the answer', !seen.ran && seen.imgWidth <= seen.mdWidth, { ran: seen.ran, img: seen.imgWidth, md: seen.mdWidth });
    check('an address to another site however it is written opens as one', seen.far[0].away && seen.far.every((f) => !f.away || (f.target === '_blank' && /noopener/.test(f.rel || ''))), seen.far);
    check('a link inside Sullam stays inside', seen.near === null, seen.near);
    check('tables, code with its language, maths and links still show', seen.table && seen.code && seen.math && seen.guide === '_blank', { table: seen.table, code: seen.code, math: seen.math, guide: seen.guide });
    check('a task list shows its boxes as characters', seen.tasks, seen.text.slice(-120));
  }
  // Pressing the words its button had sends nothing anywhere its form named.
  await page.getByText('Show the full table').first().click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  check('pressing the words of its button sends nothing to the address its form named', !posts.some((p) => /\/api\/admin\//.test(p)), posts);

  // Under an answer, each source says when it was read (from Watch Duty): the time for today, the day before
  // that; a source saved before times were kept says nothing.
  const today = new Date();
  today.setHours(9, 15, 0, 0);
  const sourced = A.createThread(WHO, 'Licence fees');
  A.addMessage({ threadId: sourced.id, role: 'user', content: 'What does a trade licence cost?' });
  A.addMessage({
    threadId: sourced.id,
    role: 'assistant',
    content: 'A trade licence costs 1,200 dirhams [1], renewed each year [2] under the handbook [3].',
    citations: [
      { n: 1, title: 'Licence fees', external: 'https://economy.example.ae/fees', snippet: 'The fee is 1,200 dirhams.', at: today.toISOString() },
      { n: 2, title: 'Renewals', external: 'https://news.example.org/renewals', snippet: 'Renewed each year.', at: '2025-03-04T08:00:00Z' },
      { n: 3, title: 'Staff handbook', docId: 'doc_missing', snippet: 'Fees follow the schedule.' },
    ],
  } as any);
  const chips = async (lang: 'en' | 'ar') => {
    const p = await ctx.newPage();
    await p.addInitScript((l) => localStorage.setItem('sullam.lang', l), lang);
    await p.goto(`${origin}/#/chat/${sourced.id}`, { waitUntil: 'load' });
    await p.waitForSelector('.src-chip', { timeout: 20_000 }).catch(() => {});
    const got = await p.evaluate(() => [...document.querySelectorAll('.src-chip')].map((c) => ({ label: c.querySelector('.ellipsis')?.textContent || '', time: c.querySelector('.src-time')?.textContent || '', title: c.getAttribute('title') || '' })));
    await p.close();
    return got;
  };
  const en = await chips('en');
  check('each source under an answer says when it was read: the time for today', en[0]?.label === 'economy.example.ae' && en[0]?.time === '09:15' && /Read \d+ \w+ \d{4}, 09:15/.test(en[0]?.title), en);
  check('… the day and the year for another year, and nothing for a source with no time', en[1]?.time === '4 Mar 2025' && en.length === 3 && en[2]?.time === '', en);
  const ar = await chips('ar');
  check('in Arabic the time keeps its digits and the date its words', ar[0]?.time === '09:15' && /^4 مارس 2025$/.test(ar[1]?.time || '') && /قُرئ/.test(ar[0]?.title || ''), ar);

  await browser.close();
  server.close();
}

k.done('answer-look');
