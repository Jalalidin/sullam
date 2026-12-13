// Shows what the model was shown in one job, turn by turn, rebuilt from the job's event log
// (server/agent/transcript.ts). Opens the database read-only and changes nothing.
// Usage: node --import tsx scripts/replay.mts <data folder> <job id> [--json]
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { settled, viewOf, type JobEvent } from '../server/agent/transcript-view.ts';

const [dir, jobId, flag] = process.argv.slice(2);
if (!dir || !jobId) {
  console.error('Usage: node --import tsx scripts/replay.mts <data folder> <job id> [--json]');
  process.exit(2);
}
const db = new DatabaseSync(path.join(dir, 'sullam.db'), { readOnly: true });
const job = db.prepare('SELECT id, title, status, data_class, events_kept FROM jobs WHERE id = ?').get(jobId) as any;
if (!job) {
  console.error(`No job ${jobId} in ${dir}.`);
  process.exit(1);
}
const events: JobEvent[] = (db.prepare('SELECT seq, kind, turn, data_json, at FROM job_events WHERE job_id = ? ORDER BY seq').all(jobId) as any[]).map((r) => ({ seq: r.seq, kind: r.kind, turn: r.turn, data: JSON.parse(r.data_json), at: r.at }));
if (flag === '--json') {
  console.log(JSON.stringify({ job, events, view: viewOf(events).messages }, null, 2));
  process.exit(0);
}
const text = (c: any) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text || `[${p.type}]`).join(' ') : c?.chars != null ? `[${c.chars} characters, not kept]` : '');
const line = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\n/g, '\n    ');
console.log(`${job.title}  (${job.status}, ${job.data_class}, kept: ${job.events_kept || 'while working'})  ${events.length} events\n`);
for (const e of settled(events)) {
  const at = e.at.slice(11, 19);
  if (e.kind === 'start') {
    console.log(`${at}  start: ${e.data.messages.length} messages, the request at ${e.data.userAt}`);
    for (const m of e.data.messages) console.log(`    ${m.role}: ${line(m.outline ? `[${m.chars} characters, not kept]` : text(m.content), 200)}`);
  } else if (e.kind === 'msg') {
    const m = e.data;
    const body = m.outline ? `[${m.chars} characters, not kept]` : text(m.content);
    // An outline keeps a tool's input as its size and fingerprint only.
    const calls = (m.toolCalls || []).map((c: any) => `${c.name}(${c.input ? `[${c.input.chars} characters, ${c.input.hash}]` : JSON.stringify(c.arguments).slice(0, 160)})`).join(', ');
    console.log(`${at}  turn ${e.turn}  ${m.role}${m.isError ? ' (failed)' : ''}${m.name ? ` ${m.name}` : ''}: ${line(body)}${calls ? `\n    calls: ${calls}` : ''}`);
  } else if (e.kind === 'mask') console.log(`${at}  turn ${e.turn}  shortened ${e.data.items.length} earlier result(s)`);
  else if (e.kind === 'end') console.log(`${at}  end: ${e.data.status}${e.data.final ? `\n    ${line(e.data.final)}` : ''}`);
}
