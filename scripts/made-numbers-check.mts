// Amounts and dates in a workbook Sullam makes (issue 641): what a model writes the Gulf way ("AED 1,250.50",
// "45,000 درهم", "١٬٢٥٠٫٥٠", "(1,200)", "15/12/2026") is saved as a number or a date with a format that shows it as
// written, so a formula over it adds it up; what is a code or an ID stays text; and a text cell a formula reads as a
// number is named in create_file's reply, so the model fixes it before the person sees a wrong total. The reader is
// server/numbers.ts, the writer server/create/xlsx.ts, the formula evaluator server/create/formula.ts. Offline, no model.
// Usage: node --import tsx scripts/made-numbers-check.mts
import JSZip from 'jszip';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { makeXlsx } = await import('../server/create/xlsx.ts');
const { makeFile } = await import('../server/create/make.ts');
const { extractXlsx } = await import('../server/kb/formats.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');
const { readWritten, looksNumeric } = await import('../server/numbers.ts');

type Book = { cells: Map<string, { v: string | null; t: string | null; s: number; f: string | null }>; formats: string[] };
const BUILTIN: Record<number, string> = { 0: 'General', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%' };

/** Each cell of the first sheet (value, type, formula) and each style's number format, as Excel would read them. */
async function open(buf: Buffer, sheet = 1): Promise<Book> {
  const z = await JSZip.loadAsync(buf);
  const xml = await z.file(`xl/worksheets/sheet${sheet}.xml`)!.async('string');
  const styles = await z.file('xl/styles.xml')!.async('string');
  const unq = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const custom = new Map([...styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)].map((m) => [+m[1], unq(m[2])]));
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)![1];
  const formats = [...xfs.matchAll(/<xf [^>]*numFmtId="(\d+)"/g)].map((m) => custom.get(+m[1]) ?? BUILTIN[+m[1]] ?? `#${m[1]}`);
  const cells = new Map<string, any>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[2];
    const inner = m[3] || '';
    cells.set(m[1], {
      t: /t="(\w+)"/.exec(attrs)?.[1] ?? null,
      s: +(/s="(\d+)"/.exec(attrs)?.[1] ?? 0),
      v: /<v>([^<]*)<\/v>/.exec(inner)?.[1] ?? (/<t[^>]*>([^<]*)<\/t>/.exec(inner)?.[1] ? unq(/<t[^>]*>([^<]*)<\/t>/.exec(inner)![1]) : null),
      f: /<f>([^<]*)<\/f>/.exec(inner)?.[1] ?? null,
    });
  }
  return { cells, formats };
}
const formatOf = (b: Book, ref: string) => b.formats[b.cells.get(ref)?.s ?? 0] ?? 'General';
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const serial = (y: number, m: number, d: number) => (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;

// ---- every way of writing an amount or a date from the issue, each with a formula beside it ----
{
  const cases: [string, number, string][] = [
    ['AED 1,250.50', 1250.5, '"AED" #,##0.00'],
    ['1,250.50 AED', 1250.5, '#,##0.00 "AED"'],
    ['1250.5 درهم', 1250.5, '#,##0.00 "درهم"'],
    ['45,000 درهم', 45000, '#,##0 "درهم"'],
    ['د.إ 900', 900, '"د.إ" #,##0'],
    ['AED1250', 1250, '"AED"#,##0'],
    ['$100', 100, '"$"#,##0'],
    ['USD 100', 100, '"USD" #,##0'],
    ['١٢٣٤', 1234, 'General'],
    ['١٬٢٥٠٫٥٠', 1250.5, '#,##0.00'],
    ['(1,200)', -1200, '#,##0;(#,##0)'],
    ['-1,200', -1200, '#,##0'],
    ['AED (500.00)', -500, '"AED" #,##0.00;("AED" #,##0.00)'],
    ['15/12/2026', serial(2026, 12, 15), 'dd\\/mm\\/yyyy'],
    ['١٥/١٢/٢٠٢٦', serial(2026, 12, 15), 'dd\\/mm\\/yyyy'],
    ['2026/12/15', serial(2026, 12, 15), 'yyyy\\/mm\\/dd'],
    ['15 Dec 2026', serial(2026, 12, 15), 'dd mmm yyyy'],
    ['December 5, 2026', serial(2026, 12, 5), 'mmmm d, yyyy'],
    ['15/12/2026 09:30', serial(2026, 12, 15) + 9.5 / 24, 'dd\\/mm\\/yyyy hh:mm'],
    ['١٥٪', 0.15, '0%'],
    ['7.5 %', 0.075, '0.00%'],
  ];
  const rows: any[][] = [['Case', 'Value', 'Times 1.05'], ...cases.map(([w], i) => [`Case ${i + 1}`, w, `=B${i + 2}*1.05`])];
  const b = await open(await makeXlsx([{ name: 'Styles', rows }], { title: 'Styles' }));
  for (const [i, [w, want, fmt]] of cases.entries()) {
    const ref = `B${i + 2}`;
    const c = b.cells.get(ref)!;
    const f = b.cells.get(`C${i + 2}`)!;
    const ok = c.t == null && near(Number(c.v), want) && formatOf(b, ref) === fmt && f.t == null && near(Number(f.v), want * 1.05);
    k.check(`"${w}" is saved as ${want} shown as ${fmt}, and =B*1.05 works it out`, ok, { cell: c, format: formatOf(b, ref), formula: f });
  }
}

// ---- the budget from the issue: one row written "AED 45,000" was counted as 0 in the total ----
{
  const rows = [
    ['Item', 'Q1', 'Q2'],
    ['Rent', 'AED 45,000', 'AED 45,000'],
    ['Salaries', '60,000', '120,000'],
    ['Utilities', '15,000 درهم', 'د.إ 30,000'],
    ['Total', '=SUM(B2:B4)', '=SUM(C2:C4)'],
  ];
  const b = await open(await makeXlsx([{ name: 'Budget', rows }], { title: 'Budget' }));
  k.check('a budget with one row written "AED 45,000" totals 120,000 and 195,000', b.cells.get('B5')?.v === '120000' && b.cells.get('C5')?.v === '195000', [b.cells.get('B5'), b.cells.get('C5')]);
}

// ---- the comment's four amounts: SUM and COUNT see all four ----
{
  const rows = [['Amount'], ['AED 100'], ['200'], ['٣٠٠'], ['400 درهم'], ['=SUM(A2:A5)'], ['=COUNT(A2:A5)']];
  const b = await open(await makeXlsx([{ rows }], { title: 'Sum' }));
  k.check('four amounts written four ways: SUM is 1000 and COUNT is 4', b.cells.get('A6')?.v === '1000' && b.cells.get('A7')?.v === '4', [b.cells.get('A6'), b.cells.get('A7')]);
}

// ---- what is a code, an ID, a phone or unclear stays exactly as written ----
{
  const keep = ['0501234567', '٠٥٠١٢٣٤٥٦٧', '971501234567', '+971501234567', '784-1990-1234567-1', '12/25/2026', '15/12/26', '31/02/2026', '1.234,50', 'Q1 2026', 'AED', 'REF 1234', '1/2', '09:30', 'Item 1'];
  const rows = [['Kept'], ...keep.map((x) => [x])];
  const b = await open(await makeXlsx([{ rows }], { title: 'Kept' }));
  const wrong = keep.filter((x, i) => b.cells.get(`A${i + 2}`)?.t !== 'inlineStr' || b.cells.get(`A${i + 2}`)?.v !== x);
  k.check('phones, IDs, codes, unclear and impossible dates and European decimals stay text, as written', !wrong.length, wrong);

  const register = [
    ['المادة', 'Version', 'Price'],
    ['٤٫١', '3.0', 'AED 1,250.50'],
    ['4.10', '4.20', '10.50 AED'],
    ['007', '2.0', '=SUM(C2:C3)'],
  ];
  const saved = (await extractXlsx(await makeXlsx([{ rows: register }], { title: 'Register' })))[0].rows;
  k.check('clause and version numbers keep their spelling while prices with a currency add up', saved.slice(1).map((r) => r.join('|')).join(',') === '٤٫١|3.0|1250.5,4.10|4.20|10.5,007|2.0|1261', saved);
}

// ---- Sullam's own reader reads the made file back as amounts and dates, not text and not 1903 ----
{
  const rows = [['Fee', 'Due', 'Share'], ['AED 1,250.50', '15/12/2026', '١٥٪'], ['(1,200)', '15 Dec 2026', '7.5 %']];
  const back = (await extractXlsx(await makeXlsx([{ rows }], { title: 'Back' })))[0].rows;
  k.check('the made file reads back as 1250.5, 2026-12-15 and 0.15', JSON.stringify(back.slice(1)) === JSON.stringify([['1250.5', '2026-12-15', '0.15'], ['-1200', '2026-12-15', '0.075']]), back);
}

// ---- the reader on its own ----
{
  const r = (s: string) => readWritten(s);
  k.check('a minus or brackets before or after the currency all read as minus', [r('-AED 100'), r('AED -100'), r('(AED 100)'), r('(100) AED'), r('-100 درهم')].every((x) => x?.value === -100), ['-AED 100', 'AED -100', '(AED 100)', '(100) AED', '-100 درهم'].map(r));
  k.check('Persian digits and no-break spaces read too', r('۱٬۲۵۰')?.value === 1250 && r('AED 1,250')?.value === 1250, [r('۱٬۲۵۰'), r('AED 1,250')]);
  k.check('a three-decimal dinar keeps its three places', r('KWD 1.250')?.value === 1.25 && r('KWD 1.250')?.format === '"KWD" #,##0.000', r('KWD 1.250'));
  k.check('a currency word alone, or a word that is not a currency, is not an amount', r('AED') === null && r('REF 1234') === null && r('Dhow 5') === null, [r('AED'), r('REF 1234'), r('Dhow 5')]);
  k.check('text a formula would take for a number is recognised', ['1.234,50', 'about 300', '300 dirhams?', '12/25/2026', '~500'].every(looksNumeric) && !['Amount', 'Total', 'N/A', '1/2'].some(looksNumeric), ['1.234,50', 'about 300', '300 dirhams?', '12/25/2026', '~500', 'Amount', 'Total', 'N/A', '1/2'].map((x) => [x, looksNumeric(x)]));
}

// ---- a text cell a formula reads as a number is named in the reply ----
{
  registerOnce();
  const tool = getTool('create_file')!;
  const user = getUserById('u_noura')!;
  const ctx = { user, threadId: null, deskId: null, jobId: null, touchClass() {}, cite() {} } as any;
  const bad = await tool.handler(
    {
      name: 'Costs.xlsx',
      sheets: [{ name: 'Costs', rows: [['Item', 'Amount', 'Double'], ['Rent', '1.234,50', '=B2*2'], ['Food', 'AED 200', '=B3*2'], ['Fuel', 'about 300', '=B4*2'], ['Total', '=SUM(B1:B4)', '=SUM(C2:C4)']] }],
    },
    ctx,
  );
  const said = String(bad.content);
  k.check('the reply names a text cell that SUM leaves out', /B2 "1\.234,50" is text/.test(said) && /B5/.test(said) && /leaves? (it|them) out/.test(said), said);
  k.check('the reply names a text cell that makes a formula #VALUE!', /C2 shows #VALUE!/.test(said) && /B4 "about 300"/.test(said), said);
  k.check('the column heading in the summed range is not named, nor the amount that was read', !/"Amount"/.test(said) && !/"AED 200"/.test(said), said);
  k.check('the reply says how to fix it', /plain number|as a number/i.test(said) && /again/.test(said), said);

  const good = await tool.handler({ name: 'Fine.xlsx', sheets: [{ rows: [['Item', 'Amount'], ['Rent', 'AED 45,000'], ['Total', '=SUM(B2:B2)']] }] }, ctx);
  k.check('a workbook with nothing wrong gets the reply it always had', /^Made Fine\.xlsx \(Excel workbook, 3 rows, \d+ KB\), id att_\w+\. It is shown to the person under your answer, with Open and Save\.$/.test(String(good.content)), good.content);

  const made = await makeFile({ name: 'Notes.xlsx', sheets: [{ rows: [['A'], ['12/25/2026'], ['=MAX(A2:A2)']] }] });
  k.check('a date that stayed text and is read by MAX is named too', (made.notes || []).some((n) => /A2 "12\/25\/2026" is text/.test(n)), made.notes);

  // The preview a person opens shows each value as the file does, not the bare number the model reads.
  const shown = await tool.handler(
    { name: 'Shown.xlsx', sheets: [{ rows: [['Item', 'Amount', 'Due', 'Share'], ['Rent', 'AED 45,000', '15/12/2026', '١٥٪'], ['Refund', '(1,200)', '15 Dec 2026', '7.5 %'], ['Fees', '١٬٢٥٠٫٥٠', '2026-12-20', '10%'], ['Total', '=SUM(B2:B4)', '', '']] }] },
    ctx,
  );
  const table = await k.as('u_noura', 'GET', `/api/attachments/${(shown.data as any).attachmentId}/table`);
  const got = table.sheets[0].rows.slice(1).map((r: string[]) => r.join('|'));
  k.check('the preview table shows "AED 45,000", "15/12/2026", "15%", "(1,200)" and "1,250.50" as the file does', JSON.stringify(got) === JSON.stringify(['Rent|AED 45,000|15/12/2026|15%', 'Refund|(1,200)|15 Dec 2026|7.50%', 'Fees|1,250.50|2026-12-20|10%', 'Total|45050.5||']), got);
}

// ---- the preview's formatter on formats other programs write ----
{
  const { showNumber } = await import('../server/kb/formats.ts');
  const cases: [number, number, string, string | null][] = [
    [1250.5, 0, '[$AED-3801] #,##0.00', 'AED 1,250.50'],
    [-1200, 0, '"AED" #,##0', '-AED 1,200'],
    [0, 0, '#,##0;(#,##0);"-"', '-'],
    [0.5, 18, '', '12:00 PM'],
    [46371, 14, '', '15/12/2026'],
    [36, 0, '[h]:mm', null],
    [0.5, 0, '# ?/?', null],
    [3, 0, 'General', null],
  ];
  const wrong = cases.filter(([v, id, c, want]) => showNumber(v, id, c) !== want).map(([v, id, c]) => [v, id, c, showNumber(v, id, c)]);
  k.check('the preview shows a locale currency tag, a minus, a zero section, built-in times and dates, and leaves elapsed time and fractions as plain values', !wrong.length, wrong);
}

function registerOnce() {
  if (!getTool('create_file')) throw new Error('create_file is not registered');
}

k.done('made-numbers-check');
