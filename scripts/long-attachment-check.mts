// A long attachment asked for as a whole (issue 836): translate, proofread or reformat reads the file from
// the start, in order, up to the character budget, and the answer names the parts that were not read. A
// question, including one that names a clause, still gets the parts that match. Offline: the model is scripted.
// Usage: node --import tsx scripts/long-attachment-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { insertAttachment } = await import('../server/attachments/store.ts');
const { getUserById } = await import('../server/auth.ts');
const { getTool } = await import('../server/agent/tools.ts');
const svc = await import('../server/attachments/service.ts');

const whole = (svc as { wholeFileRequest?: (q: string) => boolean }).wholeFileRequest;
const noteOf = (svc as { unreadAttachmentNote?: (prompt: string, spans: { parts?: number[]; total?: number; attachmentId?: string }[], arabic: boolean) => string }).unreadAttachmentNote;

const TEXT = 980;
const label = (i: number) => `Part ${i + 1}`;
const cost = (i: number) => Math.min(TEXT, 2400) + label(i).length + 8;
/** The 1-based parts an ordered read keeps, using the same budget the server uses. */
function take(budget: number, from = 1, to = 60) {
  const out: number[] = [];
  let used = 0;
  for (let i = from - 1; i < to; i++) {
    const c = cost(i);
    if (out.length && used + c > budget) break;
    out.push(i + 1);
    used += c;
  }
  return out;
}
const first = take(12000);
const next = take(9000, 13);
const slice = take(9000, 13, 20);

k.check('translating a file is a request for the whole file', typeof whole === 'function' && whole('[K:t1] ترجم هذا المستند إلى الإنجليزية') === true);
k.check('a question about a clause is not', typeof whole === 'function' && whole('what does clause 14 say') === false);
k.check('translating one named clause is not', typeof whole === 'function' && whole('Translate clause 14') === false);
k.check('a summary is not: a spread of the file is enough', typeof whole === 'function' && whole('Summarise this document') === false);
k.check('naming an Arabic clause keeps the question path', typeof whole === 'function' && whole('ترجم المادة 14') === false);
k.check('proofreading is a request for the whole file', typeof whole === 'function' && whole('Please proofread this') === true);

const unread = typeof noteOf === 'function' ? noteOf('translate this file', [{ attachmentId: 'a', parts: first, total: 60 }], false) : '';
k.check(
  'the closing note names the parts that were not read',
  unread === `Parts ${first[first.length - 1] + 1} to 60 were not read. Say continue to translate the rest.`,
  { unread, first },
);
k.check('a question adds no such note', typeof noteOf === 'function' && noteOf('what does clause 14 say', [{ parts: [14], total: 60 }], false) === '');
k.check('a file read to the end adds no such note', typeof noteOf === 'function' && noteOf('translate this file', [{ parts: Array.from({ length: 60 }, (_, i) => i + 1), total: 60 }], false) === '');

const me = getUserById('u_aisha')!;
const token = (i: number) => (i === 0 ? 'UNIQUE0' : i === 12 ? 'FROM13' : i === 19 ? 'TO20' : i === 20 ? 'PAST20' : i === 30 ? 'PART30' : i === 40 ? 'MARKER40' : `FILL${i}`);
const file = (name: string) =>
  insertAttachment({
    user_id: me.id,
    kind: 'file',
    name,
    ext: 'txt',
    mime: 'text/plain',
    size: 60 * TEXT,
    sha256: null,
    path: null,
    url: null,
    final_url: null,
    title: null,
    doc_kind: 'txt',
    chunks: Array.from({ length: 60 }, (_, i) => ({ label: label(i), heading: null, text: `${token(i)} ${'x'.repeat(TEXT - token(i).length - 1)}` })),
    meta: { passages: 60 },
    classification: 'internal',
    library_doc: null,
  });

k.script('t1', []);
const translated = await k.chat('u_aisha', '[K:t1] ترجم هذا المستند إلى الإنجليزية', undefined, { attachments: [file('long-letter.txt').id] });
const shown = JSON.stringify(k.sent.t1 || {});
const read = translated.steps.find((s: any) => s.tool === 'read_attachment');
k.check('the model is shown the opening run, in order', shown.includes(`parts ${first[0]} to ${first[first.length - 1]} of 60 shown, in order`));
k.check('the opening of the file is in that block', shown.includes('UNIQUE0'));
k.check('a part past the budget is not in that block', !shown.includes('MARKER40'));
k.check('that block does not say the parts best match the question', !/best match/.test(shown));
k.check('the step says which parts were shown, in order', read?.detail === `Parts ${first[0]} to ${first[first.length - 1]} of 60 shown, in order`, { detail: read?.detail, first });
k.check('the step records those part numbers', JSON.stringify(read?.result?.data?.parts) === JSON.stringify(first), read?.result?.data);
const end = translated.job.final_text || '';
k.check('the answer names the parts that were not read', new RegExp(`من ${first[first.length - 1] + 1} إلى 60`).test(end) && /لم تُقرأ/.test(end), end.slice(-240));

k.script('q1', []);
const asked = await k.chat('u_aisha', '[K:q1] What does MARKER40 say?', undefined, { attachments: [file('notes.txt').id] });
const askedBlock = JSON.stringify(k.sent.q1 || {});
k.check('a question still receives the part it asks about', askedBlock.includes('MARKER40'));
k.check('a question does not end by saying parts were not read', !/لم تُقرأ|were not read/.test(asked.job.final_text || ''), asked.job.final_text);

const tool = getTool('read_attachment')!;
const ctx = { user: me, threadId: translated.threadId, jobId: translated.jobId, touchClass: () => {}, cite: () => 1 };
const ranged = await tool.handler({ id: 'long-letter.txt', from: 13 }, ctx);
k.check(
  'from reads the next parts in order and says how many are left',
  ranged.content.includes('FROM13') && ranged.content.includes(`Parts ${next[0]} to ${next[next.length - 1]} of 60; ${60 - next[next.length - 1]} left.`) && ranged.data?.parts?.[0] === 13 && ranged.data?.ordered === true,
  { content: ranged.content.slice(-120), parts: ranged.data?.parts },
);
const bounded = await tool.handler({ id: 'long-letter.txt', from: 13, to: 20 }, ctx);
k.check('from and to stay inside the asked range', bounded.content.includes('TO20') && !bounded.content.includes('PAST20') && bounded.data?.parts?.at(-1) === 20, { parts: bounded.data?.parts });
const one = await tool.handler({ id: 'long-letter.txt', part: 30 }, ctx);
k.check('part still means the stored index, starting at 0', one.content.includes('PART30') && !one.content.includes('MARKER40'));

k.done('long-attachment-check');
