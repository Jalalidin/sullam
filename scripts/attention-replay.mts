// Runs today's sorting and the person's rules (server/resident/sort.ts) over what their watches found, as
// stored in a copy of a data folder, and prints what would change. The folder given is never touched: it is
// copied first, nothing is booted, nothing reaches out. Run by hand, like scripts/replay.mts, before a
// person's sorting goes from shadow to on.
//
// Usage: node --import tsx scripts/attention-replay.mts <data folder> [--days 30] [--user <id>] [--offline]
//   --offline  sort with the offline model (no account, no cost) instead of each person's background model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0];
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i > 0 ? args[i + 1] : undefined;
};
if (!dir || !fs.existsSync(path.join(dir, 'sullam.db'))) {
  console.error('Usage: node --import tsx scripts/attention-replay.mts <data folder> [--days 30] [--user <id>] [--offline]');
  process.exit(2);
}
const days = Math.max(1, Number(opt('--days') || 30));
const onlyUser = opt('--user');
const offline = args.includes('--offline');

// A copy, so the real folder is never migrated or written to.
const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-replay-'));
// The database, and the key that opens the model accounts' sealed keys (config.ts secretKeyFile).
for (const f of fs.readdirSync(dir)) if (/^sullam\.db(-wal|-shm)?$/.test(f) || f === '.secret.key') fs.copyFileSync(path.join(dir, f), path.join(copy, f));
process.env.SULLAM_DATA_DIR = copy;

const { migrate, all, run } = await import('../server/db.ts');
await import('../server/providers/index.ts');
const R = await import('../server/resident/store.ts');
const S = await import('../server/resident/sort.ts');
await import('../server/resident/events.ts');
await import('../server/resident/attention-rules.ts');
migrate();

if (offline) {
  // In the copy only: every other model is switched off and the offline one is the default, so no call can
  // leave this computer. (Setting a person's background model is not enough: a choice they may not pick is
  // passed over for the usual route, which is the default model.)
  const demo = all<{ id: string }>("SELECT a.id FROM aliases a JOIN connections c ON c.id = a.connection_id WHERE c.kind = 'demo' ORDER BY a.is_default DESC LIMIT 1")[0]?.id;
  if (!demo) {
    console.error('This data folder has no offline model to sort with. Run without --offline.');
    process.exit(1);
  }
  run("UPDATE connections SET enabled = 0 WHERE kind != 'demo'");
  run('UPDATE aliases SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END', demo);
}

const since = new Date(Date.now() - days * 86_400_000).toISOString();
const rows = all<any>(`SELECT * FROM resident_events WHERE last_seen >= ?${onlyUser ? ' AND user_id = ?' : ''} ORDER BY goal_id, first_seen`, since, ...(onlyUser ? [onlyUser] : []));
if (!rows.length) {
  console.log(`Nothing found by a watch in the last ${days} days.`);
  process.exit(0);
}
const byGoal = new Map<string, any[]>();
for (const r of rows) byGoal.set(r.goal_id, [...(byGoal.get(r.goal_id) || []), { ...r, facts: r.facts_json ? JSON.parse(r.facts_json) : null }]);

const word = (l: string | null) => (l ? S.LEVEL_WORDS[l as keyof typeof S.LEVEL_WORDS].en : 'not sorted');
let moved = 0;
let total = 0;
for (const [goalId, items] of byGoal) {
  const g = R.getGoal(goalId);
  if (!g) continue;
  console.log(`\n${g.title} (${items.length} item${items.length === 1 ? '' : 's'}, sorting ${S.sortingFor({ ...g, sorted: 1 })})`);
  for (let i = 0; i < items.length; i += S.PER_CALL) {
    const part = items.slice(i, i + S.PER_CALL);
    const sorted = await S.sortItems(g, part, new Date(part.at(-1).last_seen));
    for (const x of sorted) {
      const e = part.find((p) => p.id === x.id);
      total++;
      const was = e.level as string | null;
      if (was === x.level) continue;
      moved++;
      console.log(`  ${word(was)} → ${word(x.level)}: ${String(e.text).replace(/\s+/g, ' ').slice(0, 90)}\n    ${x.why}${x.floor ? ` (${x.floor})` : ''}`);
    }
  }
}
console.log(`\n${moved} of ${total} item${total === 1 ? '' : 's'} would move. Nothing was sent; the copy is in ${copy}.`);
