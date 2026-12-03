// Does Sullam find the right answer on the web, say where it found it, and how long does it take?
// Twelve questions with known answers (checked on 24 Nov 2026): fresh facts that need a search, stable
// facts a model may know, Arabic, and the UAE. Each runs as a new conversation on the account's main
// model at its default effort, through the whole app. It prints, per question: right or wrong, whether
// the answer cites sources, how many web searches and page reads it took, and the seconds.
// It needs a data folder whose owner has connected a model (My AI accounts); the folder is copied first.
// It sends real requests and real searches: run it by hand, before and after a change to search.
// Usage: node --import tsx scripts/eval/search-eval.mts <data folder> [first N questions]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const src = process.argv[2];
if (!src || !fs.existsSync(path.join(src, 'sullam.db'))) {
  console.error('Give a Sullam data folder that holds sullam.db, with a model connected.');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-eval-'));
fs.cpSync(src, tmp, { recursive: true });
process.env.SULLAM_DATA_DIR = tmp;
process.env.SULLAM_PACK_DIR ??= 'packs/starter';

interface Q {
  q: string;
  ok: RegExp[];
  kind: 'fresh' | 'stable' | 'arabic' | 'uae';
}
const QUESTIONS = [
  { kind: 'fresh', q: 'Who won the 2026 FIFA World Cup, and what was the score in the final?', ok: [/spain/i, /1\s*[-–:]\s*0|one[- ]nil|1-0/i] },
  { kind: 'fresh', q: 'Who scored the winning goal in the 2026 World Cup final?', ok: [/ferran torres/i] },
  { kind: 'uae', q: 'On what date did Eid al-Adha 2026 begin in the UAE?', ok: [/27(th)? (of )?may|may 27/i] },
  { kind: 'uae', q: 'What day of the week was Arafat Day in 2026 in the UAE?', ok: [/tuesday/i] },
  { kind: 'fresh', q: 'Who is the Secretary-General of the United Nations right now?', ok: [/guterres/i] },
  { kind: 'uae', q: 'What year is the Dubai Metro Blue Line planned to open?', ok: [/2029/] },
  { kind: 'stable', q: 'How tall is the Burj Khalifa, in metres?', ok: [/828/] },
  { kind: 'stable', q: 'In which year did the UAE move its official weekend to Saturday and Sunday?', ok: [/2022/] },
  { kind: 'stable', q: 'Which country hosted COP28?', ok: [/united arab emirates|\buae\b|dubai/i] },
  { kind: 'stable', q: 'What is the currency code of the UAE dirham?', ok: [/\bAED\b/] },
  { kind: 'arabic', q: 'من فاز بكأس العالم لكرة القدم 2026؟', ok: [/إسبانيا|اسبانيا|spain/i] },
  { kind: 'arabic', q: 'كم يبلغ ارتفاع برج خليفة بالمتر؟', ok: [/828|٨٢٨/] },
].slice(0, Number(process.argv[3]) || 12) as Q[];

const { boot } = await import('../../server/boot.ts');
await boot({ quiet: true });
const { listUsers } = await import('../../server/auth.ts');
const { listPersonalAliases, getConnection } = await import('../../server/providers/store.ts');
const { startJob } = await import('../../server/agent/api.ts');
const { SMALL_MODEL } = await import('../../server/providers/router.ts');
const { stopPlanProcs } = await import('../../server/providers/cli-session.ts');
const S = await import('../../server/agent/store.ts');

const owner = listUsers().find((u: any) => listPersonalAliases(u.id).length);
if (!owner) {
  console.error('Nobody in this folder has a model of their own connected.');
  process.exit(2);
}
const mine = listPersonalAliases(owner.id);
const conn = getConnection(mine[0].connectionId)!;
const main = mine.find((a) => a.model === conn.extra?.model) || mine.find((a) => !SMALL_MODEL.test(a.model)) || mine[0];
console.log(`Owner ${owner.name}; model ${main.model} (${conn.kind}); ${QUESTIONS.length} questions.\n`);

const s1 = (ms?: number) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)} s`);
const rows: { kind: string; right: boolean; cited: boolean; searches: number; reads: number; secs: number }[] = [];
for (const item of QUESTIONS) {
  const started = await startJob({ title: item.q, prompt: item.q, userId: owner.id, origin: 'chat', aliasId: main.id });
  const r = await started.done;
  const job = S.getJob(started.jobId)!;
  const text = job.final_text || '';
  const steps = S.listSteps(job.id);
  const searches = steps.filter((s) => s.kind === 'tool' && /search the web|searching the web/i.test(s.title)).length;
  const reads = steps.filter((s) => s.kind === 'tool' && /^read /i.test(s.title)).length;
  const cited = /\[\d+\]/.test(text) && S.listCitations(job.id).length > 0;
  const right = r.status === 'done' && item.ok.every((re) => re.test(text));
  const secs = job.usage?.timing?.done ?? (job.ended_at && job.started_at ? Date.parse(job.ended_at) - Date.parse(job.created_at) : 0);
  rows.push({ kind: item.kind, right, cited, searches, reads, secs });
  console.log(`${right ? 'RIGHT' : 'WRONG'}  ${cited ? 'cited ' : 'no src'}  search ${searches}  read ${reads}  ${s1(secs).padStart(7)}  ${item.q.slice(0, 70)}${right ? '' : `\n        → ${text.replace(/\s+/g, ' ').slice(0, 220)}`}`);
}
stopPlanProcs();
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const n = rows.length;
const searched = rows.filter((r) => r.searches > 0);
console.log(`\nRight ${rows.filter((r) => r.right).length}/${n} · cited ${rows.filter((r) => r.cited).length}/${n} · median ${s1(median(rows.map((r) => r.secs)))} · with a search: ${searched.length}, median ${s1(median(searched.map((r) => r.secs)))} · searches ${rows.reduce((a, r) => a + r.searches, 0)}, page reads ${rows.reduce((a, r) => a + r.reads, 0)}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
