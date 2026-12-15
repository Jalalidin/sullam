// Reading spreadsheets (issues 222, 602 and 608): server/kb/formats.ts reads the workbook, server/kb/ingest.ts turns
// each sheet into passages, server/attachments/service.ts tells the model what was left out. Workbooks are built in
// memory (scripts/fixtures.mts, written as Excel and openpyxl write them), plus one saved by LibreOffice:
//
//   sheet-budget-libreoffice.xlsx   a budget with a merged two-row header, "AED" amounts, formulas and a hidden sheet
//   sheet-reading-before.json       how develop read three ordinary workbooks before this change
//
// Checks that amounts with a currency or unit in their format read as amounts (602), that a two-row header gives
// joined column names (608), and that a sheet's true size, its hidden sheets and its formulas are said, not dropped
// (222), and that ordinary workbooks read exactly as before. Offline, no model.
// Usage: node --import tsx scripts/sheet-reading-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';
import { buildWorkbook, buildXlsx, type BookCell } from './fixtures.mts';

const k = await bootKit();
const { parseFile, ingest, embedTextOf, withoutFormulas } = await import('../server/kb/ingest.ts');
const { isDateFormat, shiftFormula, readWorkbook, extractXlsx } = await import('../server/kb/formats.ts');
const { addFile, attachmentBrief, prepareForModel, sheetFacts } = await import('../server/attachments/service.ts');
const { getUserById } = await import('../server/auth.ts');
const { invalidate } = await import('../server/kb/store.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { registerKnowledgeTools } = await import('../server/kb/tools.ts');

const fixture = (name: string) => path.join(import.meta.dirname, 'fixtures', name);
const read = (name: string, buf: Buffer, lang = 'en') => parseFile(name, buf, { lang, title: name } as any);
const texts = (p: { chunks: { text: string }[] }) => p.chunks.map((c) => c.text);
const user = getUserById('u_noura')!;

// ---- issue 602: amounts with a currency or unit in their number format ------------------------------------------

{
  // A quote in styles.xml is written &quot;, so "AED" reached the date test with its D (and USD, KWD, BHD, days, Dhs).
  const money = [
    '"AED" #,##0.00', '#,##0.00 "AED"', '"USD" #,##0.00', '#,##0 "days"', '#,##0.00 "Dhs"', '[$AED] #,##0.00', '[$AED-4C09] #,##0.00',
    '#,##0.0 "kg"', '"SAR" #,##0.00', '"QAR" #,##0.00', '#,##0 "درهم"', '#,##0.00', '"KWD" #,##0.000', '"BHD" #,##0.000', '\\A\\E\\D #,##0.00',
    '"AED"* #,##0.00', '#,##0.00_);[Red](#,##0.00)', '0.00E+00', '"AED "#,##0.00', '#,##0.00" AED"', '0.0%',
  ];
  const dates = ['yyyy-mm-dd', 'dd/mm/yyyy', '[$-409]mmmm d, yyyy', 'd-mmm-yy', '14', 'yyyy\\-mm\\-dd', 'dd/mm/yyyy;@', 'mmm-yy', 'yyyy-mm-dd h:mm'];
  // Times: a time of day, and elapsed hours that run past a day.
  const times: [string, number, string][] = [['h:mm', 0.5, '12:00'], ['h:mm:ss', 0.3754, '09:00:35'], ['20', 46085.75, '18:00'], ['h:mm AM/PM', 0.5, '12:00'], ['[h]:mm', 1.5, '36:00']];
  const book = await buildWorkbook([
    {
      name: 'Formats',
      rows: [['Format', 'Value'], ...money.map((f) => [f, { v: 1250.5, fmt: f }] as BookCell[]), ...dates.map((f) => [f, { v: 46085.5, fmt: f }] as BookCell[]), ...times.map(([f, v]) => [`time ${f}`, { v, fmt: f }] as BookCell[])],
    },
  ]);
  const p = await read('formats.xlsx', book);
  const got = new Map<string, string>((p.meta.sheets[0].rows as string[][]).map((r) => [r[0], r[1]]));
  const asDates = money.filter((f) => got.get(f) !== '1250.5');
  k.check(`${money.length} amount and unit formats ("AED" #,##0.00, #,##0 "days", [$AED-4C09] …) read 1250.5 as 1250.5, never as a date`, asDates.length === 0, asDates.map((f) => `${f} → ${got.get(f)}`));
  const notDates = dates.filter((f) => !/^2026-03-04/.test(got.get(f) || ''));
  k.check(`${dates.length} date formats (yyyy-mm-dd, dd/mm/yyyy, [$-409]mmmm d, yyyy, built-in 14 …) still read as dates`, notDates.length === 0, notDates.map((f) => `${f} → ${got.get(f)}`));
  const wrongTimes = times.filter(([f, , want]) => got.get(`time ${f}`) !== want);
  k.check(`${times.length} time formats (h:mm, h:mm:ss, [h]:mm …) read as times (12:00, 36:00), not as numbers or a day in 1899`, wrongTimes.length === 0, wrongTimes.map(([f]) => `${f} → ${got.get(`time ${f}`)}`));
  k.check('a format code still escaped as in styles.xml (&quot;AED&quot; #,##0.00) is not a date', !isDateFormat(164, '&quot;AED&quot; #,##0.00') && isDateFormat(164, 'dd&quot;/&quot;mm&quot;/&quot;yyyy'));
  k.check('the amount is in the passage the model and search read', texts(p).some((t) => t.includes('Value: 1250.5')) && !texts(p).some((t) => t.includes('1903-06-03')), texts(p).slice(1, 3));
  // A chat attachment goes through the same reader: same value.
  const a = await addFile(user, { name: 'formats.xlsx', buf: book });
  k.check('the chat attachment gives the same values as the Library reader', JSON.stringify(a.chunks!.map((c: any) => c.text)) === JSON.stringify(texts(p)), a.chunks!.map((c: any) => c.text).slice(1, 2));
}

// ---- issue 608: two-row and merged headers ------------------------------------------------------------------------

{
  const want = ['Department', 'Q1 Plan', 'Q1 Actual', 'Q2 Plan', 'Q2 Actual', 'Total'];
  const top: BookCell[] = ['Department', 'Q1', null, 'Q2', null, 'Total'];
  const sub: BookCell[] = [null, 'Plan', 'Actual', 'Plan', 'Actual', null];
  const data: BookCell[][] = [['Licensing', 100, 95, 120, 110, 205], ['Inspections', 80, 82, 90, 85, 167]];
  const merged = await read('budget.xlsx', await buildWorkbook([{ name: 'Budget', merges: ['A1:A2', 'B1:C1', 'D1:E1', 'F1:F2'], rows: [top, sub, ...data] }]));
  k.check('a header merged over two rows gives "Department, Q1 Plan, Q1 Actual, Q2 Plan, Q2 Actual, Total"', JSON.stringify(merged.meta.columns) === JSON.stringify(want), merged.meta.columns);
  k.check('and no data row says "Plan"', !texts(merged).slice(1).some((t) => /: Plan\b/.test(t)) && merged.meta.totalRows === 2, texts(merged));
  k.check('a row reads with its joined names (Q1 Actual: 95)', texts(merged).some((t) => t.includes('Department: Licensing · Q1 Plan: 100 · Q1 Actual: 95 · Q2 Plan: 120 · Q2 Actual: 110 · Total: 205')), texts(merged));
  const blank = await read('budget.xlsx', await buildWorkbook([{ name: 'Budget', rows: [top, sub, ...data] }]));
  k.check('the same header written with blank cells instead of merged ones reads the same', JSON.stringify(blank.meta.columns) === JSON.stringify(want), blank.meta.columns);
  const years = await read('years.xlsx', await buildWorkbook([{ name: 'Plan', merges: ['B1:C1'], rows: [['Item', 'Budget', null], [null, 2025, 2026], ['Tents', 1200, 1350], ['Water', 300, 320]] }]));
  k.check('years under a merged group head their columns (Budget 2025, Budget 2026)', JSON.stringify(years.meta.columns) === JSON.stringify(['Item', 'Budget 2025', 'Budget 2026']), years.meta.columns);
  // Not a sub-header: a table whose first data row is all words.
  const people = await read('people.xlsx', await buildWorkbook([{ name: 'Staff', rows: [['Name', 'Department', 'Notes'], ['Aisha', 'Licensing', 'On leave'], ['Omar', 'Inspections', 'Field visits']] }]));
  k.check('a one-row header is unchanged, and a first data row of words stays a data row', JSON.stringify(people.meta.columns) === JSON.stringify(['Name', 'Department', 'Notes']) && people.meta.totalRows === 2, people.meta.columns);
  const titled = await read('titled.xlsx', await buildWorkbook([{ name: 'Fees', merges: ['A1:C1'], rows: [['Fee schedule 2026'], ['Fee', 'Amount', 'Unit'], ['Renewal', 1200, 'per year'], ['Late fine', 300, 'per month']] }]));
  k.check('a title merged across the top stays the caption, above a one-row header', JSON.stringify(titled.meta.columns) === JSON.stringify(['Fee', 'Amount', 'Unit']) && texts(titled)[0].startsWith('Fee schedule 2026. Columns: Fee, Amount, Unit'), texts(titled)[0]);
}

// ---- issue 222: the sheet's true size --------------------------------------------------------------------------------

{
  const rows = (n: number): BookCell[][] => Array.from({ length: n }, (_, i) => [`TL-${10000 + i}`, i % 3 ? 'Trade' : 'Industrial', 1000 + (i % 50)]);
  const big = await read('big.xlsx', await buildWorkbook([{ name: 'Licences', rows: [['Licence', 'Type', 'Fee'], ...rows(6000), ['الإجمالي', null, 6061500]] }]));
  k.check('a 6,001-row sheet is read whole: 6001 rows, the closing total row included', big.meta.totalRows === 6001 && !big.meta.truncated && texts(big).some((t) => t.includes('Licence: الإجمالي · Fee: 6061500')), { totalRows: big.meta.totalRows, last: texts(big).at(-1) });

  const longBook = await buildWorkbook([{ name: 'Licences', rows: [['Licence', 'Type', 'Fee'], ...rows(25001)] }]);
  const long = await read('long.xlsx', longBook);
  const s = long.meta.sheets[0];
  k.check('a 25,001-row sheet says its true size (25001), and that only the first 19999 were read', s.totalRows === 25001 && s.rowsRead === 19999 && long.meta.truncated === true, { totalRows: s.totalRows, rowsRead: s.rowsRead, truncated: long.meta.truncated });
  k.check('the cut is said in the passage the model and the reader start with', texts(long)[0].includes('(25001 rows; only the first 19999 were read)'), texts(long)[0]);
  const a = await addFile(user, { name: 'long.xlsx', buf: longBook });
  const brief = attachmentBrief(a);
  k.check('the chat chip has the true count and the rows read', brief.summary.rows === 25001 && brief.summary.rowsRead === 19999 && brief.summary.truncated, brief.summary);
  const prompt = prepareForModel(user, [a], 'total by licence type', () => 1).text;
  k.check('the model is told only the first 19999 of 25001 rows were read, and to say so', prompt.includes('only the first 19999 of 25001 rows were read, so an answer about all its rows must say it covers only those'), prompt.slice(0, 500));

  // The workbook's budget: a summary sheet behind long registers is still read.
  const reg = (n: string) => ({ name: n, rows: [['Licence', 'Type', 'Fee'], ...rows(20000)] as BookCell[][] });
  const many = await read('registers.xlsx', await buildWorkbook([reg('2024'), reg('2025'), reg('2026'), { name: 'Summary', rows: [['Year', 'Licences'], ['2024', 20000], ['2025', 20000], ['2026', 20000]] }]));
  const sum = many.meta.sheets.find((x: any) => x.name === 'Summary');
  k.check('after 50,000 rows a later sheet still gets its first 1000, so a summary behind three registers is read whole', sum?.totalRows === 3 && !('rowsRead' in sum) && many.meta.sheets[2].rowsRead === 9999, many.meta.sheets.map((x: any) => [x.name, x.totalRows, x.rowsRead]));
}

// ---- issue 222: hidden sheets ---------------------------------------------------------------------------------------

{
  const book = await buildWorkbook([
    { name: 'Fees', rows: [['Fee', 'Amount'], ['Renewal', 1200]] },
    { name: 'Rates', state: 'hidden', rows: [['Code', 'Rate'], ['TL', 0.05]] },
    { name: 'Old fees', state: 'veryHidden', rows: [['Fee', 'Amount'], ['Renewal', 900]] },
  ]);
  const p = await read('hidden.xlsx', book);
  k.check('hidden sheets are named, not read', JSON.stringify(p.meta.hiddenSheets) === JSON.stringify(['Rates', 'Old fees']) && !texts(p).some((t) => t.includes('900')), p.meta.hiddenSheets);
  k.check('the note is in the first passage', texts(p)[0].endsWith('Hidden sheets, not read: Rates, Old fees.'), texts(p)[0]);
  k.check('and in what the model is told about the attachment', sheetFacts(p.meta).includes('hidden sheets were not read (Rates, Old fees)'), sheetFacts(p.meta));
  const ar = await read('hidden.xlsx', book, 'ar');
  k.check('in Arabic too', texts(ar)[0].endsWith('أوراق مخفية لم تُقرأ: Rates، Old fees.'), texts(ar)[0]);
  const only = await buildWorkbook([{ name: 'Cover', rows: [] }, { name: 'Data', state: 'hidden', rows: [['Fee', 'Amount'], ['Renewal', 1200]] }]);
  let err = '';
  await readWorkbook(only).catch((e: Error) => (err = e.message));
  k.check('a workbook whose data is only on hidden sheets says which, instead of "no visible sheets"', err.includes('Data') && err.includes('hidden'), err);
}

// ---- issue 222: formulas ----------------------------------------------------------------------------------------------

{
  k.check(
    'a shared formula is written out for each cell of its range',
    shiftFormula('SUM(B2:B4)', 0, 1) === 'SUM(C2:C4)' && shiftFormula('$A$1+B2*Rates!C3', 2, 1) === '$A$1+C4*Rates!D5' && shiftFormula('LOG10(A1)&"B2"', 1, 0) === 'LOG10(A2)&"B2"' && shiftFormula("'Q 1'!B2+Q11!B2", 1, 0) === "'Q 1'!B3+Q11!B3",
    [shiftFormula('SUM(B2:B4)', 0, 1), shiftFormula('$A$1+B2*Rates!C3', 2, 1), shiftFormula('LOG10(A1)&"B2"', 1, 0), shiftFormula("'Q 1'!B2+Q11!B2", 1, 0)],
  );
  const book = await buildWorkbook([
    {
      name: 'Fees',
      rows: [
        ['Item', 'Qty', 'Rate', 'Amount'],
        ['Renewal', 2, 10, { f: 'B2*C2', v: 20, shared: { si: 0, ref: 'D2:D4' } }],
        ['Late fine', 1, 15, { v: 15, shared: { si: 0 } }],
        ['Stamp', 3, 5, { v: 15, shared: { si: 0 } }],
        ['Total', { f: 'SUM(B2:B4)', v: 6, shared: { si: 1, ref: 'B5:D5' } }, { v: 30, shared: { si: 1 } }, { f: 'SUM(D2:D4)', v: 50 }],
        // Saved by a program that does not work formulas out: no value (openpyxl writes an empty one).
        ['Rate in the table', null, null, { f: 'VLOOKUP(A2,Rates!A:B,2,FALSE)' }],
        ['Total two', 2731, 1847, { f: 'B7+C7', v: '' }],
        [null, null, null, { f: 'SUM(D2:D4)*2' }],
      ],
    },
  ]);
  const p = await read('formulas.xlsx', book);
  const all = texts(p).join('\n');
  k.check('a value is read with its formula (Amount: 20 [=B2*C2], Amount: 50 [=SUM(D2:D4)])', all.includes('Amount: 20 [=B2*C2]') && all.includes('Amount: 50 [=SUM(D2:D4)]'), all);
  k.check('a formula filled down is said once, not on every row', all.includes('Item: Late fine · Qty: 1 · Rate: 15 · Amount: 15\n'), all);
  k.check('a shared formula filled across reads in each column (Rate: 30 [=SUM(C2:C4)])', all.includes('Qty: 6 [=SUM(B2:B4)] · Rate: 30 [=SUM(C2:C4)]'), all);
  k.check(
    'a formula with no value saved reads as the formula, "not worked out", instead of an empty cell',
    all.includes('Amount: [=VLOOKUP(A2,Rates!A:B,2,FALSE), not worked out in the file]') && all.includes('Amount: [=B7+C7, not worked out in the file]'),
    all,
  );
  k.check('a row of nothing but a formula nobody worked out is kept', all.includes('Amount: [=SUM(D2:D4)*2, not worked out in the file]') && p.meta.totalRows === 7, { totalRows: p.meta.totalRows });
  k.check('the count is in the meta, the first passage and what the model is told', p.meta.formulas?.notWorkedOut === 3 && texts(p)[0].includes('3 formula cells have no value saved in the file (not worked out).') && sheetFacts(p.meta).includes('3 formulas have no value saved in the file'), { meta: p.meta.formulas, first: texts(p)[0] });
  k.check('the column worked out row by row is named', texts(p)[0].includes('Worked out by formula: Amount.'), texts(p)[0]);
  const rowsShown = p.meta.sheets[0].rows as string[][];
  k.check('the Library table shows the formula where no value was saved', rowsShown[4][3] === '=VLOOKUP(A2,Rates!A:B,2,FALSE)' && rowsShown[1][3] === '15', rowsShown.map((r) => r[3]));
  const embedded = p.chunks.map((c) => embedTextOf({ heading: c.heading ?? null, text: c.text }, 'xlsx')).join('\n');
  k.check('formulas are kept out of the text that is embedded for meaning', !/VLOOKUP|SUM\(|B2\*C2/.test(embedded) && embedded.includes('Renewal'), embedded.slice(0, 300));
  // Imports and the chat's table preview read values only, as before: no formula row of nothing, no formula text.
  const values = (await extractXlsx(book))[0];
  k.check('imports and the table preview still read values only, as before', values.rows.length === 7 && values.rows[5][3] === '' && !values.formulas, { rows: values.rows.length, cell: values.rows[5][3] });
  k.check('a formula holding brackets of its own is taken out whole', withoutFormulas('Total: 4 [=SUM(Table1[[#This Row],[Qty]])] · Item: x') === 'Total: 4  · Item: x', withoutFormulas('Total: 4 [=SUM(Table1[[#This Row],[Qty]])] · Item: x'));
}

// ---- the LibreOffice workbook, and ordinary workbooks --------------------------------------------------------------

{
  const p = await read('sheet-budget-libreoffice.xlsx', fs.readFileSync(fixture('sheet-budget-libreoffice.xlsx')));
  const [budget, fees] = p.meta.sheets;
  k.check(
    'LibreOffice\'s budget: the merged two-row header reads as joined names, under its title',
    JSON.stringify(budget.columns) === JSON.stringify(['Department', 'Q1 Plan', 'Q1 Actual', 'Q2 Plan', 'Q2 Actual', 'Total actual']) && texts(p)[0].includes('Licensing department budget 2026. Columns:'),
    { columns: budget.columns, first: texts(p)[0] },
  );
  k.check('LibreOffice\'s "AED " amounts read as amounts, its dates as dates', budget.rows[0][2] === '118500.5' && fees.rows[0][1] === '1250.5' && fees.rows[0][2] === '5' && fees.rows[0][3] === '2026-03-04' && fees.rows[1][3] === '2026-04-03', { budget: budget.rows[0], fees: fees.rows });
  k.check('LibreOffice\'s formulas and hidden sheet are said', texts(p).join('\n').includes('Total actual: 239751.25 [=C4+E4]') && texts(p)[0].includes('Worked out by formula: Total actual.') && texts(p)[0].includes('Hidden sheet, not read: Rates.'), texts(p).slice(0, 3));

  // Read exactly as develop read them before this change: meta and passages, byte for byte.
  const before = JSON.parse(fs.readFileSync(fixture('sheet-reading-before.json'), 'utf8'));
  const books: [string, Buffer][] = [
    ['fees.xlsx', await buildXlsx([{ name: 'Fees', rows: [['Item', 'Fee (AED)'], ['Renewal', 1200], ['Late fine', 300]] }])],
    ['budget.xlsx', await buildXlsx([{ name: 'Budget', rows: [['Item', 'Cost', 'Owner'], ['Tents', 1200, 'Mariam'], ['Water', 300, 'Omar'], ['Lights', 450, 'Sara']] }])],
    [
      'register.xlsx',
      await buildWorkbook([
        { name: 'Register', from: 2, rows: [['Licence register 2026'], ['Ref', 'Holder', 'Issued', 'Fee', 'Share'], ...Array.from({ length: 40 }, (_, i) => [`TL-${1000 + i}`, `Holder ${i + 1}`, { v: 46000 + i, fmt: 'dd/mm/yyyy' }, { v: 1200 + i * 10.5, fmt: '#,##0.00' }, { v: 0.05, fmt: '0.0%' }] as BookCell[])] },
        { name: 'Notes', rows: [['Topic', 'Note'], ['Renewal', 'Due in March'], ['Fines', 'Doubled after 30 days']] },
      ]),
    ],
  ];
  const changed: string[] = [];
  for (const [name, buf] of books) {
    const now = await read(name, buf);
    const same = { meta: now.meta, chunks: now.chunks.map((c) => ({ label: c.label, text: c.text, section: c.section ?? null })) };
    if (JSON.stringify(same) !== JSON.stringify(before[name])) changed.push(name);
  }
  k.check('ordinary workbooks read exactly as before (meta and passages)', changed.length === 0, changed);
}

// ---- in the Library: search finds the amount, the page has the notes -------------------------------------------------

{
  registerKnowledgeTools();
  const dir = fs.mkdtempSync(path.join(k.dir, 'sheets-'));
  const file = path.join(dir, 'fees.xlsx');
  fs.writeFileSync(
    file,
    await buildWorkbook([
      { name: 'Fees', rows: [['Fee', 'Amount'], ['Trade licence renewal', { v: 1250.5, fmt: '"AED" #,##0.00' }], ['Late fine', { v: 300, fmt: '#,##0.00 "AED"' }], ['Total', { f: 'B2+B3' }]] },
      { name: 'Rates', state: 'hidden', rows: [['Code', 'Rate'], ['TL', 0.05]] },
    ]),
  );
  const doc = await ingest({ title: 'Fee schedule', collection: 'Sheets', lang: 'en', classification: 'internal', acl: [], source: 'upload', file, fileName: 'fees.xlsx', createdBy: user.id } as any);
  invalidate();
  const r: any = await getTool('search_knowledge')!.handler({ query: 'trade licence renewal fee amount', collection: 'Sheets' }, { user, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: () => {} } as any);
  k.check('a Library answer gets the AED amount, not a date in 1903', String(r.content).includes('1250.5') && !String(r.content).includes('1903'), String(r.content).slice(0, 500));
  const page = await k.as('u_noura', 'GET', `/api/library/documents/${doc.id}`);
  k.check('the Library page gets the hidden sheet and the formulas with no value', JSON.stringify(page.document.meta.hiddenSheets) === JSON.stringify(['Rates']) && page.document.meta.formulas?.notWorkedOut === 1, { hiddenSheets: page.document.meta.hiddenSheets, formulas: page.document.meta.formulas });
}

k.done('sheet-reading-check');
