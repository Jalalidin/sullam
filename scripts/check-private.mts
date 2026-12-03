#!/usr/bin/env node
// A client pack may list names that belong to that client only (packs/<id>/private_terms.txt). None of
// them may appear anywhere else: not in the generic core, the docs, the web app or another pack. The
// local .private-terms.txt (never shipped) lists names that may appear nowhere at all.
// Usage: node scripts/check-private.mts
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'dist', '.git', 'release', 'build', 'models']);
const TEXT = /\.(m?[jt]sx?|mts|json|jsonl|ya?ml|md|txt|css|html|sql|sh|toml|csv)$/i;

function walk(dir: string, out: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('data') && dir === ROOT) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (TEXT.test(e.name)) out.push(p);
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LOCAL = path.join(ROOT, '.private-terms.txt');
const lists = fs
  .readdirSync(path.join(ROOT, 'packs'))
  .filter((d) => fs.existsSync(path.join(ROOT, 'packs', d, 'private_terms.txt')))
  .map((d) => ({ owner: `packs/${d}`, dir: path.join(ROOT, 'packs', d) + path.sep, file: path.join(ROOT, 'packs', d, 'private_terms.txt') }));
if (fs.existsSync(LOCAL)) lists.push({ owner: 'nowhere', dir: LOCAL, file: LOCAL });
const files = walk(ROOT);
let bad = 0;
let terms = 0;
for (const { owner, dir, file } of lists) {
  const list = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  terms += list.length;
  const res = list.map((t) => ({ t, re: new RegExp(`(?<![A-Za-z0-9])${esc(t)}(?![A-Za-z0-9])`, /^[A-Z0-9 ]+$/.test(t) ? 'g' : 'gi') }));
  for (const f of files) {
    if (f.startsWith(dir)) continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const { t, re } of res) {
      re.lastIndex = 0;
      const m = re.exec(text);
      if (!m) continue;
      bad++;
      const line = text.slice(0, m.index).split('\n').length;
      if (bad <= 60) console.error(`  - ${path.relative(ROOT, f)}:${line}: "${t}" ${owner === 'nowhere' ? 'may not appear anywhere' : `belongs to ${owner}`}`);
    }
  }
}
if (bad) {
  console.error(`FAIL: ${bad} client name${bad === 1 ? '' : 's'} outside their pack`);
  process.exit(1);
}
console.log(`private names: ${terms} terms from ${lists.length} list${lists.length === 1 ? '' : 's'}, none out of place (${files.length} files)`);
