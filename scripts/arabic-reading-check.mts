// Reading Arabic documents (issues 215, 216 and 225): the text layer of Arabic PDFs (server/kb/pdftext.ts)
// and figures in Arabic scans (server/kb/figures.ts, server/kb/ocr.ts), against fixtures with invented
// text in scripts/fixtures:
//
//   arabic-letter-libreoffice.pdf       a letter made by Sullam's Word maker, saved as PDF by LibreOffice
//   arabic-letter-chrome.pdf            the same letter as a web page, printed to PDF by Chrome
//   arabic-notice-scan.png              a scanned notice with its figures in Arabic-Indic digits
//   arabic-notice-scan-latin-digits.png the same notice with Latin digits
//
// Prints the character, word and digit error rate of each fixture for each way of reading it, then checks
// the repaired text, search, that English pages read exactly as before, and that no figure read from a
// scan is wrong without being marked. Offline, no model; the scan checks skip themselves when the built-in
// text recognition is not installed. Usage: node --import tsx scripts/arabic-reading-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';
import { pdf } from './pdf-fixture.mts';

const k = await bootKit();
const { getDocumentProxy } = await import('unpdf');
const { pageText, joinItems, ligatureRepairs, foldPresentationForms } = await import('../server/kb/pdftext.ts');
const { parseFile, ingest } = await import('../server/kb/ingest.ts');
const { tesseractInstalled, saveReadingSettings } = await import('../server/kb/reading.ts');
const { resetOcr } = await import('../server/kb/ocr.ts');
const { figureDoubt, UNSURE_NOTE } = await import('../server/kb/figures.ts');
const { ocrFacts } = await import('../server/attachments/service.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');
const { registerKnowledgeTools } = await import('../server/kb/tools.ts');
const { invalidate } = await import('../server/kb/store.ts');
if (!getTool('search_knowledge')) registerKnowledgeTools();

const fixture = (name: string) => path.join('scripts', 'fixtures', name);

// ---- error rates -----------------------------------------------------------------------------------

function distance<T>(a: T[], b: T[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const unmark = (s: string) => s.replace(/\[unsure: ([^\]]*)\]/g, '$1');
const latin = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٬/g, ',').replace(/٫/g, '.');
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const pct = (n: number) => `${(n * 100).toFixed(1).padStart(5)}%`;

/** Character, word and digit error rates of `got` against `want`; the digit rate counts figures not read exactly. */
function rates(got: string, want: string, figures: string[]) {
  const g = unmark(got).replace(/\s+/g, ' ').trim();
  const w = want.replace(/\s+/g, ' ').trim();
  const have = new Set(words(latin(g)));
  return {
    cer: distance([...g], [...w]) / [...w].length,
    wer: distance(words(g), words(w)) / words(w).length,
    der: figures.filter((f) => !have.has(latin(f))).length / figures.length,
  };
}
const table: string[] = [];
const row = (fixtureName: string, engine: string, r: ReturnType<typeof rates>) => table.push(`  ${fixtureName.padEnd(36)} ${engine.padEnd(28)} ${pct(r.cer)} ${pct(r.wer)} ${pct(r.der)}`);

// ---- 1. the repair, word by word (at least ten words with lam-alef) -----------------------------------

/** A word's glyphs as a font draws them, left to right: lam before any alef is one glyph of two letters. */
const glyphsOf = (word: string) => {
  const units: string[] = [];
  for (let i = 0; i < word.length; i++) {
    if (word[i] === 'ل' && /[اأإآ]/.test(word[i + 1] || '')) units.push(word.slice(i, ++i + 1));
    else units.push(word[i]);
  }
  return units.reverse();
};
/** What pdf.js makes of those glyphs: the drawn letters reversed one by one. */
const asPdfjs = (word: string) => [...glyphsOf(word).join('')].reverse().join('');
{
  const LAM_ALEF = ['الأحمد', 'الاحترام', 'الأول', 'الإخلاء', 'الإسعافات', 'السلامة', 'اللائحة', 'إعلامكم', 'خلال', 'لا', 'إلا', 'الآن', 'العلاقة', 'ملاحظة', 'صلاحية', 'بلاغ', 'ثلاثة'];
  const repairs = ligatureRepairs(LAM_ALEF.map(glyphsOf));
  const wrong = LAM_ALEF.filter((w) => asPdfjs(w) === w || repairs.get(asPdfjs(w)) !== w);
  k.check(`each of ${LAM_ALEF.length} words with lam-alef is put back from what pdf.js reads (األحمد → الأحمد)`, wrong.length === 0, { wrong, sample: asPdfjs('الأحمد') });
  const plain = ['سالم', 'عالم', 'الرسوم', 'إلى', 'المالية'];
  const withPlain = ligatureRepairs([...LAM_ALEF, ...plain].map(glyphsOf));
  k.check('words without the ligature are never rewritten', plain.every((w) => !withPlain.has(w)), [...withPlain.keys()].filter((key) => plain.includes(key)));
  // سلام is read as سالم; with the real word سالم on the same page, neither is touched.
  const both = ligatureRepairs(['سلام', 'سالم'].map(glyphsOf));
  k.check('a damaged word that is also a real word on the page is left alone', !both.has('سالم'), [...both]);
  k.check('presentation forms become letters, and Persian shapes of yeh and heh are Arabic on an Arabic page', foldPresentationForms('ﺍﻟﺘﺎﺭﯾﺦ ﺩﺭﮬﻢ ﻻ') === 'التاريخ درهم لا', foldPresentationForms('ﺍﻟﺘﺎﺭﯾﺦ ﺩﺭﮬﻢ ﻻ'));
  k.check('on a page with Persian letters, the Persian shapes stay Persian', foldPresentationForms('ﭘﯾﺶ') === 'پیش', foldPresentationForms('ﭘﯾﺶ'));
}

// ---- 2. the two letter PDFs ---------------------------------------------------------------------------

const LETTER = [
  'خطاب رسمي',
  'الرقم: 2026/1234 — التاريخ: 2026/12/10',
  'السيد أحمد الأحمد المحترم،',
  'تحية طيبة وبعد، نود إعلامكم بأن المبلغ المستحق هو 12,500.75 درهم (AED) وفق اللائحة.',
  'يرجى الاطلاع على ملاحظة السلامة وإعلان الإخلاء خلال ثلاثة أيام، مع استلام بلاغ الإسعافات الأولية الآن.',
  'صلاحية التصريح لا تتجاوز سنة واحدة، ولا يجوز التجديد إلا بعد التحقق من العلاقة مع المهندس سالم.',
  'مع الاحترام والتقدير.',
];
const LETTER_FIGURES = ['2026/1234', '2026/12/10', '12,500.75'];

async function pagesOf(buf: Buffer) {
  const doc = await getDocumentProxy(new Uint8Array(buf));
  const out: { repaired: string; joined: string }[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const joined = joinItems((await page.getTextContent()).items as any[]);
    out.push({ repaired: await pageText(page), joined });
  }
  await doc.loadingTask.destroy();
  return out;
}

for (const name of ['arabic-letter-libreoffice.pdf', 'arabic-letter-chrome.pdf']) {
  const [page] = await pagesOf(fs.readFileSync(fixture(name)));
  row(name, 'text layer as pdf.js joins it', rates(page.joined, LETTER.join('\n'), LETTER_FIGURES));
  row(name, 'text layer, repaired', rates(page.repaired, LETTER.join('\n'), LETTER_FIGURES));
  const lines = page.repaired.split('\n');
  const missing = LETTER.filter((l) => !lines.includes(l));
  k.check(`${name}: every line reads word for word, with its spaces, punctuation and lam-alef`, missing.length === 0, { missing, got: page.repaired });
  k.check(`${name}: no word keeps a swapped lam-alef (األ اال اإل اآل)`, !/(^|[\s،.])ا[اأإآ]ل/.test(page.repaired), page.repaired);
  const p = await parseFile(name, fs.readFileSync(fixture(name)), { lang: 'ar', title: 'خطاب رسمي' } as any);
  k.check(`${name}: the Library reader gives the repaired text`, p.chunks.map((c: any) => c.text).join('\n').includes('الأحمد المحترم'), p.chunks.map((c: any) => c.text));
}

// A search for the real words finds the letter (0 results before: the passage held األحمد and االحترام).
{
  const user = getUserById('u_noura')!;
  const dir = fs.mkdtempSync(path.join(k.dir, 'arabic-reading-'));
  const file = path.join(dir, 'arabic-letter.pdf');
  fs.copyFileSync(fixture('arabic-letter-libreoffice.pdf'), file);
  const d = await ingest({ title: 'Letter check', collection: 'Arabic letters', lang: 'ar', classification: 'internal', acl: [], source: 'upload', file, fileName: 'arabic-letter.pdf', createdBy: user.id } as any);
  invalidate();
  const tool = getTool('search_knowledge')!;
  for (const q of ['الأحمد', 'الاحترام', 'الإخلاء', 'السلامة']) {
    const cites: any[] = [];
    const r: any = await tool.handler({ query: q, collection: 'Arabic letters' }, { user, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: (c: any) => cites.push(c) } as any);
    k.check(`a search for «${q}» finds the letter`, cites.some((c) => c.docId === d.id), String(r.content).slice(0, 300));
  }
}

// ---- 3. pages without Arabic read exactly as before ---------------------------------------------------
{
  const english = await pdf([
    { text: ['Licence Renewal Regulation', 'Article 1. The holder shall renew the licence (form LR-2) before it expires.', 'The fee is AED 1,250.00 payable within 30 days.'] },
    { text: Array.from({ length: 25 }, (_, i) => `Line ${i + 1}: the office opens at eight and closes at two on working days.`) },
  ]);
  const same: boolean[] = [];
  for (const buf of [english, fs.readFileSync(fixture('mixed-scan.pdf'))]) for (const pg of await pagesOf(buf)) same.push(pg.repaired === pg.joined);
  k.check(`pages without Arabic read byte for byte as before (${same.length} pages)`, same.length > 2 && same.every(Boolean), same);
}

// ---- 4. figures in scans --------------------------------------------------------------------------------

k.check('a figure scored low by the engine is doubtful, one scored high is not', figureDoubt('451717', 55, true) && !figureDoubt('457213', 93, true));
k.check('a figure mixing Latin and Arabic-Indic digits is doubtful whatever its score', figureDoubt('١766086', 95, true));
k.check('a short Latin word scored low in an Arabic line is doubtful (٣٠ read as "To"); in an English line it is not', figureDoubt('To', 44, true) && !figureDoubt('To', 44, false) && !figureDoubt('AED', 96, true));
{
  const facts = ocrFacts({ ocr: { engine: 'Tesseract (this server)', confidence: 81, unsure: [{ text: '451717', line: 'x' }], unsureCount: 7 } });
  k.check('the attachment line tells the model how many figures may be misread', /7 figures in it may be misread and are marked \[unsure: …\]/.test(facts), facts);
}

const NOTICE = (digits: (s: string) => string) => [
  'إشعار تجديد الترخيص',
  `رقم الترخيص التجاري ${digits('457213')}`,
  `الرسوم ${digits('12,500')} درهم تدفع خلال ${digits('30')} يوما`,
  `التاريخ ${digits('31/12/2026')} الموافق ${digits('1448/06/20')}`,
  `رسوم الكشك ${digits('615')} درهم والمبلغ ${digits('1,200')} درهم`,
  'Invoice INV-2026-0417 total AED 12,500.00',
];
const NOTICE_FIGURES = ['457213', '12,500', '30', '31/12/2026', '1448/06/20', '615', '1,200', 'INV-2026-0417', '12,500.00'];
const indic = (s: string) => s.replace(/[0-9]/g, (d) => String.fromCharCode(0x660 + Number(d))).replace(/,/g, '٬');

if (!tesseractInstalled()) {
  k.skip('the scan checks', 'text recognition is not installed here');
} else {
  saveReadingSettings({ ocr: 'builtin', ocrLangs: ['ara', 'eng'] });
  await resetOcr();
  const ctx = { title: 'إشعار', lang: 'ar', classification: 'internal' as const, createdBy: 'u_aisha' };
  const ocrText = (p: any) => p.chunks.filter((c: any) => /OCR|النص في الصورة|Text in the image/.test(c.label)).map((c: any) => c.text).join('\n');

  // Arabic-Indic digits: the engine misreads them at a high page score; each must be marked, none passed as read.
  const scan = await parseFile('arabic-notice-scan.png', fs.readFileSync(fixture('arabic-notice-scan.png')), ctx as any);
  const scanText = ocrText(scan);
  row('arabic-notice-scan.png', 'built-in text recognition', rates(scanText, NOTICE(indic).join('\n'), NOTICE_FIGURES.map((f, i) => (i < 7 ? indic(f) : f))));
  const truth = new Set(NOTICE_FIGURES.flatMap((f) => [latin(f), latin(indic(f))]));
  const silent = words(scanText.replace(/\[unsure: [^\]]*\]/g, ' ')).filter((w) => /[0-9٠-٩]/.test(w) && !truth.has(latin(w.replace(/[.،,]$/, ''))));
  k.check('no figure read wrong from the Arabic-Indic scan is passed as read: each is marked [unsure: …]', silent.length === 0, { silent, text: scanText });
  k.check('the scan lists at least three figures as unsure, with the line each is on', (scan.meta.ocr?.unsureCount || 0) >= 3 && scan.meta.ocr.unsure.every((u: any) => u.text && u.line.includes(`[unsure: ${u.text}]`)), scan.meta.ocr);
  k.check('the Latin figures on the same page are read right and not marked', /INV-2026-0417/.test(scanText) && /AED 12,500\.00/.test(scanText) && !/\[unsure: (INV|12,500\.00)/.test(scanText), scanText);

  // The same notice in Latin digits is read right and says nothing.
  const clean = await parseFile('arabic-notice-scan-latin-digits.png', fs.readFileSync(fixture('arabic-notice-scan-latin-digits.png')), ctx as any);
  const cleanText = ocrText(clean);
  row('arabic-notice-scan-latin-digits.png', 'built-in text recognition', rates(cleanText, NOTICE((s) => s).join('\n'), NOTICE_FIGURES));
  k.check('a clean scan with every figure read right shows no warning', !/\[unsure:/.test(cleanText) && !clean.meta.ocr?.unsure && !clean.meta.ocr?.unsureCount, { ocr: clean.meta.ocr, text: cleanText });

  // In a scanned PDF the figures carry their page, and the Library tool tells the model what the mark means.
  const sharp = (await import('sharp')).default;
  const page = await sharp(fs.readFileSync(fixture('arabic-notice-scan.png'))).extend({ bottom: 854, background: '#fff' }).png().toBuffer();
  const scanned = await pdf([{ text: Array.from({ length: 4 }, (_, i) => `Cover page line ${i + 1} of the renewal file, read as ordinary text.`) }, { image: page }]);
  const sp = await parseFile('notice.pdf', scanned, ctx as any);
  k.check('in a scanned PDF each unsure figure names its page', (sp.meta.ocr?.unsure || []).length >= 3 && sp.meta.ocr.unsure.every((u: any) => u.page === 2), sp.meta.ocr);

  const user = getUserById('u_noura')!;
  const dir = fs.mkdtempSync(path.join(k.dir, 'arabic-scan-'));
  const file = path.join(dir, 'notice.pdf');
  fs.writeFileSync(file, scanned);
  await ingest({ title: 'Notice check', collection: 'Arabic scans', lang: 'ar', classification: 'internal', acl: [], source: 'upload', file, fileName: 'notice.pdf', createdBy: user.id } as any);
  invalidate();
  const r: any = await getTool('search_knowledge')!.handler({ query: 'رسوم الكشك', collection: 'Arabic scans' }, { user, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: () => {} } as any);
  k.check('a Library answer built on a marked figure is told to say the figure is unsure', String(r.content).includes('[unsure: ') && String(r.content).includes(UNSURE_NOTE), String(r.content).slice(0, 600));
  await resetOcr();
}

console.log(`\n  ${'fixture'.padEnd(36)} ${'read by'.padEnd(28)} ${'chars'.padStart(6)} ${'words'.padStart(6)} ${'digits'.padStart(6)}  (error rates)\n${table.join('\n')}\n`);
k.done('arabic-reading-check');
