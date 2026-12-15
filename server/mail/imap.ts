// Mail accounts signed in inside Sullam (stage 12): Gmail, iCloud or any IMAP account, with an app password the
// person makes at their provider and pastes in Settings → Connections. Beside the Mac's Mail app this adds
// search inside message text (the server searches), drafts that appear on the iPhone (kept in the account's
// Drafts), attachments listed from the message itself, and it works with Mail closed. Outlook and Microsoft
// 365 allow no app password, so they stay with the Mac's Mail app.
//
// Passwords are sealed (config.ts seal) and never sent back to the page. Every connection passes the
// outgoing-traffic rule first. Checks replace the connection (setImapFactory, setSmtpFactory).
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { all, get, registerMigration, run, uid as newId } from '../db.ts';
import { seal, unseal } from '../config.ts';
import { assertEgress } from '../integrations/egress.ts';
import { extractEml } from '../kb/formats.ts';
import type { Header, Message, Outgoing } from './apple.ts';

registerMigration(
  '143_mail_accounts',
  `CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, address TEXT NOT NULL,
  imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_secure INTEGER NOT NULL,
  username TEXT NOT NULL, password_sealed TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX mail_accounts_owner ON mail_accounts(owner);`,
);

export type MailKind = 'gmail' | 'icloud' | 'other';
export interface MailAccount {
  id: string;
  owner: string;
  kind: MailKind;
  name: string;
  address: string;
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: number;
  username: string;
  password_sealed: string;
  created_at: string;
}

/** Where each provider's servers are. Outlook is not here: Microsoft allows no app password. */
export const PRESETS: Record<Exclude<MailKind, 'other'>, { imap: [string, number]; smtp: [string, number, boolean]; help: { en: string; ar: string; link: string } }> = {
  gmail: {
    imap: ['imap.gmail.com', 993],
    smtp: ['smtp.gmail.com', 465, true],
    help: { en: 'Turn on 2-Step Verification, then make an app password at Google and paste it here.', ar: 'فعّل التحقق بخطوتين، ثم أنشئ كلمة مرور للتطبيق لدى Google والصقها هنا.', link: 'https://myaccount.google.com/apppasswords' },
  },
  icloud: {
    imap: ['imap.mail.me.com', 993],
    smtp: ['smtp.mail.me.com', 587, false],
    help: { en: 'Make an app-specific password at Apple (Sign-In and Security) and paste it here.', ar: 'أنشئ كلمة مرور خاصة بالتطبيق لدى Apple (تسجيل الدخول والأمان) والصقها هنا.', link: 'https://account.apple.com/account/manage' },
  },
};

// ---- the connections (replaceable in checks) ----------------------------------------------------------------
export interface ImapLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  list(): Promise<{ path: string; specialUse?: string }[]>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  mailbox: false | { exists: number; path: string };
  fetch(range: string | number[], query: Record<string, unknown>, opts?: { uid?: boolean }): AsyncIterable<any>;
  fetchOne(seq: string, query: Record<string, unknown>, opts?: { uid?: boolean }): Promise<any>;
  search(query: Record<string, unknown>, opts?: { uid?: boolean }): Promise<number[] | false>;
  messageFlagsAdd(range: string, flags: string[], opts?: { uid?: boolean }): Promise<unknown>;
  messageFlagsRemove(range: string, flags: string[], opts?: { uid?: boolean }): Promise<unknown>;
  messageMove(range: string, dest: string, opts?: { uid?: boolean }): Promise<unknown>;
  append(path: string, content: Buffer | string, flags?: string[]): Promise<unknown>;
}
export interface SmtpLike {
  sendMail(m: { envelope: { from: string; to: string[] }; raw: Buffer }): Promise<unknown>;
}
type ImapFactory = (a: MailAccount, pass: string) => ImapLike;
type SmtpFactory = (a: MailAccount, pass: string) => SmtpLike;
let imapFactory: ImapFactory = (a, pass) => new ImapFlow({ host: a.imap_host, port: a.imap_port, secure: true, auth: { user: a.username, pass }, logger: false, socketTimeout: 60_000 }) as unknown as ImapLike;
let smtpFactory: SmtpFactory = (a, pass) => nodemailer.createTransport({ host: a.smtp_host, port: a.smtp_port, secure: !!a.smtp_secure, requireTLS: !a.smtp_secure, auth: { user: a.username, pass } }) as unknown as SmtpLike;
export const setImapFactory = (f: ImapFactory) => (imapFactory = f);
export const setSmtpFactory = (f: SmtpFactory) => (smtpFactory = f);

// ---- accounts ----------------------------------------------------------------------------------------
export const listAccounts = (owner: string) => all<MailAccount>('SELECT * FROM mail_accounts WHERE owner = ? ORDER BY created_at', owner);
export const getAccount = (id: string) => get<MailAccount>('SELECT * FROM mail_accounts WHERE id = ?', id) || null;
export const accountView = (a: MailAccount) => ({ id: a.id, kind: a.kind, name: a.name, address: a.address, imapHost: a.imap_host, smtpHost: a.smtp_host });

export interface NewAccount {
  kind: MailKind;
  address: string;
  password: string;
  name?: string;
  username?: string;
  imapHost?: string;
  imapPort?: number;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
}
export function draftAccount(owner: string, b: NewAccount): MailAccount {
  const address = String(b.address || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error('Give the email address.');
  const pass = String(b.password || '').replace(/\s+/g, '');
  if (pass.length < 6) throw new Error('Paste the app password.');
  const kind: MailKind = b.kind === 'gmail' || b.kind === 'icloud' ? b.kind : 'other';
  const p = kind === 'other' ? null : PRESETS[kind];
  const imapHost = p ? p.imap[0] : String(b.imapHost || '').trim();
  const smtpHost = p ? p.smtp[0] : String(b.smtpHost || '').trim();
  if (!imapHost || !smtpHost) throw new Error('Give the incoming (IMAP) and outgoing (SMTP) servers.');
  for (const h of [imapHost, smtpHost]) assertEgress(`https://${h}`);
  return {
    id: newId('mac_'),
    owner,
    kind,
    name: String(b.name || '').trim().slice(0, 60) || address,
    address,
    imap_host: imapHost,
    imap_port: p ? p.imap[1] : Number(b.imapPort) || 993,
    smtp_host: smtpHost,
    smtp_port: p ? p.smtp[1] : Number(b.smtpPort) || 465,
    smtp_secure: (p ? p.smtp[2] : b.smtpSecure !== false && (Number(b.smtpPort) || 465) === 465) ? 1 : 0,
    username: String(b.username || '').trim() || address,
    password_sealed: seal(pass)!,
    created_at: new Date().toISOString(),
  };
}
export function saveAccount(a: MailAccount) {
  run(
    'INSERT INTO mail_accounts (id, owner, kind, name, address, imap_host, imap_port, smtp_host, smtp_port, smtp_secure, username, password_sealed, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    a.id, a.owner, a.kind, a.name, a.address, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.smtp_secure, a.username, a.password_sealed, a.created_at,
  );
}
export const removeAccount = (id: string, owner: string) => run('DELETE FROM mail_accounts WHERE id = ? AND owner = ?', id, owner);

/** Opens a connection, runs `fn`, and always closes it. Errors come back in plain words. */
async function session<T>(a: MailAccount, fn: (c: ImapLike) => Promise<T>): Promise<T> {
  assertEgress(`https://${a.imap_host}`);
  const c = imapFactory(a, unseal(a.password_sealed) || '');
  try {
    await c.connect();
  } catch (e) {
    const m = String((e as any)?.responseText || (e as Error).message || '');
    throw new Error(/auth|credentials|password|login/i.test(m) ? `${a.address} turned the password down. Make a new app password and add the account again.` : `Could not reach ${a.imap_host}: ${m.slice(0, 160)}`);
  }
  try {
    return await fn(c);
  } finally {
    await c.logout().catch(() => {});
  }
}
/** Signs in once, for Test and before an account is saved. */
export const testAccount = (a: MailAccount) => session(a, async (c) => (await c.list()).length);

async function boxes(c: ImapLike) {
  const list = await c.list();
  const use = (u: string) => list.find((b) => b.specialUse === u)?.path;
  return { sent: use('\\Sent'), drafts: use('\\Drafts'), archive: use('\\Archive') || use('\\All'), all: list.map((b) => b.path) };
}

// ---- references: i_ + account, mailbox and the message's uid -----------------------------------------------
export const imapRef = (accountId: string, box: string, uid: number | string) => `i_${Buffer.from(`${accountId}\u001f${box}\u001f${uid}`).toString('base64url')}`;
export function parseImapRef(ref: string, owner: string): { account: MailAccount; box: string; uid: string } {
  if (!/^i_[\w-]+$/.test(ref)) throw new Error('That is not a message reference from mail_list or mail_search.');
  const [id, box, uid] = Buffer.from(ref.slice(2), 'base64url').toString('utf8').split('\u001f');
  const account = id ? getAccount(id) : null;
  if (!account || account.owner !== owner || !box || !/^\d+$/.test(uid || '')) throw new Error('That message is not in one of your accounts.');
  return { account, box, uid };
}

// A display name is the sender's own text: its angle brackets and quotes are taken out, so the address in
// brackets is always the one the message came from or went to.
const nameOf = (a: { name?: string; address?: string } | undefined) => {
  if (!a) return '';
  const name = String(a.name || '').replace(/[<>"]/g, ' ').replace(/\s+/g, ' ').trim();
  return name ? `${name} <${a.address}>` : a.address || '';
};
function headerOf(a: MailAccount, box: string, m: any): Header {
  const flags: Set<string> = m.flags instanceof Set ? m.flags : new Set(m.flags || []);
  return {
    ref: imapRef(a.id, box, m.uid),
    account: a.name,
    box,
    subject: m.envelope?.subject || '(no subject)',
    from: nameOf(m.envelope?.from?.[0]),
    date: new Date(m.internalDate || m.envelope?.date || 0).toISOString(),
    unread: !flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
  };
}

/** The newest messages of a mailbox (the inbox by default). */
export function imapHeaders(a: MailAccount, n = 40, box = 'INBOX'): Promise<Header[]> {
  return session(a, async (c) => {
    const lock = await c.getMailboxLock(box);
    try {
      const exists = c.mailbox ? c.mailbox.exists : 0;
      if (!exists) return [];
      const out: Header[] = [];
      for await (const m of c.fetch(`${Math.max(1, exists - n + 1)}:*`, { uid: true, envelope: true, flags: true, internalDate: true })) out.push(headerOf(a, box, m));
      return out.sort((x, y) => y.date.localeCompare(x.date));
    } finally {
      lock.release();
    }
  });
}

/** The server searches the text of every message: Gmail with its own search words, others with IMAP's. */
export function imapSearch(a: MailAccount, opts: { query?: string; from?: string; sinceDays?: number }, n = 20): Promise<Header[]> {
  return session(a, async (c) => {
    const box = a.kind === 'gmail' ? (await boxes(c)).all.find((p) => /\[Gmail\]\/All Mail|^\[Google Mail\]\/All Mail/i.test(p)) || 'INBOX' : 'INBOX';
    const lock = await c.getMailboxLock(box);
    try {
      const since = opts.sinceDays ? new Date(Date.now() - opts.sinceDays * 86_400_000) : undefined;
      const q: Record<string, unknown> =
        a.kind === 'gmail'
          ? { gmraw: [opts.query, opts.from ? `from:${opts.from}` : '', opts.sinceDays ? `newer_than:${Math.ceil(opts.sinceDays)}d` : ''].filter(Boolean).join(' ') }
          : { ...(opts.query ? { text: opts.query } : {}), ...(opts.from ? { from: opts.from } : {}), ...(since ? { since } : {}) };
      const uids = ((await c.search(q, { uid: true })) || []).slice(-200);
      if (!uids.length) return [];
      const out: Header[] = [];
      for await (const m of c.fetch(uids.slice(-n), { uid: true, envelope: true, flags: true, internalDate: true }, { uid: true })) out.push(headerOf(a, box, m));
      return out.sort((x, y) => y.date.localeCompare(x.date));
    } finally {
      lock.release();
    }
  });
}

// ---- threads --------------------------------------------------------------------------------------------
const MSG_ID = /<[^<>\s]+>/g;
/**
 * The thread a message belongs to: the ids in its References header, oldest first, or its In-Reply-To where
 * the sender's mail program wrote no References. Read from the message's own headers (never its body), and
 * only well-formed ids are kept, each once: this text comes from outside and goes into a header of the reply.
 */
export function threadOf(source: Buffer): string[] {
  const raw = source.subarray(0, 256 * 1024).toString('latin1');
  const end = raw.search(/\r?\n\r?\n/);
  const head = (end < 0 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const header = (name: string) => new RegExp(`^${name}:(.*)$`, 'im').exec(head)?.[1] || '';
  const refs = header('References').match(MSG_ID) || [];
  return [...new Set(refs.length ? refs : header('In-Reply-To').match(MSG_ID) || [])];
}
/** The most ids a reply's References carries: a longer thread keeps its first and its latest. */
const MAX_REFS = 40;
/** References for a reply: the thread so far, then the message answered, so mail programs keep the conversation in one piece. */
export function referencesFor(thread: string | undefined, answered: string): string {
  const ids = [...new Set((thread?.match(MSG_ID) || []).filter((id) => id !== answered)), answered];
  return (ids.length > MAX_REFS ? [ids[0], ...ids.slice(-(MAX_REFS - 1))] : ids).join(' ');
}

export function imapRead(ref: string, owner: string): Promise<Message & { messageId?: string; references?: string }> {
  const r = parseImapRef(ref, owner);
  return session(r.account, async (c) => {
    const lock = await c.getMailboxLock(r.box);
    try {
      const m = await c.fetchOne(r.uid, { uid: true, source: true, envelope: true, flags: true, internalDate: true }, { uid: true });
      if (!m?.source) throw new Error('That message is no longer there.');
      const mail = extractEml(Buffer.from(m.source));
      const list = (s: string | null) => (s || '').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
      // Recipients from the parsed envelope where the server gives it (a display name may hold a comma or an address).
      const people = (e: any[] | undefined, s: string | null) => (Array.isArray(e) && e.length ? e.map(nameOf).filter(Boolean) : list(s));
      const h = headerOf(r.account, r.box, m);
      return { ...h, to: people(m.envelope?.to, mail.to), cc: people(m.envelope?.cc, mail.cc), replyTo: mail.replyTo, text: mail.lead, extra: mail.extra || undefined, attachments: mail.attachments, sensitivity: mail.sensitivity, messageId: m.envelope?.messageId, references: threadOf(Buffer.from(m.source)).join(' ') || m.envelope?.inReplyTo };
    } finally {
      lock.release();
    }
  });
}

/** One attachment, named or numbered, fetched on its own. A program, a script, a macro file and a file over 15 MB are refused before the bytes are downloaded (issue 405). */
const PART_LIMIT = 15 * 1024 * 1024;
const PROGRAM_EXT = new Set(['.exe', '.dll', '.bat', '.cmd', '.com', '.scr', '.msi', '.app', '.dmg', '.apk']);
const SCRIPT_EXT = new Set(['.js', '.mjs', '.cjs', '.sh', '.bash', '.command', '.ps1', '.vbs', '.scpt', '.py', '.php', '.hta', '.jar']);
const MACRO_EXT = new Set(['.xlsm', '.docm', '.pptm', '.xltm', '.dotm', '.xlam']);

interface PartNode {
  part?: string;
  type?: string;
  parameters?: Record<string, string>;
  encoding?: string;
  size?: number;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
  childNodes?: PartNode[];
}

function partName(n: PartNode): string {
  return String(n.dispositionParameters?.filename || n.parameters?.name || n.parameters?.filename || '').trim();
}
function isAttachment(n: PartNode): boolean {
  const type = String(n.type || '').toLowerCase();
  if (partName(n)) return true;
  if (/attachment/i.test(n.disposition || '')) return true;
  return !!type && !type.startsWith('text/') && !type.startsWith('multipart/');
}
function partLeaves(n: PartNode | undefined, out: PartNode[] = []): PartNode[] {
  if (!n) return out;
  if (n.childNodes?.length) {
    for (const c of n.childNodes) partLeaves(c, out);
    return out;
  }
  out.push(n);
  return out;
}
function qpDecode(s: string): Buffer {
  const bytes: number[] = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(src.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}
function partBuffer(parts: unknown, id: string): Buffer | null {
  if (!parts) return null;
  const v = parts instanceof Map ? parts.get(id) : (parts as Record<string, Uint8Array>)[id];
  if (v == null) return null;
  return Buffer.isBuffer(v) ? v : Buffer.from(v);
}

export interface OpenedPart {
  name: string;
  type: string;
  buf: Buffer;
  from: string;
  date: string;
  subject: string;
  messageId: string | null;
}

export function imapOpenPart(ref: string, owner: string, file: string): Promise<OpenedPart> {
  const r = parseImapRef(ref, owner);
  const want = String(file || '').trim();
  if (!want) throw new Error('Name the attachment, or give its number.');
  return session(r.account, async (c) => {
    const lock = await c.getMailboxLock(r.box);
    try {
      const m = await c.fetchOne(r.uid, { uid: true, envelope: true, bodyStructure: true, flags: true, internalDate: true }, { uid: true });
      if (!m) throw new Error('That message is no longer there.');
      const atts = partLeaves(m.bodyStructure).filter(isAttachment);
      const hit = /^\d+$/.test(want)
        ? atts[Number(want) - 1]
        : atts.find((n) => partName(n).toLowerCase() === want.toLowerCase()) || atts.find((n) => partName(n).toLowerCase().includes(want.toLowerCase()));
      if (!hit) throw new Error(`That message has no attachment “${want}”.`);
      const name = partName(hit) || want;
      if ((hit.size ?? 0) > PART_LIMIT) throw new Error(`Not opened: ${name} is larger than 15 MB.`);
      const ext = path.extname(name).toLowerCase();
      const blocked = PROGRAM_EXT.has(ext) ? 'program' : SCRIPT_EXT.has(ext) ? 'script' : MACRO_EXT.has(ext) ? 'macro' : '';
      if (blocked) throw new Error(`Not opened: ${name} is a ${blocked}.`);
      const partId = String(hit.part || '');
      if (!partId) throw new Error(`That attachment could not be read.`);
      const got = await c.fetchOne(r.uid, { uid: true, bodyParts: [partId] }, { uid: true });
      const raw = partBuffer(got?.bodyParts, partId);
      if (!raw) throw new Error(`That attachment could not be read.`);
      const binary = got?.binaryParts instanceof Set && got.binaryParts.has(partId);
      const enc = String(hit.encoding || '').toLowerCase();
      const buf = binary ? raw : enc === 'base64' ? Buffer.from(raw.toString('ascii').replace(/\s+/g, ''), 'base64') : enc === 'quoted-printable' ? qpDecode(raw.toString('latin1')) : raw;
      return {
        name,
        type: String(hit.type || 'application/octet-stream'),
        buf,
        from: nameOf(m.envelope?.from?.[0]),
        date: new Date(m.internalDate || m.envelope?.date || 0).toISOString(),
        subject: m.envelope?.subject || '',
        messageId: m.envelope?.messageId || null,
      };
    } finally {
      lock.release();
    }
  });
}

/** The message as raw text, built once: sent through SMTP and, where the server does not file it, kept in Sent. */
async function rawOf(a: MailAccount, m: Outgoing & { inReplyTo?: string; references?: string }): Promise<Buffer> {
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const info: any = await t.sendMail({ from: a.name !== a.address ? `${a.name} <${a.address}>` : a.address, to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, text: m.body, ...(m.inReplyTo ? { inReplyTo: m.inReplyTo, references: referencesFor(m.references, m.inReplyTo) } : {}) });
  return info.message as Buffer;
}

/** Who the server took, and who it refused. A return with neither list is a full send (the stand-in used by mail-check). */
export interface SendResult {
  accepted: string[];
  refused: { address: string; reason: string }[];
}
/** The mail server's own code stays off the page and out of the model's answer (issue 596). */
function plainRefusal(text: string): string {
  const s = String(text || '');
  if (/552|mailbox full|over quota|quota exceeded|insufficient storage/i.test(s)) return 'the mailbox is full';
  if (/550|5\.1\.1|mailbox unavailable|user unknown|does not exist|no such user|recipient address rejected|user not found/i.test(s)) return 'the mailbox does not exist';
  return 'the server refused it';
}
function addressList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((item) => (item && typeof item === 'object' && 'address' in item ? String((item as { address?: string }).address || '') : String(item || '')))
    .map((x) => x.trim())
    .filter(Boolean);
}
function refusalList(info: unknown): { address: string; reason: string }[] {
  if (!info || typeof info !== 'object') return [];
  const row = info as { rejected?: unknown; rejectedErrors?: unknown };
  if (Array.isArray(row.rejectedErrors) && row.rejectedErrors.length) {
    return row.rejectedErrors
      .map((e) => {
        const o = (e || {}) as { address?: string; response?: string; message?: string };
        return { address: String(o.address || '').trim(), reason: plainRefusal(String(o.response || o.message || '')) };
      })
      .filter((x) => x.address);
  }
  return addressList(row.rejected).map((address) => ({ address, reason: plainRefusal('') }));
}
/** The copy kept in Sent names who was refused. The bytes already handed to the server are left as they were. */
function noteUndelivered(raw: Buffer, refused: { address: string; reason: string }[]): Buffer {
  const text = raw.toString('latin1');
  const lines = refused.map((r) => `X-Sullam-Not-Delivered: ${r.address}: ${r.reason}`).join('\r\n');
  const sep = text.match(/\r?\n\r?\n/);
  if (!sep || sep.index == null) return Buffer.from(`${text}\r\n${lines}\r\n`, 'latin1');
  return Buffer.from(text.slice(0, sep.index) + '\r\n' + lines + text.slice(sep.index), 'latin1');
}

export async function imapSend(a: MailAccount, m: Outgoing & { inReplyTo?: string; references?: string }): Promise<SendResult> {
  const raw = await rawOf(a, m);
  assertEgress(`https://${a.smtp_host}`);
  const everyone = [...m.to, ...(m.cc || []), ...(m.bcc || [])];
  let info: unknown;
  try {
    info = await smtpFactory(a, unseal(a.password_sealed) || '').sendMail({ envelope: { from: a.address, to: everyone }, raw });
  } catch (e) {
    const err = e as { rejected?: unknown; response?: string; message?: string };
    const named = addressList(err.rejected);
    const targets = named.length ? named : everyone;
    const why = String(err.response || err.message || '');
    if (named.length || /550|552|mailbox|recipient|user unknown|refused/i.test(why)) throw new Error(`Not delivered to ${targets.join(', ')}: ${plainRefusal(why)}.`);
    throw e instanceof Error ? e : new Error('The message was not sent.');
  }
  const refused = refusalList(info);
  const listed = info && typeof info === 'object' && Array.isArray((info as { accepted?: unknown }).accepted) ? ((info as { accepted: unknown[] }).accepted).map(String) : [];
  const accepted = listed.length ? listed : everyone.filter((x) => !refused.some((r) => r.address.toLowerCase() === x.toLowerCase()));
  // Every recipient refused: nothing is filed. The reason is plain words, with the server's code left out.
  if (refused.length && !accepted.length) throw new Error(`Not delivered to ${refused.map((r) => r.address).join(', ')}: ${refused[0]?.reason || 'the server refused it'}.`);
  // Gmail files what it sends by itself; other servers need the copy put in Sent. A partial send notes the refusals on that copy only.
  if (a.kind !== 'gmail')
    await session(a, async (c) => {
      const sent = (await boxes(c)).sent;
      if (sent) await c.append(sent, refused.length ? noteUndelivered(raw, refused) : raw, ['\\Seen']);
    }).catch(() => {});
  return { accepted, refused };
}

/** A draft in the account's Drafts: it shows on the iPhone and in every mail app on that account. */
export async function imapDraft(a: MailAccount, m: Outgoing & { inReplyTo?: string; references?: string }) {
  const raw = await rawOf(a, m);
  return session(a, async (c) => {
    const drafts = (await boxes(c)).drafts;
    if (!drafts) throw new Error(`${a.address} has no Drafts mailbox.`);
    await c.append(drafts, raw, ['\\Draft', '\\Seen']);
    return drafts;
  });
}

export async function imapChange(owner: string, refs: string[], action: 'read' | 'unread' | 'flag' | 'unflag' | 'archive' | 'move', dest = '') {
  let n = 0;
  for (const ref of refs) {
    const r = parseImapRef(ref, owner);
    await session(r.account, async (c) => {
      const target = action === 'archive' ? (await boxes(c)).archive : action === 'move' ? dest : '';
      if ((action === 'archive' || action === 'move') && !target) throw new Error(`${r.account.address} has no Archive mailbox.`);
      const lock = await c.getMailboxLock(r.box);
      try {
        if (action === 'read') await c.messageFlagsAdd(r.uid, ['\\Seen'], { uid: true });
        if (action === 'unread') await c.messageFlagsRemove(r.uid, ['\\Seen'], { uid: true });
        if (action === 'flag') await c.messageFlagsAdd(r.uid, ['\\Flagged'], { uid: true });
        if (action === 'unflag') await c.messageFlagsRemove(r.uid, ['\\Flagged'], { uid: true });
        if (target) await c.messageMove(r.uid, target!, { uid: true });
        n++;
      } finally {
        lock.release();
      }
    });
  }
  return n;
}
