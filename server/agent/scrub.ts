// Taking words back out of a person's work once they asked for them to be forgotten (a memory note, #489).
// A note is copied as Sullam works: into the step that saved it ("Remember: …"), the tool's input and answer,
// the memory read at the start of every later piece of work, and Sullam's own reply ("I'll remember that: …").
// Each exact copy is replaced by a short marker, so the proof of work still shows that a note was saved and
// later forgotten, and no longer what it said. The person's own messages stay as they wrote them: they are the
// conversation, which they can delete.
import { all, run, tx } from '../db.ts';

const jsonInner = (s: string) => JSON.stringify(s).slice(1, -1);

/**
 * Replaces every exact copy of `words` in the work of `owner` (null: everyone's, for a note all conversations read)
 * with `marker`: step titles, details, inputs and answers, the logged events, and Sullam's own replies.
 * Returns how many rows changed.
 */
export function scrubWords(owner: string | null, words: string[], marker: string): number {
  // Longest first, so a full copy is replaced before the shorter start of it that step titles keep.
  const needles = [...new Set(words.map((w) => String(w || '')).filter((w) => w.trim().length >= 3))].sort((a, b) => b.length - a.length);
  if (!needles.length) return 0;
  const mine = owner ? ' AND job_id IN (SELECT id FROM jobs WHERE user_id = ?)' : '';
  const theirs = owner ? ' AND thread_id IN (SELECT id FROM threads WHERE user_id = ?)' : '';
  const who = owner ? [owner] : [];
  let changed = 0;
  return tx(() => {
    for (const w of needles) {
      const jw = jsonInner(w);
      const jm = jsonInner(marker);
      for (const col of ['title', 'title_ar', 'detail']) changed += Number(run(`UPDATE job_steps SET ${col} = replace(${col}, ?, ?) WHERE instr(${col}, ?) > 0${mine}`, w, marker, w, ...who).changes);
      for (const col of ['args_json', 'result_json']) changed += Number(run(`UPDATE job_steps SET ${col} = replace(${col}, ?, ?) WHERE instr(${col}, ?) > 0${mine}`, jw, jm, jw, ...who).changes);
      changed += Number(run(`UPDATE job_events SET data_json = replace(data_json, ?, ?), chars = length(replace(data_json, ?, ?)) WHERE instr(data_json, ?) > 0${mine}`, jw, jm, jw, jm, jw, ...who).changes);
      // Sullam's replies, and the search over them (kept in step by hand: it has no update trigger).
      const said = all<{ id: string }>(`SELECT id FROM messages WHERE role = 'assistant' AND instr(content, ?) > 0${theirs}`, w, ...who).map((r) => r.id);
      for (const id of said) {
        run('UPDATE messages SET content = replace(content, ?, ?) WHERE id = ?', w, marker, id);
        run('DELETE FROM messages_fts WHERE message_id = ?', id);
        run("INSERT INTO messages_fts (content, message_id, thread_id, owner) SELECT m.content, m.id, m.thread_id, 'o' || lower(hex(t.user_id)) FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ? AND m.content IS NOT NULL AND m.content != ''", id);
      }
      changed += said.length;
    }
    return changed;
  });
}
