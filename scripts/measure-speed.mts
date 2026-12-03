// How long an everyday question waits for its first words, on a real model. Runs a few fixed questions
// three ways and prints the medians:
//   before    a new process for every answer (SULLAM_PLAN_SESSIONS=0), the account's main model, its default effort
//   thinking  processes started ahead and kept open, the main model, its default effort
//   quick     the same, on the account's small model at its lightest effort
// It needs a data folder whose owner has connected a plan (My AI accounts). The folder is copied first,
// so the one given is not changed. It sends real requests on that plan: 6 questions × 3 ways, plus titles.
// Usage: node --import tsx scripts/measure-speed.mts <data folder> [questions]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const src = process.argv[2];
if (!src || !fs.existsSync(path.join(src, 'sullam.db'))) {
  console.error('Give a Sullam data folder that holds sullam.db, with a plan connected.');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-measure-'));
fs.cpSync(src, tmp, { recursive: true });
process.env.SULLAM_DATA_DIR = tmp;
process.env.SULLAM_PACK_DIR ??= 'packs/starter';

const QUESTIONS = [
  'How many minutes are there in a week?',
  'Suggest three names for a grey cat.',
  'What does "carpe diem" mean? One line.',
  'Write a one-sentence thank-you note to a colleague who covered my shift.',
  'Is a tomato a fruit or a vegetable? Two lines at most.',
  'ما الفرق بين الطقس والمناخ؟ في سطرين.',
].slice(0, Number(process.argv[3]) || 6);

const { boot } = await import('../server/boot.ts');
await boot({ quiet: true });
const { listUsers } = await import('../server/auth.ts');
const { listPersonalAliases, getConnection } = await import('../server/providers/store.ts');
const { startJob } = await import('../server/agent/api.ts');
const { warmPlan } = await import('../server/providers/cli.ts');
const { stopPlanProcs } = await import('../server/providers/cli-session.ts');
const { effortSpec } = await import('../server/providers/effort.ts');
const { SMALL_MODEL } = await import('../server/providers/router.ts');
const S = await import('../server/agent/store.ts');

const owner = listUsers().find((u: any) => listPersonalAliases(u.id).some((a) => getConnection(a.connectionId)?.kind === 'cli-plan'));
if (!owner) {
  console.error('Nobody in this folder has a plan connected through its own tool.');
  process.exit(2);
}
const plan = listPersonalAliases(owner.id).filter((a) => getConnection(a.connectionId)?.kind === 'cli-plan');
const conn = getConnection(plan[0].connectionId)!;
const main = plan.find((a) => a.model === conn.extra?.model) || plan.find((a) => !SMALL_MODEL.test(a.model)) || plan[0];
const small = plan.find((a) => a.connectionId === main.connectionId && SMALL_MODEL.test(a.model));
const spec = (m: string) => effortSpec(conn.kind, m);
const ways = [
  { name: 'before', alias: main, effort: spec(main.model)?.default, sessions: false },
  { name: 'thinking', alias: main, effort: spec(main.model)?.default, sessions: true },
  ...(small ? [{ name: 'quick', alias: small, effort: spec(small.model)?.levels[0], sessions: true }] : []),
];
console.log(`Owner ${owner.name}; main ${main.model}; small ${small?.model || '(none)'}; ${QUESTIONS.length} questions each.\n`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const s1 = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : '—');

const rows: { way: string; first: number[]; done: number[] }[] = [];
for (const w of ways) {
  if (w.sessions) delete process.env.SULLAM_PLAN_SESSIONS;
  else process.env.SULLAM_PLAN_SESSIONS = '0';
  stopPlanProcs();
  const first: number[] = [];
  const done: number[] = [];
  for (const q of QUESTIONS) {
    // The person taps the box and types for a moment: the message box asks for the model to be made ready.
    if (w.sessions) warmPlan(conn, w.alias.model, w.effort as any);
    await sleep(2500);
    const started = await startJob({ title: q, prompt: q, userId: owner.id, origin: 'chat', aliasId: w.alias.id, mandate: w.effort ? { effort: w.effort as any } : undefined });
    const r = await started.done;
    const t = S.getJob(started.jobId)?.usage?.timing;
    if (r.status !== 'done' || t?.first == null) console.log(`  ${w.name}: "${q.slice(0, 40)}" ended ${r.status}`);
    else {
      first.push(t.first);
      done.push(t.done ?? NaN);
      console.log(`  ${w.name.padEnd(8)} first ${s1(t.first).padStart(7)}  done ${s1(t.done ?? NaN).padStart(7)}  ${q.slice(0, 50)}`);
    }
    await sleep(1500); // the title is written after the answer; let it pass
  }
  rows.push({ way: w.name, first, done });
}
stopPlanProcs();
console.log('\nway       first words (median)   whole answer (median)   answers');
for (const r of rows) console.log(`${r.way.padEnd(10)}${s1(median(r.first)).padStart(12)}${s1(median(r.done)).padStart(24)}${String(r.first.length).padStart(14)}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
