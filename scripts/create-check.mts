// Files Sullam makes in a conversation, end to end: each format and what it refuses, the file kept with
// the answer and offered under it, the model told about it on the next turn, a web page shown in a
// locked frame, and saving into a shared folder only after approval, never over an existing file.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/create-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-create-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
process.env.SULLAM_FOLDERS = '1';

// The shared folder for save_file: /tmp (not the system temp folder, which is a system place on macOS).
const ROOT = fs.realpathSync(fs.mkdtempSync('/tmp/sullam-create-'));
const DOCS = path.join(ROOT, 'Docs');
fs.mkdirSync(path.join(DOCS, 'Reports'), { recursive: true });
fs.writeFileSync(path.join(DOCS, 'Reports', 'Old.docx'), 'not really a document');

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { listTools } = await import('../server/agent/tools.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { makeFile, MakeError } = await import('../server/create/make.ts');
const { all } = await import('../server/db.ts');
const { promisedOnly } = await import('../server/agent/harness.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cookies: Record<string, string> = {};
async function send(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
}
async function raw(user: string, method: string, p: string, body?: any) {
  const res = await send(user, method, p, body);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
async function as(user: string, method: string, p: string, body?: any) {
  const r = await raw(user, method, p, body);
  if (r.status >= 400) throw new Error(`${user} ${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ME = 'u_noura';
// Not an admin: an admin may open what is attached in any conversation, for review.
const OTHER = 'u_sara';
async function until(id: string, ok: (d: any) => boolean, what: string) {
  for (let i = 0; i < 800; i++) {
    const d = await as(ME, 'GET', `/api/jobs/${id}`);
    if (ok(d)) return d;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${what} (${id})`);
}
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status);
const waitEnd = (id: string) => until(id, ended, 'the job to end');
const waitApproval = (id: string) => until(id, (d) => ended(d) || d.approvals.some((a: any) => a.status === 'pending'), 'an approval');
const chat = (prompt: string, extra: Record<string, any> = {}) => as(ME, 'POST', '/api/chat', { prompt, ...extra }) as Promise<{ jobId: string; threadId: string }>;
const stepOf = (d: any, tool: string) => d.steps.filter((s: any) => s.tool === tool);
const answerOf = async (threadId: string, jobId: string) => (await as(ME, 'GET', `/api/threads/${threadId}`)).messages.find((m: any) => m.role === 'assistant' && m.job_id === jobId);

// ---- 1. Each format, made directly -----------------------------------------------------------------
async function make(args: any) {
  try {
    return await makeFile(args, 'Noura');
  } catch (e) {
    if (e instanceof MakeError) return e;
    throw e;
  }
}
const zipText = async (buf: Buffer, name: string) => (await JSZip.loadAsync(buf)).file(name)?.async('string') ?? '';
{
  const doc = await make({ name: 'Trip plan.docx', content: '# Trip to Al Ain\n\n1. Leave at **8:00**\n2. Lunch\n   - dates\n\n- bring water\n\n| Day | Place |\n|---|---|\n| 1 | Jebel Hafeet |\n\nخطة الرحلة إلى العين' });
  const xml = doc instanceof MakeError ? '' : await zipText(doc.buf, 'word/document.xml');
  check('a Word document is made from Markdown, with headings, lists, a table and bold', !(doc instanceof MakeError) && /Heading1/.test(xml) && /<w:numPr>/.test(xml) && /<w:tbl>/.test(xml) && /<w:b\/>/.test(xml), doc instanceof MakeError ? doc.message : xml.slice(0, 400));
  check('an Arabic paragraph is right to left', /<w:bidi\/>[\s\S]*خطة الرحلة/.test(xml), xml.slice(-600));
  const styles = doc instanceof MakeError ? '' : await zipText(doc.buf, 'word/styles.xml');
  check('Word knows the heading style by its own name', /w:name w:val="heading 1"/.test(styles), styles.slice(0, 300));
  const empty = await make({ name: 'x.docx' });
  check('a Word document needs content', empty instanceof MakeError, empty);

  const book = await make({
    name: 'Budget 2027',
    sheets: [
      { name: 'Costs', rows: [['Item', 'Amount', 'Share', 'Due', 'Phone'], ['Rent', '1,200.50', '12.5%', '2027-01-31', '971501234567'], ['Food', 80, '0.5', '2027-02-01', '0501234567'], ['Total', '=SUM(B2:B3)', '', '', '']] },
      { name: 'Costs', rows: [['a'], ['b']] },
    ],
  });
  check('a workbook is made when sheets are given and the name has no kind', !(book instanceof MakeError) && book.name === 'Budget 2027.xlsx', book instanceof MakeError ? book.message : book.name);
  const sheet = book instanceof MakeError ? '' : await zipText(book.buf, 'xl/worksheets/sheet1.xml');
  check('numbers, percentages and dates become values', /<v>1200\.5<\/v>/.test(sheet) && /<v>0\.125<\/v>/.test(sheet) && /<v>46418<\/v>/.test(sheet), sheet.slice(0, 900));
  check('a long number such as a phone stays text, and a leading zero is kept', /971501234567<\/t>/.test(sheet) && /0501234567<\/t>/.test(sheet), sheet.slice(0, 1200));
  check('a cell starting with = is a formula, stored with its result', /<f>SUM\(B2:B3\)<\/f><v>1280\.5<\/v>/.test(sheet), sheet);
  {
    const { extractXlsx } = await import('../server/kb/formats.ts');
    const { makeXlsx } = await import('../server/create/xlsx.ts');
    const register = [
      ['المادة', 'Version', 'Reference', 'Price'],
      ['4.1', '3.0', '0.50', '1250.50'],
      ['4.10', '4.20', '2.10.1', '10.50'],
      ['007', '2.0', '10.50', '=SUM(D2:D3)'],
    ];
    const saved = (await extractXlsx(await makeXlsx([{ rows: register }], { title: 'Register' })))[0].rows;
    check('clause and version numbers keep their spelling while prices still add up',
      saved.slice(1).map((r) => r.join('|')).join(',') === '4.1|3.0|0.50|1250.5,4.10|4.20|2.10.1|10.5,007|2.0|10.50|1261', saved);
    const metrics = [['Metric', 'Value'], ['Release', '2.10.1'], ['Fee', '1250.50'], ['Tax', '10.50'], ['Total', '=SUM(B3:B4)']];
    const values = (await extractXlsx(await makeXlsx([{ rows: metrics }], { title: 'Metrics' })))[0].rows;
    check('a release in a mixed column leaves amounts numeric', values[4][1] === '1261', values);
    const rows: any[][] = [
      ['Item', 'Day 1', 'Day 2', 'Total', 'Note'],
      ['Hotel', 450, '450', '=SUM(B2:C2)', '=IF(D2>800,"over","ok")'],
      ['Meals', '80', 90.5, '=B3+C3', '=D3&" AED"'],
      ['Share', '10%', '1,250.50', '=ROUND(C4*B4,2)', '=B2/0'],
      ['Total', '=SUM(B2:B3)', '=SUM(C2:C3)', '=SUM(D2:D3)', '=Other!A1'],
      ['Avg', '=AVERAGE(B2:B3)', '=MAX(C2:C3)-MIN(C2:C3)', '=COUNTIF(A2:A5,"T*")', '=SUMIF(A2:A3,"Hotel",D2:D3)'],
      ['Loop', '=B7+1', '=IFERROR(B2/0,"none")', '=2^3*(1+1)', '=-B2+-(-1)'],
    ];
    const got = (await extractXlsx(await makeXlsx([{ name: 'S', rows }], { title: 't' })))[0].rows.slice(1).map((r) => r.slice(1).join('|'));
    const want = ['450|450|900|over', '80|90.5|170.5|170.5 AED', '0.1|1250.5|125.05|#DIV/0!', '530|540.5|1070.5|', '265|359.5|1|900', '|none|16|-449'];
    check('formulas are worked out: sums, arithmetic, IF, text, rounding, errors; another sheet and a loop are left to Excel', JSON.stringify(got) === JSON.stringify(want), got);
  }
  check('the header row stays in view and can be filtered', /<pane [^>]*ySplit="1"/.test(sheet) && /<autoFilter ref="A1:E4"\/>/.test(sheet), sheet.slice(0, 600));
  const wb = book instanceof MakeError ? '' : await zipText(book.buf, 'xl/workbook.xml');
  check('two sheets with one name get different names', /name="Costs"/.test(wb) && /name="Costs \(2\)"|name="Costs 2"/.test(wb), wb);

  const fromTable = await make({ name: 'list.xlsx', content: '## Staff\n| Name | Age |\n|---|---|\n| Sara | 31 |' });
  const wb2 = fromTable instanceof MakeError ? '' : await zipText(fromTable.buf, 'xl/workbook.xml');
  check('a Markdown table becomes a sheet named after its heading', /name="Staff"/.test(wb2), fromTable instanceof MakeError ? fromTable.message : wb2);

  {
    const { parseFile } = await import('../server/kb/ingest.ts');
    const { extractXlsx } = await import('../server/kb/formats.ts');
    const input = { title: 'Fixture data' };
    const semi = '\uFEFFService;Fee;Note\r\n"Local; service";12;"says ""hi"", then\r\nleaves"\r\nOther;10;Plain';
    const imported = await parseFile('regional.csv', Buffer.from(semi), input);
    check('semicolon CSV imports the header, escaped quotes and a multiline cell',
      JSON.stringify(imported.meta.columns) === JSON.stringify(['Service', 'Fee', 'Note'])
      && JSON.stringify(imported.meta.rows[0]) === JSON.stringify(['Local; service', '12', 'says "hi", then\r\nleaves']),
      imported.meta);
    const cells = await parseFile('tab-export.csv', Buffer.from('Service\tFee\nLocal\t12'), input);
    check('tab-separated CSV imports as two columns', JSON.stringify(cells.meta.columns) === JSON.stringify(['Service', 'Fee']), cells.meta);
    const ordinary = await parseFile('plain.csv', Buffer.from('Service,Note\nLocal,"keep;this|whole"'), input);
    check('quoted semicolons and pipes do not change a comma CSV', ordinary.meta.rows[0]?.[1] === 'keep;this|whole', ordinary.meta);
    const explicit = await parseFile('explicit.tsv', Buffer.from('Service;Fee\tNote\nLocal;12\tPlain'), input);
    check('explicit TSV still uses tabs', explicit.meta.columns[0] === 'Service;Fee' && explicit.meta.columns[1] === 'Note', explicit.meta);
    const decimal = await parseFile('decimals.csv', Buffer.from('Service;Fee\nLocal;12,50\nOther;15,25'), input);
    check('decimal commas stay inside cells in a semicolon CSV',
      JSON.stringify(decimal.meta.rows) === JSON.stringify([['Local', '12,50'], ['Other', '15,25']]), decimal.meta);
    const ambiguous = await parseFile('ambiguous.csv', Buffer.from('A,B;C\nx,y;z'), input);
    check('tied delimiter evidence keeps the comma default', JSON.stringify(ambiguous.meta.columns) === JSON.stringify(['A', 'B;C']), ambiguous.meta);
    const regionalBook = await make({ name: 'regional.xlsx', content: 'الاسم;المبلغ\nبند;100\nآخر;200' });
    const regionalRows = regionalBook instanceof MakeError ? [] : (await extractXlsx(regionalBook.buf))[0].rows;
    check('semicolon text makes real columns in an Excel workbook',
      JSON.stringify(regionalRows) === JSON.stringify([['الاسم', 'المبلغ'], ['بند', '100'], ['آخر', '200']]), regionalRows);
  }

  const csv = await make({ name: 'people.csv', sheets: [{ rows: [['Name', 'Note'], ['Sara', 'says "hi", then leaves'], ['سارة', 'x']] }] });
  const csvText = csv instanceof MakeError ? '' : csv.buf.toString('utf8');
  check('a CSV quotes what needs quoting and starts with a mark Excel reads as UTF-8 when not plain English', csvText.startsWith('﻿') && csvText.includes('"says ""hi"", then leaves"'), csvText);

  const badJson = await make({ name: 'data.json', content: '{nope' });
  check('broken JSON is refused with the reason', badJson instanceof MakeError && /JSON/.test(badJson.message), badJson);
  const json = await make({ name: 'data.json', content: '{"a":1}' });
  check('JSON is laid out to read', !(json instanceof MakeError) && json.buf.toString() === '{\n  "a": 1\n}\n', json instanceof MakeError ? json.message : json.buf.toString());

  const page = await make({ name: 'chart.html', content: '<h1>Hello</h1>' });
  const pageText = page instanceof MakeError ? '' : page.buf.toString();
  check('a piece of a web page is made into a whole page', /^<!doctype html>/i.test(pageText) && /<meta charset="utf-8">/i.test(pageText) && pageText.includes('<h1>Hello</h1>'), pageText);
  const notSvg = await make({ name: 'logo.svg', content: '<div/>' });
  check('a drawing must be SVG', notSvg instanceof MakeError, notSvg);
  const svg = await make({ name: 'logo.svg', content: '<svg viewBox="0 0 10 10"><circle r="4"/></svg>' });
  check('a drawing gets the SVG namespace it needs', !(svg instanceof MakeError) && /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg.buf.toString()), svg instanceof MakeError ? svg.message : svg.buf.toString());
  const odd = await make({ name: 'x.pages', content: 'x' });
  check('an unknown kind is refused, naming the kinds that work', odd instanceof MakeError && /\.docx/.test(odd.message) && /\.xlsx/.test(odd.message), odd);
  const plain = await make({ name: '../../notes', content: 'hello' });
  check('a name with folders in it keeps only the name, and plain text becomes Markdown', !(plain instanceof MakeError) && plain.name === 'notes.md' && plain.buf.toString() === 'hello\n', plain instanceof MakeError ? plain.message : plain.name);
}

// ---- the scripted model -----------------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
let callNo = 0;
const call = (name: string, args: any) => ({ type: 'tool_call' as const, call: { id: `c${++callNo}`, name, arguments: args } });
const asked: Record<string, string> = {};
/** The tools offered on a model turn: those sent in full and those on the one-line list (round 15). */
function offeredNames(req: any): string[] {
  const sys = req.messages[0]?.role === 'system' ? String(typeof req.messages[0].content === 'string' ? req.messages[0].content : JSON.stringify(req.messages[0].content)) : '';
  const at = sys.indexOf('- More tools');
  const listed: string[] = [];
  if (at >= 0)
    for (const line of sys.slice(at).split('\n').slice(1)) {
      if (!line.startsWith('  - ')) break;
      const one = /^  - ([a-z][a-z0-9_]*)(\([^)]*\))?: /.exec(line);
      if (one) listed.push(one[1]);
      else for (const m of line.slice(line.indexOf(': ') + 2).matchAll(/(?:^|, )([a-z][a-z0-9_]*)/g)) listed.push(m[1]);
    }
  return [...(req.tools || []).map((t: any) => t.name), ...listed];
}

const toolLists: Record<string, string[]> = {};
const results: Record<string, string[]> = {};
const SCRIPTS: Record<string, any[]> = {};
const plan = (tag: string, ...calls: [string, any][]) => (SCRIPTS[tag] = calls.map(([n, a]) => call(n, a)));
// Several turns written out: each entry is what the model says on that turn.
const TURNS: Record<string, any[][]> = {};
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    const tagOf = (s: string) => s.match(/\[M:(\w+)\]/)?.[1] || '';
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && tagOf(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? tagOf(txt(req.messages[at])) : '';
    if (!tag || !(SCRIPTS[tag] || TURNS[tag])) return yield* real.chat(conn, req);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    if (turn === 0) {
      asked[tag] = txt(req.messages[at]);
      toolLists[tag] = offeredNames(req);
    } else results[tag] = req.messages.slice(at + 1).filter((m: any) => m.role === 'tool').map(txt);
    const out = TURNS[tag] ? (TURNS[tag][turn] ?? [{ type: 'text' as const, delta: 'Here it is.' }]) : turn === 0 ? SCRIPTS[tag] : [{ type: 'text' as const, delta: 'Here it is.' }];
    for (const ev of out) yield ev;
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: out.some((e: any) => e.type === 'tool_call') ? 'tool_calls' : 'stop' };
  },
});

// ---- 2. Made in a chat: kept with the answer, offered under it -----------------------------------------
let threadId = '';
let docId = '';
let pageId = '';
{
  plan(
    'make',
    ['create_file', { name: 'Trip plan.docx', content: '# Trip\n- Day 1: Al Ain' }],
    ['create_file', { name: 'chart.html', content: '<h1>Chart</h1><script>document.body.append("ran")</script>' }],
    ['create_file', { name: 'Trip plan.docx', content: '# Trip\n- Day 1: Al Ain\n- Day 2: Liwa' }],
    ['create_file', { name: 'bad.json', content: '{' }],
  );
  const c = await chat('[M:make] plan my trip and make a chart');
  threadId = c.threadId;
  const d = await waitEnd(c.jobId);
  check('create_file is offered to the model', toolLists.make?.includes('create_file'), toolLists.make);
  check('making a file asks nothing: it changes nothing outside the conversation', d.job.status === 'done' && d.approvals.length === 0, { status: d.job.status, approvals: d.approvals });
  const steps = stepOf(d, 'create_file');
  check('each made file is a step that says what it made', steps.length === 4 && steps[0].status === 'done' && /Made Trip plan\.docx/.test(JSON.stringify(steps[0])), steps.map((s: any) => [s.status, s.title]));
  check('a file that cannot be made is an error the model can fix, not a failed answer', steps[3]?.status === 'error' && /JSON/.test(results.make?.[3] || ''), results.make?.[3]);
  check('the model is told the file is shown under its answer', /shown to the person under your answer/.test(results.make?.[0] || ''), results.make?.[0]);
  const m = await answerOf(threadId, c.jobId);
  const made = (m?.attachments || []).filter((a: any) => a.made);
  check('the answer carries the files it made, once each (the newest version)', made.length === 2 && made.map((a: any) => a.name).sort().join('|') === 'Trip plan.docx|chart.html', (m?.attachments || []).map((a: any) => a.name));
  const doc = made.find((a: any) => a.name === 'Trip plan.docx');
  docId = doc?.id || '';
  pageId = made.find((a: any) => a.name === 'chart.html')?.id || '';
  const pv = await as(ME, 'GET', `/api/attachments/${docId}`);
  check('the newest version is the one offered, and Sullam can read it', pv.parts.some((p: any) => /Liwa/.test(p.text)) && pv.attachment.made === true, pv.parts);
  const rows = all<any>('SELECT * FROM attachments WHERE thread_id = ?', threadId);
  check('made files are kept with the conversation', rows.length === 3 && rows.every((r: any) => r.message_id === null), rows.map((r: any) => r.name));
  const led = all<any>("SELECT * FROM ledger WHERE action = 'file.made'");
  check('each made file is in the ledger as Sullam', led.length === 3 && led.every((l: any) => l.actor_type === 'agent'), led.map((l: any) => [l.actor_type, l.target_id]));
  const file = await send(ME, 'GET', `/api/attachments/${docId}/file?download=1`);
  check('Save as gets the Word file itself, under its own name', file.status === 200 && /attachment; filename\*=UTF-8''Trip%20plan\.docx/.test(file.headers.get('content-disposition') || '') && (await file.arrayBuffer()).byteLength === pv.attachment.size, file.headers.get('content-disposition'));
  const theirs = await raw(OTHER, 'GET', `/api/attachments/${docId}`);
  check('another person cannot open it', theirs.status === 404, theirs.status);
  const notSheet = await raw(ME, 'GET', `/api/attachments/${docId}/table`);
  check('a Word file is not offered as a table', notSheet.status === 415, notSheet.status);

  const permit = new FormData();
  permit.set('file', new Blob(['رسم,391\nنقل,526\nسوق,880'], { type: 'text/csv' }), 'fictional-fees.csv');
  const uploaded = await app.fetch(new Request('http://x/api/attachments', { method: 'POST', headers: { cookie: cookies[ME] }, body: permit }));
  const imported = await uploaded.json() as any;
  const attachment = imported.attachment?.id ? await as(ME, 'GET', '/api/attachments/' + imported.attachment.id) : null;
  check('headerless Arabic attachment labels follow the file language',
    attachment?.parts[0]?.text.includes('لم يُعثر على صف عناوين')
      && attachment?.parts[1]?.text.startsWith('العمود 1: رسم · العمود 2: 391'), attachment?.parts ?? imported);
}
{
  plan('next', ['read_attachment', { id: docId }]);
  const c = await chat('[M:next] what is on day 2?', { threadId });
  await waitEnd(c.jobId);
  check('the next turn tells the model which files it made', /Trip plan\.docx \([^)]*; a file you made\)/.test(asked.next || ''), (asked.next || '').slice(-700));
  check('and the model can read one again', /Liwa/.test(results.next?.[0] || ''), results.next?.[0]);
}

// ---- 2b. A reply that only says what it will do is sent back once to do it ------------------------------
{
  const yes = ["I'll put together a small 3-day trip budget workbook with a formula for the total.", 'Let me search for that now.', 'I am going to create the file.', 'سأعد لك ملف الميزانية الآن.'];
  const no = ['Your budget comes to 300 AED.', 'Shall I make it as a Word file?', "I'll put it like this:\n- Day 1\n- Day 2", 'سألتني عن الميزانية: هي 300 درهم.', 'Let me know if you want changes.', 'I can search the web and build files. To have me work on your own files, add a folder with + and I’ll read and sort them.', 'If you like, I will make it a Word file.', 'عندما تشارك مجلدًا سأقرأ ملفاتك وأرتبها.'];
  check('a promise of action with nothing done is noticed', yes.every(promisedOnly), yes.filter((x) => !promisedOnly(x)));
  check('an answer, a question, a list or "let me know" is not', no.every((x) => !promisedOnly(x)), no.filter(promisedOnly));
  TURNS.promise = [[{ type: 'text', delta: "I'll put together the workbook now." }], [call('create_file', { name: 'Trip budget.xlsx', sheets: [{ rows: [['Day', 'Amount'], [1, 100], ['Total', '=SUM(B2:B2)']] }] })]];
  const c = await chat('[M:promise] make me a trip budget workbook');
  const d = await waitEnd(c.jobId);
  const m = await answerOf(c.threadId, c.jobId);
  const book2 = (m?.attachments || []).find((a: any) => a.name === 'Trip budget.xlsx');
  if (book2) {
    const tb = await raw(ME, 'GET', `/api/attachments/${book2.id}/table`);
    check('a workbook opens as a table, totals filled in', tb.status === 200 && JSON.stringify(tb.body?.sheets?.[0]?.rows) === JSON.stringify([['Day', 'Amount'], ['1', '100'], ['Total', '100']]), tb.body);
    const tbOther = await raw(OTHER, 'GET', `/api/attachments/${book2.id}/table`);
    check('another person cannot see the table', tbOther.status === 404, tbOther.status);
  }
  check('the model is sent back once, and the file is made', stepOf(d, 'create_file')[0]?.status === 'done' && (m?.attachments || []).some((a: any) => a.name === 'Trip budget.xlsx'), d.steps.map((s: any) => [s.kind, s.tool, s.title]));
  check('the step log says it was asked to do what it said', d.steps.some((s: any) => /asked to do it now/.test(s.title || '')), d.steps.map((s: any) => s.title));
  check('the promise is not the answer', m?.content === 'Here it is.', m?.content);
  TURNS.twice = [[{ type: 'text', delta: "I'll make it." }], [{ type: 'text', delta: "I'll make it now." }]];
  const c2 = await chat('[M:twice] make it');
  const d2 = await waitEnd(c2.jobId);
  check('it is sent back only once', d2.job.status === 'done' && d2.steps.filter((s: any) => /asked to do it now/.test(s.title || '')).length === 1, d2.steps.map((s: any) => s.title));
}

// ---- 3. A made web page is shown in a locked frame ------------------------------------------------------
{
  const v = await send(ME, 'GET', `/api/attachments/${pageId}/view`);
  const csp = v.headers.get('content-security-policy') || '';
  check('a made web page opens as a page', v.status === 200 && /^text\/html/.test(v.headers.get('content-type') || '') && (await v.text()).includes('<h1>Chart</h1>'), v.status);
  check('its own scripts may run, but it has no origin, no network and nothing from outside', /default-src 'none'/.test(csp) && /sandbox allow-scripts/.test(csp) && /script-src 'unsafe-inline'/.test(csp) && !/connect-src/.test(csp), csp);
  check("only Sullam's own window may show it", /frame-ancestors 'self'/.test(csp) && v.headers.get('x-frame-options') === 'SAMEORIGIN', [csp, v.headers.get('x-frame-options')]);
  const asText = await send(ME, 'GET', `/api/attachments/${pageId}/file`);
  check('opened as a file it is shown as text, never run', /^text\/plain/.test(asText.headers.get('content-type') || '') && /sandbox/.test(asText.headers.get('content-security-policy') || ''), asText.headers.get('content-type'));
  const word = await raw(ME, 'GET', `/api/attachments/${docId}/view`);
  check('only web pages and drawings open in the frame', word.status === 415, word.status);
  const theirs = await raw(OTHER, 'GET', `/api/attachments/${pageId}/view`);
  check('another person cannot open it there either', theirs.status === 404, theirs.status);
  const page = await send(ME, 'GET', '/api/health');
  check('everything else still refuses to be framed', page.headers.get('x-frame-options') === 'DENY', page.headers.get('x-frame-options'));
}

// ---- 4. Saved into a shared folder: approved, never over an existing file -------------------------------
{
  await as(ME, 'POST', '/api/folders', { path: DOCS });
  plan('save', ['save_file', { file: 'Trip plan.docx', to: 'Docs/Reports' }]);
  const c = await chat('[M:save] put the trip plan in my Reports folder', { threadId });
  const first = await waitApproval(c.jobId);
  const ap = first.approvals.find((a: any) => a.status === 'pending');
  check('save_file is offered on the desktop app', toolLists.save?.includes('save_file'), toolLists.save);
  check('saving waits for approval, and nothing is written yet', ap?.tool === 'save_file' && !fs.existsSync(path.join(DOCS, 'Reports', 'Trip plan.docx')), first.approvals);
  check('the card says what and where', /^Save Trip plan\.docx as Docs\/Reports\/Trip plan\.docx \(\d+ KB\)$/.test(ap?.preview || ''), ap?.preview);
  await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve' });
  const d = await waitEnd(c.jobId);
  const saved = path.join(DOCS, 'Reports', 'Trip plan.docx');
  const kept = all<any>('SELECT path FROM attachments WHERE id = ?', docId)[0]?.path;
  check('approved, the same file is in the folder', d.job.status === 'done' && fs.existsSync(saved) && Buffer.compare(fs.readFileSync(saved), fs.readFileSync(kept)) === 0, d.job.status);
  const t = await as(ME, 'GET', `/api/threads/${threadId}`);
  const card = t.messages.flatMap((m: any) => m.attachments || []).find((a: any) => a.id === docId);
  check('the card under the first answer now says where it was saved', card?.saved === 'Docs/Reports/Trip plan.docx', card);
  const where = await as(ME, 'POST', '/api/folders/locate', { path: 'Docs/Reports/Trip plan.docx' });
  check('"Show in Finder" finds it', where.exists === true && where.abs === saved, where);
}
{
  const before = fs.readFileSync(path.join(DOCS, 'Reports', 'Trip plan.docx'));
  plan(
    'refuse',
    ['save_file', { file: 'Trip plan.docx', to: 'Docs/Reports' }],
    ['save_file', { file: 'Trip plan.docx', to: 'Docs/Reports/Old.docx' }],
    ['save_file', { file: 'Trip plan.docx', to: 'Docs/Reports/plan.pdf' }],
    ['save_file', { file: 'nothing.txt', to: 'Docs' }],
    ['save_file', { file: 'chart.html', to: '/etc' }],
  );
  const c = await chat('[M:refuse] save these', { threadId });
  const d = await waitEnd(c.jobId);
  const st = stepOf(d, 'save_file');
  check('no approval is asked for a save that cannot happen', d.approvals.length === 0, d.approvals);
  check('a file that is there is never replaced, and another name is offered', st[0]?.status === 'denied' && /already exists; Sullam does not replace files/.test(st[0].detail) && /Trip plan 2\.docx/.test(st[0].detail), st[0]);
  check('not even when named', st[1]?.status === 'denied' && fs.readFileSync(path.join(DOCS, 'Reports', 'Old.docx'), 'utf8') === 'not really a document', st[1]);
  check('the kind of file is kept', st[2]?.status === 'denied' && /must end in \.docx/.test(st[2].detail), st[2]);
  check('a file not in the conversation is named as missing, with what is there', st[3]?.status === 'denied' && /No file "nothing\.txt"/.test(st[3].detail) && /Trip plan\.docx/.test(st[3].detail), st[3]);
  check('a place outside the shared folders is refused', st[4]?.status === 'denied', st[4]);
  check('the saved file is unchanged', Buffer.compare(before, fs.readFileSync(path.join(DOCS, 'Reports', 'Trip plan.docx'))) === 0);
}
{
  const v = await as(ME, 'GET', '/api/folders');
  await as(ME, 'PATCH', `/api/folders/${v.folders[0].id}`, { canWrite: false });
  plan('ro', ['save_file', { file: 'chart.html', to: 'Docs' }]);
  const c = await chat('[M:ro] save the chart', { threadId });
  const d = await waitEnd(c.jobId);
  const st = stepOf(d, 'save_file')[0];
  check('a read-only folder is not written', st?.status === 'denied' && /read-only/.test(st.detail) && !fs.existsSync(path.join(DOCS, 'chart.html')), st);
  await as(ME, 'DELETE', `/api/folders/${v.folders[0].id}`);
}
{
  process.env.SULLAM_FOLDERS = '0';
  const names = listTools().map((t) => t.name);
  check('without the desktop app files can still be made, but not saved into folders', names.includes('create_file') && !names.includes('save_file'), names);
  process.env.SULLAM_FOLDERS = '1';
}

fs.rmSync(ROOT, { recursive: true, force: true });
console.log(failures ? `\n${failures} file check(s) failed` : '\nAll file checks passed');
process.exit(failures ? 1 : 0);
