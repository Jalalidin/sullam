// Numbers inside Arabic text (issue 219, issue 738, issue 802, issue 209): a date, a phone, an Emirates ID
// or any other run of digits keeps the order it was written in, in a Word file Sullam makes and in an
// answer. A mostly Arabic file runs right to left, including a line that is mostly a Latin name, and Arabic
// text names an Arabic font. An English file stays left to right. Offline, no model.
// Usage: node --import tsx scripts/arabic-numbers-check.mts
import fs from 'node:fs';
import JSZip from 'jszip';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { makeFile } = await import('../server/create/make.ts');
const { makeDocx } = await import('../server/create/docx.ts');

const FSI = '\u2068';
const PDI = '\u2069';
const LRO = '\u202D';
const PDF = '\u202C';
const fsi = (s: string) => `${FSI}${s}${PDI}`;
const lro = (s: string) => `${LRO}${s}${PDF}`;

const part = async (buf: Buffer, name: string) => (await JSZip.loadAsync(buf)).file(name)!.async('string');
const paras = (xml: string) => [...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
const paraWith = (xml: string, needle: string) => paras(xml).find((p) => p.includes(needle));
const sect = (xml: string) => xml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/)?.[0] ?? '';

const LETTER = `# رسالة موافقة

التاريخ 2026-12-11، والموافق 1447-06-15، وبالأرقام ١٤٤٧-٠٦-١٥.

السيد/ Ahmed Al Mansoori المحترم،

الموضوع: تجديد الرخصة L-4471 لشركة Blue Wave Trading LLC.

نفيدكم بالموافقة على الطلب بمبلغ AED 1,250.00، والفاتورة INV-2026-0042، والمرجع 2026/1234، والمجموع 12,500.75.

| البند | المبلغ |
| --- | --- |
| رسم الترخيص | AED 1,250 |
| غرامة التأخير | AED 300 |

للتواصل هاتف: +971-4-123-4567 أو الجوال 050 123 4567 أو الخط الأرضي 04 123 4567 أو المختصر 800-5000.

والجوال الدولي +971 50 123 4567، ورقم الهوية 784-1990-1234567-1.

يمكن الاتصال على (050 123 4567) خلال ساعات الدوام.

Reference only.

\`\`\`
KEEP-2026-12-11
\`\`\`
`;

const letter = await makeFile({ name: 'Approval letter.docx', content: LETTER });
const xml = await part(letter.buf, 'word/document.xml');
const styles = await part(letter.buf, 'word/styles.xml');

const isolated = (token: string) => xml.includes(fsi(token));
k.check('a Gregorian date inside Arabic text keeps its order', isolated('2026-12-11'));
k.check('a Hijri date written with Western digits keeps its order', isolated('1447-06-15'));
k.check('a Hijri date written with Arabic-Indic digits keeps its order', xml.includes(lro('١٤٤٧-٠٦-١٥')) && !xml.includes(fsi('١٤٤٧-٠٦-١٥')));
k.check('a landline keeps its plus inside the number', isolated('+971-4-123-4567'));
k.check('a mobile written with spaces keeps its order', isolated('+971 50 123 4567'));
k.check('a local mobile written in groups keeps its order', isolated('050 123 4567'));
k.check('a city number written in groups keeps its order', isolated('04 123 4567'));
k.check('a short number at the end of a sentence keeps its order, and the stop stays outside it', xml.includes(`${fsi('800-5000')}.`));
k.check('an Emirates ID keeps its order', isolated('784-1990-1234567-1'));
k.check('brackets around a phone stay outside it, so they still mirror', xml.includes(`(${fsi('050 123 4567')})`));
k.check('an amount with a comma and a decimal point keeps its order', isolated('12,500.75'));
k.check('an invoice number keeps its order', isolated('INV-2026-0042'));
k.check('a reference written with slashes keeps its order', isolated('2026/1234'));
k.check('an English name of several words stays one phrase', isolated('Blue Wave Trading LLC') && !xml.includes(fsi('Blue')));
k.check('an amount with a currency code stays one phrase', isolated('AED 1,250.00'));

const recipient = paraWith(xml, 'Ahmed Al Mansoori');
k.check('the recipient line, mostly a Latin name, runs right to left', !!recipient?.includes('<w:bidi/>'), recipient?.slice(0, 240));
const fee = paras(xml).find((p) => p.includes('AED 1,250') && !p.includes('1,250.00'));
const fine = paras(xml).find((p) => p.includes('AED 300') && !p.includes('1,250'));
k.check('an amount cell in an Arabic table runs right to left', !!fee?.includes('<w:bidi/>') && !fee?.includes('1,250.00'), fee?.slice(0, 240));
k.check('the other amount cell runs right to left too', !!fine?.includes('<w:bidi/>'), fine?.slice(0, 200));
k.check("an Arabic document's section runs right to left", sect(xml).includes('<w:bidi/>'));
k.check('Arabic text names an Arabic font, and its language is ar-AE', /w:cs="Geeza Pro"/.test(styles) && /w:bidi="ar-AE"/.test(styles) && !/w:cs="Arial"/.test(styles));
k.check('a date inside a code block is left as written', xml.includes('KEEP-2026-12-11') && !xml.includes(fsi('KEEP-2026-12-11')));
const englishLine = paraWith(xml, 'Reference only');
k.check('an English line in an Arabic letter follows the letter', !!englishLine?.includes('<w:bidi/>'), englishLine?.slice(0, 240));

{
  const en = await makeFile({ name: 'Note.docx', content: '# Note\n\nMeet on 2026-12-11 at 8:00.\n' });
  const body = await part(en.buf, 'word/document.xml');
  k.check('an English document stays left to right, and its date is not wrapped', !sect(body).includes('<w:bidi/>') && !body.includes('<w:bidi/>') && !body.includes(FSI) && body.includes('2026-12-11'));
}

{
  const mixed = await makeFile({ name: 'Trip.docx', content: '# Trip to Al Ain\n\nLeave at 8:00. Lunch is at the top, then a walk down. Bring water.\n\nخطة الرحلة بتاريخ 2026-12-11 إلى العين.\n' });
  const body = await part(mixed.buf, 'word/document.xml');
  const en = paraWith(body, 'Leave at');
  const ar = paraWith(body, 'خطة الرحلة');
  k.check('an Arabic paragraph in an English document still runs right to left, and the English one does not', !!ar?.includes('<w:bidi/>') && !en?.includes('<w:bidi/>'), { en: en?.slice(0, 160), ar: ar?.slice(0, 200) });
  k.check('the date in that Arabic paragraph keeps its order', !!ar?.includes(fsi('2026-12-11')));
}

{
  const buf = await makeDocx('الإصدار ⁨1⁩ من النظام.', { title: 'Record', rtl: true });
  const body = await part(buf, 'word/document.xml');
  k.check('a number already kept in its own order is not wrapped again', body.includes('الإصدار ⁨1⁩') && !body.includes(`${FSI}${FSI}`) && !body.includes(`${LRO}${FSI}`));
}

let isolateRuns: ((s: string) => string) | null = null;
try {
  isolateRuns = (await import('../server/create/bidi.ts')).isolateRuns;
} catch {
  isolateRuns = null;
}
const seen = (token: string, kind: 'fsi' | 'lro' = 'fsi') => !!isolateRuns && isolateRuns(`قبل ${token} بعد`).includes(kind === 'lro' ? lro(token) : fsi(token));
k.check('the same rule keeps a date in an answer', seen('2026-12-11'));
k.check('and an Arabic-Indic date, with an override rather than an isolate', seen('١٤٤٧-٠٦-١٥', 'lro') && !!isolateRuns && !isolateRuns('قبل ١٤٤٧-٠٦-١٥ بعد').includes(fsi('١٤٤٧-٠٦-١٥')));
k.check('and leaves the brackets of a phone outside it', !!isolateRuns && isolateRuns('هاتف (050 123 4567)').includes(`(${fsi('050 123 4567')})`));
k.check('and keeps both brackets of a clause number inside it', !!isolateRuns && isolateRuns('المادة 25(2)').includes(fsi('25(2)')));
k.check('and keeps an English name of several words as one phrase', !!isolateRuns && isolateRuns('شركة Blue Wave Trading LLC المحدودة').includes(fsi('Blue Wave Trading LLC')));
k.check('and keeps the plus of a phone inside it', seen('+971-4-123-4567'));
k.check('and leaves text that is already isolated as it is', !!isolateRuns && isolateRuns('الإصدار ⁨1⁩') === 'الإصدار ⁨1⁩');
k.check('and leaves Arabic with no number as it is', !!isolateRuns && isolateRuns('ملاحظة قصيرة.') === 'ملاحظة قصيرة.');

const md = fs.readFileSync(new URL('../web/ui/markdown.tsx', import.meta.url), 'utf8');
k.check('an answer isolates numbers with that rule', md.includes('isolateRuns('));
k.check('each paragraph, heading, list item and table cell has its own direction and language', md.includes('function markAnswerDirection') && md.includes("setAttribute('dir', 'auto')") && md.includes("setAttribute('lang'"));

k.done('arabic-numbers');
