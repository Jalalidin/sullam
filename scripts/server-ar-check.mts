// Arabic screens still receive English from the server (issues 675, 723, 725, and the approval
// sentences in issue 56). The check talks to the API, and, where this computer has Chrome and the
// page is built, opens the Models page and the job-limit toast.
//
//   node --import tsx scripts/server-ar-check.mts
//
// The job cap is read when the server starts. Set it before bootKit, which would otherwise turn it off.
process.env.SULLAM_MAX_JOBS_PER_PERSON = '1';

import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();

/** A sentence a person can read in Arabic: Arabic letters, and no run of Latin letters. */
const arabic = (s: unknown) => typeof s === 'string' && /[\u0600-\u06FF]/.test(s) && !/[A-Za-z]{4,}/.test(s);
// A path, a record id or a title can stay in Latin inside the Arabic sentence.
const both = (v: any) => !!v && typeof v === 'object' && typeof v.en === 'string' && typeof v.ar === 'string' && /[\u0600-\u06FF]/.test(v.ar) && v.ar !== v.en;

// ---- the built-in model (issue 725) ---------------------------------------------------------------
const admin = await k.raw('u_aisha', 'GET', '/api/models/admin');
const conns = admin.body?.connections || [];
const builtin = conns.find((c: any) => c.builtIn) || conns.find((c: any) => c.kind === 'demo');
k.check('the built-in connection has an Arabic name', arabic(builtin?.name_ar), builtin);
k.check('the built-in connection keeps its English name', builtin?.name === 'Sullam Demo (offline)' || builtin?.name === 'Built-in offline model (quotes sources only)', builtin?.name);
const alias = (admin.body?.aliases || []).find((a: any) => a.connectionId === builtin?.id);
k.check('a model name on that connection has an Arabic connection name', arabic(alias?.connectionName_ar), alias && { connectionName: alias.connectionName, connectionName_ar: alias.connectionName_ar });

const catalog = await k.raw('u_aisha', 'GET', '/api/models/catalog');
const demo = (catalog.body?.providers || []).find((p: any) => p.kind === 'demo');
k.check('the built-in provider has an Arabic label', arabic(demo?.label_ar), demo && { label: demo.label, label_ar: demo.label_ar });
k.check('the built-in provider keeps its English label', demo?.label === 'Sullam Demo', demo?.label);

// ---- a second job while one is working (issue 675) ------------------------------------------------
const { live } = await import('../server/agent/runtime.ts');
const { run } = await import('../server/db.ts');
const { getUserById } = await import('../server/auth.ts');
const now = new Date().toISOString();
// Working now only lists a job that belongs to a conversation.
run('INSERT INTO threads (id, user_id, title, created_at, updated_at) VALUES (?,?,?,?,?)', 'th_cap_ar', 'u_aisha', 'A job already working', now, now);
run(
  'INSERT INTO jobs (id, thread_id, user_id, title, prompt, origin, status, data_class, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  'job_cap_ar',
  'th_cap_ar',
  'u_aisha',
  'A job already working',
  'A job already working',
  'chat',
  'running',
  'internal',
  now,
);
live.set('job_cap_ar', { user: { id: 'u_aisha' }, job: { origin: 'chat' } } as any);
const busy = await k.raw('u_aisha', 'POST', '/api/chat', { prompt: 'one more question' });
k.check('a second job is refused', busy.status === 429, { status: busy.status, body: busy.body });
k.check('the refusal has an Arabic sentence', arabic(busy.body?.error_ar), busy.body);
k.check('the refusal keeps the English sentence', /already have/.test(String(busy.body?.error || '')), busy.body?.error);
k.check('the refusal says it is the job limit', busy.body?.code === 'jobs-full', busy.body);

// ---- what an approval card will say (issue 56) ----------------------------------------------------
const { getTool } = await import('../server/agent/tools.ts');
const user = getUserById('u_aisha');
const ctx = { user } as any;
const letter = getTool('send_letter')?.preview?.({ id: 'no-such-record' }, ctx);
const file = getTool('write_file')?.preview?.({ path: 'notes/hello.txt', content: 'one\ntwo', how: 'create' }, ctx);
const code = getTool('run_code')?.preview?.({ language: 'javascript', title: 'Add the totals' }, ctx);
k.check('send_letter says what it will send in both languages', both(letter), letter);
k.check('write_file says what it will write in both languages', both(file), file);
k.check('run_code says what it will run in both languages', both(code), code);

// ---- first run (issue 723). People are marked removed, not deleted, so earlier rows stay. ----------
const taken = await k.raw(null, 'POST', '/api/setup', {});
k.check('an installation that is already set up says so in Arabic', taken.status === 409 && arabic(taken.body?.error_ar), taken.body);
k.check('and keeps the English sentence', /already set up/.test(String(taken.body?.error || '')), taken.body?.error);

// ---- the same words on the page. People are still here: the first-run checks below remove them. -----
const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
const webDir = path.join(process.cwd(), 'dist', 'web');
if (!REAL) k.skip('the Models page and the job-limit toast in a browser', 'no Chrome, Edge or Chromium; set SULLAM_BROWSER_PATH');
else if (!fs.existsSync(path.join(webDir, 'index.html'))) k.skip('the Models page and the job-limit toast in a browser', 'the page is not built; run npm run build');
else {
  // The API has already answered, so its routes can no longer grow. The page is a second app that
  // serves the built files and hands /api to the same server.
  const { Hono } = await import('hono');
  const { serve } = await import('@hono/node-server');
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  const web = new Hono();
  web.use('/*', serveStatic({ root: path.relative(process.cwd(), webDir) }));
  web.all('/api/*', (c) => k.app.fetch(c.req.raw));
  web.get('*', (c) => c.html(indexHtml));
  const server = serve({ fetch: web.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [cookieName, ...rest] = (await k.login('u_aisha')).split('=');
  await ctx.addCookies([{ name: cookieName, value: rest.join('='), url: origin }]);
  const open = async (lang: 'en' | 'ar', hash: string) => {
    const page = await ctx.newPage();
    await page.addInitScript((l) => localStorage.setItem('sullam.lang', l), lang);
    await page.goto(`${origin}/#${hash}`, { waitUntil: 'load' });
    return page;
  };
  const latin = (s: string) => /[A-Za-z]{4,}/.test(s);

  const models = await open('ar', '/settings/models');
  await models.waitForSelector('.admin-conn-name', { timeout: 15_000 }).catch(() => {});
  const connName = await models.locator('.admin-conn-name').first().innerText().catch(() => '');
  const provider = await models.locator('.admin-conn-meta').first().innerText().catch(() => '');
  const under = await models.locator('.admin-cell-main .tiny').first().innerText().catch(() => '');
  k.check('in Arabic the built-in connection name has no English', !!connName && !latin(connName), connName);
  k.check('in Arabic the built-in provider label has no English name', !!provider && !/Sullam Demo|Built-in offline/.test(provider), provider);
  k.check('in Arabic a model name does not repeat the English connection', !!under && !/Sullam Demo|Built-in offline/.test(under), under);
  await models.close();

  const modelsEn = await open('en', '/settings/models');
  await modelsEn.waitForSelector('.admin-conn-name', { timeout: 15_000 }).catch(() => {});
  const enName = await modelsEn.locator('.admin-conn-name').first().innerText().catch(() => '');
  k.check('in English the built-in connection keeps its name', /Sullam Demo \(offline\)|Built-in offline model/.test(enName), enName);
  await modelsEn.close();

  const home = await open('ar', '/');
  await home.setViewportSize({ width: 390, height: 844 });
  await home.waitForSelector('textarea', { timeout: 15_000 }).catch(() => {});
  await home.locator('textarea').first().fill('one more question');
  await home.evaluate(() => (document.querySelector('button[aria-label="إرسال"]') as HTMLButtonElement | null)?.click());
  await home.waitForSelector('.toast.danger', { timeout: 10_000 }).catch(() => {});
  const toast = await home.locator('.toast.danger').first().innerText().catch(() => '');
  const action = home.locator('.toast.danger button', { hasText: 'يعمل الآن' });
  k.check('the Arabic job-limit toast has no English sentence', !!toast && !latin(toast.replace(/يعمل الآن/g, '')), toast);
  k.check('the toast has a way to open Working now', (await action.count()) === 1, toast);
  if (await action.count()) {
    await home.evaluate(() => (document.querySelector('.toast.danger button') as HTMLButtonElement | null)?.click());
    await home.waitForTimeout(900);
  }
  const seen = await home.evaluate(() => {
    const el = document.getElementById('working-now');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, h: window.innerHeight };
  });
  k.check('Working now is on screen after that', !!seen && seen.top >= -2 && seen.top < (seen.h || 800), seen);
  await home.close();

  await browser.close();
  server.close();
}

// First run, as a request that did not come from this computer (issue 723). People are marked removed,
// not deleted, so the rows above stay. This is last: the page checks sign in as someone who is here.
run("UPDATE users SET source = 'removed'");
const { setupCode } = await import('../server/signin.ts');
const codeWord = setupCode();
const setup = async (body: any) => {
  const res = await k.app.fetch(new Request('http://x/api/setup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' }, body: JSON.stringify(body) }));
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed };
};
const empty = await setup({});
k.check('an empty setup code asks for the code', empty.status === 400 && /enter the setup code/i.test(String(empty.body?.error || '')), empty.body);
k.check('an empty setup code does not say the code is wrong', !/not right|غير صحيح/.test(`${empty.body?.error || ''} ${empty.body?.error_ar || ''}`), empty.body);
k.check('an empty setup code has Arabic', arabic(empty.body?.error_ar), empty.body?.error_ar);

const wrong = await setup({ code: 'not-the-code' });
k.check('a wrong setup code says it is wrong and where to find it', wrong.status === 403 && /not right/.test(String(wrong.body?.error || '')) && /server log/.test(String(wrong.body?.error || '')), wrong.body);
k.check('a wrong setup code has Arabic', arabic(wrong.body?.error_ar), wrong.body?.error_ar);

const noName = await setup({ code: codeWord });
k.check('a missing name has Arabic', noName.status === 400 && /name/i.test(String(noName.body?.error || '')) && arabic(noName.body?.error_ar), noName.body);
const badEmail = await setup({ code: codeWord, name: 'Ken Adams', email: 'ken@example' });
k.check('an email without a domain has Arabic', badEmail.status === 400 && /email/i.test(String(badEmail.body?.error || '')) && arabic(badEmail.body?.error_ar), badEmail.body);
const noOrg = await setup({ code: codeWord, name: 'Ken Adams', email: 'ken@example.com' });
k.check('a missing organisation has Arabic', noOrg.status === 400 && /organisation/i.test(String(noOrg.body?.error || '')) && arabic(noOrg.body?.error_ar), noOrg.body);
const easy = await setup({ code: codeWord, name: 'Ken Adams', email: 'ken@example.com', org: 'North Office', password: 'password123456' });
k.check('an easy password has Arabic', easy.status === 400 && /too easy/.test(String(easy.body?.error || '')) && arabic(easy.body?.error_ar), easy.body);

k.done('server-ar-check');
