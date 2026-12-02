// Apple Notes on this Mac (stage 11), through the Notes app: Notes has no programming interface of its own,
// so Sullam asks the app with AppleScript (macOS asks the person once, "Sullam wants to control Notes").
// The scripts are fixed text; what the person or the model wrote travels only as arguments. Times come
// back as seconds since 1970 in UTC, worked out field by field so the Mac's date format does not matter.
import { osa, rows } from './helper.ts';

const EPOCH = `on epoch(d)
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
  set parts to text items of t
  set AppleScript's text item delimiters to " "
  set t to parts as text
  set AppleScript's text item delimiters to ""
  return t
end flat`;

export const SCRIPTS = {
  // Every note's id, title and last change, asked for in bulk (three questions to Notes, not three per
  // note); filtered by words in the title or text when given.
  search: `-- sullam:notes.search
${EPOCH}
on run argv
  set q to item 1 of argv
  tell application "Notes"
    if q is "" then
      set ids to id of every note
      set names to name of every note
      set mods to modification date of every note
    else
      set ids to id of every note whose name contains q or plaintext contains q
      set names to name of every note whose name contains q or plaintext contains q
      set mods to modification date of every note whose name contains q or plaintext contains q
    end if
  end tell
  set out to ""
  repeat with i from 1 to count of ids
    set out to out & (item i of ids) & tab & my flat(item i of names) & tab & my epoch(item i of mods) & linefeed
  end repeat
  return out
end run`,
  // The start of each note's text, for the top results.
  snippets: `-- sullam:notes.snippets
${EPOCH}
on run argv
  set out to ""
  tell application "Notes"
    repeat with i in argv
      set n to note id (i as text)
      set t to plaintext of n
      if length of t > 240 then set t to text 1 thru 240 of t
      set out to out & (id of n) & tab & my flat(t) & linefeed
    end repeat
  end tell
  return out
end run`,
  // One note: title, folder, last change, attachments' names, then its text after a line "---".
  read: `-- sullam:notes.read
${EPOCH}
on run argv
  tell application "Notes"
    set n to note id (item 1 of argv)
    set names to ""
    repeat with a in attachments of n
      set names to names & my flat(name of a) & ", "
    end repeat
    return (my flat(name of n)) & tab & my flat(name of container of n) & tab & my epoch(modification date of n) & tab & names & linefeed & "---" & linefeed & (plaintext of n)
  end tell
end run`,
  // A new note in a folder (the default one when none is named). Argument 2 is HTML Sullam built.
  create: `-- sullam:notes.create
on run argv
  set folderName to item 3 of argv
  tell application "Notes"
    if folderName is "" then
      set n to make new note with properties {name:(item 1 of argv), body:(item 2 of argv)}
    else
      set n to make new note at folder folderName with properties {name:(item 1 of argv), body:(item 2 of argv)}
    end if
    return id of n
  end tell
end run`,
  // What a note holds now, before Sullam adds to it: its HTML (kept for Undo) and whether it has attachments.
  body: `-- sullam:notes.body
on run argv
  tell application "Notes"
    set n to note id (item 1 of argv)
    return ((count of attachments of n) as text) & linefeed & (body of n)
  end tell
end run`,
  // Replaces a note's HTML: adding to it (the old body and the new part), or putting back the old body.
  setBody: `-- sullam:notes.setbody
on run argv
  tell application "Notes"
    set body of note id (item 1 of argv) to (item 2 of argv)
    return "ok"
  end tell
end run`,
  remove: `-- sullam:notes.remove
on run argv
  tell application "Notes"
    delete note id (item 1 of argv)
    return "ok"
  end tell
end run`,
  probe: `-- sullam:notes.probe
on run argv
  tell application "Notes" to return (count of notes) as text
end run`,
} as const;

export interface NoteRow {
  id: string;
  title: string;
  modified: string;
  folder: string;
  snippet?: string;
}

const isoOf = (secs: string) => {
  const n = Number(secs);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
};

/** Notes whose title or text holds the words, newest first; the newest notes when there are no words. */
export async function searchNotes(query: string, limit = 15): Promise<{ notes: NoteRow[]; total: number }> {
  const all: NoteRow[] = rows(await osa(SCRIPTS.search, [query.trim().slice(0, 200)], 'notes', 40_000)).map(([id, title, mod]) => ({ id, title: title || '(untitled)', modified: isoOf(mod), folder: '' }));
  all.sort((a, b) => b.modified.localeCompare(a.modified));
  const top = all.slice(0, limit);
  if (top.length) {
    const snip = new Map(rows(await osa(SCRIPTS.snippets, top.map((n) => n.id), 'notes')).map(([id, text]) => [id, (text || '').trim()]));
    for (const n of top) n.snippet = snip.get(n.id) || '';
  }
  return { notes: top, total: all.length };
}

export async function readNote(id: string): Promise<{ title: string; folder: string; modified: string; attachments: string[]; text: string }> {
  const out = await osa(SCRIPTS.read, [id], 'notes');
  const cut = out.indexOf('\n---\n');
  const [title, folder, mod, names] = (cut < 0 ? out : out.slice(0, cut)).split('\t');
  return { title: title || '(untitled)', folder: folder || '', modified: isoOf(mod), attachments: (names || '').split(', ').map((s) => s.trim()).filter(Boolean), text: cut < 0 ? '' : tidyNote(out.slice(cut + 5)) };
}

/** A note's text without what costs tokens and shows nothing (round 15): invisible characters, trailing spaces, runs of empty lines. */
export const tidyNote = (t: string) =>
  t
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad\ufffc]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain text as the HTML Notes keeps: one block per line, an empty line kept as a break. */
export const htmlOf = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => `<div>${l.trim() ? esc(l) : '<br>'}</div>`)
    .join('');

export async function createNote(title: string, body: string, folder = ''): Promise<string> {
  return (await osa(SCRIPTS.create, [title.slice(0, 200), `<div><b>${esc(title.slice(0, 200))}</b></div>${htmlOf(body)}`, folder.slice(0, 120)], 'notes')).trim();
}

/** Adds text at the end of a note. Refused for a note with attachments, a table or a checklist, which a rewrite could damage. */
export async function appendNote(id: string, text: string): Promise<{ before: string }> {
  const out = await osa(SCRIPTS.body, [id], 'notes');
  const nl = out.indexOf('\n');
  const attachments = Number(out.slice(0, nl < 0 ? undefined : nl)) || 0;
  const before = nl < 0 ? '' : out.slice(nl + 1);
  if (attachments > 0 || /<table|checklist|<object|<img/i.test(before)) throw new Error('This note has attachments, a table or a checklist; add to it in Notes so nothing in it is lost.');
  await osa(SCRIPTS.setBody, [id, `${before}${htmlOf(text)}`], 'notes');
  return { before };
}

export const restoreNote = (id: string, body: string) => osa(SCRIPTS.setBody, [id, body], 'notes');
export const removeNote = (id: string) => osa(SCRIPTS.remove, [id], 'notes');
/** Touches Notes once: macOS asks the person the first time ("Sullam wants to control Notes"). */
export const probeNotes = async () => Number(await osa(SCRIPTS.probe, [], 'notes', 120_000)) || 0;
