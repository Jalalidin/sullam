// Mail tools (stage 12), through the Mac's Mail app: list and search recent mail, read a message, open a
// draft on the Mac, send or reply, and mark, flag, archive or move. Sending always asks, on a card where
// the person can edit the subject and text; the recipients are shown and cannot be changed there. A reply
// goes to Reply-To when the message has one, and the person can still name the address it came from.
// Otherwise it goes only to the people the original came from. Nothing about sending can be set to "always".
// One attachment can be opened, filed or turned into a record; filing and making a record ask first (issue 405).
import fs from 'node:fs';
import path from 'node:path';
import { registerTool } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';
import { CLASS_AR, asClass, className } from '../agent/clearance.ts';
import { mailAddress } from '../agent/addresses.ts';
import { addFile, partsOf } from '../attachments/service.ts';
import { config, classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { all, uid as newId } from '../db.ts';
import { getDesk } from '../desks/store.ts';
import type { Draft } from '../drafts.ts';
import { fold } from '../fold.ts';
import { ingest } from '../kb/ingest.ts';
import { slug } from '../kb/text.ts';
import { HEAD, day, mk } from '../mac/tools.ts';
import { blockedText, macFor } from '../mac/access.ts';
import { insertNote, saveFile } from '../modules/store.ts';
import { createRecordAs, entityFor } from '../modules/registry.ts';
import { canSee } from '../policy.ts';
import { getRecord, listRecords } from '../records.ts';
import { nameProblem, showName } from '../invisible.ts';
import { addressNote } from '../lookalike.ts';
import { mailMark, sensitiveSettings, subjectMark } from '../sensitive.ts';
import { change, compose, headers, mailRunning, parseRef, plainText, readMessage, reply, type Change, type Header, type Message } from './apple.ts';
import { imapChange, imapDraft, imapHeaders, imapOpenPart, imapRead, imapSearch, imapSend, listAccounts, parseImapRef, type MailAccount, type OpenedPart } from './imap.ts';

// Two ways to mail: the Mac's Mail app (refs m_…) and accounts signed in inside Sullam (refs i_…).
const apple = (userId: string) => macFor(userId, 'mail');
const gate = (userId: string) => apple(userId) || listAccounts(userId).length > 0;
const isImap = (ref: unknown) => String(ref || '').startsWith('i_');
/** Every account's newest mail, merged; an account that fails is named rather than stopping the rest. */
async function newest(userId: string, opts: { account?: string; box?: string; perAccount: number; watch: boolean }): Promise<{ list: Header[]; failed: string[] }> {
  const failed: string[] = [];
  const parts: Header[][] = [];
  const want = (a: MailAccount) => !opts.account || a.name === opts.account || a.address === opts.account.toLowerCase();
  const signedIn = listAccounts(userId).filter(want);
  if (apple(userId) && (!opts.watch || (await mailRunning().catch(() => false))))
    parts.push(
      await headers({ account: opts.account, box: opts.box, perAccount: opts.perAccount }).catch((e) => {
        // With no other account, the Mail app's own problem is the answer (it says where to allow it).
        if (!signedIn.length) throw e;
        failed.push(`Mail on this Mac: ${blockedText(e, 'mail')}`);
        return [];
      }),
    );
  for (const a of signedIn) parts.push(await imapHeaders(a, opts.perAccount, opts.box || 'INBOX').catch((e) => (failed.push(`${a.address}: ${(e as Error).message}`), [])));
  return { list: parts.flat().sort((x, y) => y.date.localeCompare(x.date)), failed };
}
const readAny = (ref: string, userId: string): Promise<Message> => (isImap(ref) ? imapRead(ref, userId) : readMessage(ref));
/** Which signed-in account sends: the one named, else the Mac's Mail app when it is on, else the first. */
function sender(userId: string, account?: string): MailAccount | null {
  const accts = listAccounts(userId);
  if (account) return accts.find((a) => a.address === account.toLowerCase() || a.name === account) || null;
  return apple(userId) ? null : accts[0] || null;
}

const clip = (s: string, n: number) => (s.length > n ? `${cutText(s, n - 1)}…` : s);
const EMAIL = /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/;
const parts = (v: unknown) =>
  (Array.isArray(v) ? v : String(v ?? '').split(/[,;]/))
    .map((x) => String(x).trim())
    .filter(Boolean)
    .map((x) => x.match(/<([^>]+)>/)?.[1] || x);
/** "Name <a@b.c>, d@e.f" → ["a@b.c", "d@e.f"]; null when one of them is not an address, or holds a character nobody sees. */
function addresses(v: unknown): string[] | null {
  const list = parts(v);
  return list.every((x) => EMAIL.test(x) && !nameProblem(x)) ? list.slice(0, 30) : null;
}
/** Why an address given for to, cc or bcc may not be used as written, or null: one holds a character nobody sees. */
function hiddenInAddresses(...vs: unknown[]): string | null {
  for (const x of vs.flatMap(parts)) {
    const p = nameProblem(x);
    if (p) return `The address ${showName(x)} holds a character nobody sees (${p.char}), so it is not used. Give the address without it.`;
  }
  return null;
}
// Who a message came from: the address itself, never one written in the display name (addresses.ts).
const addrOf = mailAddress;
const line = (h: Header) => `- ${h.unread ? '[unread] ' : ''}${h.flagged ? '[flagged] ' : ''}${h.date ? day(h.date) : '?'} · ${clip(h.from, 60)} · ${clip(h.subject, 120)} · ${h.account} (ref ${h.ref})`;
/** A watch never starts Mail; a person's request does (Mail starts in the background). */
const asWatch = (ctx: any) => !ctx.jobId && !ctx.threadId;
/**
 * Mail its sender marked confidential ("[Confidential]", «سري») is handled at that class from here on (issue 73).
 * A list shows subject lines, so a marked subject in it counts; a listed folder the pack names counts too.
 */
function markList(list: Header[], box: string | undefined, ctx: any) {
  const top = !sensitiveSettings().mail.marks ? null : list.map((h) => subjectMark(h.subject)).reduce<string | null>((a, c) => (c === 'secret' || a === 'secret' ? 'secret' : c || a), null);
  const folder = box ? mailMark({ box }) : null;
  if (top) ctx.touchClass(top, { en: `Mail listed here is marked ${top} in its subject`, ar: `في البريد المعروض هنا رسالة موسومة بأنها ${top === 'secret' ? 'سرية للغاية' : 'سرية'} في عنوانها`, found: ['mail_mark:subject'], where: 'mail' });
  if (folder) ctx.touchClass(folder.cls, { en: folder.en, ar: folder.ar, found: [`mail_mark:${folder.by}`], where: 'mail' });
}

/** What to tell a person about recipients whose address reads as another (#302): one note for each, or null. */
function recipientsNote(...vs: unknown[]): { en: string; ar: string } | null {
  const notes = vs.flatMap(parts).map(addressNote).filter((n): n is { en: string; ar: string } => !!n);
  return notes.length ? { en: notes.map((n) => n.en).join(' '), ar: notes.map((n) => n.ar).join(' ') } : null;
}
/** The approval text, with what reads as another said in full (it is what Telegram sends as well). */
const withRecipients = (text: string, a: any) => {
  const n = recipientsNote(a?.to, a?.cc, a?.bcc);
  return n ? `${text}. ${n.en}` : text;
};
const hostOf = (address: string) => (address.split('@')[1] || '').toLowerCase();
/**
 * A subject that already starts as a reply is left as it is (issue 809): Re, Re[n], SV, AW, رد, ردا على.
 * A forward (FW, FWD, إعادة توجيه) is not a reply, so it gains one Re:.
 */
const REPLY_PREFIX = /^(?:re|aw|sv|ردًا على|رداً على|ردا على|رد)(?:\[\d+\])?\s*:/i;
function replySubject(subject: string): string {
  const s = String(subject || '').trim();
  return REPLY_PREFIX.test(s) ? s : `Re: ${s}`;
}
/** Where a reply goes when that is not who sent the message, in both languages (issue 806). */
function replyAddressNote(orig: { from: string; replyTo?: string | null }): { en: string; ar: string } | null {
  const to = orig.replyTo ? addrOf(orig.replyTo) : '';
  const from = addrOf(orig.from);
  if (!to || !from || to === from) return null;
  const differ = hostOf(to) !== hostOf(from);
  return {
    en: `The reply goes to ${to}. The message came from ${from}.${differ ? ' They are on different domains, so check this is who should receive it.' : ''} To write to the address it came from instead, name that address.`,
    ar: `الرد يذهب إلى ${to}. جاءت الرسالة من ${from}.${differ ? ' العنوانان على نطاقين مختلفين، فتأكد أن هذا هو من يجب أن يصله الرد.' : ''} للكتابة إلى العنوان الذي جاءت منه، سمِّه.`,
  };
}
/** Reply-To when the message has one, otherwise who sent it. A reply to everyone also keeps the other recipients, never this account. */
function replyRecipients(orig: { from: string; replyTo?: string | null; to: string[]; cc: string[] }, account: string, all: boolean): string[] {
  const from = addrOf(orig.from);
  const primary = (orig.replyTo ? addrOf(orig.replyTo) : '') || from;
  const list = all ? [primary, ...orig.to, ...orig.cc].map(addrOf) : [primary];
  return [...new Set(list.filter((x) => x && x !== account))];
}
/** Who a reply may be sent to: Reply-To and who sent it, plus everyone on it when answering all. */
function replyAllowed(orig: { from: string; replyTo?: string | null; to: string[]; cc: string[] }, all: boolean): Set<string> {
  const from = addrOf(orig.from);
  const replyTo = orig.replyTo ? addrOf(orig.replyTo) : '';
  return new Set([from, ...(replyTo ? [replyTo] : []), ...(all ? [...orig.to, ...orig.cc].map(addrOf) : [])].filter(Boolean));
}
/** The first few recipients, then how many more, so a long list does not push the message out of view (issue 595). */
function shortPeople(list: string[], n = 5): string {
  if (list.length <= n) return list.join(', ');
  return `${list.slice(0, n).join(', ')} and ${list.length - n} more`;
}
const peopleLine = (label: string, list: string[]) => (list.length ? `\n${label}: ${shortPeople(list)}` : '');

/** The class a filed attachment takes: the one named, else the record's, else the desk's, else Internal (issue 405). */
function filedClass(a: any, ctx: any): DataClass {
  const asked = String(a?.data_class || '').toLowerCase();
  if ((DATA_CLASSES as readonly string[]).includes(asked) && classRank(asked as DataClass) <= classRank(ctx.user.clearance)) return asked as DataClass;
  const where = String(a?.where || '');
  if (where && where !== 'library') {
    const rec = getRecord(where);
    if (rec) return asClass(rec.classification);
  }
  const desk = ctx.deskId ? getDesk(String(ctx.deskId)) : undefined;
  const entity = desk?.module && desk.inbox?.entity ? entityFor(desk.module, desk.inbox.entity) : undefined;
  return entity ? asClass(entity.classification) : 'internal';
}
function classWords(cls: DataClass): { en: string; ar: string } {
  return { en: className(cls), ar: CLASS_AR[cls] };
}
/** Mohammed, Muhammad, Mohamed and the same family of spellings, as one key. */
function personKey(s: string): string {
  return fold(s).replace(/mohamm[ae]d|muhamm[ae]d|mohamad|muhamad/g, 'muhammad');
}
function displayName(from: string): string {
  return from.replace(/<[^>]*>/g, '').replace(/"/g, '').replace(/\s+/g, ' ').trim();
}
function matchedContact(user: any, from: string) {
  const addr = addrOf(from);
  const key = personKey(displayName(from));
  for (const row of listRecords(user, { module: 'crm', entity: 'contact', limit: 500 })) {
    const rec = getRecord(row.id);
    if (!rec || !canSee(user, rec.classification, rec.acl)) continue;
    const email = String(rec.data.email || '').trim().toLowerCase();
    if (email && email === addr) return rec;
    const name = String(rec.data.name || '');
    if (key && personKey(name) === key) return rec;
  }
  return null;
}
function messageRecord(messageId: string) {
  const rows = all<{ record_id: string }>('SELECT record_id FROM record_notes WHERE instr(body, ?) > 0', `Message-ID: ${messageId}`);
  for (const row of rows) {
    const rec = getRecord(row.record_id);
    if (rec) return rec;
  }
  return null;
}
/** An encrypted PDF is named and left unread. The password is never guessed (issue 405). */
function encryptedPdf(buf: Buffer): boolean {
  const head = buf.subarray(0, 256 * 1024).toString('latin1');
  return head.includes('%PDF-') && /\/Encrypt/.test(head);
}
async function keepInLibrary(user: { id: string }, opened: OpenedPart, cls: DataClass) {
  const dir = path.join(config.dataDir, 'files', 'library');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(opened.name).toLowerCase();
  const stored = path.join(dir, `${newId()}-${slug(path.basename(opened.name, ext)) || 'file'}${ext}`);
  fs.writeFileSync(stored, opened.buf);
  try {
    return await ingest({
      title: opened.name,
      collection: 'Mail',
      classification: cls,
      acl: [`user:${user.id}`],
      owner: user.id,
      createdBy: user.id,
      source: 'upload',
      file: stored,
      fileName: opened.name,
      meta: { source: { kind: 'mail', from: opened.from, date: opened.date, subject: opened.subject, messageId: opened.messageId } },
    });
  } catch (e) {
    fs.rmSync(stored, { force: true });
    throw e;
  }
}

/** A send the server only partly accepted names both sides and tells the model not to send the same message again (issue 596). */
function deliveryWords(report: { accepted: string[]; refused: { address: string; reason: string }[] }, done: { content: string; summary: string }) {
  if (!report.refused.length) return done;
  const got = report.accepted.join(', ');
  const missed = report.refused.map((r) => `${r.address} (${r.reason})`).join(', ');
  const text = `Sent to ${got}. Not delivered to ${missed}. Do not send it again to ${got}.`;
  return { content: text, summary: text, isError: true as const };
}

function sendDraft(a: any): Draft | null {
  const to = addresses(a?.to);
  if (!to?.length) return null;
  const cc = addresses(a?.cc || []) || [];
  const bcc = addresses(a?.bcc || []) || [];
  const toNote = recipientsNote(to, cc, bcc);
  return {
    to: `${to.join(', ')}${cc.length ? ` · cc ${cc.join(', ')}` : ''}${bcc.length ? ` · bcc ${bcc.join(', ')}` : ''}`,
    ...(toNote ? { toNote } : {}),
    subject: a?.reply_to ? null : String(a?.subject || '').slice(0, 300),
    body: String(a?.body || '').slice(0, 20_000),
    editable: a?.reply_to ? ['body'] : ['subject', 'body'],
  };
}

export function registerMailTools() {
  for (const t of [
    mk('mail', {
      name: 'mail_list',
      title: { en: 'Look at your mail', ar: 'الاطلاع على بريدك' },
      description: "The person's newest mail in the Mac's Mail app, every account merged (iCloud, Gmail, Outlook, Exchange). Use unread_only for what is new.",
      parameters: { type: 'object', properties: { unread_only: { type: 'boolean' }, account: { type: 'string' }, mailbox: { type: 'string', description: 'A mailbox name; the inbox when left out.' }, limit: { type: 'number' } } },
      risk: 'read',
      preview: (a) => (a?.unread_only ? 'Look at your unread mail' : 'Look at your newest mail'),
      gate,
      run: async (a, ctx) => {
        if (asWatch(ctx) && apple(ctx.user.id) && !listAccounts(ctx.user.id).length && !(await mailRunning())) return { content: 'Mail is closed on this Mac, so nothing was checked.', isError: true };
        const got = await newest(ctx.user.id, { account: a.account ? String(a.account) : undefined, box: a.mailbox ? String(a.mailbox) : undefined, perAccount: a.unread_only ? 150 : 40, watch: asWatch(ctx) });
        let list = got.list;
        if (a.unread_only) list = list.filter((h) => h.unread);
        if (!list.length && got.failed.length) return { content: `Could not read the mail: ${got.failed.join('; ')}`, isError: true };
        const top = list.slice(0, Math.min(Number(a.limit) || 20, 40));
        markList(top, a.mailbox ? String(a.mailbox) : undefined, ctx);
        return {
          content: `${HEAD('Mail')}\n${top.length ? `${list.length} message${list.length === 1 ? '' : 's'}${list.length > top.length ? ` (newest ${top.length})` : ''}:\n${top.map(line).join('\n')}` : a.unread_only ? 'No unread mail in the inboxes.' : 'No mail found.'}${got.failed.length ? `\n(Not read: ${got.failed.join('; ')})` : ''}`,
          summary: `${list.length} message${list.length === 1 ? '' : 's'}`,
          data: { items: top.map((h) => ({ id: h.ref, label: clip(`${h.from}: ${h.subject}`, 80) })) },
        };
      },
    }),
    mk('mail', {
      name: 'mail_search',
      title: { en: 'Search your mail', ar: 'البحث في بريدك' },
      description: "Searches the person's mail. Accounts signed in inside Sullam are searched by their server, text inside messages included; the Mac's Mail app only by subject and sender of the newest few hundred messages in each inbox.",
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words in the subject or the sender.' }, from: { type: 'string', description: 'A sender name or address.' }, since_days: { type: 'number' }, account: { type: 'string' } } },
      risk: 'read',
      preview: (a) => `Search your mail for “${clip(String(a?.query || a?.from || ''), 40)}”`,
      gate,
      run: async (a, ctx) => {
        const q = String(a.query || '').toLowerCase().trim();
        const from = String(a.from || '').toLowerCase().trim();
        if (!q && !from) return { content: 'Give words to look for, or a sender.', isError: true };
        const since = Number(a.since_days) > 0 ? Date.now() - Number(a.since_days) * 86_400_000 : 0;
        const appleHits = apple(ctx.user.id) && (!a.account || !listAccounts(ctx.user.id).some((x) => x.address === String(a.account).toLowerCase()))
          ? (await headers({ account: a.account ? String(a.account) : undefined, perAccount: 400 })).filter((h) => (!q || h.subject.toLowerCase().includes(q) || h.from.toLowerCase().includes(q)) && (!from || h.from.toLowerCase().includes(from)) && (!since || new Date(h.date).getTime() >= since))
          : [];
        const imapHits = (await Promise.all(listAccounts(ctx.user.id).filter((x) => !a.account || x.address === String(a.account).toLowerCase() || x.name === a.account).map((x) => imapSearch(x, { query: String(a.query || '') || undefined, from: String(a.from || '') || undefined, sinceDays: Number(a.since_days) || undefined }).catch(() => [])))).flat();
        const hits = [...appleHits, ...imapHits].sort((x, y) => y.date.localeCompare(x.date));
        const top = hits.slice(0, 20);
        markList(top, undefined, ctx);
        return {
          content: `${HEAD('Mail')}\n${top.length ? `${hits.length} match${hits.length === 1 ? '' : 'es'} among the newest messages${hits.length > top.length ? ` (newest ${top.length})` : ''}:\n${top.map(line).join('\n')}` : 'Nothing matches among the newest messages. Older mail and the text inside messages are not searched here.'}`,
          summary: `${hits.length} match${hits.length === 1 ? '' : 'es'}`,
          data: { items: top.map((h) => ({ id: h.ref, label: clip(`${h.from}: ${h.subject}`, 80) })) },
        };
      },
    }),
    mk('mail', {
      name: 'mail_read',
      title: { en: 'Read an email', ar: 'قراءة رسالة بريد' },
      description: 'Reads one message (ref from mail_list or mail_search): who it is from, where a reply goes when that differs, its text without quoted earlier messages, then who it is to (a long list keeps the first few). A forward and a calendar invitation are read. Attachments are named.',
      parameters: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] },
      risk: 'read',
      preview: () => 'Read an email',
      gate,
      run: async (a, ctx) => {
        const m = await readAny(String(a.ref), ctx.user.id);
        const prose = plainText(m.text);
        const text = m.extra ? `${prose}\n\n${m.extra}` : prose;
        const mark = mailMark({ subject: m.subject, text, from: m.from, box: m.box, sensitivity: m.sensitivity });
        if (mark) ctx.touchClass(mark.cls, { en: mark.en, ar: mark.ar, found: [`mail_mark:${mark.by}`], where: 'mail_read' });
        const n = ctx.cite({ title: m.subject, snippet: prose.slice(0, 200) });
        return {
          content: `${HEAD('Mail')}\n[${n}] ${m.subject}\nFrom: ${m.from}${m.replyTo ? `\nReply-To: ${m.replyTo}` : ''}\nDate: ${m.date ? day(m.date) : '?'} · ${m.account}\n\n${text}${peopleLine('To', m.to)}${peopleLine('Cc', m.cc)}${m.attachments.length ? `\nAttachments: ${m.attachments.join(', ')}` : ''}`,
          summary: clip(m.subject, 80),
        };
      },
    }),
    mk('mail', {
      name: 'mail_draft',
      title: { en: 'Draft an email', ar: 'صياغة رسالة بريد' },
      description: 'Prepares a new message, or a reply (reply_to: a ref), for the person to check and send themselves: in an account signed in inside Sullam it goes to that account\'s Drafts (on the iPhone too); otherwise it opens in Mail on the Mac. A reply is addressed to Reply-To when the message has one. Nothing is sent.',
      parameters: { type: 'object', properties: { to: { type: 'string', description: 'Addresses, separated by commas.' }, cc: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' }, reply_to: { type: 'string' }, reply_all: { type: 'boolean' }, account: { type: 'string' } }, required: ['body'] },
      risk: 'draft',
      // A draft in an account signed in inside Sullam is written to that mail server: like any outside
      // party, it gets Internal material at most (server/agent/toolrun.ts). Mail on the Mac is the person's own app.
      ceiling: (a, user) => {
        let acct: MailAccount | null = null;
        try {
          acct = a?.reply_to ? (isImap(a.reply_to) ? parseImapRef(String(a.reply_to), user.id).account : null) : sender(user.id, a?.account ? String(a.account) : undefined);
        } catch {
          acct = null;
        }
        return acct ? { max: 'internal', to: { en: `the mail account ${acct.address}`, ar: `حساب البريد ${acct.address}` }, change: 'they can write the message themselves' } : null;
      },
      preview: (a) => withRecipients(a?.reply_to ? 'Open a reply in Mail for you to send' : `Open a message to ${clip(String(a?.to || ''), 60)} in Mail for you to send`, a),
      gate,
      run: async (a, ctx) => {
        if (a.reply_to && isImap(a.reply_to)) {
          const r = parseImapRef(String(a.reply_to), ctx.user.id);
          const orig = await imapRead(String(a.reply_to), ctx.user.id);
          const to = replyRecipients(orig, r.account.address, !!a.reply_all);
          await imapDraft(r.account, { to, subject: replySubject(orig.subject), body: String(a.body || ''), inReplyTo: orig.messageId, references: orig.references });
          return { content: `The reply is in the Drafts of ${r.account.address}, on the iPhone too, for the person to check and send.`, summary: 'Reply in Drafts' };
        }
        if (a.reply_to) {
          await reply(String(a.reply_to), String(a.body || ''), !!a.reply_all, 'draft');
          return { content: 'The reply is open in Mail on the Mac for the person to check and send.', summary: 'Reply open in Mail' };
        }
        const to = addresses(a.to);
        if (!to?.length) return { content: 'Give at least one email address in to.', isError: true };
        const acct = sender(ctx.user.id, a.account ? String(a.account) : undefined);
        if (acct) {
          await imapDraft(acct, { to, cc: addresses(a.cc || []) || [], subject: String(a.subject || ''), body: String(a.body || '') });
          return { content: `The message is in the Drafts of ${acct.address}, on the iPhone too, for the person to check and send.`, summary: 'Message in Drafts' };
        }
        await compose({ to, cc: addresses(a.cc || []) || [], subject: String(a.subject || ''), body: String(a.body || '') }, 'draft');
        return { content: 'The message is open in Mail on the Mac for the person to check and send.', summary: 'Message open in Mail' };
      },
    }),
    mk('mail', {
      name: 'mail_send',
      title: { en: 'Send an email', ar: 'إرسال رسالة بريد' },
      description: "Sends an email from the person's Mail on the Mac, or a reply (reply_to: a ref). A reply goes to Reply-To when the message has one, and may also go to the address it came from; with reply_all, to everyone on it. Always asks first, showing the message.",
      parameters: { type: 'object', properties: { to: { type: 'string', description: 'Addresses, separated by commas.' }, cc: { type: 'string' }, bcc: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' }, reply_to: { type: 'string' }, reply_all: { type: 'boolean' }, account: { type: 'string', description: 'The address to send from; the default account when left out.' } }, required: ['to', 'body'] },
      risk: 'external',
      alwaysApprove: true,
      guard: (a) => {
        const hidden = hiddenInAddresses(a?.to, a?.cc, a?.bcc);
        if (hidden) return hidden;
        if (!addresses(a?.to)?.length) return 'Give the recipients as email addresses in to.';
        if ((a?.cc && !addresses(a.cc)) || (a?.bcc && !addresses(a.bcc))) return 'Every address in cc and bcc must be an email address.';
        if (!String(a?.body || '').trim()) return 'The message needs text.';
        if (!a?.reply_to && !String(a?.subject || '').trim()) return 'A new message needs a subject.';
        if (a?.reply_to && !isImap(a.reply_to)) parseRef(String(a.reply_to));
        return null;
      },
      preview: (a) => withRecipients(`${a?.reply_to ? 'Send a reply' : 'Send an email'} to ${clip(String(a?.to || ''), 80)}`, a),
      // A new message is ready at once (mail-check reads the card without waiting). A reply looks the
      // message up first, so the card can name Reply-To (issue 806).
      draft: (a, ctx) => {
        const base = sendDraft(a);
        if (!base || !a?.reply_to || !isImap(a.reply_to)) return base;
        return imapRead(String(a.reply_to), ctx.user.id)
          .then((orig) => {
            const extra = replyAddressNote(orig);
            if (!extra) return base;
            const toNote = base.toNote ? { en: `${extra.en} ${base.toNote.en}`, ar: `${extra.ar} ${base.toNote.ar}` } : extra;
            return { ...base, toNote };
          })
          .catch(() => base);
      },
      // A reply approved more than ten minutes ago is looked at again first (round 19): if the sender wrote
      // again since the card was shown, the reply may no longer fit, so it is not sent.
      recheck: async (a, ctx, since) => {
        if (!a?.reply_to) return null;
        const ref = String(a.reply_to);
        const after = Date.parse(since);
        if (isImap(ref)) {
          const r = parseImapRef(ref, ctx.user.id);
          const orig = await imapRead(ref, ctx.user.id);
          const from = addrOf(orig.from);
          const newer = (await imapSearch(r.account, { from, sinceDays: 3 }, 20)).filter((h) => h.ref !== ref && Date.parse(h.date) > after);
          return newer.length ? `${orig.from} wrote again (“${clip(newer[0].subject, 80)}”) after this reply was shown to the person.` : null;
        }
        const orig = await readMessage(ref);
        const from = addrOf(orig.from);
        const newer = (await headers({ account: orig.account, box: orig.box, perAccount: 40 })).filter((h) => h.ref !== ref && addrOf(h.from) === from && Date.parse(h.date) > after);
        return newer.length ? `${orig.from} wrote again (“${clip(newer[0].subject, 80)}”) after this reply was shown to the person.` : null;
      },
      gate,
      run: async (a, ctx) => {
        // What the person approved, with their edits; never the model's own arguments.
        const ok = ctx.approved?.draft;
        if (!ok) return { content: 'Nothing was sent: a message is sent only after the person approves it.', isError: true };
        const to = addresses(a.to)!;
        if (a.reply_to && isImap(a.reply_to)) {
          const r = parseImapRef(String(a.reply_to), ctx.user.id);
          const orig = await imapRead(String(a.reply_to), ctx.user.id);
          const should = replyAllowed(orig, !!a.reply_all);
          const from = addrOf(orig.from);
          const replyTo = orig.replyTo ? addrOf(orig.replyTo) : '';
          const who = replyTo && replyTo !== from ? `${replyTo} (where it asks for replies) or ${from} (who sent it)` : from;
          if (!to.every((x) => should.has(x.toLowerCase()))) return { content: `Nothing was sent: a reply goes to ${who}${a.reply_all ? ', and everyone on it' : ''}. To write to someone else, send a new message.`, summary: 'Not sent: the reply named someone the message did not come from', isError: true };
          const report = await imapSend(r.account, { to, cc: addresses(a.cc || []) || [], subject: replySubject(orig.subject), body: ok.body, inReplyTo: orig.messageId, references: orig.references });
          return deliveryWords(report, { content: `Sent a reply to ${to.join(', ')} from ${r.account.address}.`, summary: `Replied to ${clip(to.join(', '), 60)}${ctx.approved?.edited ? ' (edited)' : ''}` });
        }
        if (a.reply_to) {
          const orig = await readMessage(String(a.reply_to));
          const should = new Set([addrOf(orig.from), ...(a.reply_all ? [...orig.to, ...orig.cc].map(addrOf) : [])]);
          if (!to.every((x) => should.has(x.toLowerCase()))) return { content: `Nothing was sent: a reply goes to who the message came from (${addrOf(orig.from)}${a.reply_all ? ' and everyone on it' : ''}). To write to someone else, send a new message.`, summary: 'Not sent: the reply named someone the message did not come from', isError: true };
          await reply(String(a.reply_to), ok.body, !!a.reply_all, 'send');
          return { content: `Sent a reply to ${orig.from}${a.reply_all ? ' and everyone on it' : ''}.`, summary: `Replied to ${clip(orig.from, 60)}${ctx.approved?.edited ? ' (edited)' : ''}` };
        }
        const acct = sender(ctx.user.id, a.account ? String(a.account) : undefined);
        if (acct) {
          const report = await imapSend(acct, { to, cc: addresses(a.cc || []) || [], bcc: addresses(a.bcc || []) || [], subject: ok.subject || String(a.subject || ''), body: ok.body });
          return deliveryWords(report, { content: `Sent “${ok.subject || a.subject}” to ${to.join(', ')} from ${acct.address}.`, summary: `Sent to ${clip(to.join(', '), 60)}${ctx.approved?.edited ? ' (edited)' : ''}` });
        }
        if (!apple(ctx.user.id)) return { content: `Nothing was sent: ${a.account} is not one of the accounts Sullam can send from.`, isError: true };
        await compose({ to, cc: addresses(a.cc || []) || [], bcc: addresses(a.bcc || []) || [], subject: ok.subject || String(a.subject || ''), body: ok.body, from: a.account ? String(a.account) : undefined }, 'send');
        return { content: `Sent “${ok.subject || a.subject}” to ${to.join(', ')}.`, summary: `Sent to ${clip(to.join(', '), 60)}${ctx.approved?.edited ? ' (edited)' : ''}` };
      },
    }),
    mk('mail', {
      name: 'mail_change',
      title: { en: 'Tidy your mail', ar: 'ترتيب بريدك' },
      description: 'Marks messages read or unread, flags or unflags them, archives them or moves them to a mailbox (refs from mail_list or mail_search, at most 20). Nothing is deleted.',
      parameters: { type: 'object', properties: { refs: { type: 'array', items: { type: 'string' } }, action: { type: 'string', enum: ['read', 'unread', 'flag', 'unflag', 'archive', 'move'] }, mailbox: { type: 'string', description: 'For move: the mailbox name.' } }, required: ['refs', 'action'] },
      risk: 'write',
      remember: true,
      preview: (a) => `${({ read: 'Mark read', unread: 'Mark unread', flag: 'Flag', unflag: 'Unflag', archive: 'Archive', move: `Move to ${a?.mailbox || 'a mailbox'}` } as Record<string, string>)[a?.action] || 'Change'}: ${Array.isArray(a?.refs) ? a.refs.length : 0} message${Array.isArray(a?.refs) && a.refs.length === 1 ? '' : 's'}`,
      gate,
      run: async (a, ctx) => {
        const refs = (Array.isArray(a.refs) ? a.refs : []).map(String).slice(0, 20);
        if (!refs.length) return { content: 'Give the refs of the messages.', isError: true };
        const action = String(a.action) as Change;
        if (!['read', 'unread', 'flag', 'unflag', 'archive', 'move'].includes(action)) return { content: 'Choose read, unread, flag, unflag, archive or move.', isError: true };
        if (action === 'move' && !a.mailbox) return { content: 'Name the mailbox to move them to.', isError: true };
        const mine = refs.filter(isImap);
        const theirs = refs.filter((r) => !isImap(r));
        const n = (theirs.length ? await change(theirs, action, a.mailbox ? String(a.mailbox) : '') : 0) + (mine.length ? await imapChange(ctx.user.id, mine, action, a.mailbox ? String(a.mailbox) : '') : 0);
        return { content: `Done for ${n} message${n === 1 ? '' : 's'}.${action === 'archive' || action === 'move' ? ' They can be moved back in Mail.' : ''}`, summary: `${action} · ${n}`, data: { refs, action } };
      },
    }),
    mk('mail', {
      name: 'mail_attachment',
      title: { en: 'Open an attachment', ar: 'فتح مرفق' },
      description: 'Opens one attachment of a message signed in inside Sullam (ref, and the file name or its number, 1 being the first). A program, a script, a macro file and a file over 15 MB are refused. An encrypted PDF asks for the password. Mail on the Mac only lists names.',
      parameters: { type: 'object', properties: { ref: { type: 'string' }, file: { type: 'string', description: 'The file name, or its number in the list.' } }, required: ['ref', 'file'] },
      risk: 'read',
      preview: (a) => `Open ${clip(String(a?.file || 'an attachment'), 60)}`,
      gate,
      run: async (a, ctx) => {
        const ref = String(a.ref || '');
        if (!isImap(ref)) return { content: 'Opening one attachment is only for an account signed in inside Sullam. Mail on the Mac only lists names.', isError: true };
        const opened = await imapOpenPart(ref, ctx.user.id, String(a.file || ''));
        if (encryptedPdf(opened.buf)) return { content: 'This file is encrypted. Give the password to open it.', isError: true };
        const row = await addFile(ctx.user, { name: opened.name, type: opened.type, buf: opened.buf });
        const text = partsOf(ctx.user, row).map((p) => (p.heading ? `${p.heading}\n${p.text}` : p.text)).join('\n\n');
        return { content: `${HEAD('Mail')}\n${opened.name}\n\n${text}`.trimEnd(), summary: opened.name };
      },
    }),
    mk('mail', {
      name: 'mail_file',
      title: { en: 'File an attachment', ar: 'حفظ مرفق' },
      description: 'Keeps one attachment in the Library or on a record, after the person agrees. Names the data class. where is "library" or a record id.',
      parameters: { type: 'object', properties: { ref: { type: 'string' }, file: { type: 'string' }, where: { type: 'string', description: 'library, or a record id.' }, data_class: { type: 'string' } }, required: ['ref', 'file', 'where'] },
      risk: 'write',
      alwaysApprove: true,
      preview: (a) => `File ${clip(String(a?.file || 'an attachment'), 40)}`,
      draft: (a, ctx) => {
        const cls = filedClass(a, ctx);
        const words = classWords(cls);
        const name = String(a?.file || 'the file');
        const where = String(a?.where || '');
        const rec = where && where !== 'library' ? getRecord(where) : undefined;
        const place = where === 'library' ? 'the Library' : rec?.title || 'the record';
        const placeAr = where === 'library' ? 'المكتبة' : rec?.title || 'السجل';
        return {
          to: where === 'library' ? 'Library' : rec?.title || where,
          subject: name,
          body: `File ${name} in ${place} as ${words.en}.\nحفظ ${name} في ${placeAr} بتصنيف ${words.ar}.`,
          editable: ['body'],
          dataClass: cls,
        } satisfies Draft;
      },
      gate,
      run: async (a, ctx) => {
        if (!ctx.approved) return { content: 'Nothing was filed: a file is kept only after the person agrees.', isError: true };
        const ref = String(a.ref || '');
        if (!isImap(ref)) return { content: 'Filing one attachment is only for an account signed in inside Sullam. Mail on the Mac only lists names.', isError: true };
        const cls = filedClass(a, ctx);
        const words = classWords(cls);
        const where = String(a.where || '');
        const opened = await imapOpenPart(ref, ctx.user.id, String(a.file || ''));
        if (encryptedPdf(opened.buf)) return { content: 'This file is encrypted. Give the password to open it.', isError: true };
        const came = opened.messageId ? `Message ${opened.messageId}.` : 'The message had no Message-ID.';
        if (where === 'library') {
          const doc = await keepInLibrary(ctx.user, opened, cls);
          return { content: `Filed ${opened.name} in the Library as ${words.en} (${doc.id}). ${came}`, summary: `Filed ${opened.name}` };
        }
        const rec = getRecord(where);
        if (!rec || !canSee(ctx.user, rec.classification, rec.acl)) return { content: 'Nothing was filed: that record is not one you can add a file to.', isError: true };
        const saved = saveFile(opened.name, opened.type || 'application/octet-stream', opened.buf, ctx.user.id);
        insertNote({
          recordId: rec.id,
          body: `Filed ${saved.name} (${saved.id}) as ${words.en}. ${came}`,
          bodyAr: `حُفظ ${saved.name} (${saved.id}) بتصنيف ${words.ar}. ${came}`,
          by: ctx.user.id,
          byType: 'agent',
          jobId: ctx.jobId ?? null,
        });
        return { content: `Filed ${saved.name} on ${rec.title} as ${words.en}. ${came}`, summary: `Filed on ${rec.title}` };
      },
    }),
    mk('mail', {
      name: 'mail_record',
      title: { en: 'Make a record from a message', ar: 'إنشاء سجل من رسالة' },
      description: 'Makes one record from a message, after the person agrees. The same message is not made twice. A matching contact is named with the spelling already stored.',
      parameters: { type: 'object', properties: { ref: { type: 'string' }, module: { type: 'string' }, entity: { type: 'string' } }, required: ['ref'] },
      risk: 'write',
      alwaysApprove: true,
      preview: () => 'Make a record from this message',
      draft: async (a, ctx) => {
        const ref = String(a?.ref || '');
        if (!isImap(ref)) return null;
        const m = await imapRead(ref, ctx.user.id);
        const contact = matchedContact(ctx.user, m.from);
        const who = contact ? String(contact.data.name || '') : displayName(m.from);
        const cls = filedClass({ where: '' }, ctx);
        const idLine = m.messageId ? '' : 'This message has no Message-ID, so a second save cannot be recognised as the same one.\n';
        const body = [`From: ${m.from}`, contact ? `This matches ${who} (${contact.id}).` : '', idLine, m.text, '', `من: ${who || m.from}`, 'ستُحفظ هذه الرسالة كسجل.'].filter((x) => x !== '').join('\n');
        return {
          to: who || m.from,
          subject: m.subject,
          body,
          editable: ['subject', 'body'],
          dataClass: cls,
        } satisfies Draft;
      },
      gate,
      run: async (a, ctx) => {
        if (!ctx.approved?.draft) return { content: 'Nothing was saved: a record is made only after the person agrees.', isError: true };
        const ref = String(a.ref || '');
        if (!isImap(ref)) return { content: 'Making a record from one part of a message is only for an account signed in inside Sullam.', isError: true };
        const m = await imapRead(ref, ctx.user.id);
        if (m.messageId) {
          const prior = messageRecord(m.messageId);
          if (prior) return { content: `This message is already ${prior.title} (${prior.id}).`, summary: prior.title };
        }
        const contact = matchedContact(ctx.user, m.from);
        const who = contact ? String(contact.data.name || displayName(m.from)) : displayName(m.from) || m.from;
        const ok = ctx.approved.draft;
        const module = String(a.module || 'inquiries');
        const entity = String(a.entity || 'inquiry');
        const arabic = (m.text.match(/[\u0600-\u06FF]/g) || []).length > (m.text.match(/[A-Za-z]/g) || []).length;
        const rec = createRecordAs({ kind: 'agent', user: ctx.user, jobId: ctx.jobId ?? null }, module, entity, {
          ref: `INQ-MAIL-${newId('').slice(0, 8).toUpperCase()}`,
          citizen_name: who,
          subject: ok.subject || m.subject,
          question: ok.body,
          channel: 'email',
          language: arabic ? 'ar' : 'en',
          status: 'new',
          received_at: m.date,
        });
        insertNote({
          recordId: rec.id,
          body: `From: ${m.from}\nDate: ${m.date}\nSubject: ${m.subject}\n${m.messageId ? `Message-ID: ${m.messageId}` : 'This message has no Message-ID, so a second save cannot be recognised as the same one.'}`,
          bodyAr: `من: ${m.from}\nالتاريخ: ${m.date}\nالموضوع: ${m.subject}\n${m.messageId ? `Message-ID: ${m.messageId}` : 'هذه الرسالة بلا معرّف، فلا يُعرف تكرارها.'}`,
          by: ctx.user.id,
          byType: 'agent',
          jobId: ctx.jobId ?? null,
        });
        return { content: `Saved ${rec.title} (${rec.id}). A reply can quote ${rec.title}.`, summary: rec.title };
      },
    }),
  ])
    registerTool(t);
}
