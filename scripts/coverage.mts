// How much of the server the checks run, file by file, and a floor for the code that decides access,
// approvals, sign-in and data writes (#551). `npm run coverage` runs the core checks under c8 (.c8rc.json) and
// then this; CI does the same on every pull request and shows the table in the run's summary.
//   node --import tsx scripts/coverage.mts            # every server file, then the floors; exit 1 below one
//   node --import tsx scripts/coverage.mts --floors   # only the files with a floor
//   node --import tsx scripts/coverage.mts --raise    # raise floors to what this run reached (never lowers one)
// A floor is the percentage of lines and of branches a file must keep. Floors are set a little under what CI's
// Linux run reaches, since the Mac-only checks run more of some files; raise them as checks are added.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const SUMMARY = path.resolve(ROOT, args.find((a) => a.endsWith('.json')) || 'coverage/coverage-summary.json');
const FLOORS = path.join(ROOT, 'scripts/coverage-floors.json');

type Pct = { total: number; covered: number; pct: number | string };
type Entry = { lines: Pct; branches: Pct; functions: Pct; statements: Pct };
if (!fs.existsSync(SUMMARY)) {
  console.error(`No coverage summary at ${path.relative(ROOT, SUMMARY)}. Run npm run coverage (the checks under c8) first.`);
  process.exit(2);
}
const raw = JSON.parse(fs.readFileSync(SUMMARY, 'utf8')) as Record<string, Entry>;
const pct = (p: Pct) => (typeof p.pct === 'number' ? p.pct : 100);
const files = new Map<string, Entry>();
for (const [k, v] of Object.entries(raw)) if (k !== 'total') files.set(path.relative(ROOT, k).split(path.sep).join('/'), v);
const floors = JSON.parse(fs.readFileSync(FLOORS, 'utf8')) as { files: Record<string, { lines: number; branches: number }> };

const row = (f: string, e: Entry) => `${pct(e.lines).toFixed(1).padStart(6)}% ${pct(e.branches).toFixed(1).padStart(6)}%  ${f}`;
if (!args.includes('--floors')) {
  console.log('  lines branches  file (fewest lines run first)');
  for (const [f, e] of [...files].sort((a, b) => pct(a[1].lines) - pct(b[1].lines) || a[0].localeCompare(b[0]))) console.log(row(f, e));
  const t = raw.total;
  console.log(`${pct(t.lines).toFixed(1).padStart(6)}% ${pct(t.branches).toFixed(1).padStart(6)}%  all ${files.size} files (${t.lines.covered} of ${t.lines.total} lines, ${t.branches.covered} of ${t.branches.total} branches)\n`);
}

const below: string[] = [];
const lines: string[] = [];
for (const [f, floor] of Object.entries(floors.files)) {
  const e = files.get(f);
  const l = e ? pct(e.lines) : 0;
  const b = e ? pct(e.branches) : 0;
  const short = !e ? 'never loaded' : [l < floor.lines ? `lines ${l.toFixed(1)}% < ${floor.lines}%` : '', b < floor.branches ? `branches ${b.toFixed(1)}% < ${floor.branches}%` : ''].filter(Boolean).join(', ');
  if (short) below.push(`${f}: ${short}`);
  lines.push(`| ${short ? '**below**' : 'ok'} | \`${f}\` | ${l.toFixed(1)}% (${floor.lines}%) | ${b.toFixed(1)}% (${floor.branches}%) |`);
  console.log(`${short ? 'BELOW' : 'ok   '} ${row(f, e || ({ lines: { pct: 0 }, branches: { pct: 0 } } as any))}   floor ${floor.lines}% / ${floor.branches}%`);
}

if (args.includes('--raise')) {
  let raised = 0;
  for (const [f, floor] of Object.entries(floors.files)) {
    const e = files.get(f);
    if (!e) continue;
    const to = { lines: Math.max(floor.lines, Math.floor(pct(e.lines)) - 2), branches: Math.max(floor.branches, Math.floor(pct(e.branches)) - 3) };
    if (to.lines !== floor.lines || to.branches !== floor.branches) (floors.files[f] = to), raised++;
  }
  if (below.length) console.log('\nNothing raised: a file is below its floor.');
  else fs.writeFileSync(FLOORS, JSON.stringify(floors, null, 2) + '\n'), console.log(`\n${raised} floor(s) raised in scripts/coverage-floors.json.`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const t = raw.total;
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [`### Coverage of server/ by the core checks`, '', `${pct(t.lines).toFixed(1)}% of lines, ${pct(t.branches).toFixed(1)}% of branches, in ${files.size} files.`, '', '| | File with a floor | Lines (floor) | Branches (floor) |', '|---|---|---|---|', ...lines, ''].join('\n') + '\n',
  );
}
if (below.length) {
  console.log(`\n${below.length} file(s) below their floor:\n${below.map((b) => '  ' + b).join('\n')}\nAdd a check that runs that code, or, if the code was removed, lower or remove the floor in scripts/coverage-floors.json and say why in the pull request.`);
  process.exit(1);
}
console.log(`\nEvery file with a floor is at or above it (${Object.keys(floors.files).length} files).`);
