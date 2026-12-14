// Known vulnerabilities in what the server runs (#69): `npm audit --omit=dev`, failing on any high or critical
// advisory unless scripts/audit-allow.json lists its package with a reason. An entry holds only while every package
// that depends on it is one it names (onlyUnder; empty: only Sullam itself), and only until its reviewBy date, so it
// is looked at again.
// Needs the network (the registry's advisory database), so CI runs it as its own step, not with the checks.
//   node --import tsx scripts/audit.mts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

interface Allow {
  package: string;
  onlyUnder: string[];
  why: string;
  reviewBy: string;
}
const allow = JSON.parse(fs.readFileSync('scripts/audit-allow.json', 'utf8')) as Allow[];
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { dependencies?: Record<string, string>; dev?: boolean }> };

let out = '';
try {
  out = execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
} catch (e: any) {
  out = e.stdout || ''; // npm audit exits 1 when it finds anything
}
const report = JSON.parse(out) as { vulnerabilities?: Record<string, { severity: string; via: (string | { url: string; title: string; severity: string })[] }> };
if (!report.vulnerabilities) {
  console.error('npm audit gave no report:', out.slice(0, 500));
  process.exit(1);
}

/** The runtime packages that depend on name, by their own name. */
const dependents = (name: string) =>
  Object.entries(lock.packages)
    .filter(([p, v]) => p && !v.dev && v.dependencies && name in v.dependencies)
    .map(([p]) => p.replace(/^.*node_modules\//, ''));

const today = new Date().toISOString().slice(0, 10);
let failed = 0;
for (const [name, v] of Object.entries(report.vulnerabilities)) {
  if (v.severity !== 'high' && v.severity !== 'critical') continue;
  const own = v.via.filter((x): x is { url: string; title: string; severity: string } => typeof x === 'object');
  // A package that is only vulnerable through another one is reported under that one.
  if (!own.length) continue;
  const entry = allow.find((a) => a.package === name);
  const under = dependents(name);
  const why = !entry ? 'not in scripts/audit-allow.json' : entry.reviewBy < today ? `its entry in scripts/audit-allow.json was to be reviewed by ${entry.reviewBy}` : under.some((d) => !entry.onlyUnder.includes(d)) ? `it is now also used by ${under.filter((d) => !entry.onlyUnder.includes(d)).join(', ')}` : '';
  if (why) {
    failed++;
    console.log(`FAIL  ${name} (${v.severity}): ${why}`);
    for (const a of own) console.log(`        ${a.severity}  ${a.title}  ${a.url}`);
  } else console.log(`ok    ${name} (${v.severity}, ${own.length} advisories): allowed until ${entry!.reviewBy}, ${entry!.onlyUnder.length ? `only under ${entry!.onlyUnder.join(', ')}` : 'as a dependency of Sullam’s own only'}`);
}
for (const a of allow) if (!report.vulnerabilities[a.package]) console.log(`note  ${a.package} is in scripts/audit-allow.json but npm audit no longer reports it: take it out`);
console.log(failed ? `\n${failed} package(s) with a high or critical advisory: update them, or add a reviewed entry to scripts/audit-allow.json` : '\nNo high or critical advisory left unexplained in what the server runs.');
process.exit(failed ? 1 : 0);
