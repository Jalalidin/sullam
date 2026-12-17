// A send the server only partly accepted, a reply that follows Reply-To, and a reply subject that
// already has a prefix (issues 596, 806, 809). Against a pretend IMAP and SMTP server. Nothing is sent.
// Usage: node --import tsx scripts/mail-send-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');
const IM = await import('../server/mail/imap.ts');
const { extractEml } = await import('../server/kb/formats.ts');

const ADMIN = 'u_aisha';
const me = getUserById(ADMIN)!;
const ctx = { user: me, jobId: 'job_mail_send', touchClass: () => {}, cite: () => 1 } as any;
const PASS = 'abcd efgh ijkl mnop';

const raw = (subject: string, from: string, body: string, id: string, more = '') =>
  Buffer.from(`From: ${from}\r\nTo: me@gmail.example\r\nSubject: ${subject}\r\nMessage-ID: <${id}>\r\n${more}Date: Mon, 30 Nov 2026 09:00:00 +0400\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`);

type Row = { uid: number; subject: string; from: { name: string; address: string }; date: number; flags: Set<string>; source: Buffer; messageId: string };
const server: Record<string, Row[]> = {
  INBOX: [
    { uid: 30, subject: 'رد: عرض السعر', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('رد: عرض السعر', 'Omar <omar@example.ae>', 'The price.', 'ar30@ex'), messageId: '<ar30@ex>' },
    { uid: 31, subject: 'إعادة توجيه: عرض', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('إعادة توجيه: عرض', 'Omar <omar@example.ae>', 'Forwarded.', 'ar31@ex'), messageId: '<ar31@ex>' },
    { uid: 32, subject: 'ردا على: العرض', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('ردا على: العرض', 'Omar <omar@example.ae>', 'About the offer.', 'ar32@ex'), messageId: '<ar32@ex>' },
    { uid: 33, subject: 'Re[2]: Q', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('Re[2]: Q', 'Omar <omar@example.ae>', 'Again.', 're33@ex'), messageId: '<re33@ex>' },
    { uid: 34, subject: 'FW: Q', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('FW: Q', 'Omar <omar@example.ae>', 'Forward.', 'fw34@ex'), messageId: '<fw34@ex>' },
    { uid: 35, subject: 'RE: Q', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('RE: Q', 'Omar <omar@example.ae>', 'Kept.', 're35@ex'), messageId: '<re35@ex>' },
    { uid: 36, subject: 'SV: Offer', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('SV: Offer', 'Omar <omar@example.ae>', 'Swedish reply.', 'sv36@ex'), messageId: '<sv36@ex>' },
    { uid: 37, subject: 'AW: Angebot', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('AW: Angebot', 'Omar <omar@example.ae>', 'German reply.', 'aw37@ex'), messageId: '<aw37@ex>' },
    { uid: 38, subject: 'Quote', from: { name: 'Omar', address: 'omar@example.ae' }, date: Date.now(), flags: new Set(), source: raw('Quote', 'Omar <omar@example.ae>', 'A first note.', 'q38@ex'), messageId: '<q38@ex>' },
    { uid: 40, subject: 'Enquiry', from: { name: 'Contact form', address: 'noreply@site.com' }, date: Date.now(), flags: new Set(), source: raw('Enquiry', 'Contact form <noreply@site.com>', 'Please call me.', 'f40@ex', 'Reply-To: Customer <customer@gmail.com>\r\n'), messageId: '<f40@ex>' },
    { uid: 41, subject: 'Same office', from: { name: 'Desk', address: 'noreply@site.com' }, date: Date.now(), flags: new Set(), source: raw('Same office', 'Desk <noreply@site.com>', 'Internal form.', 'f41@ex', 'Reply-To: Person <person@site.com>\r\n'), messageId: '<f41@ex>' },
  ],
  Sent: [],
  Drafts: [],
  Archive: [],
};
const appended: { path: string; raw: string; flags: string[] }[] = [];
const smtpSent: { envelope: any; raw: string }[] = [];
let smtpMode: 'ok' | 'partial' | 'none' = 'ok';

IM.setImapFactory((_acct, pass) => {
  let current = 'INBOX';
  const box = () => server[current] || [];
  const env = (m: Row) => ({ uid: m.uid, envelope: { subject: m.subject, from: [m.from], date: new Date(m.date), messageId: m.messageId }, flags: m.flags, internalDate: new Date(m.date), source: m.source });
  return {
    mailbox: false as any,
    async connect() {
      if (pass !== PASS.replace(/\s/g, '')) throw Object.assign(new Error('Command failed'), { responseText: 'Invalid credentials (Failure)' });
    },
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
    async fetchOne(uid: string) {
      const m = box().find((x) => String(x.uid) === String(uid));
      return m ? env(m) : null;
    },
    async search() {
      return [];
    },
    async messageFlagsAdd() {},
    async messageFlagsRemove() {},
    async messageMove() {},
    async append(path: string, content: any, flags: string[] = []) {
      appended.push({ path, raw: Buffer.isBuffer(content) ? content.toString('latin1') : String(content), flags });
    },
  } as any;
});
IM.setSmtpFactory(() => ({
  async sendMail(m: any) {
    const to: string[] = m.envelope?.to || [];
    smtpSent.push({ envelope: m.envelope, raw: Buffer.isBuffer(m.raw) ? m.raw.toString('latin1') : String(m.raw) });
    if (smtpMode === 'none' || (smtpMode === 'partial' && to.every((x) => /bad@/.test(x)))) {
      const err: any = new Error('550 5.1.1 mailbox unavailable');
      err.rejected = to;
      err.response = '550 5.1.1 mailbox unavailable';
      throw err;
    }
    if (smtpMode === 'partial') {
      const rejected = to.filter((x) => /bad@/.test(x));
      return {
        accepted: to.filter((x) => !/bad@/.test(x)),
        rejected,
        rejectedErrors: rejected.map((address) => ({ address, response: '550 5.1.1 mailbox unavailable', message: '550 5.1.1 mailbox unavailable' })),
      };
    }
    return { accepted: to, rejected: [] };
  },
}));

const added = await k.raw(ADMIN, 'POST', '/api/mail/accounts', { kind: 'gmail', address: 'me@gmail.example', password: PASS });
k.check('the pretend account signs in', added.status === 200, added.body);
const other = await k.raw(ADMIN, 'POST', '/api/mail/accounts', { kind: 'icloud', address: 'me@fastmail.example', password: PASS });
k.check('a second account, not Gmail, signs in so a Sent copy can be checked', other.status === 200, other.body);

const acct = IM.listAccounts(ADMIN).find((a) => a.address === 'me@gmail.example')!;
const ref = (uid: number) => IM.imapRef(acct.id, 'INBOX', uid);
const subjectOf = (rawMail: string) => extractEml(Buffer.from(rawMail, 'latin1')).subject;

async function draftReply(uid: number) {
  const before = appended.length;
  const res = await getTool('mail_draft')!.handler({ reply_to: ref(uid), body: 'Thank you.' }, ctx);
  const row = appended.slice(before).find((a) => a.path === 'Drafts');
  return { res, subject: row ? subjectOf(row.raw) : '', to: row?.raw || '' };
}

const subjects: [number, string][] = [
  [30, 'رد: عرض السعر'],
  [31, 'Re: إعادة توجيه: عرض'],
  [32, 'ردا على: العرض'],
  [33, 'Re[2]: Q'],
  [34, 'Re: FW: Q'],
  [35, 'RE: Q'],
  [36, 'SV: Offer'],
  [37, 'AW: Angebot'],
  [38, 'Re: Quote'],
];
for (const [uid, want] of subjects) {
  const d = await draftReply(uid);
  k.check(`a reply to “${server.INBOX.find((m) => m.uid === uid)!.subject}” is drafted as “${want}”`, !d.res.isError && d.subject === want, { got: d.subject, error: d.res.content });
}

const read = await getTool('mail_read')!.handler({ ref: ref(40) }, ctx);
k.check('reading a message names its Reply-To', /Reply-To: Customer <customer@gmail.com>/.test(read.content) && /From: Contact form/.test(read.content), read.content);

const form = await draftReply(40);
k.check('a reply is drafted to the Reply-To address, not the no-reply From', !form.res.isError && /^To:[^\n]*customer@gmail.com/m.test(form.to) && !/^To:[^\n]*noreply@site.com/m.test(form.to), form.to.slice(0, 240));

const sendTool = getTool('mail_send')!;
const card = await sendTool.draft!({ to: 'customer@gmail.com', body: 'Thanks for writing.', reply_to: ref(40) }, ctx);
const note = card?.toNote?.en || '';
const noteAr = card?.toNote?.ar || '';
k.check('the approval card names who the reply goes to and who the message came from', /customer@gmail.com/.test(note) && /noreply@site.com/.test(note) && /customer@gmail.com/.test(noteAr) && /noreply@site.com/.test(noteAr), card?.toNote);
k.check('a Reply-To on another domain warns, in both languages', /different domains/.test(note) && /نطاقين مختلفين/.test(noteAr), card?.toNote);

const same = await sendTool.draft!({ to: 'person@site.com', body: 'Thanks.', reply_to: ref(41) }, ctx);
k.check('a Reply-To on the same domain names both addresses and does not warn', /person@site.com/.test(same?.toNote?.en || '') && /noreply@site.com/.test(same?.toNote?.en || '') && !/different domains/.test(same?.toNote?.en || '') && !/نطاقين مختلفين/.test(same?.toNote?.ar || ''), same?.toNote);

async function send(tag: string, args: Record<string, unknown>) {
  k.script(tag, [{ name: 'call_tool', arguments: { name: 'mail_send', arguments: args } }]);
  return k.chat(ADMIN, `[K:${tag}] Send it`, () => ({ decision: 'approve' }));
}

const toReply = await send('toreply', { to: 'customer@gmail.com', body: 'Thanks for writing.', reply_to: ref(40) });
const replyStep = toReply.steps.find((s: any) => s.tool === 'mail_send');
k.check('a reply to the Reply-To address is sent there', replyStep?.status === 'done' && smtpSent.at(-1)?.envelope.to.join() === 'customer@gmail.com', { status: replyStep?.status, detail: replyStep?.detail, to: smtpSent.at(-1)?.envelope.to });

const toFrom = await send('tofrom', { to: 'noreply@site.com', body: 'Writing to the form.', reply_to: ref(40) });
const fromStep = toFrom.steps.find((s: any) => s.tool === 'mail_send');
k.check('the person can still send the reply to the From address', fromStep?.status === 'done' && smtpSent.at(-1)?.envelope.to.join() === 'noreply@site.com', { status: fromStep?.status, detail: fromStep?.detail });

const sentBefore = smtpSent.length;
const toOther = await send('toother', { to: 'other@evil.example', body: 'Somewhere else.', reply_to: ref(40) });
const otherStep = toOther.steps.find((s: any) => s.tool === 'mail_send');
k.check('a reply to an address on neither From nor Reply-To is not sent', smtpSent.length === sentBefore && otherStep?.status === 'error' && /Not sent/.test(otherStep?.detail || ''), { status: otherStep?.status, detail: otherStep?.detail });

smtpMode = 'partial';
const sentCopies = () => appended.filter((a) => a.path === 'Sent');
const beforePartial = sentCopies().length;
const partial = await send('partial', { to: 'ok@ext.example, bad@ext.example', subject: 'Budget', body: 'The budget.', account: 'me@fastmail.example' });
const partialStep = partial.steps.find((s: any) => s.tool === 'mail_send');
const partialCopy = sentCopies().slice(beforePartial).at(-1);
k.check('when the server accepts one recipient and refuses another, the step names the refused address and is not a success', partialStep?.status === 'error' && /bad@ext.example/.test(partialStep?.detail || '') && /ok@ext.example/.test(partialStep?.detail || ''), partialStep && { status: partialStep.status, detail: partialStep.detail });
k.check('the copy kept in Sent names who did not receive it', beforePartial + 1 === sentCopies().length && /bad@ext.example/.test(partialCopy?.raw || '') && /X-Sullam-Not-Delivered/.test(partialCopy?.raw || ''), partialCopy?.raw.slice(0, 400));

smtpMode = 'none';
const beforeNone = sentCopies().length;
const none = await send('none', { to: 'bad@ext.example, also-bad@ext.example', subject: 'Budget', body: 'The budget.', account: 'me@fastmail.example' });
const noneStep = none.steps.find((s: any) => s.tool === 'mail_send');
k.check('when every recipient is refused, nothing is filed in Sent and the reason is plain', sentCopies().length === beforeNone && noneStep?.status === 'error' && /mailbox does not exist/.test(noneStep?.detail || '') && !/550/.test(noneStep?.detail || ''), noneStep && { status: noneStep.status, detail: noneStep.detail, sent: sentCopies().length - beforeNone });

k.done('mail-send-check');
