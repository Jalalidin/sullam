// Reading import files (server/imports/parse.ts): numbers in either decimal style, a currency or brackets
// alone, brackets or a minus together with CR or DR (refused as unclear), Arabic-Indic digits, dates that
// do not exist or carry more than a date, and the row number a refused cell is reported at when the file
// has blank rows. Tables of cells, then one statement read through the preview route as a person would
// send it, and the Arabic (error_ar) every refusal carries. Offline; no model.
// Usage: node --import tsx scripts/import-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { parseCsv, parseDate, parseNumber, readNumber } = await import('../server/imports/parse.ts');
const { normalizeImport } = await import('../server/imports/types.ts');
const { upsertImport } = await import('../server/imports/store.ts');
const same = (a: any, b: any) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

// 1. Numbers. undefined means the cell is refused (the whole file is, with the row named).
{
  const rows: [cell: string, want: number | null | undefined, decimal?: '.' | ','][] = [
    ['1,234.50', 1234.5],
    ['AED 1 234.50', 1234.5],
    ['(500.00)', -500],
    ['AED (500.00)', -500], // brackets read once the currency is gone, whichever side it is on
    ['(500.00) AED', -500],
    ['(AED 500.00)', -500],
    ['(500.00', undefined], // a bracket without its partner
    ['-500', -500],
    ['−500', -500], // the minus sign, not a hyphen
    ['AED -500', -500],
    ['500 DR', -500],
    ['500DR', -500],
    ['500 CR', 500],
    ['500.00 CR', 500],
    ['(500.00) CR', undefined], // brackets say out, CR says in: refused as unclear, not read as -500
    ['(500.00) DR', undefined], // the sign written twice is refused too, so a cell is read one way only
    ['AED (500.00) CR', undefined],
    ['-500 CR', undefined], // a minus is the same as brackets
    ['-500 DR', undefined],
    ['+500 CR', 500],
    ['12,345,678', 12345678],
    ['1,23,456.00', 123456],
    ['١٬٢٣٤٫٥٠', 1234.5],
    ['٥٠٠', 500],
    ['', null],
    ['-', null],
    ['AED', null],
    ['()', null],
    ['درهم', null],
    ['1.234,50', undefined],
    ['1,5', undefined],
    ['1,23', undefined],
    ['1.234.567', undefined],
    ['1 234,50', undefined],
    ['abc', undefined],
    ['0x10', undefined],
    ['--5', undefined],
    ['د.إ 1,234.50', undefined], // a currency sign the import does not know
    ['1,234.50 SAR', undefined],
    ['1.234,50', 1234.5, ','],
    ['1,5', 1.5, ','],
    ['1.234', 1234, ','],
    ['1 234,50', 1234.5, ','],
    ['(1.234,50)', -1234.5, ','],
    ['١٬٢٣٤٫٥٠', 1234.5, ','],
    ['1,234.50', undefined, ','],
    ['1.5', undefined, ','],
  ];
  const wrong = rows.map(([cell, want, dec]) => ({ cell, dec: dec || '.', want, got: parseNumber(cell, dec) })).filter((r) => !same(r.got, r.want));
  k.check(`numbers: ${rows.length} cells read as expected`, wrong.length === 0, wrong);
  k.check('a decimal comma under "." is refused as a decimal-sign problem, not as "not a number"', same(readNumber('1.234,50'), { error: 'decimal' }) && same(readNumber('abc'), { error: 'not_number' }));
  k.check('a currency sign it does not know is named, not taken for a decimal-sign problem', same(readNumber('د.إ 1,234.50'), { error: 'currency', sign: 'د.إ' }) && same(readNumber('١٬٢٣٤٫٥٠ ر.س'), { error: 'currency', sign: 'ر.س' }));
  k.check(
    'brackets or a minus together with CR or DR are refused as unclear, naming which',
    same(readNumber('(500.00) CR'), { error: 'two_signs', mark: 'CR' }) && same(readNumber('(500.00) dr'), { error: 'two_signs', mark: 'DR' }) && same(readNumber('(abc) CR'), { error: 'not_number' }),
  );
  k.check('an import reads decimal: "," and defaults to "."', normalizeImport({ id: 'a', target: 'x.y', columns: { a: 'A' }, decimal: ',' }).decimal === ',' && normalizeImport({ id: 'b', target: 'x.y', columns: { a: 'A' } }).decimal === '.');
}

// 2. Dates.
{
  const rows: [cell: string, fmt: string, withTime: boolean, want: string | null][] = [
    ['12/05/2026', 'DD/MM/YYYY', false, '2026-05-12'],
    ['29/02/2024', 'DD/MM/YYYY', false, '2024-02-29'],
    ['1/5/26', 'D/M/YY', false, '2026-05-01'],
    ['12.05.2026', 'DD.MM.YYYY', false, '2026-05-12'],
    ['١٢/٠٥/٢٠٢٦', 'DD/MM/YYYY', false, '2026-05-12'],
    ['12/05/2026 00:00:00', 'DD/MM/YYYY', false, '2026-05-12'],
    ['12/05/2026', 'DD/MM/YYYY HH:mm', false, '2026-05-12'],
    ['12/05/2026 10:30 PM', 'DD/MM/YYYY HH:mm', false, '2026-05-12'],
    ['12/05/2026 10:30 م', 'DD/MM/YYYY', false, '2026-05-12'], // AM/PM as Excel writes it in Arabic
    ['١٢/٠٥/٢٠٢٦ ١٠:٣٠ ص', 'DD/MM/YYYY', false, '2026-05-12'],
    ['12/05/2026 10:30', 'DD/MM/YYYY HH:mm', true, '2026-05-12T10:30:00+04:00'],
    ['12/05/2026 10:30:15', 'DD/MM/YYYY HH:mm', true, '2026-05-12T10:30:00+04:00'],
    ['2026-05-12', 'DD/MM/YYYY', false, '2026-05-12'],
    ['2026-05-12T10:00:00.000Z', 'DD/MM/YYYY', true, '2026-05-12T10:00:00+04:00'],
    ['31/02/2026', 'DD/MM/YYYY', false, null],
    ['29/02/2026', 'DD/MM/YYYY', false, null],
    ['31/04/2026', 'DD/MM/YYYY', false, null],
    ['2026-02-30', 'DD/MM/YYYY', false, null],
    ['12/05/20261', 'DD/MM/YYYY', false, null],
    ['12/05/2026 ref 4', 'DD/MM/YYYY', false, null],
    ['2026-05-121', 'DD/MM/YYYY', false, null],
    ['12/05/2026 25:00', 'DD/MM/YYYY HH:mm', true, null],
    ['12/05/2026 10:30 PM', 'DD/MM/YYYY HH:mm', true, null], // never read on a 12-hour clock
    ['12/05/2026 10:30 م', 'DD/MM/YYYY HH:mm', true, null],
  ];
  const wrong = rows.map(([cell, fmt, withTime, want]) => ({ cell, fmt, withTime, want, got: parseDate(cell, fmt, withTime) })).filter((r) => r.got !== r.want);
  k.check(`dates: ${rows.length} cells read as expected`, wrong.length === 0, wrong);
}

// 3. Row numbers as a spreadsheet shows them: blank rows count, a line break inside quotes does not.
{
  const a = parseCsv('Date,Amount\n\n01/01/2026,5\n\n\n02/01/2026,x').map((r) => r.n);
  k.check('blank rows are counted in row numbers', same(a, [1, 3, 6]), a);
  const b = parseCsv('a,b\r\n"two\nlines",1\r\n\r\nz,2').map((r) => [r.n, r.cells]);
  k.check('a quoted line break stays in its row', same(b, [[1, ['a', 'b']], [2, ['two\nlines', '1']], [4, ['z', '2']]]), b);
}

// 4. Through the route: a statement read by a person who may add applications.
{
  const def = (id: string, extra: Record<string, any> = {}) =>
    upsertImport({
      id,
      name: { en: 'Fee statement', ar: 'كشف الرسوم' },
      target: 'licensing.application',
      format: 'csv',
      header: { find: ['Date', 'Amount'] },
      date_format: 'DD/MM/YYYY',
      columns: { submitted_at: { from: 'Date', type: 'date' }, fee_aed: { from: 'Amount', type: 'number' }, applicant_name: 'Name' },
      preview: ['submitted_at', 'applicant_name', 'fee_aed'],
      ...extra,
    });
  def('chk-point');
  def('chk-comma', { decimal: ',' });
  const cookie = await k.login('u_aisha');
  const send = async (id: string, csv: string) => {
    const form = new FormData();
    form.append('file', new File([csv], 'statement.csv', { type: 'text/csv' }));
    const res = await k.app.fetch(new Request(`http://x/api/imports/${id}/preview`, { method: 'POST', headers: { cookie }, body: form }));
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  const ok = await send('chk-point', 'Date,Name,Amount\n\n12/05/2026,Wadi Bakery,"1,234.50"\n13/05/2026,Noor Cafe,(250.00)\n14/05/2026,Palm Grocery,AED\n');
  const got = (ok.body?.lines || []).map((l: any) => [l.n, l.data.submitted_at, l.data.fee_aed]);
  k.check('a statement is read through the route, each line with its spreadsheet row', ok.status === 200 && same(got, [[3, '2026-05-12', 1234.5], [4, '2026-05-13', -250], [5, '2026-05-14', null]]), { status: ok.status, got, body: ok.status === 200 ? undefined : ok.body });

  const blanks = await send('chk-point', 'Date,Name,Amount\n\n01/01/2026,A,5\n\n\n02/01/2026,B,x');
  k.check('a refused cell names its row, blank rows counted', blanks.status === 422 && /^Row 6:/.test(blanks.body?.error || ''), blanks);

  const comma = await send('chk-point', 'Date;Name;Amount\n12/05/2026;Wadi Bakery;1.234,50\n');
  k.check('a decimal comma under "." refuses the file and says which sign this import reads', comma.status === 422 && /^Row 2:/.test(comma.body?.error || '') && /“\.” as the decimal sign/.test(comma.body?.error || ''), comma);

  const read = await send('chk-comma', 'Date;Name;Amount\n12/05/2026;Wadi Bakery;1.234,50\n');
  k.check('with decimal: "," the same cell reads 1234.5', read.status === 200 && read.body?.lines?.[0]?.data?.fee_aed === 1234.5, read);

  const date = await send('chk-point', 'Date,Name,Amount\n31/02/2026,A,5\n');
  k.check('a date that does not exist refuses the file', date.status === 422 && /^Row 2: “31\/02\/2026” in Date is not a date/.test(date.body?.error || ''), date);
  k.check('…and says so in Arabic too, with the cell and the column as in the file', /^السطر 2: «31\/02\/2026» في العمود Date ليس تاريخًا بالصيغة DD\/MM\/YYYY\.$/.test(date.body?.error_ar || ''), date.body);

  // Issue 572: brackets with CR were read as money out. The file is refused instead, in both languages.
  const crBrackets = await send('chk-point', 'Date,Name,Amount\n12/05/2026,Wadi Bakery,(500.00) CR\n');
  k.check(
    '"(500.00) CR" refuses the file as unclear, naming the row, in English and Arabic',
    crBrackets.status === 422 && /^Row 2: “\(500\.00\) CR” in Amount is unclear/.test(crBrackets.body?.error || '') && /^السطر 2: «\(500\.00\) CR» في العمود Amount غير واضح/.test(crBrackets.body?.error_ar || ''),
    crBrackets,
  );
  const crPlain = await send('chk-point', 'Date,Name,Amount\n12/05/2026,Wadi Bakery,500.00 CR\n13/05/2026,Noor Cafe,(500.00)\n');
  k.check('"500.00 CR" reads as money in and "(500.00)" as money out', crPlain.status === 200 && same((crPlain.body?.lines || []).map((l: any) => l.data.fee_aed), [500, -500]), crPlain);

  // Every refusal of the import carries Arabic as error_ar, which the import page shows in Arabic.
  const arabic = (s: any) => typeof s === 'string' && /[\u0600-\u06FF]/.test(s);
  const noHeader = await send('chk-point', 'When,Who\n12/05/2026,A\n');
  const noFile = await k.app.fetch(new Request('http://x/api/imports/chk-point/preview', { method: 'POST', headers: { cookie }, body: new FormData() }));
  const noFileBody = (await noFile.json().catch(() => null)) as any;
  const expired = await k.raw('u_aisha', 'POST', '/api/imports/runs/no-such-run/commit', {});
  const refusals = { noHeader: noHeader.body, comma: comma.body, noFile: noFileBody, expired: expired.body };
  k.check(
    'every refusal of a file or an import has an Arabic error_ar beside its English error',
    noHeader.status === 422 && noFile.status === 400 && expired.status === 404 && Object.values(refusals).every((b) => b?.error && arabic(b.error_ar) && b.error_ar !== b.error),
    refusals,
  );
  k.check('a file without the columns names the import in Arabic and keeps the column names as they are', /كشف الرسوم/.test(noHeader.body?.error_ar || '') && /Date، Amount/.test(noHeader.body?.error_ar || ''), noHeader.body);
}

// 5. Issue 787: a register of past records is old work. Its rows keep what the file says and start no "created"
//    workflow (the demo's live "Ask once for a missing site plan" drafts mail and sets Needs information), unless the
//    import says run_workflows: true. The preview names the workflows either way.
{
  const { listRecords } = await import('../server/records.ts');
  const { runsForRecord } = await import('../server/routines/store.ts');
  const { all } = await import('../server/db.ts');
  const register = (id: string, extra: Record<string, any> = {}) =>
    upsertImport({
      id,
      name: { en: 'Applications register', ar: 'سجل الطلبات' },
      target: 'licensing.application',
      format: 'csv',
      header: { find: ['Ref', 'Status'] },
      date_format: 'DD/MM/YYYY',
      unique: 'ref',
      columns: { ref: 'Ref', kind: 'Kind', business_name: 'Business', business_name_ar: 'Business AR', activity: 'Activity', applicant_name: 'Applicant', applicant_email: 'Email', submitted_at: { from: 'Submitted', type: 'date' }, status: 'Status' },
      preview: ['ref', 'business_name', 'status'],
      ...extra,
    });
  register('chk-register');
  register('chk-register-new', { run_workflows: true });
  const cookie = await k.login('u_aisha');
  const head = 'Ref,Kind,Business,Business AR,Activity,Applicant,Email,Submitted,Status\n';
  const row = (ref: string, status: string) => `${ref},new,Cedar Bakery,مخبز الأرز,cafe,Hala Nasser,hala@cedar.example,02/03/2025,${status}\n`;
  const importFile = async (id: string, csv: string) => {
    const form = new FormData();
    form.append('file', new File([csv], 'register.csv', { type: 'text/csv' }));
    const res = await k.app.fetch(new Request(`http://x/api/imports/${id}/preview`, { method: 'POST', headers: { cookie }, body: form }));
    const pv = (await res.json().catch(() => null)) as any;
    const done = pv?.runId ? await k.raw('u_aisha', 'POST', `/api/imports/runs/${pv.runId}/commit`, {}) : null;
    return { status: res.status, pv, done };
  };
  const byRef = (ref: string) => listRecords(null, { module: 'licensing', entity: 'application', limit: 100_000 }).find((r) => r.data.ref === ref)!;
  const settle = () => new Promise((r) => setTimeout(r, 400));

  const old = await importFile('chk-register', head + row('OLD-0001', 'in_review') + row('OLD-0002', 'approved'));
  const names = (pv: any) => (pv?.workflows?.list || []).map((w: any) => w.id);
  k.check(
    'the preview of a register says no workflow will run, and names the ones a new application would start',
    old.status === 200 && old.pv?.workflows?.run === false && names(old.pv).includes('missing-site-plan') && old.pv.workflows.list.every((w: any) => w.name?.en && w.name?.ar),
    old.pv?.workflows ?? old.pv,
  );
  await settle();
  const a = byRef('OLD-0001'), b = byRef('OLD-0002');
  k.check('the register is imported', old.done?.status === 200 && old.done.body?.created === 2 && !!a && !!b, old.done);
  k.check('imported rows keep the status the file gives', a?.data.status === 'in_review' && b?.data.status === 'approved', [a?.data.status, b?.data.status]);
  k.check('no workflow run starts on an imported row', !!a && runsForRecord(a.id).length === 0 && runsForRecord(b.id).length === 0, a && runsForRecord(a.id).map((r) => r.routine_id));
  const queued = all<{ n: number }>('SELECT COUNT(*) AS n FROM record_outbox WHERE record_id IN (?,?)', a?.id || '', b?.id || '')[0]?.n;
  k.check('no message is drafted to the applicant of an old case', queued === 0, queued);
  const line = all<{ summary: string; data_json: string }>("SELECT summary, data_json FROM ledger WHERE action = 'import.committed' ORDER BY seq DESC LIMIT 1")[0];
  k.check('the ledger line says the import started no workflow', /no workflow/i.test(line?.summary || '') && JSON.parse(line?.data_json || '{}').workflows === false, line);

  const fresh = await importFile('chk-register-new', head + row('NEW-0001', 'new'));
  k.check('with run_workflows: true the preview says the workflows will start', fresh.pv?.workflows?.run === true && names(fresh.pv).includes('missing-site-plan'), fresh.pv?.workflows);
  const c = byRef('NEW-0001');
  const runs = c ? await k.until(async () => runsForRecord(c.id), (r) => r.length > 0, 'a workflow run on the new row').catch(() => []) : [];
  k.check('…and its rows start them, as a new application does', runs.some((r) => r.routine_id === 'missing-site-plan'), runs.map((r) => r.routine_id));
}

k.done('import-check');
