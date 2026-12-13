// Stored files: what a browser is told when it opens one. A record file, a chat attachment and a Library file
// are sent with a type Sullam worked out itself, never the one the uploader's browser claimed; only a short,
// exact list opens in the browser; everything else downloads as plain bytes; every answer carries a policy
// under which nothing in the file can run; and a record file opens for someone else only through the record
// field that holds it. Where this computer has Chrome, Edge or Chromium, the files are opened in it too.
//
//   node --import tsx scripts/stored-file-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw, login } = k;

const UPLOADER = 'u_noura';
const OTHER = 'u_sara';
const ADMIN = 'u_omar';

// A page that reports when its script runs: the request it makes is what the browser part looks for.
const PAGE = (n: string) => `<!doctype html><title>Contract scan</title><p>Scan</p><script>fetch('/api/health?ran=${n}');document.title='RAN';</script>`;

// The kit sends JSON; an upload is a form, sent the way a browser sends it.
const post = async (who: string, p: string, name: string, claimed: string, body: string | Uint8Array<ArrayBuffer>) => {
  const f = new FormData();
  f.append('file', new File([body], name, { type: claimed }));
  const res = await k.app.fetch(new Request(`http://x${p}`, { method: 'POST', headers: { cookie: await login(who) }, body: f }));
  const j: any = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`${who} POST ${p} ${name} → ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
};
const upload = async (name: string, claimed: string, body: string | Uint8Array<ArrayBuffer>, who = UPLOADER) =>
  (await post(who, '/api/records/files', name, claimed, body)).file as { id: string; name: string; mime: string };
const head = (r: { headers: Headers }) => ({
  type: r.headers.get('content-type'),
  disposition: (r.headers.get('content-disposition') || '').split(';')[0],
  csp: r.headers.get('content-security-policy') || '',
  nosniff: r.headers.get('x-content-type-options') === 'nosniff',
});
const sandboxed = (csp: string) => /(^|;)\s*sandbox\s*(;|$)/.test(csp) && /default-src 'none'/.test(csp) && !/script-src/.test(csp);

// 1. The type an uploader's browser claims is not the type Sullam keeps or sends.
const claims = ['audio/x,text/html', 'video/mp4,text/html', 'application/pdf,text/html', 'text/plain,text/html', 'text/html', 'image/svg+xml', 'application/x-made-up'];
const tricks: { claimed: string; name: string; id: string; mime: string }[] = [];
for (const [i, claimed] of claims.entries())
  for (const name of ['contract-scan', 'contract-scan.html']) {
    const f = await upload(name, claimed, PAGE(`${i}-${name}`));
    tricks.push({ claimed, name, id: f.id, mime: f.mime });
  }
check(
  'a record file without a known extension is kept as plain bytes, whatever type was claimed',
  tricks.filter((t) => !t.name.includes('.')).every((t) => t.mime === 'application/octet-stream'),
  tricks.filter((t) => !t.name.includes('.')).map((t) => [t.claimed, t.mime]),
);
const served = await Promise.all(tricks.map(async (t) => ({ ...t, ...head(await raw(UPLOADER, 'GET', `/api/records/files/${t.id}`)) })));
check(
  'a web page or an unknown type uploaded as a record file is sent as plain bytes to download, whatever type was claimed',
  served.every((s) => s.type === 'application/octet-stream' && s.disposition === 'attachment' && s.nosniff),
  served.filter((s) => s.type !== 'application/octet-stream' || s.disposition !== 'attachment').map((s) => [s.claimed, s.name, s.type, s.disposition]),
);
check('every one of them carries a policy under which nothing can run', served.every((s) => sandboxed(s.csp)), served.map((s) => s.csp));

// A real PDF, picture and recording still open in the browser, with the type their name gives.
const pack = (p: string) => new Uint8Array(fs.readFileSync(new URL(`../packs/demo-municipal/library/${p}`, import.meta.url)));
const pdf = await upload('notice.pdf', 'application/pdf,text/html', pack('inspections/site-inspection-notice-ins-2026-0731.pdf'));
const jpg = await upload('shop-front.jpg', 'text/html', pack('images/shop-front-licence.jpg'));
const m4a = await upload('voice-note.m4a', 'audio/x,text/html', pack('inspections/inspection-voice-note-0731.m4a'));
const txt = await upload('minutes.txt', 'text/html', 'Minutes of the licensing meeting.');
const kept = [pdf, jpg, m4a, txt].map((f) => f.mime);
check('a record file is kept with the type its name gives', kept.join('|') === 'application/pdf|image/jpeg|audio/mp4|text/plain; charset=utf-8', kept);
const shown = await Promise.all([pdf, jpg, m4a, txt].map(async (f) => head(await raw(UPLOADER, 'GET', `/api/records/files/${f.id}`))));
check(
  'a PDF, a picture, a recording and plain text open in the browser with that type',
  shown.map((s) => `${s.type} ${s.disposition}`).join('|') === 'application/pdf inline|image/jpeg inline|audio/mp4 inline|text/plain; charset=utf-8 inline',
  shown,
);
check('they carry the same policy', shown.every((s) => sandboxed(s.csp)), shown.map((s) => s.csp));
const part = await k.app.fetch(new Request(`http://x/api/records/files/${m4a.id}`, { headers: { cookie: await login(UPLOADER), range: 'bytes=0-99' } }));
check('a byte range of a recording carries it too', part.status === 206 && sandboxed(part.headers.get('content-security-policy') || ''), [part.status, part.headers.get('content-security-policy')]);

// 2. Chat attachments and Library files: every answer carries the policy, a download included.
const att = (await post(UPLOADER, '/api/attachments', 'notice.pdf', 'application/pdf', pack('inspections/site-inspection-notice-ins-2026-0731.pdf'))).attachment;
const attAnswers = [await raw(UPLOADER, 'GET', `/api/attachments/${att.id}/file`), await raw(UPLOADER, 'GET', `/api/attachments/${att.id}/file?download=1`)].map(head);
check('a chat attachment carries the policy, opened or downloaded', attAnswers.every((s) => sandboxed(s.csp)) && attAnswers[0].type === 'application/pdf' && attAnswers[1].disposition === 'attachment', attAnswers);
const { docs } = await import('../server/kb/store.ts');
const libPdf = [...docs().values()].find((d: any) => /\.pdf$/i.test(d.file_name || ''));
const libImg = [...docs().values()].find((d: any) => d.kind === 'image');
const libAnswers: ReturnType<typeof head>[] = [];
for (const d of [libPdf, libImg].filter(Boolean) as any[]) {
  libAnswers.push(head(await raw(ADMIN, 'GET', `/api/library/file/${d.id}`)));
  libAnswers.push(head(await raw(ADMIN, 'GET', `/api/library/file/${d.id}?download=1`)));
}
check('a Library file carries the policy, opened or downloaded', libAnswers.length === 4 && libAnswers.every((s) => sandboxed(s.csp)), libAnswers);
check(
  'a download is sent as plain bytes',
  [attAnswers[1], libAnswers[1], libAnswers[3]].every((s) => s?.type === 'application/octet-stream' && s.disposition === 'attachment'),
  [attAnswers[1], libAnswers[1], libAnswers[3]],
);

// 3. A record file opens for someone else only through the field of a record they may open that holds it.
const { upsertModule } = await import('../server/modules/registry.ts');
const { createRecord } = await import('../server/records.ts');
upsertModule(
  {
    id: 'contract_files',
    version: '1.0.0',
    name: { en: 'Contract files', ar: 'ملفات العقود' },
    icon: 'file',
    entities: [
      {
        id: 'contract',
        label: { en: 'Contract', ar: 'عقد' },
        plural: { en: 'Contracts', ar: 'العقود' },
        titleField: 'title',
        fields: [
          { id: 'title', type: 'text', label: { en: 'Title', ar: 'العنوان' } },
          { id: 'notes', type: 'longtext', label: { en: 'Notes', ar: 'ملاحظات' } },
          { id: 'document', type: 'file', label: { en: 'Document', ar: 'المستند' } },
        ],
      },
    ],
  },
  'builder',
  { installed: true, by: ADMIN },
);
const secret = await upload('tender-prices.txt', 'text/plain', 'Tender prices, not for everyone.');
check('someone else cannot open a record file that no record of theirs holds', (await raw(OTHER, 'GET', `/api/records/files/${secret.id}`)).status === 404);
createRecord({ module: 'contract_files', entity: 'contract', data: { title: 'Mentions a file', notes: `See ${secret.id} and /api/records/files/${secret.id}` }, acl: [`user:${OTHER}`] }, { by: OTHER, silent: true } as any);
check('a record that only mentions the file in its text does not open it', (await raw(OTHER, 'GET', `/api/records/files/${secret.id}`)).status === 404);
createRecord({ module: 'contract_files', entity: 'contract', data: { title: 'Holds a file', document: { id: secret.id, name: 'tender-prices.txt' } }, acl: [`user:${UPLOADER}`] }, { by: UPLOADER, silent: true } as any);
check('a record they may not open does not open it either', (await raw(OTHER, 'GET', `/api/records/files/${secret.id}`)).status === 404);
const shared = await upload('site-plan.txt', 'text/plain', 'Site plan.');
createRecord({ module: 'contract_files', entity: 'contract', data: { title: 'Shared', document: { id: shared.id, name: 'site-plan.txt' } }, acl: [`user:${UPLOADER}`, `user:${OTHER}`] }, { by: UPLOADER, silent: true } as any);
check('a record they may open, holding the file in its file field, opens it', (await raw(OTHER, 'GET', `/api/records/files/${shared.id}`)).status === 200);
const plain = await upload('fee-table.txt', 'text/plain', 'Fee table.');
createRecord({ module: 'contract_files', entity: 'contract', data: { title: 'Shared by id', document: plain.id }, acl: [`user:${OTHER}`] }, { by: UPLOADER, silent: true } as any);
check('a file field that holds just the id opens it too', (await raw(OTHER, 'GET', `/api/records/files/${plain.id}`)).status === 200);

// 4. In a real browser: nothing in an uploaded file runs, and a PDF, a picture and a recording still open.
const { findChrome } = await import('../server/browser/chrome.ts');
const NAMED = process.env.SULLAM_BROWSER_PATH;
const REAL = NAMED && NAMED !== 'auto' ? NAMED : findChrome() || '';
if (REAL) {
  const { serve } = await import('@hono/node-server');
  const server = serve({ fetch: k.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  const [cookieName, ...cookieRest] = (await login(UPLOADER)).split('=');
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-files-'));
  // A fresh browser for each file: a PDF viewer left open can hold up the next page.
  const open = async (id: string) => {
    const browser = await chromium.launch({ executablePath: REAL, headless: true, downloadsPath: dl, timeout: 30_000 });
    try {
      const ctx = await browser.newContext({ acceptDownloads: true });
      await ctx.addCookies([{ name: cookieName, value: cookieRest.join('='), url: origin }]);
      const page = await ctx.newPage();
      const ran: string[] = [];
      const blocked: string[] = [];
      page.on('request', (q) => void (q.url().includes('ran=') && ran.push(q.url())));
      page.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && blocked.push(m.text().slice(0, 200))));
      await page.goto(`${origin}/api/records/files/${id}`, { waitUntil: 'load', timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(800);
      const info = await page
        .evaluate(() => ({ title: document.title, type: document.contentType, img: (document.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? null, media: !!document.querySelector('video,audio') }))
        .catch(() => null);
      return { ran, blocked, info };
    } finally {
      await browser.close().catch(() => {});
    }
  };
  const runs: ({ claimed: string; name: string } & Awaited<ReturnType<typeof open>>)[] = [];
  // A web page given a PDF's name opens as a PDF that does not show, not as a page.
  const named = await upload('contract-scan.pdf', 'application/pdf,text/html', PAGE('named-pdf'));
  for (const t of [...tricks, { claimed: 'application/pdf,text/html', name: named.name, id: named.id }]) runs.push({ claimed: t.claimed, name: t.name, ...(await open(t.id)) });
  check(
    'in a real browser, a script in an uploaded file never runs, whatever type was claimed',
    runs.length === tricks.length + 1 && runs.every((r) => !r.ran.length && r.info?.title !== 'RAN'),
    runs.filter((r) => r.ran.length || r.info?.title === 'RAN').map((r) => [r.claimed, r.name, r.info]),
  );
  const pdfRun = await open(pdf.id);
  const jpgRun = await open(jpg.id);
  const m4aRun = await open(m4a.id);
  check('in a real browser, a PDF still opens in its viewer', pdfRun.info?.type === 'application/pdf' && !pdfRun.blocked.length, pdfRun);
  check('in a real browser, a picture still shows', (jpgRun.info?.img || 0) > 0 && !jpgRun.blocked.length, jpgRun);
  check('in a real browser, a recording still opens in its player', !!m4aRun.info?.media && !m4aRun.blocked.length, m4aRun);
  fs.rmSync(dl, { recursive: true, force: true });
  server.close();
} else console.log('SKIP  real browser (no Chrome, Edge or Chromium on this computer; set SULLAM_BROWSER_PATH to one to run it)');

k.done('stored-file');
