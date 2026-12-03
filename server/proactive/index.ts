// Proactive Sullam: checks from the pack's watch/ folder, the engine that runs them, the morning
// briefing and its admin page. See docs/PACK_FORMAT.md ("Watch") and docs/RESEARCH_NOTES.md.
import type { Feature } from '../feature.ts';
import { record as ledger } from '../ledger.ts';
import { registerActorNamer } from '../modules/registry.ts';
import { registerAttentionSource } from '../agent/attention.ts';
import { RUNGS, type Rung } from '../policy.ts';
import './store.ts';
import { getCheck, getSettings, insertFeedback, saveSettings, upsertCheck } from './store.ts';
import { runAll, startEngine, stopEngine } from './engine.ts';
import { attentionItems } from './briefing.ts';
import { proactiveRouter } from './routes.ts';
import { ACTION_TYPES, KINDS, MODES, type Bi, type CheckDef, type Mode, type Severity } from './types.ts';

const bi = (v: any, fallback = ''): Bi => (typeof v === 'string' ? { en: v, ar: v } : { en: v?.en || fallback, ar: v?.ar || v?.en || fallback });
const biOpt = (v: any): Bi | undefined => (v == null ? undefined : bi(v));

function normalizeAction(a: any) {
  if (!a) return undefined;
  if (!ACTION_TYPES.includes(a.type)) throw new Error(`unknown action type “${a.type}”`);
  return { ...a, label: bi(a.label, a.type), text: biOpt(a.text), subject: biOpt(a.subject) };
}

export function normalizeCheck(raw: any, desk: string): CheckDef {
  if (!raw?.id) throw new Error('a check needs an id');
  if (!KINDS.includes(raw.kind)) throw new Error(`unknown kind “${raw.kind}”`);
  return {
    id: String(raw.id),
    desk: String(raw.desk || desk),
    name: bi(raw.name, raw.id),
    kind: raw.kind,
    entity: raw.entity,
    params: raw.params || {},
    every: String(raw.every || '1h'),
    mode: (MODES.includes(raw.mode) ? raw.mode : 'notify') as Mode,
    autonomy: (RUNGS.includes(raw.autonomy) ? raw.autonomy : 'watch') as Rung,
    severity: (['low', 'normal', 'high'].includes(raw.severity) ? raw.severity : 'normal') as Severity,
    audience: Array.isArray(raw.audience) && raw.audience.length ? raw.audience.map(String) : ['owner'],
    say: biOpt(raw.say),
    why: biOpt(raw.why),
    say_after: biOpt(raw.say_after),
    why_after: biOpt(raw.why_after),
    offer: biOpt(raw.offer),
    feedback: Array.isArray(raw.feedback)
      ? raw.feedback.filter((f: any) => f?.by && f?.at && ['useful', 'not_now', 'never'].includes(f.answer)).map((f: any) => ({ by: String(f.by), answer: f.answer, at: String(f.at), until: f.until ? String(f.until) : undefined, metric: f.metric == null ? undefined : Number(f.metric), subject: f.subject ? String(f.subject) : undefined }))
      : undefined,
    cite: raw.cite ? { ...bi(raw.cite), doc: raw.cite.doc } : undefined,
    except: Array.isArray(raw.except) ? raw.except.map((x: any) => ({ field: String(x.field), matches: String(x.matches), reason: bi(x.reason) })) : undefined,
    action: normalizeAction(raw.action),
    after: normalizeAction(raw.after),
    tune: raw.tune ? { param: String(raw.tune.param), step: Number(raw.tune.step) || 0.5, max: Number(raw.tune.max) || 10 } : undefined,
  };
}

function seedWatch(pack: { watch?: any[] }) {
  let n = 0;
  for (const file of pack.watch || []) {
    for (const raw of file?.checks || []) {
      try {
        const def = normalizeCheck(raw, file.desk);
        upsertCheck(def);
        // Answers people gave before the install (the pack's history), so tuning has something to go on.
        for (const f of def.feedback || []) insertFeedback({ finding_id: null, check_id: def.id, subject: f.subject || '*', user_id: f.by, kind: f.answer, metric: f.metric ?? null, until: f.until ? new Date(f.until).toISOString() : null, at: new Date(f.at).toISOString() });
        n++;
      } catch (e) {
        console.warn('[proactive] skipped check', raw?.id, (e as Error).message);
      }
    }
  }
  saveSettings(getSettings());
  ledger({ actor: 'system', actorType: 'system', action: 'proactive.seeded', subject: 'proactive', summary: `Set up ${n} things for Sullam to watch on its own, across ${(pack.watch || []).length} desks.` });
}

let hooked = false;
function registerHooks() {
  if (hooked) return;
  hooked = true;
  // "proactive:<check>" in history, notes and the ledger shows as Sullam watching that check.
  registerActorNamer((by, lang) => {
    if (!by.startsWith('proactive:')) return undefined;
    const c = getCheck(by.slice(10));
    const name = c ? (lang === 'ar' ? c.def.name.ar || c.def.name.en : c.def.name.en) : by.slice(10);
    return lang === 'ar' ? `سُلّم (يراقب «${name}»)` : `Sullam (watching “${name}”)`;
  });
  registerAttentionSource('proactive', attentionItems);
}

export const feature: Feature = {
  id: 'proactive',
  register(api) {
    api.route('/proactive', proactiveRouter);
  },
  seed(pack) {
    seedWatch(pack);
  },
  start() {
    registerHooks();
    startEngine();
    runAll();
  },
  reset() {
    stopEngine();
  },
};
