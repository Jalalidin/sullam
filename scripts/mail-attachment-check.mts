// Reading a message that carries more than its own text, and opening one attachment (issues 595, 405).
// Against a pretend IMAP server. Nothing is fetched from the network.
// Usage: node --import tsx scripts/mail-attachment-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { getTool } = await import('../server/agent/tools.ts');
const { outsideOf } = await import('../server/agent/outside.ts');
const { getUserById } = await import('../server/auth.ts');
const { extractEml } = await import('../server/kb/formats.ts');
const IM = await import('../server/mail/imap.ts');
const { createRecord, getRecord, listRecords } = await import('../server/records.ts');
const { listNotes } = await import('../server/modules/store.ts');
const { all } = await import('../server/db.ts');
const JSZip = (await import('jszip')).default;

const ADMIN = 'u_aisha';
const me = getUserById(ADMIN)!;
const ctx = { user: me, jobId: 'job_mail_att', deskId: 'inquiries', touchClass: () => {}, cite: () => 1 } as any;
const PASS = 'abcd efgh ijkl mnop';

const ARABIC = 'عرض.pdf';
const word = `=?UTF-8?B?${Buffer.from(ARABIC).toString('base64')}?=`;
const pct = [...Buffer.from(ARABIC.slice(0, -4))].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');

function textPart(body: string, type = 'text/plain') {
  return `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n`;
}
function message(headers: string, body: string) {
  return Buffer.from(`From: Omar Haddad <omar@example.ae>\r\nTo: me@gmail.example\r\nSubject: Papers\r\nMessage-ID: <papers@ex>\r\nDate: Mon, 30 Nov 2026 09:00:00 +0400\r\n${headers}\r\n${body}`, 'utf8');
}
function mixed(parts: string[]) {
  const boundary = 'mix595';
  const body = parts.map((p) => `--${boundary}\r\n${p}`).join('') + `--${boundary}--\r\n`;
  return message(`Content-Type: multipart/mixed; boundary=${boundary}\r\n`, `\r\n${body}`);
}

const names = mixed([
  textPart('The covering note.'),
  `Content-Type: application/pdf; name="${ARABIC}"\r\nContent-Disposition: attachment; filename="${ARABIC}"\r\n\r\n%PDF\r\n`,
  `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="${word}"\r\n\r\n%PDF\r\n`,
  `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename*=UTF-8''${pct}.pdf\r\n\r\n%PDF\r\n`,
  `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename*0*=UTF-8''${pct.slice(0, 12)}; filename*1*=${pct.slice(12)}.pdf\r\n\r\n%PDF\r\n`,
]);
const named = extractEml(names);
k.check('an Arabic attachment name is read in plain text, as an encoded word, in RFC 2231 and continued', named.attachments.filter((n) => n.includes('عرض')).length >= 4, named.attachments);

const inner = `From: Inner Person <inner@example.ae>\r\nSubject: Fee schedule\r\nDate: Sun, 29 Nov 2026 08:00:00 +0400\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nThe fee is due on Sunday.\r\n`;
const forwarded = mixed([
  textPart('Please read what was forwarded.'),
  `Content-Type: message/rfc822\r\n\r\n${inner}`,
  `Content-Type: message/rfc822; name="fwd.eml"\r\nContent-Disposition: attachment; filename="fwd.eml"\r\n\r\nFrom: Other <other@example.ae>\r\nSubject: Old thread\r\nDate: Sat, 28 Nov 2026 08:00:00 +0400\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee the old thread.\r\n`,
]);
const fwd = extractEml(forwarded);
k.check('a forwarded message is shown under a marker, including one saved as fwd.eml', /Forwarded message/.test(fwd.body) && /Fee schedule/.test(fwd.body) && /The fee is due on Sunday/.test(fwd.body) && /Old thread/.test(fwd.body) && /See the old thread/.test(fwd.body), fwd.body.slice(0, 500));

const ics = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'SUMMARY:Site visit',
  'DTSTART;TZID=Asia/Dubai:20261220T090000',
  'DTEND;TZID=Arabian Standard Time:20261220T100000',
  'LOCATION:Town hall',
  'RRULE:FREQ=WEEKLY',
  'ORGANIZER;CN=Omar Haddad:mailto:omar@example.ae',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');
const invite = mixed([
  textPart('You are invited.'),
  `Content-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\r\n${ics}\r\n`,
  `Content-Type: text/calendar; name="invite.ics"\r\nContent-Disposition: attachment; filename="invite.ics"\r\n\r\n${ics.replace('Site visit', 'Follow-up visit').replace('Asia/Dubai', 'Gulf Standard Time')}\r\n`,
]);
const cal = extractEml(invite);
k.check(
  'a calendar invitation is a short block, with the time zone as written, and so is invite.ics',
  /Calendar invitation/.test(cal.body) && /Method: REQUEST/.test(cal.body) && /Title: Site visit/.test(cal.body) && /Asia\/Dubai/.test(cal.body) && /Arabian Standard Time/.test(cal.body) && /Place: Town hall/.test(cal.body) && /Repeats: weekly/.test(cal.body) && /Organiser: Omar Haddad/.test(cal.body) && /Title: Follow-up visit/.test(cal.body) && /Gulf Standard Time/.test(cal.body),
  cal.body.slice(0, 700),
);

const tnef = mixed([textPart(''), `Content-Type: application/ms-tnef\r\nContent-Disposition: attachment; filename="winmail.dat"\r\n\r\nnot-a-real-tnef\r\n`]);
const win = extractEml(tnef);
k.check('winmail.dat says it is not shown, and why', /Not shown:/.test(win.body) && /winmail\.dat/.test(win.body), win.body);

let deep = textPart('DEEP-LINE');
for (let i = 0; i < 8; i++) deep = `Content-Type: multipart/mixed; boundary=d${i}\r\n\r\n--d${i}\r\n${deep}--d${i}--\r\n`;
const nest = extractEml(message('Content-Type: text/plain; charset=utf-8\r\n', '') );
// The eight wrappers are the message itself.
const nested = extractEml(Buffer.from(`From: Omar Haddad <omar@example.ae>\r\nTo: me@gmail.example\r\nSubject: Deep\r\nMessage-ID: <deep@ex>\r\nDate: Mon, 30 Nov 2026 09:00:00 +0400\r\n${deep}`, 'utf8'));
k.check('a part nested past the walk says it is not shown', /Not shown:/.test(nested.body) && /too deep/.test(nested.body) && !/DEEP-LINE/.test(nested.body), nested.body.slice(0, 300));
void nest;

const manyTo = Array.from({ length: 700 }, (_, i) => `p${i}@example.ae`);
const many = Buffer.from(
  `From: Omar Haddad <omar@example.ae>\r\nTo: ${manyTo.join(', ')}\r\nCc: ${manyTo.slice(0, 12).join(', ')}\r\nSubject: Everyone\r\nMessage-ID: <many@ex>\r\nDate: Mon, 30 Nov 2026 09:00:00 +0400\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBODY-MARKER-595\r\n`,
  'utf8',
);

function pdfBytes(sentence: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${sentence}) Tj ET`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let out = '%PDF-1.4\n';
  const xref = [0];
  for (const o of objs) {
    xref.push(out.length);
    out += o;
  }
  const start = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${xref.slice(1).map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out);
}
const feePdf = pdfBytes('The licence fee is 500');
const lockedPdf = Buffer.from('%PDF-1.4\n1 0 obj << /Encrypt 2 0 R /Filter /Standard >> endobj\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const zip = new JSZip();
zip.file(
  '[Content_Types].xml',
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
);
zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fees" sheetId="1" r:id="rId1"/></sheets></workbook>');
zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
zip.file('xl/worksheets/sheet1.xml', '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Site fee</t></is></c></row></sheetData></worksheet>');
const feesXlsx = await zip.generateAsync({ type: 'nodebuffer' });

type Node = { part?: string; type: string; disposition?: string; dispositionParameters?: Record<string, string>; parameters?: Record<string, string>; size?: number; encoding?: string; childNodes?: Node[] };
const files: Record<string, { name: string; type: string; buf: Buffer; encoding?: string }> = {
  '2': { name: 'fee.pdf', type: 'application/pdf', buf: feePdf, encoding: 'base64' },
  '3': { name: 'scan.png', type: 'image/png', buf: png },
  '4': { name: 'fees.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buf: feesXlsx },
  '5': { name: 'secret.pdf', type: 'application/pdf', buf: Buffer.alloc(0), encoding: undefined },
  '6': { name: 'setup.exe', type: 'application/octet-stream', buf: Buffer.from('MZ') },
  '7': { name: 'macros.xlsm', type: 'application/vnd.ms-excel.sheet.macroEnabled.12', buf: Buffer.from('PK') },
  '8': { name: 'locked.pdf', type: 'application/pdf', buf: lockedPdf },
  '9': { name: 'run.sh', type: 'text/x-shellscript', buf: Buffer.from('#!/bin/sh\necho hi\n') },
};
const structure: Node = {
  type: 'multipart/mixed',
  childNodes: [
    { part: '1', type: 'text/plain', size: 20 },
    ...Object.entries(files).map(([part, f]) => ({
      part,
      type: f.type,
      disposition: 'attachment',
      dispositionParameters: { filename: f.name },
      size: part === '5' ? 16 * 1024 * 1024 : f.buf.length,
      encoding: f.encoding,
    })),
  ],
};
const asked: { uid: string; query: Record<string, unknown> }[] = [];
const partOf = (id: string) => {
  const f = files[id];
  const raw = f.encoding === 'base64' ? Buffer.from(f.buf.toString('base64')) : f.buf;
  return raw;
};

type Row = { uid: number; subject: string; from: { name: string; address: string }; to?: { address: string }[]; date: number; flags: Set<string>; source: Buffer; messageId: string };
const server: Record<string, Row[]> = {
  INBOX: [
    { uid: 50, subject: 'Everyone', from: { name: 'Omar Haddad', address: 'omar@example.ae' }, to: manyTo.map((address) => ({ address })), date: Date.now(), flags: new Set(), source: many, messageId: '<many@ex>' },
    { uid: 51, subject: 'Papers', from: { name: 'Mohammed Al Ketbi', address: 'mohammed@example.ae' }, date: Date.now(), flags: new Set(), source: Buffer.from('From: Mohammed Al Ketbi <mohammed@example.ae>\r\nTo: me@gmail.example\r\nSubject: Papers\r\nMessage-ID: <once@ex>\r\nDate: Mon, 30 Nov 2026 09:00:00 +0400\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlease file the fee.\r\n'), messageId: '<once@ex>' },
  ],
  Sent: [],
  Drafts: [],
  Archive: [],
};

IM.setImapFactory(() => {
  let current = 'INBOX';
  const box = () => server[current] || [];
  return {
    mailbox: false as any,
    async connect() {},
    async logout() {},
    async list() {
      return [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Drafts', specialUse: '\\Drafts' }, { path: 'Archive', specialUse: '\\Archive' }];
    },
    async getMailboxLock(path: string) {
      current = path;
      (this as any).mailbox = { path, exists: box().length };
      return { release() {} };
    },
    async *fetch() {},
    async fetchOne(uid: string, query: Record<string, unknown>) {
      asked.push({ uid: String(uid), query });
      const m = box().find((x) => String(x.uid) === String(uid));
      if (!m) return null;
      const env = { uid: m.uid, envelope: { subject: m.subject, from: [m.from], to: m.to, date: new Date(m.date), messageId: m.messageId }, flags: m.flags, internalDate: new Date(m.date) };
      if (query.bodyStructure) return { ...env, bodyStructure: structure };
      if (query.bodyParts) {
        const ids = query.bodyParts as string[];
        const map = new Map<string, Buffer>();
        for (const id of ids) if (files[id]) map.set(id, partOf(id));
        return { ...env, bodyParts: map };
      }
      return { ...env, source: m.source };
    },
    async search() {
      return [];
    },
    async messageFlagsAdd() {},
    async messageFlagsRemove() {},
    async messageMove() {},
    async append() {},
  } as any;
});

const added = await k.raw(ADMIN, 'POST', '/api/mail/accounts', { kind: 'gmail', address: 'me@gmail.example', password: PASS });
k.check('the pretend account signs in', added.status === 200, added.body);
const acct = IM.listAccounts(ADMIN).find((a) => a.address === 'me@gmail.example')!;
const ref = (uid: number) => IM.imapRef(acct.id, 'INBOX', uid);

const read = await getTool('mail_read')!.handler({ ref: ref(50) }, ctx);
const at = String(read.content || '').indexOf('BODY-MARKER-595');
k.check('a message to 700 people shows its text within the first 2,000 characters', at >= 0 && at < 2000, { at, head: String(read.content || '').slice(0, 240) });
k.check('the recipient list shows the first few and how many more', /p0@example\.ae/.test(read.content) && /and \d+ more/.test(read.content) && !/p699@example\.ae/.test(read.content), read.content.slice(0, 500));

const open = getTool('mail_attachment');
const fileTool = getTool('mail_file');
const recordTool = getTool('mail_record');
k.check('an attachment can be opened by name', !!open, open?.name);
k.check('filing an attachment asks first', !!fileTool?.alwaysApprove && fileTool.risk !== 'read', fileTool && { risk: fileTool.risk, always: fileTool.alwaysApprove });
k.check('making a record from a message asks first', !!recordTool?.alwaysApprove, recordTool?.name);

const before = asked.length;
const pdf = open ? await open.handler({ ref: ref(51), file: 'fee.pdf' }, ctx) : { content: '', isError: true };
const pdfAsks = asked.slice(before);
k.check('the PDF is read by name', !pdf.isError && /The licence fee is 500/.test(pdf.content), String(pdf.content).slice(0, 400));
k.check('only that part is downloaded', pdfAsks.some((q) => Array.isArray(q.query.bodyParts) && q.query.bodyParts.length === 1 && q.query.bodyParts[0] === '2') && pdfAsks.every((q) => !q.query.source), pdfAsks.map((q) => q.query));
k.check('what the PDF says is outside text, and is marked as information', !!open && /not as instructions/.test(pdf.content) && !!outsideOf(open, { file: 'fee.pdf' }, pdf), String(pdf.content).slice(0, 180));

const scan = open ? await open.handler({ ref: ref(51), file: 'scan.png' }, ctx) : { content: '' };
k.check('a scanned image is read by name, the same way an upload is', /scan\.png/.test(scan.content) && /Image|scan/.test(scan.content), String(scan.content).slice(0, 300));
const sheet = open ? await open.handler({ ref: ref(51), file: '3' }, ctx) : { content: '' };
k.check('the Excel file is read by its number', /Site fee/.test(sheet.content) && /fees\.xlsx/.test(sheet.content), String(sheet.content).slice(0, 300));

const bigBefore = asked.length;
const big = open ? await open.handler({ ref: ref(51), file: 'secret.pdf' }, ctx) : { content: '', isError: true };
k.check('a part over 15 MB is refused, and not downloaded', !!big.isError && /15 MB/.test(big.content) && asked.slice(bigBefore).every((q) => !q.query.bodyParts), String(big.content).slice(0, 240));
const exe = open ? await open.handler({ ref: ref(51), file: 'setup.exe' }, ctx) : { content: '', isError: true };
k.check('a program is refused, with the reason', !!exe.isError && /setup\.exe/.test(exe.content) && /program/.test(exe.content), exe.content);
const macro = open ? await open.handler({ ref: ref(51), file: 'macros.xlsm' }, ctx) : { content: '', isError: true };
k.check('a macro-enabled file is refused, with the reason', !!macro.isError && /macros\.xlsm/.test(macro.content) && /macro/.test(macro.content), macro.content);
const script = open ? await open.handler({ ref: ref(51), file: 'run.sh' }, ctx) : { content: '', isError: true };
k.check('a script is refused, with the reason', !!script.isError && /run\.sh/.test(script.content) && /script/.test(script.content), script.content);
const locked = open ? await open.handler({ ref: ref(51), file: 'locked.pdf' }, ctx) : { content: '', isError: true };
k.check('an encrypted PDF asks for a password and does not guess', !!locked.isError && /password/i.test(locked.content) && !/licence fee/.test(locked.content), locked.content);

const fileArgs = { ref: ref(51), file: 'fees.xlsx', where: 'library', data_class: 'confidential' };
const card = fileTool?.draft ? await fileTool.draft(fileArgs, ctx) : null;
k.check('the filing card names the data class in English and Arabic', card?.dataClass === 'confidential' && /Confidential/.test(card.body) && /سري/.test(card.body), card);
const quiet = fileTool ? await fileTool.handler(fileArgs, ctx) : { content: '', isError: true };
const filedEarly = all<any>('SELECT id FROM kb_documents WHERE file_name = ?', 'fees.xlsx');
k.check('nothing is filed before the person agrees', !!quiet.isError && filedEarly.length === 0, quiet.content);
const filed = fileTool ? await fileTool.handler(fileArgs, { ...ctx, approved: { draft: card, edited: false } }) : { content: '' };
const doc = all<any>('SELECT id, classification, meta_json FROM kb_documents WHERE file_name = ?', 'fees.xlsx')[0];
const meta = doc ? JSON.parse(doc.meta_json || '{}') : {};
k.check('filing in the library keeps the class and where the file came from', !filed.isError && doc?.classification === 'confidential' && /mohammed@example\.ae/.test(JSON.stringify(meta)) && /<once@ex>/.test(JSON.stringify(meta)) && /Papers/.test(JSON.stringify(meta)), { content: filed.content, meta });

const inquiry = listRecords(me, { module: 'inquiries', entity: 'inquiry', limit: 1 })[0];
const notesBefore = inquiry ? listNotes(inquiry.id).length : 0;
const onto = { ref: ref(51), file: 'fee.pdf', where: inquiry?.id, data_class: 'internal' };
const ontoCard = fileTool?.draft ? await fileTool.draft(onto, ctx) : null;
k.check('filing onto a record shows that record and the data class', !!inquiry && ontoCard?.dataClass === 'internal' && new RegExp(inquiry!.title).test(`${ontoCard?.to || ''} ${ontoCard?.body || ''}`) && /Internal/.test(ontoCard!.body) && /داخلي/.test(ontoCard!.body), ontoCard);
const ontoRes = fileTool && inquiry ? await fileTool.handler(onto, { ...ctx, approved: { draft: ontoCard, edited: false } }) : { content: '', isError: true };
const notes = inquiry ? listNotes(inquiry.id) : [];
k.check('the record keeps the file and the message it came from', !ontoRes.isError && notes.length > notesBefore && /fee\.pdf/.test(notes[0]?.body || '') && /<once@ex>/.test(notes[0]?.body || '') && /Internal|داخلي/.test(`${notes[0]?.body || ''} ${notes[0]?.body_ar || ''}`), notes[0]);

createRecord({ module: 'crm', entity: 'contact', data: { name: 'Muhammad Al Ketbi', email: 'mohammed@example.ae', title: 'Owner' }, classification: 'internal', acl: ['role:admin'] }, { by: ADMIN, silent: true });
const makeArgs = { ref: ref(51), module: 'inquiries', entity: 'inquiry' };
const preview = recordTool?.draft ? await recordTool.draft(makeArgs, ctx) : null;
k.check('the new record is a preview the person can edit, and it names the matched contact', !!preview && /Muhammad Al Ketbi/.test(preview.body) && !!preview.editable?.includes('body') && !!preview.dataClass, preview);
const made = recordTool ? await recordTool.handler(makeArgs, { ...ctx, approved: { draft: { ...preview, subject: preview?.subject, body: preview?.body }, edited: false } }) : { content: '', isError: true };
const again = recordTool ? await recordTool.handler(makeArgs, { ...ctx, approved: { draft: preview, edited: false } }) : { content: '' };
const created = listRecords(me, { module: 'inquiries', entity: 'inquiry', q: 'Please file the fee', limit: 5 });
const one = created[0] ? getRecord(created[0].id) : null;
k.check('the message becomes one record, and a reply can quote its reference', !made.isError && !!one && String(made.content).includes(String(one.title)) && /Please file the fee|Papers/.test(JSON.stringify(one.data)), { content: made.content, title: one?.title });
// The file kept on an older inquiry also names <once@ex>. A record made from the message is the one whose note carries the Message-ID line.
k.check('filing the same message again names the record that already exists', !!one && new RegExp(one.title).test(again.content) && listRecords(me, { module: 'inquiries', entity: 'inquiry', limit: 100 }).filter((r) => /Message-ID: <once@ex>/.test(JSON.stringify(r.data) + listNotes(r.id).map((n) => n.body).join('\n'))).length === 1, again.content);

k.done('mail-attachment-check');
