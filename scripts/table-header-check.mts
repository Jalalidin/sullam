import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import JSZip from 'jszip';
import { buildWorkbook } from './fixtures.mts';

type Cell = string | number | null;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-table-header-'));
process.env.SULLAM_DATA_DIR = scratch;
const { parseFile } = await import('../server/kb/ingest.ts');
const { db } = await import('../server/db.ts');
after(() => {
  db.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

const en: Cell[][] = [['Garden permit', 391], ['Hall reservation', 526], ['Market stall', 880]];
const issue: Cell[][] = [['رخصة المقهى', 3917], ['رخصة المطعم', 5261], ['رخصة الصالون', 880]];
const arDigits: Cell[][] = [['تصريح الحديقة', '٣٩١'], ['حجز القاعة', '٥٢٦'], ['رسم السوق', '٨٨٠']];
const generic = ['Column 1', 'Column 2'];
const genericAr = ['العمود 1', 'العمود 2'];
const arNote = 'لم يُعثر على صف عناوين';
const enNote = 'No header row found';

async function read(format: 'csv' | 'xlsx', rows: Cell[][], lang = 'en') {
  const title = lang === 'ar' ? 'الرسوم' : 'Fictional permits';
  const buf = format === 'csv'
    ? Buffer.from(rows.map((row) => row.join(',')).join('\n'))
    : await buildWorkbook([{ name: title, rows }]);
  return parseFile('permits.' + format, buf, { title, lang });
}

function dataRows(rows: Cell[][]) {
  return rows.map((row) => row.map((value) => String(value ?? '')));
}

for (const format of ['csv', 'xlsx'] as const) {
  for (const [lang, records, columns, note] of [
    ['en', en, generic, enNote],
    ['ar', issue, genericAr, arNote],
    ['ar', arDigits, genericAr, arNote],
  ] as const) {
    test(`${format} keeps all three records of a ${lang} table starting with ${records[0][0]}`, async () => {
      const result = await read(format, records, lang);
      assert.deepEqual(result.meta.columns, columns);
      assert.deepEqual(result.meta.rows, dataRows(records));
      assert.equal(result.meta.totalRows, 3);
      assert.ok(result.chunks[0].text.includes(note));
      assert.equal(result.chunks[1].section, '1-3');
      assert.ok(result.chunks[1].text.startsWith(`${columns[0]}: ${records[0][0]} · ${columns[1]}: ${records[0][1]}`));
    });
  }

  test(format + ' keeps ordinary Arabic and English headers and year, month and numbered headings', async () => {
    const series: Cell[][] = [['Garden', 40, 50, 60], ['Hall', 20, 30, 40], ['Market', 17, 25, 39]];
    for (const [head, body, lang] of [
      [['Service', 'Fee'], en, 'en'],
      [['الخدمة', 'الرسم'], issue, 'ar'],
      [['Year', '2024', '2025', '2026'], series, 'en'],
      [['Month', '2025-01', '2025-02', '2025-03'], series, 'en'],
      [['District', '1', '2', '3'], series.slice(0, 2), 'en'],
      [['المنطقة', '١', '٢', '٣'], series, 'ar'],
    ] as [Cell[], Cell[][], string][]) {
      const result = await read(format, [head, ...body], lang);
      assert.deepEqual(result.meta.columns, head);
      assert.deepEqual(result.meta.rows, dataRows(body));
      assert.equal(result.meta.totalRows, body.length);
      assert.ok(!result.chunks[0].text.includes(lang === 'ar' ? arNote : enNote));
    }
  });

  test(format + ' retains dates or nonsequential measurements in headerless records', async () => {
    const measurements = [['Garden', '41', '42', '44'], ['Hall', '50', '60', '62'], ['Market', '72', '81', '90']];
    const amounts = [['Garden', '2026-02-26'], ['Hall', '2026-03-01'], ['Market', '2026-03-02']];
    for (const records of [measurements, amounts]) {
      const result = await read(format, records);
      assert.deepEqual(result.meta.rows, records);
      assert.equal(result.meta.totalRows, 3);
      assert.ok(result.headerlessTable);
    }
  });

  test(format + ' keeps the header fallback for unclear and short tables', async () => {
    for (const rows of [
      [['Service', 'Category'], ['Hall', 'Event'], ['Market', 'Trade']],
      [['Garden permit', 391], ['Hall reservation', 'unknown'], ['Market stall', 880]],
      [['Garden permit', 391], ['Hall reservation', 526], ['Market stall', '']],
      [['Garden permit', 391]],
    ]) {
      const result = await read(format, rows);
      assert.deepEqual(result.meta.columns, dataRows(rows)[0]);
      assert.deepEqual(result.meta.rows, dataRows(rows.slice(1)).map((row) => format === 'xlsx' ? [row[0], row[1] ?? ''] : row));
      assert.ok(!result.chunks[0].text.includes(enNote));
    }
  });
}

test('XLSX keeps its caption with either header decision', async () => {
  const caption = ['Fictional permit totals'];
  const headed = await read('xlsx', [caption, ['Service', 'Fee'], ...en]);
  assert.equal(headed.chunks[0].text, 'Fictional permit totals. Columns: Service, Fee (3 rows)');
  const headerless = await read('xlsx', [caption, ...en]);
  assert.ok(headerless.chunks[0].text.startsWith('Fictional permit totals. No header row found.'));
  assert.deepEqual(headerless.meta.sheets[0].rows, dataRows(en));
});

test('XLSX keeps grouped headings and separates a headerless sheet', async () => {
  const grouped = [['District', 'Q1', null, 'Q2', null], [null, 'Plan', 'Actual', 'Plan', 'Actual'], ['North', 7, 8, 9, 10], ['South', 4, 8, 5, 6]];
  const buf = await buildWorkbook([
    { name: 'Grouped', rows: grouped, merges: ['B1:C1', 'D1:E1'] },
    { name: 'Headerless', rows: en },
  ]);
  const result = await parseFile('mixed.xlsx', buf, { title: 'Fictional permits' });
  assert.deepEqual(result.meta.sheets[0].columns, ['District', 'Q1 Plan', 'Q1 Actual', 'Q2 Plan', 'Q2 Actual']);
  assert.deepEqual(result.meta.sheets[0].rows, dataRows(grouped.slice(2)));
  assert.deepEqual(result.meta.sheets[1].columns, generic);
  assert.deepEqual(result.meta.sheets[1].rows, dataRows(en));
  assert.ok(!result.chunks.find((chunk) => chunk.section === '1:cols')?.text.includes(enNote));
  assert.ok(result.chunks.find((chunk) => chunk.section === '2:cols')?.text.includes(enNote));
});

test('XLSX headerless rows keep the hidden-row, hidden-column and formula locators', async () => {
  const buf = await buildWorkbook([{ name: 'Fictional permits', rows: [
    ['Garden permit', { v: 391, f: '390+1' }],
    ['Hall reservation', 526],
    ['Market stall', 880],
  ] }]);
  const zip = await JSZip.loadAsync(buf);
  const member = 'xl/worksheets/sheet1.xml';
  const sheet = await zip.file(member)!.async('string');
  zip.file(member, sheet.replace('<sheetData>', '<cols><col min="2" max="2" hidden="1"/></cols><sheetData>')
    .replace('<row r="1">', '<row r="1" hidden="1">'));
  const result = await parseFile('hidden.xlsx', await zip.generateAsync({ type: 'nodebuffer' }), { title: 'Fictional permits' });
  assert.deepEqual(result.meta.columns, ['Column 1', 'Column 2 (hidden column)']);
  assert.deepEqual(result.meta.hidden, { rows: 1, columns: 1 });
  assert.deepEqual(result.meta.formulas, { cells: 1 });
  assert.equal(result.meta.totalRows, 3);
  assert.match(result.chunks[1].text, /^Hidden row \(1 in Excel\) · Column 1: Garden permit · Column 2 \(hidden column\): 391 \[=390\+1\]/);
});

test('CSV detects the separator before header inference and preserves delimiter controls', async () => {
  const regional = '\uFEFF"Garden; permit";12,50;Local\r\nHall;15,25;Ordinary\r\nMarket;9,75;Temporary';
  const parsed = await parseFile('regional.csv', Buffer.from(regional), { title: 'Fictional fees' });
  assert.deepEqual(parsed.meta.columns, ['Column 1', 'Column 2', 'Column 3']);
  assert.deepEqual(parsed.meta.rows, [['Garden; permit', '12,50', 'Local'], ['Hall', '15,25', 'Ordinary'], ['Market', '9,75', 'Temporary']]);
  const tied = await parseFile('ambiguous.csv', Buffer.from('A,B;C\nx,y;z'), { title: 'Fictional data' });
  assert.deepEqual(tied.meta.columns, ['A', 'B;C']);
  const tsv = await parseFile('fees.tsv', Buffer.from('Garden; permit\t19\nHall\t25\nMarket\t15'), { title: 'Fictional data' });
  assert.deepEqual(tsv.meta.columns, generic);
  assert.deepEqual(tsv.meta.rows[0], ['Garden; permit', '19']);
});
