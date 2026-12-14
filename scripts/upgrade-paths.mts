// Paths of one computer, in a database made into a fixture (scripts/upgrade-fixture.mts), and put back on
// another (scripts/upgrade-check.mts). The activity record is never changed (its chain covers every word),
// nor a full-text index's own tables (their triggers follow the table they index).
import type { DatabaseSync } from 'node:sqlite';

const tables = (db: DatabaseSync, all = false) =>
  (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string; sql: string | null }[])
    .filter((t) => !/VIRTUAL\s+TABLE/i.test(t.sql || '') && !/_(content|data|idx|docsize|config)$/.test(t.name) && (all || t.name !== 'ledger'))
    .map((t) => t.name);
const columns = (db: DatabaseSync, t: string) => (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);

/** Replaces each `from` with its `to` in every text value outside the activity record; the longest first. Returns how many values changed. */
export function sweep(db: DatabaseSync, pairs: string[][]): number {
  let n = 0;
  const ordered = [...pairs].sort((a, b) => b[0].length - a[0].length);
  for (const t of tables(db))
    for (const c of columns(db, t))
      for (const [from, to] of ordered) n += Number(db.prepare(`UPDATE "${t}" SET "${c}" = replace("${c}", ?, ?) WHERE typeof("${c}") = 'text' AND instr("${c}", ?) > 0`).run(from, to, from).changes);
  return n;
}

/** Every text value, the activity record's included, that holds `needle`: as table.column. */
export function holds(db: DatabaseSync, needle: string): string[] {
  const found: string[] = [];
  for (const t of tables(db, true))
    for (const c of columns(db, t)) if ((db.prepare(`SELECT 1 FROM "${t}" WHERE typeof("${c}") = 'text' AND instr("${c}", ?) > 0 LIMIT 1`).get(needle))) found.push(`${t}.${c}`);
  return found;
}
