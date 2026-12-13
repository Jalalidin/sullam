// Seeding and demo reset. Kept apart from index.ts so admin routes can call resetAll().
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { config, rootDir } from './config.ts';
import { db, migrate, registerMigration, setSetting } from './db.ts';
import { upsertUser } from './auth.ts';
import { record } from './ledger.ts';
import { loadPack, type Pack } from './seed/pack.ts';
import type { Feature } from './feature.ts';

// Installations made before 0.6.0 stored the old default (lagoon teal) as if it had been chosen.
// Remove it so they pick up the ink look; a client who wants the teal back has it as a preset in
// Settings → Branding. The unused second colour goes too.
registerMigration(
  '122_ink_default_brand',
  `UPDATE settings SET value_json = json_remove(value_json, '$.accent') WHERE key = 'branding' AND lower(json_extract(value_json, '$.accent')) = '#127c82';
   UPDATE settings SET value_json = json_remove(value_json, '$.attention') WHERE key = 'branding' AND json_extract(value_json, '$.attention') IS NOT NULL;`,
);

let features: Feature[] = [];
export function setFeatures(f: Feature[]) {
  features = f;
}

async function seedCore(pack: Pack) {
  const m = pack.meta || {};
  for (const p of m.personas || []) upsertUser({ ...p, source: 'pack' });
  setSetting('pack', { id: m.id, version: m.version, dir: path.relative(rootDir, pack.dir) });
  setSetting('tenant', m.tenant || config.tenant);
  setSetting('terms', m.terms || {});
  setSetting('groups', m.groups || {});
  const bi = (v: any) => (v == null ? undefined : typeof v === 'string' ? { en: v, ar: v } : { en: String(v.en || ''), ar: String(v.ar || v.en || '') });
  const product = bi(m.theme?.product);
  setSetting('branding', {
    productName: product?.en || 'Sullam',
    productName_ar: product?.ar || 'سُلّم',
    ...(m.theme?.tagline ? { tagline: bi(m.theme.tagline) } : {}),
    ...(m.theme?.lead ? { lead: bi(m.theme.lead) } : {}),
    orgName: m.tenant?.name || config.tenant.name,
    orgName_ar: m.tenant?.name_ar || config.tenant.name_ar,
    // No accent stored means "the product's own look" (ink), so a later change to the default
    // reaches every installation that never chose a colour.
    ...(m.theme?.accent ? { accent: String(m.theme.accent).toLowerCase() } : {}),
    logoText: m.theme?.logoText || '',
    showPoweredBy: true,
    // A bilingual letter's Arabic column: on the right unless the pack says left (issue 742).
    letterArabicSide: m.theme?.letterArabicSide === 'left' ? 'left' : 'right',
  });
  setSetting('examples', examplesOf(m));
  setSetting('emergency_stop', { active: false });
}

/**
 * Wording the app shows as examples (suggested questions, routine ideas, a sample reference), so each
 * client sees its own work rather than another client's. A suggestion may carry an action: `call`
 * starts a voice call, `file` opens the file picker first.
 */
function examplesOf(m: any) {
  const bi = (v: any) => (v == null ? undefined : typeof v === 'string' ? { en: v, ar: v } : { en: String(v.en || ''), ar: String(v.ar || v.en || '') });
  const ex = m?.examples || {};
  const asks = (Array.isArray(ex.ask) ? ex.ask : []).map((v: any) => ({ ...bi(v), ...(v?.action === 'call' || v?.action === 'file' ? { action: v.action } : {}) })).filter((x: any) => x?.en);
  return {
    ask: asks.slice(0, 6),
    routines: (Array.isArray(ex.routines) ? ex.routines : []).filter((r: any) => r?.en).slice(0, 6).map((r: any) => ({ ...bi(r), short: bi(r.short || r), ...(typeof r.cron === 'string' && typeof r.prompt === 'string' ? { cron: r.cron.trim(), prompt: r.prompt.trim() } : {}) })),
    ...(ex.routine_hint ? { routineHint: bi(ex.routine_hint) } : {}),
    ...(ex.step_prompt ? { stepPrompt: bi(ex.step_prompt) } : {}),
    ...(ex.reference ? { reference: String(ex.reference) } : {}),
  };
}

/** On every start the examples follow the pack file, so a newer app brings its newer suggestions. */
export function refreshExamples(dir = config.packDir) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'pack.yaml'), 'utf8');
    setSetting('examples', examplesOf(YAML.parse(raw) || {}));
  } catch {
    /* no pack file here: the examples stay as they were */
  }
}

export async function seedAll() {
  const pack = loadPack(config.packDir);
  await seedCore(pack);
  seedHistory(pack);
  for (const f of features) if (f.seed) await f.seed(pack);
  record({ actor: 'system', actorType: 'system', action: 'tenant.seeded', subject: pack.meta?.id, summary: `Loaded pack ${pack.meta?.id || 'empty'} ${pack.meta?.version || ''}`.trim() });
}

// Pack history goes first so the chain reads in time order. Entries dated after now are skipped.
function seedHistory(pack: Pack) {
  const rows = (Array.isArray(pack.ledger) ? pack.ledger : []).filter((e) => e?.action && e?.summary && Date.parse(e.at) < Date.now());
  rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const e of rows)
    record({ at: e.at, actor: e.actor || 'system', actorType: e.actorType || 'system', action: e.action, subject: e.subject, deskId: e.deskId, summary: e.summary, data: e.data });
}

/** Wipes every table and loads the pack again. Used by Settings → Reset demo. */
export async function resetAll() {
  for (const f of features) f.reset?.();
  const tables = (db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table') AND name NOT LIKE 'sqlite_%'").all() as any[]).map((r) => r.name);
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of tables) {
    try {
      db.exec(`DROP TABLE IF EXISTS "${t}"`);
    } catch {
      /* virtual-table shadow tables go with their parent */
    }
  }
  db.exec('PRAGMA foreign_keys = ON');
  const files = path.join(config.dataDir, 'files');
  fs.rmSync(files, { recursive: true, force: true });
  fs.mkdirSync(files, { recursive: true });
  migrate();
  await seedAll();
  for (const f of features) await f.start?.();
  for (const f of features) await f.ready?.();
}
