// Text recognition (server/kb/ocr.ts, the PDF and image paths in server/kb/ingest.ts, and what a chat
// attachment tells the model in server/attachments/service.ts). Images and PDFs are made here: a picture
// of printed words at several sizes, a scanned page that also carries one line of real text (a footer
// or stamp), a page of ordinary digital text, and a file that mixes them. Runs the built-in engine on
// this machine; offline, no model. Skips itself when the engine is not installed.
// Usage: node --import tsx scripts/ocr-check.mts
import { bootKit } from './kit.mts';
import { pdf } from './pdf-fixture.mts';

const k = await bootKit();
const { tesseractInstalled, saveReadingSettings } = await import('../server/kb/reading.ts');
const { parseFile, noTextReason } = await import('../server/kb/ingest.ts');
const { resetOcr } = await import('../server/kb/ocr.ts');
const { ocrFacts } = await import('../server/attachments/service.ts');
const sharp = (await import('sharp')).default;

const WORDS = ['INVOICE 4821', 'PAYMENT DUE FRIDAY', 'LICENCE RENEWAL FEE'];

/** A white page with the words in black, `long` px on its long side (portrait, A4-like). */
async function picture(long: number, lines = WORDS): Promise<Buffer> {
  const w = Math.round(long / 1.414);
  const size = Math.round(long / 22);
  const text = lines.map((l, i) => `<text x="${Math.round(w * 0.08)}" y="${Math.round(long * 0.2 + i * size * 1.8)}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" fill="#000">${l}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${long}"><rect width="100%" height="100%" fill="#fff"/>${text}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const ctx = { title: 'check', lang: 'en', classification: 'internal' as const, createdBy: 'u_aisha' };
const textOf = (p: any) => p.chunks.map((c: any) => c.text).join('\n');
const found = (s: string) => /4821/.test(s) && /PAYMENT/i.test(s);

// The facts an attachment line gives the model about pages a machine did or did not read (#604).
{
  const facts = ocrFacts({ pages: 40, ocr: { engine: 'Tesseract (this server)', confidence: 93, pages: [1, 2, 3], notRead: [31, 32, 33, 34, 35, 36, 37, 38, 39, 40], failed: [{ page: 7, reason: 'x' }], lowConfidence: [4, 5, 9] } });
  k.check('the attachment line names the pages not read, the page that failed and the pages hard to read', /pages 31–40 were not read \(over the page limit\)/.test(facts) && /page 7 could not be read/.test(facts) && /pages 4, 5 and 9 were hard to read/.test(facts), facts);
  const plain = ocrFacts({ pages: 2, ocr: { engine: 'Tesseract (this server)', confidence: 90, pages: [1, 2], notRead: [], failed: [], lowConfidence: [] } });
  k.check('a fully read scan adds nothing about unread pages', plain === '', plain);
  const off = ocrFacts({ pages: 3, ocr: { off: true, pages: [], notRead: [1, 3] } });
  k.check('with recognition switched off, the line says which scanned pages were not read', /pages 1 and 3 are scans and were not read \(text recognition is switched off\)/.test(off), off);
  const img = ocrFacts({ ocr: { failed: 'Expected positive integer for height' } });
  k.check('an image whose text could not be read says so', /the text in this picture could not be read/.test(img), img);
}

// A recognition error is not described as an unclear scan (#772).
{
  const err = noTextReason('pdf', { pages: [], failed: [{ page: 1, reason: 'The text recognition engine is not installed on this server.' }] });
  k.check('a PDF whose pages failed to be read gives the error, not advice about the scan', !/clear and upright/.test(err) && /could not be read/.test(err) && /not installed/.test(err), err);
  k.check('a PDF with nothing on it keeps the advice about the scan', /clear and upright/.test(noTextReason('pdf', { pages: [], failed: [] })));
}

if (!tesseractInstalled()) {
  k.skip('the image and scan checks', 'text recognition is not installed here');
  k.done('ocr-check');
}
saveReadingSettings({ ocr: 'builtin', ocrLangs: ['eng'] });
await resetOcr();

// 1. Pictures of every size are read (#772): under 1,000 px they are enlarged, over 3,508 px reduced.
for (const long of [600, 900, 1000, 1500, 4000]) {
  const p = await parseFile(`photo-${long}.png`, await picture(long), ctx);
  const ocr = p.meta.ocr || {};
  k.check(`a ${long} px picture of printed words is read`, found(textOf(p)) && !ocr.failed, { ocr, text: textOf(p).slice(0, 200) });
}

// 2. A scan that carries one line of real text (#603) is still read as a scan, and keeps the line.
const footer = 'Ministry of Example - Document Control - Page 1 of 1 - Rev 3';
const scanPage = await picture(1754);
{
  const p = await parseFile('stamped-scan.pdf', await pdf([{ image: scanPage, text: [footer] }]), ctx);
  const t = textOf(p);
  k.check('a scanned page with a footer line is read by text recognition', found(t) && JSON.stringify(p.meta.ocr?.pages) === '[1]', { ocr: p.meta.ocr, text: t.slice(0, 300) });
  k.check('the footer line is kept beside what was read from the picture', t.includes(footer));
  k.check('the page is marked as a scan with a line of text on it', JSON.stringify(p.meta.ocr?.stamped) === '[1]', p.meta.ocr);
}

// 3. An ordinary digital page is not sent to text recognition, whether it holds a lot of text or a little.
{
  const long = Array.from({ length: 30 }, (_, i) => `Clause ${i + 1}. The licence holder shall renew the licence before it expires and pay the fee.`);
  const p = await parseFile('digital.pdf', await pdf([{ text: long }, { text: ['Annual report 2026 - Licensing Section - final version'] }]), ctx);
  k.check('digital pages are not read by text recognition', !p.meta.ocr, p.meta.ocr);
}

// 4. A file that mixes them is read page by page: only the scans go to text recognition.
{
  const digital = (n: number) => ({ text: Array.from({ length: 20 }, (_, i) => `Page ${n} line ${i + 1}: the office opens at eight and closes at two on working days.`) });
  const p = await parseFile('mixed.pdf', await pdf([digital(1), { image: scanPage, text: [footer] }, digital(3), digital(4), { image: scanPage }]), ctx);
  const ocr = p.meta.ocr || {};
  const labels = p.chunks.filter((c: any) => /OCR/.test(c.label)).map((c: any) => c.page);
  k.check('in a mixed file only the two scanned pages are read, with their page labels', JSON.stringify(ocr.pages) === '[2,5]' && JSON.stringify([...new Set(labels)]) === '[2,5]', { ocr, labels });
}

// 5. Pages over the limit are listed as not read.
{
  saveReadingSettings({ maxPages: 1 });
  const p = await parseFile('long-scan.pdf', await pdf([{ image: scanPage }, { image: scanPage }, { image: scanPage }]), ctx);
  k.check('scanned pages past the limit are listed as not read', JSON.stringify(p.meta.ocr?.pages) === '[1]' && JSON.stringify(p.meta.ocr?.notRead) === '[2,3]', p.meta.ocr);
  saveReadingSettings({ maxPages: 30 });
}

await resetOcr();
k.done('ocr-check');
