// Where a meeting the person mentions goes when they tap Add: a calendar they connected (a connector's
// "create event" tool), else Apple Calendar on this Mac (macOS asks the person once), else a calendar file
// (.ics) they open themselves. Each answers with what is needed to undo it.
import { execFile } from 'node:child_process';
import { getUserById } from '../auth.ts';
import { blockedText } from '../mac/access.ts';
import { MacError, helperOn, mac } from '../mac/helper.ts';
import { config } from '../config.ts';
import { listTools, type ToolDef } from '../agent/tools.ts';
import { record } from '../ledger.ts';
import { getPrefs, type CalendarTarget } from './prefs.ts';
import { localOf, offsetOf, TIME_ZONE } from './when.ts';
import type { EventDetail, NoticeRow } from './notices.ts';

export interface Placed {
  target: string;
  uid?: string;
  calendar?: string;
  note?: string;
}

// ---- a connected calendar ------------------------------------------------------------------------------
const pick = (props: Record<string, any>, names: string[]) => names.find((n) => n in props);
const TITLE = ['title', 'summary', 'subject', 'name'];
const START = ['start', 'start_date', 'startDate', 'start_time', 'startTime', 'start_datetime', 'startDateTime', 'begin'];
const END = ['end', 'end_date', 'endDate', 'end_time', 'endTime', 'end_datetime', 'endDateTime'];
const PLACE = ['location', 'where', 'place'];
const NOTES = ['description', 'notes', 'body', 'details'];
// Some calendars ask for the zone by name beside the time.
const ZONE = ['timeZone', 'time_zone', 'timezone', 'tz'];

/** A connector tool that makes calendar events, with every required field one Sullam can fill. */
function fits(t: ToolDef) {
  if (t.source !== 'mcp' || t.risk === 'read') return false;
  if (!/(create|add|new|make).*(event|meeting|appointment)|(event|calendar).*(create|add)/i.test(t.name)) return false;
  const props = t.parameters?.properties || {};
  const title = pick(props, TITLE);
  const start = pick(props, START);
  if (!title || !start) return false;
  const known = new Set([title, start, pick(props, END), pick(props, PLACE), pick(props, NOTES), pick(props, ZONE)].filter(Boolean) as string[]);
  return (t.parameters?.required || []).every((r: string) => known.has(r));
}
export function calendarTools(userId: string) {
  const u = getUserById(userId);
  return listTools((t) => fits(t) && t.available?.() !== false && (!u || !t.usable || t.usable(u)));
}

/** Where Add goes for this person now. */
export function targetFor(userId: string): CalendarTarget {
  const want = getPrefs(userId).calendar;
  const tools = calendarTools(userId);
  if (want.startsWith('tool:') && tools.some((t) => `tool:${t.name}` === want)) return want;
  if (want === 'apple' && appleAvailable()) return 'apple';
  if (want === 'ics') return 'ics';
  if (tools.length) return `tool:${tools[0].name}`;
  return appleAvailable() ? 'apple' : 'ics';
}
export function targets(userId: string) {
  return [...calendarTools(userId).map((t) => ({ id: `tool:${t.name}`, label: t.title.en, labelAr: t.title.ar || t.title.en })), ...(appleAvailable() ? [{ id: 'apple', label: 'Apple Calendar on this Mac', labelAr: 'تقويم Apple على هذا الجهاز' }] : []), { id: 'ics', label: 'A calendar file to open', labelAr: 'ملف تقويم تفتحه' }];
}

async function viaTool(userId: string, name: string, n: NoticeRow): Promise<Placed> {
  const t = listTools((x) => x.name === name)[0];
  const user = getUserById(userId);
  if (!t || !user) throw new Error('That calendar is no longer connected.');
  const props = t.parameters?.properties || {};
  const d = n.detail as EventDetail;
  // The time on this computer's clock with its distance from UTC ("2026-12-15T09:30:00+04:00"). A bare time
  // is read by some calendars as UTC and by others in their own zone, which puts the meeting at another hour.
  const local = (iso: string) => {
    const l = localOf(iso);
    return `${l.date}T${l.time}:00${offsetOf(iso)}`;
  };
  const args: Record<string, any> = { [pick(props, TITLE)!]: n.title, [pick(props, START)!]: local(d.start) };
  const end = pick(props, END);
  if (end) args[end] = local(d.end);
  const zone = pick(props, ZONE);
  if (zone) args[zone] = TIME_ZONE;
  const place = pick(props, PLACE);
  if (place && d.where) args[place] = d.where;
  const notes = pick(props, NOTES);
  if (notes && d.who) args[notes] = `With ${d.who}`;
  const res = await t.handler(args, { user, jobId: null, threadId: n.thread_id, touchClass: () => {}, cite: () => 0 });
  if (res.isError) throw new Error(String(res.content).slice(0, 300));
  const uid = (res.data && (res.data.id || res.data.uid || res.data.eventId)) || /\b(?:id|uid)[:=\s"]+([\w@.\-]{6,})/i.exec(String(res.content))?.[1];
  return { target: `tool:${name}`, uid: uid ? String(uid) : undefined };
}

// ---- Apple Calendar ------------------------------------------------------------------------------------
const OSASCRIPT = () => process.env.SULLAM_OSASCRIPT || '/usr/bin/osascript';
/** Only in the desktop app on a Mac, or where a stand-in is set for checks. */
export const appleAvailable = () => !!process.env.SULLAM_OSASCRIPT || (process.platform === 'darwin' && config.desktop);
const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
function dateVar(name: string, iso: string) {
  const l = localOf(iso);
  const [y, m, d] = l.date.split('-').map(Number);
  // Built field by field, so the script reads the same whatever the Mac's date format is.
  return [`set ${name} to current date`, `set day of ${name} to 1`, `set year of ${name} to ${y}`, `set month of ${name} to ${m}`, `set day of ${name} to ${d}`, `set hours of ${name} to ${l.hour}`, `set minutes of ${name} to ${l.minute}`, `set seconds of ${name} to 0`];
}
function osa(lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(OSASCRIPT(), lines.flatMap((l) => ['-e', l]), { timeout: 30_000 }, (err, out, errOut) => {
      if (err) {
        const msg = String(errOut || err.message);
        reject(new Error(/-1743|not authori[sz]ed|not allowed/i.test(msg) ? 'Sullam may not use Calendar yet. Allow it in System Settings → Privacy & Security → Automation, then try again.' : msg.trim().slice(0, 300)));
      } else resolve(String(out).trim());
    });
  });
}
async function viaApple(userId: string, n: NoticeRow): Promise<Placed> {
  const d = n.detail as EventDetail;
  const want = getPrefs(userId).appleCalendar;
  // The Mac helper (stage 11) writes through EventKit, which macOS asks about once in Settings → This Mac.
  if (helperOn()) {
    const local = (iso: string) => {
      const l = localOf(iso);
      return `${l.date}T${l.time}`;
    };
    try {
      const r = await mac<{ event: { uid: string; calendar: string } }>('calendar.add', { title: n.title, start: local(d.start), end: local(d.end), location: d.where || undefined, notes: d.who ? `With ${d.who}` : undefined, calendar: want || undefined });
      return { target: 'apple', uid: r.event.uid, calendar: r.event.calendar };
    } catch (e) {
      throw new Error(e instanceof MacError ? blockedText(e, 'calendar') : (e as Error).message);
    }
  }
  const props = [`summary:${q(n.title)}`, 'start date:d1', 'end date:d2', ...(d.where ? [`location:${q(d.where)}`] : []), ...(d.who ? [`description:${q(`With ${d.who}`)}`] : [])];
  const out = await osa([
    ...dateVar('d1', d.start),
    ...dateVar('d2', d.end),
    'tell application "Calendar"',
    want ? `set c to first calendar whose name is ${q(want)}` : 'set c to first calendar whose writable is true',
    `set e to make new event at end of events of c with properties {${props.join(', ')}}`,
    'return (uid of e) & "|" & (name of c)',
    'end tell',
  ]);
  const [uid, calendar] = out.split('|');
  return { target: 'apple', uid, calendar };
}
async function undoApple(ref: NonNullable<NoticeRow['ref']>) {
  if (!ref.uid || !ref.calendar) throw new Error('This entry cannot be found to remove.');
  if (helperOn()) {
    try {
      await mac('calendar.remove', { uid: ref.uid });
      return;
    } catch (e) {
      throw new Error(e instanceof MacError ? blockedText(e, 'calendar') : (e as Error).message);
    }
  }
  await osa(['tell application "Calendar"', `tell calendar ${q(ref.calendar)}`, `delete (every event whose uid is ${q(ref.uid)})`, 'end tell', 'end tell']);
}

// ---- a calendar file -----------------------------------------------------------------------------------
const icsDate = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
export function icsOf(n: NoticeRow) {
  const d = n.detail as EventDetail;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Sullam//Noticed//EN',
    'BEGIN:VEVENT',
    `UID:${n.id}@sullam.local`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(d.start)}`,
    `DTEND:${icsDate(d.end)}`,
    `SUMMARY:${icsText(n.title)}`,
    ...(d.where ? [`LOCATION:${icsText(d.where)}`] : []),
    ...(d.who ? [`DESCRIPTION:${icsText(`With ${d.who}`)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** Puts the meeting where this person's meetings go. */
export async function place(userId: string, n: NoticeRow): Promise<Placed> {
  const target = targetFor(userId);
  const placed = target.startsWith('tool:') ? await viaTool(userId, target.slice(5), n) : target === 'apple' ? await viaApple(userId, n) : { target: 'ics' };
  record({ actor: userId, actorType: 'user', action: 'notice.event.added', subject: n.id, summary: `Added “${n.title}” to ${placed.target === 'ics' ? 'a calendar file' : placed.target === 'apple' ? 'Apple Calendar' : placed.target.slice(5)}`, data: { target: placed.target } });
  return placed;
}

/** Takes it out again where that can be done; otherwise says where to remove it. */
export async function unplace(userId: string, n: NoticeRow): Promise<string | null> {
  const ref = n.ref || {};
  if (ref.target === 'apple') {
    await undoApple(ref);
    return null;
  }
  if (ref.target?.startsWith('tool:')) return 'Removed from Sullam. Remove it from your calendar too; Sullam cannot delete there.';
  if (ref.target === 'ics') return 'If you opened the file, remove the entry from your calendar too.';
  return null;
}
