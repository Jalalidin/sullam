// Mail through the Mac's Mail app (stage 12): every account added to the Mac (iCloud, Gmail, Exchange and
// Outlook.com, any IMAP), with no keys and no sign-in in Sullam. It is the route that covers Outlook,
// because Microsoft gives other apps no simple sign-in. macOS asks once ("Sullam wants to control Mail").
//
// Honest limits, said where they matter: headers come from the newest few hundred messages of each
// account's inbox (searching message text would make Mail load every message); a draft opens as a window
// on the Mac; Mail has to be running (Sullam starts it when the person asks, never for a watch). One script
// runs at a time, and the person's words reach Mail only as arguments to fixed scripts.
import { MacError, osa, rows } from '../mac/helper.ts';

const COMMON = `on epoch(d)
  set z to current date
  set day of z to 1
  set year of z to 1970
  set month of z to 1
  set hours of z to 0
  set minutes of z to 0
  set seconds of z to 0
  return ((d - z) - (time to GMT)) as integer
end epoch
on flat(t)
  set AppleScript's text item delimiters to {tab, linefeed, return}
  set parts to text items of (t as text)
  set AppleScript's text item delimiters to " "
  set t to parts as text
  set AppleScript's text item delimiters to ""
  return t
end flat
on split(t)
  if t is "" then return {}
  set AppleScript's text item delimiters to ","
  set parts to text items of t
  set AppleScript's text item delimiters to ""
  return parts
end split
on joined(l)
  set AppleScript's text item delimiters to ", "
  set t to l as text
  set AppleScript's text item delimiters to ""
  return t
end joined
on boxOf(a, boxName)
  tell application "Mail"
    if boxName is "" then return first mailbox of a whose name is "INBOX" or name is "Inbox"
    return first mailbox of a whose name is boxName
  end tell
end boxOf`;

export const SCRIPTS = {
  running: `-- sullam:mail.running
on run argv
  return (application "Mail" is running) as text
end run`,
  accounts: `-- sullam:mail.accounts
${COMMON}
on run argv
  set out to ""
  tell application "Mail"
    repeat with a in (every account whose enabled is true)
      set addr to ""
      try
        set addr to item 1 of (email addresses of a)
      end try
      set out to out & my flat(name of a) & tab & my flat(addr) & linefeed
    end repeat
  end tell
  return out
end run`,
  // The newest n messages of each account's inbox (or a named mailbox), asked for in bulk. Mail does not say
  // which end of a mailbox is the newest, so the dates at both ends decide.
  headers: `-- sullam:mail.headers
${COMMON}
on run argv
  set wantAccount to item 1 of argv
  set n to (item 2 of argv) as integer
  set boxName to item 3 of argv
  set out to ""
  tell application "Mail"
    repeat with a in (every account whose enabled is true)
      if wantAccount is "" or name of a is wantAccount then
        set mb to missing value
        try
          set mb to my boxOf(a, boxName)
        end try
        if mb is not missing value then
          set total to count of messages of mb
          if total > 0 then
            set c to total
            if c > n then set c to n
            if (date received of message 1 of mb) ≥ (date received of message total of mb) then
              set lo to 1
              set hi to c
            else
              set lo to total - c + 1
              set hi to total
            end if
            set ids to id of messages lo thru hi of mb
            set subs to subject of messages lo thru hi of mb
            set froms to sender of messages lo thru hi of mb
            set dates to date received of messages lo thru hi of mb
            set reads to read status of messages lo thru hi of mb
            set flags to flagged status of messages lo thru hi of mb
            repeat with i from 1 to count of ids
              set out to out & my flat(name of a) & tab & my flat(name of mb) & tab & (item i of ids) & tab & my flat(item i of subs) & tab & my flat(item i of froms) & tab & my epoch(item i of dates) & tab & (item i of reads) & tab & (item i of flags) & linefeed
            end repeat
          end if
        end if
      end if
    end repeat
  end tell
  return out
end run`,
  read: `-- sullam:mail.read
${COMMON}
on run argv
  tell application "Mail"
    set m to message id ((item 3 of argv) as integer) of my boxOf(account (item 1 of argv), item 2 of argv)
    set tos to address of to recipients of m
    set ccs to address of cc recipients of m
    set names to name of mail attachments of m
    return my flat(subject of m) & tab & my flat(sender of m) & tab & my epoch(date received of m) & tab & my joined(tos) & tab & my joined(ccs) & tab & my joined(names) & linefeed & "---" & linefeed & (content of m)
  end tell
end run`,
  // A new message: sent at once, or left open as a window on the Mac for the person to send.
  compose: `-- sullam:mail.compose
${COMMON}
on run argv
  set mode to item 7 of argv
  tell application "Mail"
    set m to make new outgoing message with properties {subject:(item 4 of argv), content:(item 5 of argv), visible:(mode is "draft")}
    if (item 6 of argv) is not "" then set sender of m to (item 6 of argv)
    repeat with addr in my split(item 1 of argv)
      tell m to make new to recipient at end of to recipients with properties {address:(addr as text)}
    end repeat
    repeat with addr in my split(item 2 of argv)
      tell m to make new cc recipient at end of cc recipients with properties {address:(addr as text)}
    end repeat
    repeat with addr in my split(item 3 of argv)
      tell m to make new bcc recipient at end of bcc recipients with properties {address:(addr as text)}
    end repeat
    if mode is "send" then
      send m
      return "sent"
    end if
    return "draft"
  end tell
end run`,
  // A reply (to the sender, or to all) with the person's text; Mail sets the recipients and the subject.
  reply: `-- sullam:mail.reply
${COMMON}
on run argv
  set mode to item 6 of argv
  tell application "Mail"
    set orig to message id ((item 3 of argv) as integer) of my boxOf(account (item 1 of argv), item 2 of argv)
    if (item 5 of argv) is "all" then
      set r to reply orig opening window (mode is "draft") with reply to all
    else
      set r to reply orig opening window (mode is "draft") without reply to all
    end if
    set content of r to (item 4 of argv)
    if mode is "send" then
      send r
      return "sent"
    end if
    return "draft"
  end tell
end run`,
  // Marks, flags or files messages; arguments after the first two come in threes: account, mailbox, id.
  change: `-- sullam:mail.change
${COMMON}
on run argv
  set act to item 1 of argv
  set dest to item 2 of argv
  set n to 0
  tell application "Mail"
    set i to 3
    repeat while i + 2 ≤ (count of argv)
      set a to account (item i of argv)
      set m to message id ((item (i + 2) of argv) as integer) of my boxOf(a, item (i + 1) of argv)
      if act is "read" then set read status of m to true
      if act is "unread" then set read status of m to false
      if act is "flag" then set flagged status of m to true
      if act is "unflag" then set flagged status of m to false
      if act is "archive" or act is "move" then
        set target to missing value
        if act is "move" then
          set target to first mailbox of a whose name is dest
        else
          repeat with nm in {"Archive", "All Mail", "Archives"}
            try
              set target to first mailbox of a whose name is (nm as text)
              exit repeat
            end try
          end repeat
        end if
        if target is missing value then error "This account has no Archive mailbox."
        move m to target
      end if
      set n to n + 1
      set i to i + 3
    end repeat
  end tell
  return n as text
end run`,
  unread: `-- sullam:mail.unread
on run argv
  tell application "Mail" to return (unread count of inbox) as text
end run`,
} as const;

// ---- one script at a time --------------------------------------------------------------------------------
let line: Promise<unknown> = Promise.resolve();
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const next = line.then(fn, fn);
  line = next.catch(() => undefined);
  return next;
}
const run = (script: string, args: string[], timeoutMs = 30_000) => queued(() => osa(script, args, 'mail', timeoutMs));

// ---- messages ------------------------------------------------------------------------------------------
export interface Header {
  ref: string;
  account: string;
  box: string;
  subject: string;
  from: string;
  date: string;
  unread: boolean;
  flagged: boolean;
}
export interface Message extends Header {
  to: string[];
  cc: string[];
  text: string;
  attachments: string[];
  sensitivity?: string | null; // the Sensitivity header, where the message was read in full (accounts signed in inside Sullam)
  /** Reply-To, when the message asks for answers elsewhere (issue 806). Mail on the Mac does not provide it. */
  replyTo?: string | null;
  /**
   * Forwards, invitations and unread parts (issue 595). Kept off `text` so plainText does not stop at the
   * forwarded-message line. Mail on the Mac does not provide it.
   */
  extra?: string;
}

/** A message's reference: m_ + its account, mailbox and Mail's id, so it can be found again. */
export const refOf = (account: string, box: string, id: string) => `m_${Buffer.from(`${account}\u001f${box}\u001f${id}`).toString('base64url')}`;
export function parseRef(ref: string): { account: string; box: string; id: string } {
  if (!/^m_[\w-]+$/.test(ref)) throw new MacError('bad_request', 'mail', 'That is not a message reference from mail_list or mail_search.');
  const [account, box, id] = Buffer.from(ref.slice(2), 'base64url').toString('utf8').split('\u001f');
  if (!account || !box || !/^\d+$/.test(id || '')) throw new MacError('bad_request', 'mail', 'That is not a message reference from mail_list or mail_search.');
  return { account, box, id };
}
const isoOf = (secs: string) => {
  const n = Number(secs);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
};

export const mailRunning = async () => (await run(SCRIPTS.running, [], 8000)).trim() === 'true';

/** The newest messages, newest first, from each account (or one) merged. */
export async function headers(opts: { account?: string; box?: string; perAccount?: number } = {}): Promise<Header[]> {
  const out = rows(await run(SCRIPTS.headers, [opts.account || '', String(Math.max(1, Math.min(opts.perAccount || 60, 500))), opts.box || ''], 60_000)).map(([account, box, id, subject, from, date, read, flagged]) => ({
    ref: refOf(account, box, id),
    account,
    box,
    subject: subject || '(no subject)',
    from: from || '',
    date: isoOf(date),
    unread: read !== 'true',
    flagged: flagged === 'true',
  }));
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export async function readMessage(ref: string): Promise<Message> {
  const r = parseRef(ref);
  const out = await run(SCRIPTS.read, [r.account, r.box, r.id]);
  const cut = out.indexOf('\n---\n');
  const [subject, from, date, to, cc, names] = (cut < 0 ? out : out.slice(0, cut)).split('\t');
  const list = (s?: string) => (s || '').split(', ').map((x) => x.trim()).filter(Boolean);
  return { ref, account: r.account, box: r.box, subject: subject || '(no subject)', from: from || '', date: isoOf(date), unread: false, flagged: false, to: list(to), cc: list(cc), attachments: list(names), text: cut < 0 ? '' : out.slice(cut + 5) };
}

export interface Outgoing {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  from?: string;
}
export async function compose(m: Outgoing, mode: 'send' | 'draft') {
  return (await run(SCRIPTS.compose, [m.to.join(','), (m.cc || []).join(','), (m.bcc || []).join(','), m.subject, m.body, m.from || '', mode], 60_000)).trim();
}
export async function reply(ref: string, body: string, all: boolean, mode: 'send' | 'draft') {
  const r = parseRef(ref);
  return (await run(SCRIPTS.reply, [r.account, r.box, r.id, body, all ? 'all' : 'sender', mode], 60_000)).trim();
}
export type Change = 'read' | 'unread' | 'flag' | 'unflag' | 'archive' | 'move';
export async function change(refs: string[], action: Change, mailbox = '') {
  const triples = refs.flatMap((ref) => {
    const r = parseRef(ref);
    return [r.account, r.box, r.id];
  });
  return Number(await run(SCRIPTS.change, [action, mailbox, ...triples], 60_000)) || 0;
}
export const unreadCount = async () => Number(await run(SCRIPTS.unread, [], 15_000)) || 0;
/** Touches Mail once (macOS asks the person the first time): the names of its accounts. */
export const probeMail = async () => rows(await run(SCRIPTS.accounts, [], 120_000)).map(([name, addr]) => (addr ? `${name} (${addr})` : name));
export const mailAccounts = async () => rows(await run(SCRIPTS.accounts, [])).map(([name, address]) => ({ name, address: address || '' }));

/**
 * A message's text as the model needs it, shorter (round 15): no quoted earlier messages (">" lines, "On …
 * wrote:", Outlook's "From:/Sent:" block or its line of underscores), no signature after "-- ", no "Sent
 * from my iPhone" lines, no legal footer in the last part, no pictures from a newsletter, and a long
 * tracking link cut to its address without the tracking part. What the person wrote stays word for word.
 */
export function plainText(text: string, max = 6000): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  const out: string[] = [];
  const quoteHead = (l: string, next: string[]) =>
    /^(On .{6,160} wrote:|في .{4,160} كتب:|-{2,} ?(Original|Forwarded) Message ?-{2,}|_{20,})$/i.test(l) ||
    (/^On .{6,160}$/.test(l) && /wrote:$/.test(next[0] || '')) ||
    (/^(From|من): .+/.test(l) && next.slice(0, 4).some((n) => /^(Sent|Date|To|Subject|أرسل|التاريخ|إلى|الموضوع): /.test(n)));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (quoteHead(l, lines.slice(i + 1, i + 5).map((n) => n.trim()))) break;
    if (/^-- ?$/.test(l)) break;
    // A legal or confidentiality footer, once past the first third of the message.
    if (i > lines.length / 3 && /^(\**)?(confidential(ity)?( notice)?|disclaimer|this (e-?mail|message)( and any attachments?)? (is|are|may be) (confidential|intended))/i.test(l)) break;
    if (/^>/.test(l)) continue;
    if (/^(Sent from my (iPhone|iPad|phone|Galaxy|mobile)|Get Outlook for (iOS|Android)|Sent from (Mail|Outlook) for|أُرسلت من .{0,20}(iPhone|آيفون))/i.test(l)) continue;
    out.push(
      lines[i]
        // Pictures in a newsletter (from the HTML part): their alt text at most.
        .replace(/!\[([^\]]{0,80})\]\([^)]*\)/g, (_m, alt: string) => (alt.trim() ? `(picture: ${alt.trim()})` : ''))
        .replace(/https?:\/\/[^\s)>\]]{100,}/g, shortLink),
    );
  }
  const t = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A long link without its tracking part (utm_…, ids and signatures in the query); still long, its start and "…". */
function shortLink(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|mc_|_hs|hs|fbclid|gclid|mkt_|trk|tracking|ref|cid|eid|sig|token)/i.test(k)) u.searchParams.delete(k);
    const s = u.toString();
    return s.length <= 120 ? s : `${s.slice(0, 100)}…(link cut)`;
  } catch {
    return `${url.slice(0, 100)}…(link cut)`;
  }
}
