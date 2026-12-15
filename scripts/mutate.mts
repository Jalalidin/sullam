// Breaks one safety rule at a time, in a copy of this checkout, and runs the checks that should notice (#142,
// #553, #169). A rule whose checks all still pass is a survivor: nothing would catch it being turned off. Run it
// before a release, and add a line here with each new rule that keeps people or data apart.
//   node --import tsx scripts/mutate.mts            # every mutation, with the checks each one names
//   node --import tsx scripts/mutate.mts --full     # every mutation against the whole core run (slow)
//   node --import tsx scripts/mutate.mts M04 M06    # only these
// The working tree is never changed: each mutation is made in a scratch copy, which is removed at the end.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface Mutation {
  id: string;
  rule: string;
  file: string;
  find: string;
  put: string;
  checks: string[];
  /** The rule is written in more than one place: change every one. */
  all?: boolean;
}
export const MUTATIONS: Mutation[] = [
  // #142
  { id: 'M01', rule: 'At Watch the agent only observes', file: 'server/policy.ts', find: "if (rung === 'watch') return", put: 'if (false) return', checks: ['policy-check'] },
  { id: 'M02', rule: 'the emergency stop in decide()', file: 'server/policy.ts', find: "if (emergencyOn() && !(duringStop ?? risk === 'read')) return", put: 'if (false) return', checks: ['policy-check'] },
  { id: 'M03', rule: 'canSee() compares clearance', file: 'server/policy.ts', find: 'if (classRank(classification as DataClass) > classRank(user.clearance)) return false;', put: '', checks: ['policy-check'] },
  { id: 'M04', rule: "a model's class ceiling in the router", file: 'server/providers/router.ts', find: 'if (classRank(eff) >= classRank(opts.dataClass)) {', put: 'if (true) {', checks: ['policy-check'] },
  // #553
  { id: 'M05', rule: 'only owner, administrator or a party may open a job', file: 'server/agent/harness.ts', find: "  if (!hasPart(user, job)) return null;\n  return cleared(user, job.data_class) ? 'view' : 'class';", put: "  return 'view';", checks: ['route-access-check'] },
  { id: 'M06', rule: 'only the assigned person decides an approval', file: 'server/agent/decisions.ts', find: 'if (!mayDecide(user, ap)) return', put: 'if (false) return', checks: ['policy-check'] },
  { id: 'M07', rule: 'an approval is decided once', file: 'server/agent/decisions.ts', find: "if (ap.status !== 'pending') return", put: 'if (false) return', checks: ['policy-check'] },
  { id: 'M08', rule: 'local-only egress', file: 'server/integrations/egress.ts', find: "if (config.egress !== 'local-only') return { ok: true", put: 'if (true) return { ok: true', checks: ['policy-check', 'provider-check'] },
  { id: 'M09', rule: 'the activity record chain comparison', file: 'server/ledger.ts', find: 'if (r.prev_hash !== prev || r.hash !== h) return { ok: false', put: 'if (false) return { ok: false', checks: ['policy-check', 'backup-check'] },
  // #169
  { id: 'M10', rule: "an outside system's key", file: 'server/connectors/routes.ts', find: 'return x.length === y.length && crypto.timingSafeEqual(x, y);', put: 'return true;', checks: ['policy-check', 'route-access-check'] },
  { id: 'M11', rule: "a routine webhook's token", file: 'server/routines/store.ts', find: 'if (!t || !token || t.length !== token.length) return false;\n  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token));', put: 'return true;', checks: ['people-check', 'e2e'] },
  { id: 'M12', rule: 'a lesson needs a second approver', file: 'server/desks/engine.ts', find: 'if (l.approvals.some((a) => a.by === u.id)) fail(409', put: 'if (false) fail(409', checks: ['policy-check', 'people-check'] },
  { id: 'M13', rule: 'no Library upload above the uploader’s clearance', file: 'server/kb/routes.ts', find: 'if (classRank(classification) > classRank(u.clearance)) return c.json({ error: `You cannot file a document above your own clearance', put: 'if (false) return c.json({ error: `You cannot file a document above your own clearance', checks: ['policy-check'], all: true },
  { id: 'M14', rule: 'a personal account is saved at Internal at most', file: 'server/providers/store.ts', find: '  if (owner && classRank(maxClass) > classRank(PERSONAL_CEILING)) maxClass = PERSONAL_CEILING;\n  if (existing) {', put: '  if (existing) {', checks: ['policy-check', 'class-ceiling-check'] },
  // #142, the ones its first run did not reach
  { id: 'M15', rule: 'a pasted link to an internal address is not opened', file: 'server/attachments/fetchLink.ts', find: 'if (net.isIP(host) ? blockedIp(host) : isLocalHost(host))\n    throw new LinkError(', put: 'if (false)\n    throw new LinkError(', checks: ['web-check', 'e2e'] },
  { id: 'M16', rule: 'a routine does not start while the emergency stop is on', file: 'server/routines/engine.ts', find: "const es = stopState();\n    if (es) {\n      finish(run, 'skipped'", put: "const es = null as any;\n    if (es) {\n      finish(run, 'skipped'", checks: ['policy-check'] },
  { id: 'M17', rule: 'a running routine stops before its next step that changes anything when the stop goes on', file: 'server/routines/engine.ts', find: 'if (!dry && SIDE_EFFECT_STEPS.has(s.type)) {\n        const es = stopState();', put: 'if (!dry && SIDE_EFFECT_STEPS.has(s.type)) {\n        const es = null as any;', checks: ['policy-check'] },
  // #551: found by coverage, not by a mutation
  { id: 'M18', rule: "a helper's work is opened only as far as its viewer is cleared", file: 'server/agent/harness.ts', find: "return !above ? null : above === 'class' || !cleared(user, job.data_class) ? 'class' : 'view';", put: "return !above ? null : 'view';", checks: ['modules-check'] },
  { id: 'M19', rule: 'a merge moves the links other apps hold', file: 'server/modules/registry.ts', find: 'for (const id of hits) updateRecord(id, { [f.id]: into.id }, meta);', put: 'for (const id of [] as string[]) updateRecord(id, { [f.id]: into.id }, meta);', checks: ['modules-check'] },
  { id: 'M20', rule: "a client pack's core app cannot be uninstalled", file: 'server/modules/routes.ts', find: 'if (PROTECTED.has(row.manifest.category)) return c.json(', put: 'if (false) return c.json(', checks: ['modules-check'] },
];

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  const full = args.includes('--full');
  const pick = args.filter((a) => /^M\d+$/.test(a));
  const list = MUTATIONS.filter((m) => !pick.length || pick.includes(m.id));
  const ROOT = path.resolve(import.meta.dirname, '..');
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-mutate-'));
  const t0 = Date.now();
  // The checkout as it is, without what is built or installed; node_modules is shared, read-only.
  spawnSync('rsync', ['-a', '--exclude', 'node_modules', '--exclude', '.git', '--exclude', 'dist', '--exclude', 'models', '--exclude', 'release', `${ROOT}/`, `${copy}/`]);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
  const cleanup = () => fs.rmSync(copy, { recursive: true, force: true });
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => process.exit(130));

  const rows: { m: Mutation; verdict: 'caught' | 'SURVIVED' | 'STALE'; by: string; s: number }[] = [];
  for (const m of list) {
    const file = path.join(copy, m.file);
    const was = fs.readFileSync(file, 'utf8');
    const t = Date.now();
    const found = was.split(m.find).length - 1;
    if (m.all ? found < 1 : found !== 1) {
      rows.push({ m, verdict: 'STALE', by: m.all ? 'the text to change is not in the file: update this mutation' : `the text to change is in the file ${found} times, not once: update this mutation`, s: 0 });
      console.log(`STALE     ${m.id}  ${m.rule}`);
      continue;
    }
    fs.writeFileSync(file, m.all ? was.split(m.find).join(m.put) : was.replace(m.find, m.put));
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/run-checks.mts', ...(full ? [] : ['--only', m.checks.join(',')])], { cwd: copy, encoding: 'utf8', env: { ...process.env, SULLAM_DEMO_FAST: '1' }, maxBuffer: 256 * 1024 * 1024 });
    fs.writeFileSync(file, was);
    const failedScripts = [...(r.stdout || '').matchAll(/^FAILED\s+(\S+)/gm)].map((x) => x[1]);
    const verdict = r.status === 0 ? 'SURVIVED' : 'caught';
    rows.push({ m, verdict, by: failedScripts.join(', ') || (r.status === 0 ? '' : `exit ${r.status}`), s: Math.round((Date.now() - t) / 1000) });
    console.log(`${verdict.padEnd(9)} ${m.id}  ${m.rule}${failedScripts.length ? `  (${failedScripts.join(', ')})` : ''}  ${Math.round((Date.now() - t) / 1000)} s`);
  }
  const bad = rows.filter((x) => x.verdict !== 'caught');
  console.log(`\n${rows.length - bad.length} of ${rows.length} mutations caught in ${Math.round((Date.now() - t0) / 1000)} s.`);
  for (const x of bad) console.log(`  ${x.verdict}: ${x.m.id} ${x.m.rule} (${x.m.file}): ${x.verdict === 'STALE' ? x.by : `no check failed among ${full ? 'the whole core run' : x.m.checks.join(', ')}`}`);
  process.exit(bad.length ? 1 : 0);
}
