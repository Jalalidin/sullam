// Past runs from the pack (routines/<id>.yaml → runs), so a fresh install shows the run history that
// the records and the ledger already describe. Nothing is executed: no drafts or notifications. Notes
// are the exception: they stay on the record, so a past run writes its note with the run's date.
import { getRecord, type RecordRow } from '../records.ts';
import { entityFor, namer } from '../modules/registry.ts';
import type { EntityDef } from '../modules/manifest.ts';
import { insertNote } from '../modules/store.ts';
import { evaluate } from './steps.ts';
import { addWorkingDays, fill, getTemplate, longDate, recordVars, RESPOND_WORKING_DAYS } from './templates.ts';
import { getRun, insertPastRun } from './store.ts';
import type { Bi, RoutineDef, Step, StepResult } from './types.ts';

// Typical step durations, used when the pack gives only the finish time of the run.
const MS: Record<string, number> = { check: 15, set_field: 40, add_note: 60, draft_message: 900, wait: 0, remind: 120, notify: 150, run_agent: 23_800, create_record: 80, create_series: 260, update_related: 140, call_system: 1400, webhook: 600 };

const iso = (v: any) => new Date(v).toISOString();
const isBi = (v: any): v is Bi => !!v && typeof v.en === 'string' && v.en.trim() !== '';

/** The preview a live run would have stored: the note text, the filled letter, or the digest. */
function previewFor(s: Step, def: RoutineDef, rec: RecordRow | undefined, ent: EntityDef | undefined, at: Date, digest: string | null): StepResult['preview'] {
  if (s.type === 'add_note' && s.text) {
    const t = typeof s.text === 'string' ? { en: s.text, ar: s.text } : s.text;
    return { body: t.en, body_ar: t.ar || undefined };
  }
  if (s.type === 'draft_message' && s.template && rec) {
    const tpl = getTemplate(s.template);
    if (!tpl) return null;
    const vars = (lang: 'en' | 'ar') => ({ ...recordVars(rec, lang, ent, namer(lang)), date: longDate(at, lang), respond_by: longDate(addWorkingDays(at, RESPOND_WORKING_DAYS), lang) });
    const email = ent?.fields.find((f) => f.type === 'email');
    return { subject: `${tpl.title.en} · ${rec.title}`, to: email ? String(rec.data[email.id] || '') : undefined, body: fill(tpl.en || tpl.ar || '', vars('en')), body_ar: fill(tpl.ar || tpl.en || '', vars('ar')) };
  }
  if ((s.type === 'run_agent' && s.output) || (s.type === 'notify' && s.content)) {
    if (!digest) return null;
    return s.type === 'notify' ? { subject: def.name.en, body: digest } : { body: digest };
  }
  return null;
}

/** Writes the pack's past runs for one routine. Runs that do not fit (wrong step count, unknown record, future date) are skipped. */
export function seedRunHistory(def: RoutineDef, list: any) {
  for (const h of Array.isArray(list) ? list : []) {
    try {
      const start = new Date(h?.at);
      if (!h?.id || Number.isNaN(start.getTime()) || start.getTime() >= Date.now() || getRun(String(h.id))) continue;
      const rows: any[] = Array.isArray(h.steps) ? h.steps : [];
      if (rows.length !== def.steps.length || !rows.every((r) => isBi(r?.summary))) throw new Error('needs one summary per step');
      const rec = h.record ? getRecord(String(h.record)) : undefined;
      if (h.record && !rec) throw new Error(`unknown record ${h.record}`);
      const ent = rec ? entityFor(rec.module, rec.entity) : undefined;
      const digest = typeof h.digest === 'string' ? h.digest.trim() : null;
      let prev = start.getTime();
      const steps: StepResult[] = def.steps.map((s, i) => {
        const r = rows[i];
        const end = r.at ? Date.parse(r.at) : prev + (MS[s.type] ?? 100) + 400;
        if (Number.isNaN(end) || end < prev) throw new Error(`step ${i + 1} ends before it starts`);
        const res: StepResult = {
          index: i,
          type: s.type,
          status: r.status || 'done',
          summary: r.summary,
          detail: isBi(r.detail) ? r.detail : null,
          preview: previewFor(s, def, rec, ent, new Date(prev), digest),
          started_at: iso(prev),
          finished_at: iso(end),
          ms: s.type === 'wait' ? end - prev : Math.min(end - prev, MS[s.type] ?? end - prev),
        };
        prev = end;
        return res;
      });
      const t = def.trigger;
      const trigger = t.type === 'schedule' ? { type: 'schedule', cron: t.cron } : t.type === 'event' ? { type: 'event', event: `${t.module}.${t.entity}.${t.on}`, by: String(h.by || '') } : { type: t.type };
      const out = def.steps.find((s) => s.type === 'run_agent' && s.output)?.output;
      insertPastRun({
        id: String(h.id),
        routine_id: def.id,
        version: def.version,
        def,
        trigger,
        record_id: rec?.id ?? null,
        mode: 'live',
        status: h.status || 'done',
        check: evaluate(def.check, rec ?? null, ent),
        steps,
        vars: out && digest ? { [out]: { en: digest, ar: digest, digest: out === 'digest' } } : {},
        actor: def.owner,
        started_at: iso(start),
        finished_at: iso(prev),
      });
      if (rec)
        for (const s of steps)
          if (s.type === 'add_note' && s.status === 'done' && s.preview?.body)
            insertNote({ recordId: rec.id, body: s.preview.body, bodyAr: s.preview.body_ar || null, by: `routine:${def.id}`, byType: 'system', runId: String(h.id), at: s.finished_at! });
    } catch (e) {
      console.warn('[routines] skipped past run', def.id, h?.id, (e as Error).message);
    }
  }
}
