// Narrowing the activity record by dates and by person, and exporting what the filter matches (issue 498).
// Dates are days on the reader's calendar, both included: 1 to 15 November in Dubai starts at 20:00 UTC on 31
// October and takes in the last second of 15 November. A person is what they did and the work done for them;
// Sullam and the system can be chosen too. Someone who does not read the whole record keeps their own scope
// whatever they ask for. The export is written by the server: every matching entry up to a stated cap, not only
// those loaded on the page, with what it covers written at the top, each line as the exporter is shown it, cells a
// spreadsheet would run made plain text, and one ledger line saying it was exported. The browser part runs on the
// built page (`npm run build`) where this computer has Chrome, Edge or Chromium; otherwise it is skipped.
// Usage: node --import tsx scripts/ledger-filter-check.mts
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
const { record } = await import('../server/ledger.ts');
const { get } = await import('../server/db.ts');
const AUDITOR = 'u_omar';
const STAFF = 'u_sara';

const add = (action: string, at: string | undefined, extra: Record<string, any> = {}) => record({ actor: 'u_noura', actorType: 'user', action, summary: `${action} entry`, at, ...extra }).seq as number;
const seqs = async (who: string, qs: string) => {
  const r = await raw(who, 'GET', `/api/ledger?limit=500&${qs}`);
  return { status: r.status, seqs: ((r.body?.entries || []) as any[]).map((e) => e.seq).sort((a, b) => a - b), body: r.body };
};

// ---- dates ------------------------------------------------------------------------------------------------
const before = add('check.range', '2026-10-31T19:59:00.000Z'); // 23:59 on 31 October in Dubai
const first = add('check.range', '2026-10-31T20:00:00.000Z'); // midnight starting 1 November in Dubai
const last = add('check.range', '2026-11-15T19:59:59.000Z'); // the last second of 15 November in Dubai
const after = add('check.range', '2026-11-15T20:00:00.000Z'); // midnight starting 16 November in Dubai
const dubai = await seqs(AUDITOR, 'action=check.range&from=2026-11-01&to=2026-11-15&tz=Asia/Dubai');
check('1 to 15 November in Dubai holds exactly those days, the last day included', dubai.seqs.join() === [first, last].join(), { got: dubai.seqs, want: [first, last], before, after });
const utc = await seqs(AUDITOR, 'action=check.range&from=2026-11-01&to=2026-11-15&tz=UTC');
check('…and the same days read in UTC are UTC days', utc.seqs.join() === [last, after].join(), utc.seqs);
const one = await seqs(AUDITOR, 'action=check.range&from=2026-11-16&tz=Asia/Dubai');
check('a start date alone runs to the newest entry', one.seqs.join() === String(after), one.seqs);
const odd = await seqs(AUDITOR, 'action=check.range&from=1%20Nov&to=yesterday&tz=Nowhere%2FLand');
check('dates or a zone it cannot read are ignored, not an error', odd.status === 200 && odd.seqs.length === 4, odd);

// ---- a person -----------------------------------------------------------------------------------------------
const { insertJob } = await import('../server/agent/store.ts');
const job = insertJob({ user_id: 'u_khalid', title: 'Renewal summary', prompt: 'x', origin: 'chat', rung: 'draft', status: 'done' } as any) as { id: string; user_id: string };
{
  const P = job.user_id;
  const someoneElse = ['u_mariam', 'u_khalid', 'u_aisha'].find((x) => x !== P && x !== STAFF)!;
  const did = record({ actor: P, actorType: 'user', action: 'check.person', summary: 'what they did' }).seq;
  const forThem = record({ actor: 'system', actorType: 'system', action: 'check.person', jobId: job.id, summary: 'work done for them' }).seq;
  const other = record({ actor: someoneElse, actorType: 'user', action: 'check.person', summary: 'someone else' }).seq;
  const agent = record({ actor: 'agent_sullam', actorType: 'agent', action: 'check.person', summary: 'Sullam did it' }).seq;
  const mine = await seqs(AUDITOR, `action=check.person&actor=${P}`);
  check('a person shows what they did and the work done for them, and nobody else’s', mine.seqs.join() === [did, forThem].join(), { got: mine.seqs, want: [did, forThem], other });
  check('"System" and "Sullam" can be chosen too', (await seqs(AUDITOR, 'action=check.person&actor=%40system')).seqs.join() === String(forThem) && (await seqs(AUDITOR, 'action=check.person&actor=%40agent')).seqs.join() === String(agent));
  const staff = await seqs(STAFF, `action=check.person&actor=${P}`);
  check('someone who does not read the whole record cannot see another person’s entries by asking for them', staff.status === 200 && staff.seqs.length === 0 && staff.body?.scope === 'mine', staff.seqs);
  const people = await raw(AUDITOR, 'GET', '/api/ledger/people');
  check('the person list names those who acted, for readers of the whole record only', (people.body?.people || []).some((p: any) => p.id === P) && ((await raw(STAFF, 'GET', '/api/ledger/people')).body?.people || []).length === 0);
}

// ---- the export -------------------------------------------------------------------------------------------
const csvRows = (text: string) => {
  const lines = text.replace(/^﻿/, '').split('\r\n');
  const at = lines.indexOf('');
  const head = Object.fromEntries(lines.slice(0, at).map((l) => (l.match(/"((?:[^"]|"")*)"/g) || []).map((x) => x.slice(1, -1).replace(/""/g, '"'))).filter((c) => c.length === 2) as [string, string][]);
  const rows = lines.slice(at + 2).filter(Boolean);
  return { head, rows, header: lines[at + 1] };
};
const refused = await raw(STAFF, 'GET', '/api/ledger/export');
check('someone whose role cannot export is refused: 403, in English and Arabic', refused.status === 403 && !!refused.body?.error_ar, refused.status);

for (let i = 0; i < 1000; i++) record({ actor: 'u_noura', actorType: 'user', action: 'check.bulk', summary: `bulk ${i}` });
const page = await raw(AUDITOR, 'GET', '/api/ledger?action=check.bulk&limit=100');
check('the page loads 100 and says how many the export would hold', page.body?.entries?.length === 100 && page.body?.matching === 1000 && page.body?.exportCap >= 1000, { n: page.body?.entries?.length, matching: page.body?.matching });
const full = await raw(AUDITOR, 'GET', '/api/ledger/export?action=check.bulk');
const f = csvRows(full.text);
check('the export holds all 1,000, not the 100 loaded', full.status === 200 && f.rows.length === 1000 && /^text\/csv/.test(full.type), { status: full.status, rows: f.rows.length });
check('…and names its filters, its count and that it is complete', f.head['Filters'] === 'Type: check.bulk' && f.head['Entries'] === '1000' && f.head['Complete'] === 'Yes' && /^#\d+$/.test(f.head['First entry']) && /^#\d+$/.test(f.head['Last entry']) && /^[0-9a-f]{64}$/.test(f.head['Newest fingerprint in the chain'] || ''), f.head);
check('…oldest first, with the hashes the chain is checked by', f.rows[0]?.includes('"bulk 0"') && f.rows[999]?.includes('"bulk 999"') && f.header?.endsWith('"prev_hash","hash"'));
check('…in a file named for what it holds', /filename="sullam-activity-\d{4}-\d{2}-\d{2}\.csv"/.test(full.headers.get('content-disposition') || ''), full.headers.get('content-disposition'));
const said = get<any>("SELECT * FROM ledger WHERE action = 'ledger.exported' AND actor = ? ORDER BY seq DESC LIMIT 1", AUDITOR);
const saidData = JSON.parse(said?.data_json || '{}');
check('exporting writes one ledger line with the person, the count and the filters', !!said && saidData.count === 1000 && saidData.action === 'check.bulk', said?.summary);

process.env.SULLAM_LEDGER_EXPORT_CAP = '300';
const capped = csvRows((await raw(AUDITOR, 'GET', '/api/ledger/export?action=check.bulk')).text);
delete process.env.SULLAM_LEDGER_EXPORT_CAP;
check('beyond the cap the file is cut and says so', capped.rows.length === 300 && /^No: cut at 300 entries/.test(capped.head['Complete'] || ''), capped.head['Complete']);

const dated = await raw(AUDITOR, 'GET', '/api/ledger/export?action=check.range&from=2026-11-01&to=2026-11-15&tz=Asia/Dubai');
const d = csvRows(dated.text);
check('a dated export holds the days asked for, says them with the zone, and is named for them', d.rows.length === 2 && d.head['Filters'] === 'Dates: 2026-11-01 – 2026-11-15 (Asia/Dubai); Type: check.range' && /sullam-activity-2026-11-01_2026-11-15\.csv/.test(dated.headers.get('content-disposition') || ''), { filters: d.head['Filters'], rows: d.rows.length });

record({ actor: 'u_noura', actorType: 'user', action: 'check.formula', summary: '=HYPERLINK("http://example.invalid","open")' });
const formula = csvRows((await raw(AUDITOR, 'GET', '/api/ledger/export?action=check.formula')).text);
check('a cell a spreadsheet would run is written as plain text', formula.rows.length === 1 && formula.rows[0]?.includes(`"'=HYPERLINK(""http://example.invalid"",""open"")"`), formula.rows[0]);

// Each line as the exporter is shown it: what is above their clearance stays a plain line in the file too.
record({ actor: 'u_noura', actorType: 'user', action: 'check.secret', summary: 'Read the Harbourline tender', data: { dataClass: 'secret' } });
const listed = (await raw(AUDITOR, 'GET', '/api/ledger?action=check.secret')).body?.entries?.[0];
const exported = (await raw(AUDITOR, 'GET', '/api/ledger/export?action=check.secret')).text;
check('the file shows each entry as the exporter is shown it on screen', !!listed && exported.includes(`"${String(listed.summary).replace(/"/g, '""')}"`) && (!listed.withheld || !exported.includes('Harbourline')), { withheld: listed?.withheld, summary: listed?.summary });

if (!REAL) k.skip('the activity record in a real browser', 'no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it');
else if (!browsing) k.skip('the activity record in a real browser', 'the page is not built: run npm run build first');
else {
  const { serve } = await import('@hono/node-server');
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: REAL, headless: true, timeout: 30_000 });
  const as = async (lang: 'en' | 'ar', width: number) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Asia/Dubai' });
    const [name, ...rest] = (await login(AUDITOR)).split('=');
    await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
    await ctx.addInitScript(`localStorage.setItem('sullam.lang', '${lang}'); window.__name = (f) => f;`);
    return ctx.newPage();
  };
  const en = await as('en', 1280);
  await en.goto(`${origin}/#/ledger?type=check.range&from=2026-11-01&to=2026-11-15`, { waitUntil: 'load' });
  await en.waitForSelector('.ledger-row', { timeout: 20_000 }).catch(() => {});
  await en.waitForTimeout(500);
  const shown = await en.locator('.ledger-seq').allTextContents();
  check('the page shows only the days in the address', shown.join() === [`#${last}`, `#${first}`].join(), shown);
  const note = await en.locator('.ledger-match').textContent().catch(() => null);
  const href = await en.getByRole('link', { name: 'Export CSV' }).getAttribute('href').catch(() => null);
  check('"2 entries match" is said beside the export, which asks the server for the same filter', note?.trim() === '2 entries match' && !!href && /from=2026-11-01/.test(href) && /to=2026-11-15/.test(href) && /tz=Asia%2FDubai/.test(href), { note, href });
  await en.getByRole('button', { name: 'Clear filters' }).click();
  await en.waitForTimeout(400);
  check('"Clear filters" empties the address of every filter', !/from=|to=|type=/.test(en.url()), en.url());

  const ar = await as('ar', 390);
  await ar.goto(`${origin}/#/ledger`, { waitUntil: 'load' });
  await ar.waitForSelector('.ledger-filters', { timeout: 20_000 }).catch(() => {});
  const dates = ar.getByRole('combobox', { name: 'التاريخ' });
  const ok = (await dates.count()) === 1;
  if (ok) await dates.selectOption({ label: 'آخر 7 أيام' });
  await ar.waitForTimeout(400);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
  const weekAgo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date(Date.now() - 6 * 86_400_000));
  check('in Arabic on a phone, «آخر 7 أيام» sets the last seven days on the reader’s calendar', ok && ar.url().includes(`from=${weekAgo}`) && ar.url().includes(`to=${today}`) && (await ar.getByRole('textbox', { name: 'من' }).or(ar.locator('input[aria-label="من"]')).first().inputValue()) === weekAgo, ar.url());
  await browser.close();
  server.close();
}

k.done('ledger-filter-check');
