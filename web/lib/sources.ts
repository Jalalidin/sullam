// What a cited source is, in a few words (stage 7B): the site for a web page, else the kind of thing and
// its title. Shared by the row of sources under an answer and the preview on a numbered citation. A site
// shows its initial, never its icon: fetching icons would tell outside sites what the person reads.
import type { Citation } from './types.ts';

export interface SourceLook {
  /** Sources with the same key are one entry in the row (the same site, the same document). */
  key: string;
  /** The site ("reuters.com") or the title. */
  label: string;
  /** A web page: the site's first letter, for the round badge. */
  initial?: string;
  /** Anything else: the icon for its kind. */
  icon?: string;
  kind: 'web' | 'library' | 'record' | 'attached' | 'local' | 'chat';
}

// Second-level names under a country code ("gov.ae", "co.uk"): the name before them is the site's own.
const SHARED_SLD = new Set(['co', 'com', 'gov', 'ac', 'org', 'net', 'edu', 'sch', 'mil']);

export function hostOf(url: string | undefined): string {
  if (!url || !/^https?:/i.test(url)) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The letter a site is known by: "W" for en.wikipedia.org, "M" for moe.gov.ae. */
export function siteInitial(host: string): string {
  const parts = host.split('.').filter(Boolean);
  const n = parts.length;
  const name = n >= 3 && SHARED_SLD.has(parts[n - 2]) ? parts[n - 3] : n >= 2 ? parts[n - 2] : parts[0] || '?';
  return (name[0] || '?').toUpperCase();
}

export function sourceOf(c: Citation): SourceLook {
  const host = hostOf(c.external) || hostOf(c.url);
  if (host) return { key: `web:${host}`, label: host, initial: siteInitial(host), kind: 'web' };
  // An earlier conversation of the person's (search_chats cites it by its link in the app).
  const chat = c.url?.match(/^#\/chat\/([\w-]+)/)?.[1];
  if (chat) return { key: `chat:${chat}`, label: c.title, icon: 'messages-square', kind: 'chat' };
  if (c.local) return { key: `local:${c.local}`, label: c.local.split('/').pop() || c.title, icon: 'folder', kind: 'local' };
  if (c.attachmentId) return { key: `att:${c.attachmentId}`, label: c.title, icon: 'paperclip', kind: 'attached' };
  if (c.recordId) return { key: `rec:${c.recordId}`, label: c.title, icon: 'file-text', kind: 'record' };
  return { key: `doc:${c.docId || c.title}`, label: c.title, icon: 'library-big', kind: 'library' };
}

/** The sources of an answer as entries, in the order first cited, each with the number to open it at and
 *  when it was first read. */
export function sourceEntries(cites: Citation[]): (SourceLook & { n: number; count: number; at?: string })[] {
  const out = new Map<string, SourceLook & { n: number; count: number; at?: string }>();
  cites.forEach((c, i) => {
    const s = sourceOf(c);
    const had = out.get(s.key);
    if (had) {
      had.count++;
      if (c.at && (!had.at || Date.parse(c.at) < Date.parse(had.at))) had.at = c.at;
    } else out.set(s.key, { ...s, n: c.n ?? i + 1, count: 1, ...(c.at ? { at: c.at } : {}) });
  });
  return [...out.values()];
}

/** When a source was read, as short as it can be said (from Watch Duty, where every update says how old it is):
 *  the time on the day it was read, the day before that, the year too for another year. `full` is for a tooltip.
 *  `date` is the page's own formatter (useI18n), so Arabic gets its words and digits. */
export function readWhen(at: string | undefined, date: (iso: string, opts: Intl.DateTimeFormatOptions) => string, now = new Date()): { short: string; full: string } | null {
  const d = at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const day: Intl.DateTimeFormatOptions = d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
  const short = d.toDateString() === now.toDateString() ? date(at!, time) : date(at!, day);
  return { short, full: date(at!, { day: 'numeric', month: 'short', year: 'numeric', ...time }) };
}
