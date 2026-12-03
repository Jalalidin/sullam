// Desk tasks that run a configured workflow over their inbox. A pack sets `run: { routine, match }` on a
// task; Sullam reads the matching records and runs the workflow on each: as a dry run at Suggest, for real
// from Draft up (only once the workflow is published). No client-specific code lives here.
import type { DataClass } from '../config.ts';
import type { User } from '../policy.ts';
import { record as ledger } from '../ledger.ts';
import { publish } from '../events.ts';
import { listRecords, type RecordRow } from '../records.ts';
import { runStructuredJob } from '../agent/harness.ts';
import type { StartedJob } from '../agent/api.ts';
import { evaluate } from '../routines/steps.ts';
import { scopeOf, startRun } from '../routines/engine.ts';
import { activeRunFor, getRoutine, type RunRow } from '../routines/store.ts';
import type { RoutineDef } from '../routines/types.ts';
import type { Bi, DeskRow, TaskRow } from './store.ts';

const MAX = 25;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const matchOf = (want: Record<string, any> | undefined, rec: RecordRow) =>
  Object.entries(want || {}).every(([k, v]) => {
    const got = rec.data?.[k];
    if (v === null) return got === undefined || got === null || got === '';
    if (v === '*') return got !== undefined && got !== null && got !== '';
    return (Array.isArray(v) ? v : [v]).map(String).includes(String(got ?? ''));
  });

/** Records this task would work on now: the workflow's entity, the task's match, the workflow's own check. */
export function runInbox(u: User, t: TaskRow, def = t.run ? getRoutine(t.run.routine) : undefined): RecordRow[] {
  const sc = def ? scopeOf(def) : null;
  if (!def || !sc?.ent) return [];
  return listRecords(u, { module: sc.module, entity: sc.entity, order: 'title', limit: 2000 }).filter((r) => matchOf(t.run?.match, r) && !activeRunFor(def.id, r.id) && evaluate(def.check, r, sc.ent).passed);
}

const STATUS: Record<RunRow['status'], Bi> = {
  done: { en: 'done', ar: 'اكتمل' },
  waiting: { en: 'waiting for sign-off', ar: 'بانتظار الاعتماد' },
  skipped: { en: 'skipped', ar: 'تُخطّي' },
  failed: { en: 'failed', ar: 'تعذّر' },
  stopped: { en: 'stopped', ar: 'أُوقف' },
  running: { en: 'running', ar: 'قيد التشغيل' },
};
const waitingOn = (r: RunRow) => (r.status === 'waiting' ? r.steps.find((s) => s.status === 'waiting') : undefined);

function runLine(r: RunRow, ar: boolean) {
  const shown = r.steps.filter((s) => s.status !== 'not_run' && s.status !== 'skipped').slice(-2);
  const said = shown.map((s) => (ar ? s.summary.ar || s.summary.en : s.summary.en)).join(' · ');
  const err = r.error ? (ar ? r.error.ar || r.error.en : r.error.en) : '';
  return [said, err].filter(Boolean).join(' · ') || (ar ? STATUS[r.status].ar : STATUS[r.status].en);
}

/** Starts the task as a job the person can watch: one step per record, then a short summary. */
export async function runRoutineTask(u: User, d: DeskRow, t: TaskRow, def: RoutineDef, input: { prompt?: string; refs?: string[]; origin?: 'desk' | 'chat' | 'routine' | 'api' } = {}): Promise<StartedJob> {
  const sc = scopeOf(def);
  const wantLive = t.rung === 'draft' || t.rung === 'act';
  const live = wantLive && def.status === 'live';
  const ar = u.locale === 'ar';
  let inbox = sc?.ent ? runInbox(u, t, def) : [];
  if (input.refs?.length) inbox = inbox.filter((r) => input.refs!.includes(r.title) || input.refs!.includes(String(r.data?.ref ?? '')));
  const title = sc?.ent ? `${t.name.en}: ${plural(inbox.length, 'record')}` : t.name.en;
  return runStructuredJob({ title, prompt: input.prompt || title, userId: u.id, deskId: d.id, taskId: t.id, origin: input.origin || 'desk' }, async (ctx) => {
    ctx.plan(sc?.ent ? ['Find the records waiting for this task', `Run “${def.name.en}” on each`, 'Sum up'] : [`Run “${def.name.en}”`, 'Sum up']);
    let picked: RecordRow[] = [];
    if (sc?.ent) {
      const s1 = ctx.step({ verb: 'read', title: 'Find the records waiting for this task', titleAr: 'البحث عن السجلات المنتظرة لهذه المهمة', tool: `${sc.module}_${sc.entity}_search`, args: { match: t.run?.match || {}, check: def.check.length } });
      picked = inbox.slice(0, MAX);
      for (const r of picked) ctx.touchClass(r.classification as DataClass);
      s1.done(picked.length ? `${plural(inbox.length, 'record')}${inbox.length > MAX ? `, first ${MAX} now` : ''}: ${picked.slice(0, 6).map((r) => r.title).join(', ')}${picked.length > 6 ? ' …' : ''}` : 'Nothing is waiting');
      ctx.advance();
    }
    if (wantLive && !live) ctx.step({ kind: 'note', verb: 'note', title: 'The workflow is not published yet, so this is a dry run: nothing will change.', titleAr: 'سير العمل غير منشور بعد، لذا هذا تشغيل تجريبي ولن يتغير شيء.' }).done();
    const mode = live ? 'live' : 'dry';
    const runs: RunRow[] = [];
    const targets: (RecordRow | null)[] = sc?.ent ? picked : [null];
    for (const rec of targets) {
      ctx.checkStop();
      const st = ctx.step({ verb: live ? 'run' : 'preview', title: rec ? rec.title : def.name.en, tool: 'routine_run', args: { routine: def.id, record: rec?.id ?? null, mode } });
      const started = await startRun(def, { trigger: { type: 'manual', by: u.id, dry: !live, task: t.id, jobId: ctx.jobId }, recordId: rec?.id ?? null, mode });
      const r = await started.done;
      runs.push(r);
      const line = runLine(r, false);
      if (r.status === 'failed') st.fail(line);
      else st.done(`${STATUS[r.status].en}${line && line !== STATUS[r.status].en ? ` · ${line}` : ''}`, { runId: r.id, status: r.status });
    }
    ctx.advance();
    const count = (s: RunRow['status']) => runs.filter((r) => r.status === s).length;
    const parts = (['done', 'waiting', 'skipped', 'failed', 'stopped'] as const).filter((s) => count(s)).map((s) => `${count(s)} ${ar ? STATUS[s].ar : STATUS[s].en}`);
    const signoffs = runs.map(waitingOn).filter(Boolean).length;
    if (live)
      ledger({ actor: u.id, actorType: 'user', action: 'desk.task_run', subject: `${d.id}/${t.id}`, deskId: d.id, jobId: ctx.jobId, summary: `${u.name} ran “${t.name.en}”: “${def.name.en}” on ${plural(runs.length, 'record')} (${parts.join(', ') || 'nothing to do'}).`, data: { routine: def.id, runs: runs.map((r) => r.id) } });
    publish('global', 'desk.changed', { deskId: d.id });
    const link = `#/routines/${def.id}`;
    if (!runs.length || (sc?.ent && !picked.length))
      return ar ? `لا توجد سجلات بانتظار «${t.name.ar}» الآن.\n\n[فتح سير العمل](${link})` : `Nothing is waiting for “${t.name.en}” right now.\n\n[Open the workflow](${link})`;
    const lines = runs.map((r, i) => `- ${targets[i]?.title || def.name.en}: ${runLine(r, ar)}`).slice(0, 12);
    if (ar)
      return `${live ? 'شغّلت' : 'جرّبت (دون تغيير أي شيء)'} «${def.name.ar || def.name.en}» على ${runs.length} ${runs.length === 1 ? 'سجل' : 'سجلات'}: ${parts.join('، ')}.${signoffs ? ` ${signoffs} بانتظار اعتمادك أو اعتماد زملائك.` : ''}\n\n${lines.join('\n')}\n\n[فتح سير العمل](${link})`;
    return `${live ? 'Ran' : 'Tried (a dry run, nothing changed)'} “${def.name.en}” on ${plural(runs.length, 'record')}: ${parts.join(', ')}.${signoffs ? ` ${plural(signoffs, 'run is', 'runs are')} waiting for sign-off.` : ''}\n\n${lines.join('\n')}\n\n[Open the workflow](${link})`;
  });
}
