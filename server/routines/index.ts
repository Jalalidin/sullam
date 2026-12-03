// Routines (automations): pack routines, the engine (record events, schedules, webhooks, waits),
// the editor API and ⌘K search. See docs/MODULES_ROUTINES.md.
import type { Feature } from '../feature.ts';
import { registerRoutineTools } from './tools.ts';
import { getSetting, setSetting, now } from '../db.ts';
import { canSee, type User } from '../policy.ts';
import { getUserById, listUsers } from '../auth.ts';
import { registerTopicGuard } from '../events.ts';
import { registerSearchProvider } from '../search.ts';
import { registerActorNamer, registerRecordExtra } from '../modules/registry.ts';
import { registerAttentionSource } from '../agent/attention.ts';
import { getRecord } from '../records.ts';
import './store.ts';
import { getRoutine, insertRoutine, listRoutineRows, runStats, runsForRecord } from './store.ts';
import { normalizeConditions, normalizeSteps, normalizeTrigger, serverCtx, bi } from './define.ts';
import { describeTrigger } from './describe.ts';
import { startEngine, startRun, stopEngine } from './engine.ts';
import { isApproverOf, signoffsFor, waitingApproval } from './approval.ts';
import { seedRunHistory } from './history.ts';
import { routinesRouter, canView, type DeskInfo } from './routes.ts';
import type { RoutineDef } from './types.ts';

// Live run events for one routine: the same people who may open it.
registerTopicGuard('routine:', (u, id) => {
  const d = getRoutine(id);
  const user = getUserById(u.id);
  return !!(d && user && canView(user, d));
});

const langOf = (u: User): 'en' | 'ar' => (u.locale === 'ar' ? 'ar' : 'en');
const STATUS: Record<string, { en: string; ar: string }> = {
  live: { en: 'Live', ar: 'يعمل' },
  paused: { en: 'Paused', ar: 'متوقف مؤقتًا' },
  draft: { en: 'Draft', ar: 'مسودة' },
};

/** A routine with no desk acts under the first administrator. */
const fallbackOwner = () => (listUsers().find((u: any) => (u.roles || []).includes('admin')) || listUsers()[0])?.id || 'system';

function seedRoutines(pack: { desks: any[]; routines: any[] }) {
  const deskMap: Record<string, DeskInfo> = {};
  for (const d of pack.desks || []) {
    if (!d?.id) continue;
    deskMap[d.id] = { name: bi(d.name, d.id), owner: d.owner, members: d.members || [], module: d.module, entity: d.inbox?.entity };
  }
  setSetting('routines.desks', deskMap);
  setSetting('routines.webhooks.allowEgress', false);
  for (const raw of pack.routines || []) {
    if (!raw?.id || getRoutine(raw.id)) continue;
    try {
      const desk = raw.desk ? deskMap[raw.desk] : undefined;
      const when = raw.when || {};
      // Schedule routines read the desk inbox (the digest needs a list to summarise).
      const trigger = normalizeTrigger(when.type === 'schedule' && !when.module && desk?.module && desk?.entity ? { ...when, module: desk.module, entity: desk.entity } : when);
      const owner = desk?.owner || fallbackOwner();
      const status = ['live', 'paused', 'draft'].includes(raw.status) ? raw.status : 'draft';
      // The pack may say when the routine was published, so it matches the ledger history.
      const published = raw.published && Date.parse(raw.published) < Date.now() ? new Date(raw.published).toISOString() : now();
      const def = insertRoutine(
        {
          id: String(raw.id),
          name: bi(raw.name, raw.id),
          description: raw.description ? bi(raw.description) : null,
          desk_id: raw.desk || null,
          owner,
          status,
          trigger,
          check: normalizeConditions(raw.check),
          steps: normalizeSteps(raw.do || raw.steps),
          faces: Array.isArray(raw.faces) ? raw.faces : [],
          source: 'pack',
          published_by: status === 'live' ? owner : null,
          published_at: status === 'live' ? published : null,
          created_by: owner,
        },
        status === 'live' ? published : now(),
      );
      seedRunHistory(def, raw.runs);
      // "start": records this live routine should pick up once the server is running (a demo sign-off in flight).
      if (status === 'live' && Array.isArray(raw.start) && raw.start.length) {
        const pending = getSetting<Record<string, string[]>>('routines.pendingStarts', {});
        pending[def.id] = raw.start.map(String);
        setSetting('routines.pendingStarts', pending);
      }
    } catch (e) {
      console.warn('[routines] skipped pack routine', raw.id, (e as Error).message);
    }
  }
}

/** Starts the pack's in-flight runs once, after the engine is up (see seedRoutines). */
async function startPending() {
  const pending = getSetting<Record<string, string[]>>('routines.pendingStarts', {});
  if (!Object.keys(pending).length) return;
  setSetting('routines.pendingStarts', {});
  for (const [id, records] of Object.entries(pending)) {
    const def = getRoutine(id);
    if (!def || def.status !== 'live') continue;
    for (const recordId of records) {
      if (!getRecord(recordId)) continue;
      await startRun(def, { trigger: { type: 'event', event: `${def.trigger.module}.${def.trigger.entity}.${def.trigger.on}`, by: 'pack' }, recordId, mode: 'live' })
        .then((s) => s.done)
        .catch((e) => console.warn('[routines] pack start', id, recordId, (e as Error).message));
    }
  }
}

function registerHooks() {
  // Sign-offs waiting on this person, in "Needs you". They open the record, where the card is.
  registerAttentionSource('signoffs', (user) =>
    signoffsFor(user).map((v) => ({
      id: `signoff:${v.runId}`,
      kind: 'signoff',
      title: v.record ? `${v.title.en} · ${v.record.title}` : v.title.en,
      titleAr: v.record ? `${v.title.ar || v.title.en} · ${v.record.title}` : v.title.ar || v.title.en,
      detail: v.fields.map((f) => `${f.label.en}: ${f.value.en}`).join(' · ') || undefined,
      detailAr: v.fields.map((f) => `${f.label.ar || f.label.en}: ${f.value.ar || f.value.en}`).join(' · ') || undefined,
      href: v.record ? `#/record/${v.record.id}` : `#/routines/${v.routineId}?run=${v.runId}`,
      at: v.escalated?.at || v.askedAt,
      // Whose case waits on it; the workflow name would only repeat the title.
      from: v.handler?.name.en || v.routineName.en,
      fromAr: v.handler ? v.handler.name.ar || v.handler.name.en : v.routineName.ar || v.routineName.en,
      due: v.dueAt,
    })),
  );

  // The sign-off card on a record page: waiting sign-offs on this record, answerable or not.
  registerRecordExtra('signoffs', (user, rec) => (canSee(user, rec.classification, rec.acl) ? signoffsFor(user, rec.id) : []));

  registerSearchProvider('routines', (user, q, limit) => {
    const lang = langOf(user);
    const query = q.trim().toLowerCase();
    const ctx = serverCtx();
    const visible = listRoutineRows().filter((d) => canView(user, d));
    const pick = (d: RoutineDef) => {
      if (!query) return runStats(d.id).last?.status === 'failed';
      return [d.id, d.name.en, d.name.ar || '', d.description?.en || '', d.description?.ar || ''].some((s) => s.toLowerCase().includes(query));
    };
    return visible
      .filter(pick)
      .slice(0, limit)
      .map((d) => {
        const failed = runStats(d.id).last?.status === 'failed';
        return {
          kind: 'routine' as const,
          id: d.id,
          title: lang === 'ar' ? d.name.ar || d.name.en : d.name.en,
          subtitle: describeTrigger(d.trigger, ctx, lang),
          href: `#/routines/${d.id}`,
          icon: 'workflow',
          badge: failed ? (lang === 'ar' ? 'فشل آخر تشغيل' : 'Last run failed') : STATUS[d.status][lang],
          attention: failed,
        };
      });
  });

  // "routine:<id>" in record history and notes shows as the routine's name.
  registerActorNamer((by, lang) => {
    if (!by.startsWith('routine:')) return undefined;
    const d = getRoutine(by.slice(8));
    const name = d ? (lang === 'ar' ? d.name.ar || d.name.en : d.name.en) : by.slice(8);
    return lang === 'ar' ? `سير العمل «${name}»` : `Workflow “${name}”`;
  });

  // The record page lists the routine runs that touched the record.
  registerRecordExtra('runs', (user, rec) => {
    const cache = new Map<string, RoutineDef | undefined>();
    const def = (id: string) => (cache.has(id) ? cache.get(id) : cache.set(id, getRoutine(id)).get(id));
    if (!canSee(user, rec.classification, rec.acl)) return [];
    return runsForRecord(rec.id)
      .filter((r) => {
        if (r.status === 'skipped' && !r.error) return false; // did not apply to this record
        const d = def(r.routine_id);
        return d && (canView(user, d) || isApproverOf(user, r));
      })
      .map((r) => {
        const d = def(r.routine_id)!;
        const last = [...r.steps].reverse().find((s) => s.status !== 'not_run');
        return {
          id: r.id,
          routine: { id: d.id, name: d.name },
          status: r.status,
          started_at: r.started_at,
          finished_at: r.finished_at,
          resume_at: r.resume_at,
          signoff: r.status === 'waiting' && !!waitingApproval(r),
          error: r.error,
          steps: r.steps.map((s) => ({ type: s.type, status: s.status, summary: s.summary })),
          last: last ? last.summary : null,
          href: `#/routines/${d.id}?run=${r.id}`,
        };
      });
  });
}

export const feature: Feature = {
  id: 'routines',
  register(api) {
    api.route('/routines', routinesRouter);
  },
  seed(pack) {
    seedRoutines(pack);
  },
  async start() {
    registerHooks();
    registerRoutineTools();
    startEngine();
    await startPending();
  },
  reset() {
    stopEngine();
  },
};

