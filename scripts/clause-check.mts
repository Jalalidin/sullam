// Clause numbers (issue 452). A Word file's automatic numbering is read from the file, so a passage
// carries the number a person sees (1.1, 1.1(a), Article 5, Schedule 1). Typed numbers, including
// المادة with Latin or Arabic-Indic digits, get the same label. "clause 9.3" resolves, a missing
// clause stays unresolved, and a defined term comes back with the clause that uses it. The clause
// stays behind the document's class. Markdown, PDF and unnumbered Word keep the labels they have.
//
//   node --import tsx scripts/clause-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';
import { buildZip } from './fixtures.mts';
import { pdf } from './pdf-fixture.mts';

const k = await bootKit();
const ingestMod = await import('../server/kb/ingest.ts');
const { parseFile, ingest } = ingestMod;
const { expand } = await import('../server/kb/lexicon.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');
const { registerKnowledgeTools } = await import('../server/kb/tools.ts');
const { invalidate } = await import('../server/kb/store.ts');
if (!getTool('read_source')) registerKnowledgeTools();

type Chunk = { label: string; heading?: string | null; section?: string | null; text: string };
type Clause = { number?: string; parent?: string | null; text?: string };
type Defn = { term?: string; definition?: string; clause?: string };
type Ref = { mention?: string; to?: string | null };
type Index = { clauses?: Clause[]; definitions?: Defn[]; references?: Ref[] };

const answerOf = (parsed: { chunks: Chunk[]; meta?: Record<string, unknown> }, q: string) => {
  const fn = (ingestMod as { clauseAnswer?: (p: unknown, q: string) => string }).clauseAnswer;
  return typeof fn === 'function' ? fn(parsed, q) : '';
};
const indexOf = (parsed: { meta?: Record<string, unknown> }): Index | null => (parsed.meta?.clauses as Index) || null;

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const TYPES =
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '</Types>';
const ROOT =
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';
const DOC_RELS =
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rIdSt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
  '</Relationships>';
const STYLES =
  `<?xml version="1.0"?><w:styles ${NS}>` +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>' +
  '</w:styles>';

const lvl = (ilvl: number, fmt: string, text: string, start = 1) =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="${start}"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const NUMBERING =
  `<?xml version="1.0"?><w:numbering ${NS}>` +
  `<w:abstractNum w:abstractNumId="0">${lvl(0, 'decimal', '%1')}${lvl(1, 'decimal', '%1.%2')}${lvl(2, 'lowerLetter', '%1.%2(%3)')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1">${lvl(0, 'decimal', 'Article %1')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="2">${lvl(0, 'decimal', 'Schedule %1')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="3">${lvl(0, 'decimal', '%1')}${lvl(1, 'decimal', '%1.%2')}</w:abstractNum>` +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>' +
  '<w:num w:numId="4"><w:abstractNumId w:val="3"/>' +
  '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride>' +
  '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="3"/></w:lvlOverride></w:num>' +
  '</w:numbering>';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function para(text: string, o: { numId?: number; ilvl?: number; style?: string } = {}) {
  const bits = [
    o.style ? `<w:pStyle w:val="${o.style}"/>` : '',
    o.numId ? `<w:numPr><w:ilvl w:val="${o.ilvl ?? 0}"/><w:numId w:val="${o.numId}"/></w:numPr>` : '',
  ].filter(Boolean);
  return `<w:p>${bits.length ? `<w:pPr>${bits.join('')}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}

async function docx(body: string, numbering = true) {
  return buildZip([
    { name: '[Content_Types].xml', body: [TYPES] },
    { name: '_rels/.rels', body: [ROOT] },
    { name: 'word/_rels/document.xml.rels', body: [numbering ? DOC_RELS : DOC_RELS.replace(/<Relationship Id="rIdNum"[^/]*\/>/, '')] },
    { name: 'word/styles.xml', body: [STYLES] },
    ...(numbering ? [{ name: 'word/numbering.xml', body: [NUMBERING] }] : []),
    { name: 'word/document.xml', body: [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`] },
  ]);
}

async function read(name: string, buf: Buffer, lang = 'en') {
  try {
    return await parseFile(name, buf, { lang, title: name });
  } catch (e) {
    return { kind: 'docx' as const, chunks: [] as Chunk[], meta: {} as Record<string, unknown>, error: (e as Error).message };
  }
}
const labels = (p: { chunks: Chunk[] }) => p.chunks.map((c) => c.label);

// ---- what already has a label stays as it is -------------------------------------------------------

const md = await read(
  'fees.md',
  Buffer.from('# Fees\n\nThe stall fee is 40.\n\n4.2 The rule applies to every stall.\n'),
);
k.check(
  'a Markdown file keeps Intro and §4.2',
  JSON.stringify(labels(md)) === JSON.stringify(['Intro', '§4.2']) && md.chunks.some((c) => c.label === '§4.2' && /rule applies to every stall/.test(c.text)),
  labels(md),
);

const plainWord = await read('fees.docx', await docx(para('Fees', { style: 'Heading1' }) + para('The stall fee is 40.'), false));
k.check(
  'a Word file with no numbering part stays one Intro passage',
  labels(plainWord).join('|') === 'Intro' && /stall fee is 40/.test(plainWord.chunks.map((c) => c.text).join('\n')),
  labels(plainWord),
);

const bareList = await read('aisle.docx', await docx(para('Keep the aisle clear.', { numId: 1, ilvl: 0 }), false));
k.check('a numbered paragraph with no numbering part is still read', bareList.chunks.some((c) => /Keep the aisle clear/.test(c.text)), labels(bareList));

const rulePdf = await read('rule.pdf', await pdf([{ text: ['4.2 The rule applies to every stall'] }]));
k.check('a PDF keeps a typed clause as §4.2', rulePdf.chunks.some((c) => /§4\.2/.test(c.label) && /rule applies to every stall/.test(c.text)), labels(rulePdf));

// ---- Word's own numbers -------------------------------------------------------------------------------

const HAND = ['Intro', '1', '1.1', '1.1(a)', '2', '2.1', 'Article 5', 'Schedule 1'];
const levels = await read(
  'levels.docx',
  await docx(
    [
      para('This agreement is made on the first of June.'),
      para('Definitions', { numId: 1, ilvl: 0 }),
      para('"Fee" means the stall charge of 40 dirhams.', { numId: 1, ilvl: 1 }),
      para('The fee is paid yearly.', { numId: 1, ilvl: 2 }),
      para('Liability', { numId: 1, ilvl: 0 }),
      para('The cap is one year of fees.', { numId: 1, ilvl: 1 }),
      para('The city may inspect the stall.', { numId: 2, ilvl: 0 }),
      para('The market map is attached.', { numId: 3, ilvl: 0 }),
    ].join(''),
  ),
);
const by = Object.fromEntries(levels.chunks.map((c) => [c.label, c.text]));
k.check(
  'three numbering levels match the hand list, and only the preamble is Intro',
  JSON.stringify(labels(levels)) === JSON.stringify(HAND) &&
    labels(levels).filter((l) => l === 'Intro').length === 1 &&
    /first of June/.test(by.Intro || '') &&
    /stall charge of 40 dirhams/.test(by['1.1'] || '') &&
    /paid yearly/.test(by['1.1(a)'] || '') &&
    /one year of fees/.test(by['2.1'] || '') &&
    /inspect the stall/.test(by['Article 5'] || '') &&
    /market map/.test(by['Schedule 1'] || ''),
  labels(levels),
);
const tree = indexOf(levels);
const parent = (n: string) => tree?.clauses?.find((c) => c.number === n)?.parent ?? null;
k.check('1.1 sits under 1, and 1.1(a) sits under 1.1', parent('1.1') === '1' && parent('1.1(a)') === '1.1' && parent('Article 5') == null, tree?.clauses);

// ---- Arabic article numbers, both kinds of digit ------------------------------------------------------

const ar = async (title: string) => read('articles.md', Buffer.from(`# ${title}\n\nالرسوم السنوية أربعون درهما.\n`), 'ar');
const latinAr = await ar('المادة (5) الرسوم');
const indicAr = await ar('المادة (٥) الرسوم');
const arLabel = (p: { chunks: Chunk[] }) => p.chunks.find((c) => c.label === 'المادة 5');
k.check(
  'المادة with Latin digits is labelled المادة 5',
  !!arLabel(latinAr) && /أربعون درهما/.test(arLabel(latinAr)?.text || '') && !latinAr.chunks.some((c) => c.label.startsWith('§')),
  labels(latinAr),
);
k.check('Arabic-Indic digits get the same label', !!arLabel(indicAr) && /أربعون درهما/.test(arLabel(indicAr)?.text || ''), labels(indicAr));

const arWord = await read('articles.docx', await docx(para('المادة (٥) الرسوم', { style: 'Heading2' }) + para('الرسوم السنوية أربعون درهما.'), false), 'ar');
k.check('the same article typed in a Word heading gets المادة 5', !!arLabel(arWord), labels(arWord));

// ---- clause 9.3, a missing clause, and a defined term -------------------------------------------------

const FEE = 'The Fee is due within sixty days of a correct invoice.';
const ENDING = "Either party may end this contract on ninety days' notice.";
const FRIDAY = 'The stall must stay open on Fridays.';
const payBody = [
  para('This agreement is made on the first of June.'),
  para('Definitions', { numId: 1, ilvl: 0 }),
  para('"Fee" means the stall charge of 40 dirhams.', { numId: 1, ilvl: 1 }),
  para('Payment', { numId: 4, ilvl: 0 }),
  para(FEE, { numId: 4, ilvl: 1 }),
  para('Payment is subject to clause 9.3. See clause 9.9 and Schedule 1.', { numId: 1, ilvl: 0 }),
  para('The market map is attached.', { numId: 3, ilvl: 0 }),
].join('');
const contract = async (name: string, sentence: string) =>
  read(
    name,
    await docx(
      name === 'pay.docx'
        ? payBody
        : [para('Term', { numId: 4, ilvl: 0 }), para(sentence, { numId: 4, ilvl: 1 })].join(''),
    ),
  );

const pay = await contract('pay.docx', FEE);
const end = await contract('end.docx', ENDING);
const friday = await contract('friday.docx', FRIDAY);
const clause = (p: { chunks: Chunk[] }, n: string) => p.chunks.find((c) => c.label === n);
k.check('clause 9.3 of the payment contract is that sentence', clause(pay, '9.3')?.text.trim() === FEE, labels(pay));
k.check("clause 9.3 of the ending contract is that sentence", clause(end, '9.3')?.text.trim() === ENDING, labels(end));
k.check('clause 9.3 of the Friday contract is that sentence', clause(friday, '9.3')?.text.trim() === FRIDAY, labels(friday));

const payIndex = indexOf(pay);
const mention = (re: RegExp) => payIndex?.references?.find((r) => re.test(r.mention || ''));
k.check(
  'clause 9.3 and Schedule 1 resolve, and clause 9.9 is unresolved',
  mention(/9\.3/)?.to === '9.3' && mention(/Schedule 1/)?.to === 'Schedule 1' && mention(/9\.9/)?.to == null,
  payIndex?.references,
);
k.check(
  'Fee links to the definition in clause 1.1',
  !!payIndex?.definitions?.some((d) => d.term === 'Fee' && /stall charge of 40 dirhams/.test(d.definition || '') && d.clause === '1.1'),
  payIndex?.definitions,
);
k.check(
  'asking what clause 9.3 says returns that sentence and the definition of Fee',
  answerOf(pay, 'What does clause 9.3 say?').includes(FEE) && answerOf(pay, 'What does clause 9.3 say?').includes('stall charge of 40 dirhams'),
  answerOf(pay, 'What does clause 9.3 say?').slice(0, 300),
);
k.check('the same question on the other two contracts returns their own sentence', answerOf(end, 'What does clause 9.3 say?').includes(ENDING) && answerOf(friday, 'What does clause 9.3 say?').includes(FRIDAY));

// ---- the model, and who may see it --------------------------------------------------------------------

const file = path.join(k.dir, 'pay.docx');
fs.writeFileSync(file, await docx(payBody));
const doc = await ingest({
  title: 'Secret payment terms',
  collection: 'Check clauses',
  lang: 'en',
  classification: 'secret',
  acl: [],
  source: 'upload',
  file,
  fileName: 'pay.docx',
  createdBy: 'u_aisha',
});
invalidate();
const seen = await k.raw('u_aisha', 'GET', `/api/library/documents/${doc.id}`);
const hidden = await k.raw('u_noura', 'GET', `/api/library/documents/${doc.id}`);
const seenLabels = ((seen.body?.passages || []) as Chunk[]).map((c) => c.label);
const seenClause = ((seen.body?.clauses?.clauses || seen.body?.passages || []) as { number?: string; label?: string; text?: string }[]).find((c) => c.number === '9.3' || c.label === '9.3');
k.check(
  'the reader who may see the document gets clause 9.3, and the document stays secret',
  seen.status === 200 && seen.body?.document?.classification === 'secret' && !!seenClause?.text?.includes(FEE) && seenLabels.includes('9.3'),
  { status: seen.status, class: seen.body?.document?.classification, labels: seenLabels },
);
k.check(
  'someone without that clearance does not get the sentence',
  hidden.status === 404 && !hidden.text.includes(FEE) && !hidden.text.includes('stall charge of 40 dirhams'),
  hidden.status,
);

const readSource = getTool('read_source')!;
const ctx = (id: string) => ({ user: getUserById(id)!, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: () => 1 });
const asked = await readSource.handler({ doc_id: doc.id, section: '9.3' }, ctx('u_aisha') as any);
const refused = await readSource.handler({ doc_id: doc.id, section: '9.3' }, ctx('u_noura') as any);
k.check(
  'asking the model for clause 9.3 returns the sentence and the definition',
  String(asked.content).includes(FEE) && String(asked.content).includes('stall charge of 40 dirhams'),
  String(asked.content).slice(0, 400),
);
k.check('the model is not given that sentence for someone who cannot see the document', !String(refused.content).includes(FEE) && !String(refused.content).includes('stall charge of 40 dirhams'));

k.check('a search for indemnity also finds تعويض', expand('indemnity').other.includes('تعويض'), expand('indemnity'));

k.done('clause-check');
