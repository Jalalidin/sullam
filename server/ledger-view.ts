// What a reader of the activity record is shown of each entry. An entry about something above Internal (a
// document, a file, a page read, a conversation or a piece of work of that class) is shown in full only to readers
// whose clearance covers it. Anyone else sees who did it, when, the kind of entry and its class, in a plain line
// that names nothing: no title, file name, address, question or data. So does a reader kept off a record's access
// list, for an entry about that record. The stored rows are untouched, so the chain
// is still checked over what was written (verifyChain).
import { classRank, DATA_CLASSES, type DataClass } from './config.ts';
import { get } from './db.ts';
import { getUserById } from './auth.ts';
import { asClass, className, highestClass } from './agent/clearance.ts';
import { threadClass } from './agent/store.ts';
import { docById } from './kb/store.ts';
import { principals, type User } from './policy.ts';

/** An entry as listed (snake_case, from the table) or as published live (camelCase, from record()). */
type Entry = Record<string, any>;

const isClass = (v: unknown): v is DataClass => typeof v === 'string' && (DATA_CLASSES as string[]).includes(v);

/**
 * The class of what an entry is about: the highest of the classes it carries in its data, its work's class, and the
 * class now held by the file, Library document or conversation it names. Internal when none is known.
 */
export function entryClass(e: Entry, memo = new Map<string, DataClass>()): DataClass {
  const data = e.data && typeof e.data === 'object' ? e.data : {};
  const found: (DataClass | null)[] = [data.dataClass, data.classification, data.from, data.to].map((v) => (isClass(v) ? v : null));
  const jobId = e.job_id ?? e.jobId;
  const look = (key: string, fn: () => DataClass | string | null | undefined) => {
    if (!memo.has(key)) memo.set(key, asClass(fn() || 'internal'));
    return memo.get(key)!;
  };
  if (jobId) found.push(look(`job:${jobId}`, () => get<{ data_class: string }>('SELECT data_class FROM jobs WHERE id = ?', jobId)?.data_class));
  const subject = String(e.subject || '');
  if (subject.startsWith('att_')) found.push(look(`att:${subject}`, () => get<{ classification: string }>('SELECT classification FROM attachments WHERE id = ?', subject)?.classification));
  else if (subject.startsWith('job_')) found.push(look(`job:${subject}`, () => get<{ data_class: string }>('SELECT data_class FROM jobs WHERE id = ?', subject)?.data_class));
  else if (subject.startsWith('th_')) found.push(look(`th:${subject}`, () => (get('SELECT 1 FROM threads WHERE id = ?', subject) ? threadClass(subject) : null)));
  else if (String(e.action || '').startsWith('library.') && subject) found.push(look(`doc:${subject}`, () => docById(subject)?.classification));
  else if (String(e.action || '').startsWith('record.') && subject) {
    // A record's class, and for a merge also the class of the record merged into it: both are named.
    const recClass = (id: string) => look(`rec:${id}`, () => get<{ classification: string }>('SELECT classification FROM records WHERE id = ?', id)?.classification);
    found.push(recClass(subject));
    if (typeof data.duplicate === 'string') found.push(recClass(data.duplicate));
  }
  return highestClass(found);
}

/** Whether the reader's clearance covers an entry of this class. Internal and below always are. */
export const coversEntry = (u: Pick<User, 'clearance'>, c: DataClass) => classRank(c) <= Math.max(classRank(u.clearance), classRank('internal'));

const VERBS: Record<string, string> = {
  'library.document.added': 'added a {c} document to the Library',
  'attachment.added': 'attached a {c} file',
  'attachment.classified': 'marked a file {c}',
  'attachment.lowered': 'lowered the class of a file that was {c}',
  'web.page_read': 'read a web page in {c} work',
  'web.searched': 'searched the web in {c} work',
  'file.made': 'made a {c} file',
  'record.created': 'created a {c} record',
  'record.updated': 'changed a {c} record',
  'record.note_added': 'added a note to a {c} record',
  'record.merged': 'merged two records, one of them {c}',
};

/** The plain line shown instead: who, and what kind of thing of which class, nothing more. */
function neutralSummary(e: Entry, c: DataClass): string {
  const action = String(e.action || '');
  const actor = String(e.actor || '');
  const who = actor === 'sullam' ? 'Sullam' : getUserById(actor)?.name || 'Someone';
  const cls = className(c);
  const verb = VERBS[action];
  if (verb) return `${who} ${verb.replace('a {c}', `${/^[AEIOU]/.test(cls) ? 'an' : 'a'} ${cls}`).replace('{c}', cls)}.`;
  if (action.startsWith('job.')) return `${cls} work ${action.slice(4).replace(/[._]/g, ' ')}.`;
  return `An entry about ${cls} material (${action}).`;
}

type Reader = Pick<User, 'id' | 'roles' | 'groups' | 'clearance'>;

/**
 * Whether a record the entry is about (for a merge, either record) has an access list that leaves this reader off.
 * Its title is in the entry's line, so the entry is withheld as one above their clearance is. A list that is empty
 * or not a list keeps nobody off, as for the record itself (server/records.ts).
 */
function offRecordList(u: Reader, e: Entry): boolean {
  const subject = String(e.subject || '');
  if (!String(e.action || '').startsWith('record.') || !subject) return false;
  const data = e.data && typeof e.data === 'object' ? e.data : {};
  const mine = new Set(principals(u as User));
  return [subject, ...(typeof data.duplicate === 'string' ? [data.duplicate] : [])].some((id) => {
    let acl: unknown = null;
    try {
      acl = JSON.parse(get<{ acl_json: string | null }>('SELECT acl_json FROM records WHERE id = ?', id)?.acl_json || 'null');
    } catch {
      acl = null;
    }
    return Array.isArray(acl) && acl.length > 0 && !acl.some((p) => mine.has(String(p)));
  });
}

/** The entry as this reader may see it: itself, or withheld (marked `withheld: true`, its class in `data`). */
export function entryFor(u: Reader, e: Entry, memo?: Map<string, DataClass>): Entry {
  const c = entryClass(e, memo);
  if (coversEntry(u, c) && !offRecordList(u, e)) return e;
  return { ...e, subject: '', summary: neutralSummary(e, c), data: { dataClass: c }, withheld: true, ...('job_title' in e ? { job_title: null } : {}) };
}
