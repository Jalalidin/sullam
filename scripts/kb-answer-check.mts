// What the model reads from a Library search (search_knowledge and read_source in server/kb/tools.ts,
// the passage window in server/kb/text.ts and the per-document places in server/kb/search.ts). The
// documents are made here: a regulation of 14 short articles (two to a passage), an Arabic one of 30
// articles (four to a passage), one long Arabic paragraph, and five short documents on one subject.
// Checks that the text the model receives holds the article that matched, that a cut passage says so,
// that the citation shows the matching words, and how many passages one document may take.
// Built-in search only; offline, no model. Usage: node --import tsx scripts/kb-answer-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { ingest } = await import('../server/kb/ingest.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');
const { registerKnowledgeTools } = await import('../server/kb/tools.ts');
const { invalidate } = await import('../server/kb/store.ts');
if (!getTool('search_knowledge')) registerKnowledgeTools();

const user = getUserById('u_noura')!;
const dir = fs.mkdtempSync(path.join(k.dir, 'kb-answer-'));

async function add(name: string, title: string, collection: string, text: string, lang: string) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  const d = await ingest({ title, collection, lang, classification: 'internal', acl: [], source: 'upload', file, fileName: name, createdBy: user.id });
  invalidate();
  return d;
}

// 14 articles of about 520 characters: two fit in one passage, so every second article's fee sits
// past the first 700 characters of its passage.
const FILL =
  'An applicant shall submit the form through the service centre together with the trade register extract, a copy ' +
  'of the lease and proof of insurance valid for the full licence period. Incomplete applications are returned within ' +
  'five working days with a written list of the missing items, and the period for a decision starts again on resubmission.';
const article = (n: number) => `Article ${n}. Licences of category ${n}\n${FILL} The renewal fee for category ${n} is AED ${n * 250}.`;
const reg = await add('renewal-regulation.txt', 'Licence Renewal Regulation', 'Check regulations', Array.from({ length: 14 }, (_, i) => article(i + 1)).join('\n\n'), 'en');

// 30 Arabic articles of about 250 characters, four to a passage.
const AR_FILL = 'يقدم الطلب إلى مركز الخدمة مرفقا به صورة السجل التجاري وعقد الإيجار وشهادة التأمين السارية طوال مدة الترخيص، ويعاد الطلب الناقص خلال خمسة أيام عمل مع بيان مكتوب بالنواقص';
const code = (n: number) => `رمز البند ${1000 + n * 7}`;
const arArticle = (n: number) => `المادة ${n}\n${AR_FILL}، وتحفظ نسخة منه في ملف المنشأة. ${code(n)}.`;
const arReg = await add('arabic-regulation.txt', 'لائحة التراخيص', 'Check Arabic', Array.from({ length: 30 }, (_, i) => arArticle(i + 1)).join('\n\n'), 'ar');

// One unbroken Arabic paragraph of about 2,400 characters whose last sentence holds the answer.
const longPara = `${Array.from({ length: 9 }, () => AR_FILL + '، ويجوز للجهة المختصة طلب مستندات إضافية عند الحاجة').join('، ')}. الرسوم النهائية للتجديد هي 4750 درهما.`;
const longDoc = await add('arabic-long.txt', 'تعميم الرسوم', 'Check long', longPara, 'ar');

// Five short documents on one subject, three passages each.
const MOOR = (d: number, p: number) =>
  `Harbour mooring permit, part ${p} of notice ${d}. A vessel may stay at a public berth only with a valid harbour mooring permit shown at the bow. ` +
  'The harbour master may move a vessel without notice in bad weather, and the owner bears the towing cost. ' +
  'Permits are issued for one season and lapse when the vessel changes hands; the new owner applies again with the bill of sale. '.repeat(3);
for (let d = 1; d <= 5; d++) await add(`moorings-${d}.txt`, `Mooring notice ${d}`, 'Check moorings', [1, 2, 3].map((p) => MOOR(d, p)).join('\n\n'), 'en');

const tool = getTool('search_knowledge')!;
const read = getTool('read_source')!;
type Cite = { docId: string; chunkId: string; snippet?: string; locator?: string };
async function ask(args: any) {
  const cites: Cite[] = [];
  const ctx: any = { user, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: (c: Cite) => cites.push(c) };
  const r: any = await tool.handler(args, ctx);
  const lines = String(r.content).split('\n').filter((l) => /^\[\d+\]/.test(l));
  return { r, content: String(r.content), lines, cites };
}

// #838: the article that matched reaches the model.
const missing: number[] = [];
const noSnippet: number[] = [];
for (let n = 1; n <= 14; n++) {
  const { content, cites, lines } = await ask({ query: `What is the renewal fee for category ${n}`, collection: 'Check regulations' });
  if (!content.includes(`category ${n} is AED ${n * 250}`)) missing.push(n);
  const top = cites.findIndex((c) => c.docId === reg.id);
  if (top < 0 || !cites[top].snippet?.includes(`category ${n}`)) noSnippet.push(n);
  if (n === 12 && lines.length === 0) missing.push(-1);
}
k.check('the model reads the fee for each of 14 categories (7 of 14 before)', missing.length === 0, `missing: ${missing.join(', ')}`);
k.check('the citation under the answer shows the matching article, not the passage opening', noSnippet.length === 0, `wrong snippet for: ${noSnippet.join(', ')}`);

const ar12 = await ask({ query: 'المادة 12', collection: 'Check Arabic' });
k.check('Arabic: "المادة 12" gives the model the text of article 12', ar12.content.includes(code(12)), ar12.content.slice(0, 600));
let arHits = 0;
for (let n = 1; n <= 30; n++) {
  const { content } = await ask({ query: `المادة ${n}`, collection: 'Check Arabic' });
  if (content.includes(code(n))) arHits++;
}
k.check('Arabic: each of 30 articles asked for by number reaches the model', arHits === 30, `${arHits} of 30`);

const long = await ask({ query: 'الرسوم النهائية للتجديد 4750', collection: 'Check long' });
const longLine = long.lines[0] || '';
k.check('a long paragraph: the model reads the part that matched (the final fee)', longLine.includes('4750'), longLine.slice(0, 300));
k.check('a cut passage says it continues and how to read the rest', /passage continues/.test(longLine) && longLine.includes(longDoc.id) && longLine.includes('read_source'), longLine.slice(-260));
k.check('a cut passage ends at a sentence or word, never inside a number', !/\d…|…\d/.test(longLine), longLine.slice(-120));
k.check('a whole passage carries no "continues" note', !/passage continues/.test((await ask({ query: 'What is the renewal fee for category 3', collection: 'Check regulations' })).lines[0] || ''));

// read_source with one passage named gives all of it, not the first 1,800 characters.
{
  const cites: Cite[] = [];
  const ctx: any = { user, threadId: null, deskId: null, jobId: null, touchClass: () => {}, cite: (c: Cite) => cites.push(c) };
  const label = long.cites[0]?.locator || '';
  const r: any = await read.handler({ doc_id: longDoc.id, section: label }, ctx);
  k.check('read_source of that one passage returns all of it, the final fee included', String(r.content).includes('4750'), `${label}: ${String(r.content).slice(-200)}`);
}

// The built-in offline model answers from the same lines: it quotes the fee, never the note to the model.
{
  const run = await k.chat('u_noura', 'الرسوم النهائية للتجديد 4750');
  const said = String(run.job?.final_text || '');
  k.check('the offline model quotes the matched sentence and not the "continues" note', said.includes('4750') && !/passage continues|read_source/.test(said), said.slice(0, 300));
}

// #839: places per document.
const one6 = await ask({ query: 'renewal fee category licence', k: 6, collection: 'Check regulations' });
k.check('one matching document and k 6: six passages come back (two before)', one6.lines.length === 6, `${one6.lines.length}: ${one6.r.summary}`);
k.check('passages left out are counted in the result', /1 more matching passage/.test(one6.content) && /read_source/.test(one6.content), one6.content.split('\n').slice(-1)[0]);
k.check('the summary says more matched', /more matched/.test(one6.r.summary), one6.r.summary);
const one12 = await ask({ query: 'renewal fee category licence', k: 12, collection: 'Check regulations' });
k.check('one matching document and k 12: all seven passages come back, nothing said to be left out', one12.lines.length === 7 && !/Not shown/.test(one12.content), `${one12.lines.length}: ${one12.r.summary}`);

const five = await ask({ query: 'harbour mooring permit', k: 6, collection: 'Check moorings' });
const per = new Map<string, number>();
for (const c of five.cites) per.set(c.docId, (per.get(c.docId) || 0) + 1);
k.check('five matching documents and k 6: no document takes more than two places', five.lines.length === 6 && Math.max(...per.values()) <= 2, JSON.stringify([...per.values()]));
k.check('and the passages left out are counted', /Not shown/.test(five.content), five.content.split('\n').slice(-1)[0]);

// A question that needs several articles names words only one of them holds ("above AED 2500"): the other
// passages of that regulation are below the relevance bar (#621), so the result points to the rest of it.
const above = await ask({ query: 'which categories have a renewal fee above AED 2500', collection: 'Check regulations' });
k.check('passages of a shown document left out by the relevance test are counted, with read_source', /Also in Licence Renewal Regulation: \d+ passages that match fewer/.test(above.content) && above.content.includes(reg.id), above.content.split('\n').slice(-1)[0]);
k.check('no such note when every passage of the document is shown', !/Also in/.test(one12.content), one12.content.split('\n').slice(-1)[0]);

k.done('kb-answer-check');
