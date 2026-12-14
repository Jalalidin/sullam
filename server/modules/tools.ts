// Agent tools generated from module manifests. Every installed entity gets four tools:
//   <module>_<entity>_search {q?, status?, limit?}   read
//   <module>_<entity>_get    {id}                    read   (id may be a reference such as TL-2026-0408)
//   <module>_<entity>_create {data}                  write  (the Trust Ladder asks a person at low rungs)
//   <module>_<entity>_update {id, patch}             write
// plus each custom tool in the manifest under its own id, e.g. send_letter {id, letter?} (external, always asks).
import { outsideHead } from '../agent/outside.ts';
import { contactOf } from './contact.ts';
import { registerTool, unregisterTools, getTool, type ToolContext, type ToolResult } from '../agent/tools.ts';
import { canSee, type User } from '../policy.ts';
import { listRecords, getRecord, VersionConflict, type RecordRow } from '../records.ts';
import { record as ledger } from '../ledger.ts';
import { fieldSchema, formatValue, getField, holdsOutsideText, isAutomatic, type ActionDef, type EntityDef, type Manifest } from './manifest.ts';
import { createRecordAs, updateRecordAs, resolveRecord, namer, canWrite, subtitleOf, statusLabel, manifestFor, ValidationError, conflictAnswer, type Actor } from './registry.ts';
import { computeDashboard, dashboardText, sourceResolver } from './dashboard.ts';
import { listNotes, insertOutbox, insertNote } from './store.ts';

const agent = (ctx: ToolContext): Actor => ({ kind: 'agent', user: ctx.user, jobId: ctx.jobId ?? null });

function touch(ctx: ToolContext, r: RecordRow) {
  ctx.touchClass(r.classification);
  return ctx.cite({ recordId: r.id, title: r.title, url: `#/record/${r.id}`, classification: r.classification, snippet: '' });
}

/** List lines in the person's language: Arabic labels, and the Arabic name when the record has one ("investor_name_ar"). */
const langOf = (ctx: ToolContext): 'en' | 'ar' => (String(ctx.user.locale || '').startsWith('ar') ? 'ar' : 'en');

function shortSummary(e: EntityDef, r: RecordRow, lang: 'en' | 'ar' = 'en') {
  const names = namer(lang);
  const parts: string[] = [];
  const subAr = lang === 'ar' && e.subtitleField ? r.data[`${e.subtitleField}_ar`] : null;
  const sub = e.subtitleField !== e.statusField ? (subAr ? String(subAr) : subtitleOf(e, r, lang)) : '';
  if (sub) parts.push(sub);
  for (const f of e.fields) {
    if (parts.length >= 3) break;
    if (f.id === e.titleField || f.id === e.subtitleField || f.id === e.statusField) continue;
    // "None yet" says nothing in a one-line summary.
    if (f.type === 'select' && r.data[f.id] === 'none') continue;
    if ((f.type === 'select' || f.type === 'money' || f.type === 'date') && r.data[f.id] != null && r.data[f.id] !== '') parts.push(formatValue(f, r.data[f.id], lang, names));
  }
  return parts.join(lang === 'ar' ? '، ' : ', ');
}

function describeRecord(e: EntityDef, r: RecordRow) {
  const names = namer('en');
  const lines = [`${e.label.en} ${r.title} (id ${r.id}, ${r.classification}, version ${r.version})`];
  for (const f of e.fields) {
    const v = r.data[f.id];
    if (v == null || v === '') continue;
    let s = formatValue(f, v, 'en', names);
    if (f.type === 'longtext' && s.length > 1200) s = s.slice(0, 1200) + '…';
    lines.push(`${f.label.en}: ${s}`);
  }
  const notes = listNotes(r.id).slice(0, 3);
  if (notes.length) {
    lines.push('Notes:');
    for (const n of notes) lines.push(`- ${n.at.slice(0, 10)} ${names(n.by) || n.by}: ${n.body.slice(0, 300)}`);
  }
  lines.push(`Last updated ${r.updated_at.slice(0, 10)}.`);
  return lines.join('\n');
}

const fail = (content: string): ToolResult => ({ content, summary: content, isError: true });

function errText(e: unknown) {
  return e instanceof ValidationError ? e.errors.map((x) => x.en).join(' ') : (e as Error).message;
}

function statusFilter(e: EntityDef, status?: string): string[] | null {
  if (!status || !e.statusField) return null;
  const f = getField(e, e.statusField);
  const wanted = String(status)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const ids = (f?.options || []).filter((o) => wanted.includes(o.id) || wanted.includes(o.en.toLowerCase()) || (o.ar && wanted.includes(o.ar))).map((o) => o.id);
  return ids.length ? ids : wanted;
}

function dataSchema(e: EntityDef, required: boolean) {
  return {
    type: 'object',
    description: `Field values keyed by field id.`,
    properties: Object.fromEntries(e.fields.filter((f) => !isAutomatic(f)).map((f) => [f.id, fieldSchema(f)])),
    ...(required ? { required: e.fields.filter((f) => f.required && !isAutomatic(f)).map((f) => f.id) } : {}),
  };
}

function previewData(e: EntityDef, data: Record<string, any>) {
  const names = namer('en');
  return Object.entries(data || {})
    .filter(([k]) => getField(e, k))
    .slice(0, 6)
    .map(([k, v]) => {
      const s = formatValue(getField(e, k), v, 'en', names);
      return `${getField(e, k)!.label.en}: ${s.length > 50 ? s.slice(0, 50) + '…' : s}`;
    })
    .join('; ');
}

export function registerModuleTools(m: Manifest) {
  unregisterModuleTools(m.id);
  for (const e of m.entities) registerEntityTools(m, e);
  for (const t of m.tools) registerCustomTool(m, t);
}

export function unregisterModuleTools(moduleId: string) {
  unregisterTools((t) => t.source === 'module' && t.moduleId === moduleId);
}

function registerEntityTools(m: Manifest, e: EntityDef) {
  const base = `${m.id}_${e.id}`;
  const scope = { module: m.id, entity: e.id };
  // Status names in both languages, so "awaiting clearance" or «قيد التحصيل» maps to its id.
  const statusOpts = e.statusField ? (getField(e, e.statusField)?.options || []).map((o) => `${o.id} (${o.en}${o.ar ? ` · ${o.ar}` : ''})`).join(', ') : '';
  const find = (ctx: ToolContext, id: string) => {
    const r = resolveRecord(id, scope);
    return r && canSee(ctx.user, r.classification, r.acl) ? r : undefined;
  };
  // A record whose fields people outside the organisation wrote is outside text once read (manifest.ts outsideFields).
  const writtenOutside = (ids: unknown[]) => {
    for (const id of ids) {
      const r = typeof id === 'string' ? getRecord(id) : undefined;
      if (r && holdsOutsideText(e, r.data)) return `the ${e.label.en.toLowerCase()} ${r.title}`;
    }
    return null;
  };

  registerTool({
    name: `${base}_search`,
    title: { en: `Search ${e.plural.en.toLowerCase()}`, ar: `البحث في ${e.plural.ar || e.plural.en}` },
    description: `Search ${m.name.en} → ${e.plural.en}${e.plural.ar ? ` (${e.plural.ar})` : ''}. Text match on every field. Returns one line per match: "<title> · <status> — <summary>".`,
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Words to look for (reference, name, any field value). Optional.' },
        ...(e.statusField ? { status: { type: 'string', description: `Only records in these statuses, comma-separated ids: ${statusOpts}` } } : {}),
        limit: { type: 'number', description: 'Maximum results (default 10, at most 50).' },
      },
    },
    risk: 'read',
    source: 'module',
    moduleId: m.id,
    outside: (_args, res) => writtenOutside(((res.data?.items || []) as any[]).map((i) => i.id)),
    handler: async (args, ctx) => {
      const limit = Math.max(1, Math.min(50, Number(args?.limit) || 10));
      const rows = listRecords(ctx.user, { ...scope, q: args?.q ? String(args.q) : null, status: statusFilter(e, args?.status), limit: 500 });
      const shown = rows.slice(0, limit);
      if (!shown.length) return { content: `No ${e.plural.en.toLowerCase()} match.`, summary: `No ${e.plural.en.toLowerCase()} match`, data: { total: 0, items: [] } };
      const items = shown.map((r) => {
        const n = touch(ctx, r);
        const lang = langOf(ctx);
        return { id: r.id, title: r.title, status: r.status, cite: n, line: `${r.title} · ${statusLabel(e, r, lang) || '—'} — ${shortSummary(e, r, lang)}` };
      });
      return {
        content: `${outsideHead(`the ${e.plural.en.toLowerCase()} records`)}\n${items.map((i) => i.line).join('\n')}`,
        summary: `Found ${rows.length} ${rows.length === 1 ? e.label.en.toLowerCase() : e.plural.en.toLowerCase()}${rows.length > shown.length ? `, showing ${shown.length}` : ''}`,
        data: { total: rows.length, items },
      };
    },
  });

  registerTool({
    name: `${base}_get`,
    title: { en: `Open ${e.label.en.toLowerCase()}`, ar: `فتح ${e.label.ar || e.label.en}` },
    description: `Open one ${e.label.en} from ${m.name.en} with all its fields and recent notes. id is the record id or its ${getField(e, e.titleField)?.label.en || 'title'} (e.g. a reference).`,
    parameters: { type: 'object', properties: { id: { type: 'string', description: `Record id or ${getField(e, e.titleField)?.label.en || 'title'}` } }, required: ['id'] },
    risk: 'read',
    source: 'module',
    moduleId: m.id,
    outside: (_args, res) => writtenOutside([res.data?.id]),
    handler: async (args, ctx) => {
      const r = find(ctx, args?.id);
      if (!r) return fail(`No ${e.label.en.toLowerCase()} “${args?.id}” that you can open.`);
      touch(ctx, r);
      return { content: `${outsideHead(`the ${e.label.en.toLowerCase()} record`)}\n${describeRecord(e, r)}`, summary: `Opened ${r.title}`, data: { id: r.id, title: r.title, status: r.status } };
    },
  });

  registerTool({
    name: `${base}_create`,
    title: { en: `Create ${e.label.en.toLowerCase()}`, ar: `إنشاء ${e.label.ar || e.label.en}` },
    description: `Create a new ${e.label.en} in ${m.name.en}. Pass field values in data. Required: ${e.fields.filter((f) => f.required).map((f) => f.id).join(', ') || 'none'}.`,
    parameters: { type: 'object', properties: { data: dataSchema(e, true) }, required: ['data'] },
    risk: 'write',
    source: 'module',
    moduleId: m.id,
    guard: (_args, ctx) => (canWrite(ctx.user, e.classification, e.acl) ? null : `${ctx.user.name} cannot add ${e.plural.en.toLowerCase()}.`),
    preview: (args) => {
      const data = args?.data || {};
      return `Create a new ${e.label.en.toLowerCase()} “${data[e.titleField] ?? 'untitled'}” in ${m.name.en}. ${previewData(e, data)}`.trim();
    },
    handler: async (args, ctx) => {
      try {
        const data = args?.data && typeof args.data === 'object' ? args.data : args;
        const r = createRecordAs(agent(ctx), m.id, e.id, data);
        touch(ctx, r);
        return { content: `Created ${e.label.en} ${r.title} (id ${r.id}).`, summary: `Created ${r.title}`, data: { id: r.id, title: r.title } };
      } catch (err) {
        return fail(errText(err));
      }
    },
  });

  registerTool({
    name: `${base}_update`,
    title: { en: `Update ${e.label.en.toLowerCase()}`, ar: `تحديث ${e.label.ar || e.label.en}` },
    description: `Change fields on one ${e.label.en} in ${m.name.en}. id is the record id or reference; patch holds only the fields to change; version is the version you read with ${base}_get, so a field someone changed since is not overwritten.${statusOpts ? ` Status values: ${statusOpts}.` : ''}`,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Record id or reference' },
        patch: dataSchema(e, false),
        version: { type: 'integer', description: `The record's version when you read it (${base}_get shows it)` },
      },
      required: ['id', 'patch'],
    },
    risk: 'write',
    source: 'module',
    moduleId: m.id,
    guard: (args, ctx) => {
      const r = resolveRecord(args?.id, scope);
      if (!r) return `No ${e.label.en.toLowerCase()} “${args?.id}”.`;
      return canWrite(ctx.user, r.classification, r.acl) ? null : `${ctx.user.name} cannot change ${r.title}.`;
    },
    preview: (args) => {
      const r = resolveRecord(args?.id, scope);
      return `Update ${r?.title || args?.id}: ${previewData(e, args?.patch || args?.changes || {}) || 'no changes'}.`;
    },
    handler: async (args, ctx) => {
      const r = find(ctx, args?.id);
      if (!r) return fail(`No ${e.label.en.toLowerCase()} “${args?.id}” that you can open.`);
      try {
        const patch = args?.patch || args?.changes || args?.fields || {};
        const version = Number.isInteger(args?.version) ? Number(args.version) : undefined;
        const { record, diff } = updateRecordAs(agent(ctx), r.id, patch, { version });
        touch(ctx, record);
        const keys = Object.keys(diff);
        return {
          content: keys.length ? `Updated ${record.title}: ${previewData(e, Object.fromEntries(keys.map((k) => [k, diff[k].to])))}.` : `Nothing changed on ${record.title}; the values were already set.`,
          summary: keys.length ? `Updated ${record.title}` : `No change to ${record.title}`,
          data: { id: record.id, changed: keys },
        };
      } catch (err) {
        if (err instanceof VersionConflict)
          return fail(`${conflictAnswer(err, e).errors.map((x) => `${x.en.replace(' after you opened this record.', '')} since version ${args?.version}; it is now ${JSON.stringify(x.value)}.`).join(' ')} Nothing was saved. Tell the person and ask before changing it again.`);
        return fail(errText(err));
      }
    },
  });

  const boards = e.views.filter((v) => v.type === 'dashboard' && v.dashboard);
  if (boards.length)
    registerTool({
      name: `${base}_dashboard`,
      title: { en: `Read ${e.plural.en.toLowerCase()} figures`, ar: `قراءة أرقام ${e.plural.ar || e.plural.en}` },
      description: `Current totals and breakdowns from ${m.name.en}: ${boards.map((v) => `${v.id} (${v.label.en})`).join(', ')}. Computed from records the person may see. Prefer this over adding up search results.`,
      parameters: { type: 'object', properties: { view: { type: 'string', enum: boards.map((v) => v.id), description: 'Which overview (default: the first)' } } },
      risk: 'read',
      source: 'module',
      moduleId: m.id,
      outside: false, // totals Sullam works out, not text anyone wrote
      handler: async (args, ctx) => {
        const v = boards.find((x) => x.id === args?.view) || boards[0];
        const d = computeDashboard(ctx.user, v.dashboard!, sourceResolver(m, e.id, manifestFor));
        ctx.touchClass(e.classification);
        return { content: `${outsideHead(v.label.en)}\n${v.label.en} (${new Date().toISOString().slice(0, 10)})\n${dashboardText(d)}`, summary: `Read ${v.label.en}`, data: { view: v.id, cards: d.cards.length } };
      },
    });
}

/** The body parameter name a custom tool takes: send_letter → letter, send_reply → reply. */
export function bodyParam(t: Pick<ActionDef, 'id'>) {
  return /letter/.test(t.id) ? 'letter' : /reply/.test(t.id) ? 'reply' : 'message';
}

export function customToolName(m: Manifest, t: ActionDef) {
  const existing = getTool(t.id);
  // Never take over a built-in tool with the same name (the desks' send_letter, for example).
  return existing && !(existing.source === 'module' && existing.moduleId === m.id) ? `${m.id}_${t.id}` : t.id;
}

/** Where a custom action finds its text and recipient on a record. */
export function actionShape(m: Manifest, t: ActionDef) {
  const e = m.entities.find((x) => x.id === t.entity)!;
  const param = bodyParam(t);
  const draftField = e.fields.find((f) => f.type === 'longtext' && f.id.startsWith('draft_') && (param === 'message' || f.id.includes(param)))?.id || e.fields.find((f) => f.type === 'longtext' && f.id.startsWith('draft_'))?.id;
  const emailField = e.fields.find((f) => f.type === 'email')?.id;
  const recipient = (r: RecordRow, to?: string) => String(to || (emailField && r.data[emailField]) || contactOf(r, e).name || 'the recipient on file');
  return { e, param, draftField, emailField, recipient };
}

/**
 * Runs a custom action (send_letter, send_reply, ...). There is no outbound mail connector in this
 * installation, so the item is queued in the record's outbox, noted on the record and logged.
 */
export function runCustomAction(m: Manifest, t: ActionDef, r: RecordRow, input: { body?: string; to?: string; subject?: string; edited?: boolean }, who: { user: User; byType: 'user' | 'agent'; jobId?: string | null }) {
  const { param, draftField, recipient } = actionShape(m, t);
  const body = String(input.body || (draftField ? r.data[draftField] || '' : '')).trim();
  if (!body) throw new Error(`There is no ${param} to send for ${r.title}. Draft it first${draftField ? ` (field "${draftField}")` : ''}.`);
  const to = recipient(r, input.to);
  const actor = who.byType === 'agent' ? `Sullam for ${who.user.name}` : who.user.name;
  const item = insertOutbox({
    record_id: r.id,
    module: m.id,
    tool: t.id,
    kind: param,
    to_addr: to,
    subject: input.subject || `${t.title.en}: ${r.title}`,
    body,
    body_ar: null,
    status: 'queued',
    by: who.user.id,
    by_type: who.byType,
    run_id: null,
    job_id: who.jobId ?? null,
  });
  insertNote({
    recordId: r.id,
    body: `${t.title.en}: queued for ${to}${input.edited ? ', as edited by the approver' : ''}. This installation has no outbound mail connector, so the ${param} is held in the outbox and nothing has left the server.`,
    bodyAr: `${t.title.ar || t.title.en}: أُضيف إلى صندوق الصادر باسم ${to}${input.edited ? ' بعد أن عدّله المعتمِد' : ''}. لا يوجد في هذا التثبيت موصل بريد صادر، لذا بقي في صندوق الصادر ولم يُرسل شيء خارج الخادم.`,
    by: who.user.id,
    byType: who.byType,
    jobId: who.jobId ?? null,
  });
  ledger({
    actor: who.user.id,
    actorType: who.byType,
    action: `record.${t.id}`,
    subject: r.id,
    jobId: who.jobId ?? null,
    summary: `${actor}: ${t.title.en.toLowerCase()} for ${r.title} queued to ${to}${input.edited ? ', as edited by the approver' : ''} (held in the outbox; no mail connector).`,
    data: { outboxId: item.id, tool: t.id, risk: t.risk, edited: !!input.edited },
  });
  return { item, to, param };
}

function registerCustomTool(m: Manifest, t: ActionDef) {
  const { e, param, draftField, emailField, recipient } = actionShape(m, t);
  const scope = { module: m.id, entity: e.id };
  registerTool({
    name: customToolName(m, t),
    title: { en: t.title.en, ar: t.title.ar || t.title.en },
    description: `${t.title.en} for one ${e.label.en} in ${m.name.en}. id is the record id or reference.${draftField ? ` If ${param} is omitted, the text in "${draftField}" is used.` : ''}${t.risk === 'external' ? ' This reaches outside the organisation; a person always approves it first.' : ''}`,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Record id or reference' },
        [param]: { type: 'string', description: `The ${param} text to send. Optional.` },
        ...(emailField ? {} : { to: { type: 'string', description: 'Recipient, if the record has no address. Optional.' } }),
      },
      required: ['id'],
    },
    risk: t.risk,
    alwaysApprove: t.alwaysApprove || t.risk === 'external',
    source: 'module',
    moduleId: m.id,
    guard: (args, ctx) => {
      const r = resolveRecord(args?.id, scope);
      if (!r) return `No ${e.label.en.toLowerCase()} “${args?.id}”.`;
      return canSee(ctx.user, r.classification, r.acl) ? null : `${ctx.user.name} cannot open ${r.title}.`;
    },
    preview: (args) => {
      const r = resolveRecord(args?.id, scope);
      if (!r) return `${t.title.en}: ${args?.id}`;
      return `${t.title.en} for ${r.title} to ${recipient(r, args?.to)}${t.risk === 'external' ? ' (outside the organisation)' : ''}.`;
    },
    // The text the approver sees, and may edit, before anything is queued.
    draft: (args, ctx) => {
      const r = resolveRecord(args?.id, scope);
      if (!r || !canSee(ctx.user, r.classification, r.acl)) return null;
      const body = String(args?.[param] || args?.letter || args?.reply || args?.message || (draftField ? r.data[draftField] || '' : '')).trim();
      if (!body) return null;
      return { to: recipient(r, args?.to), subject: `${t.title.en}: ${r.title}`, body, dataClass: r.classification, editable: ['subject', 'body'] };
    },
    handler: async (args, ctx) => {
      const r = resolveRecord(args?.id, scope);
      if (!r || !canSee(ctx.user, r.classification, r.acl)) return fail(`No ${e.label.en.toLowerCase()} “${args?.id}” that you can open.`);
      touch(ctx, r);
      try {
        const ap = ctx.approved;
        const input = ap ? { body: ap.draft.body, subject: ap.draft.subject || undefined, to: args?.to, edited: ap.edited } : { body: args?.[param] || args?.letter || args?.reply || args?.message, to: args?.to };
        const { item, to } = runCustomAction(m, t, r, input, { user: ctx.user, byType: 'agent', jobId: ctx.jobId });
        return {
          content: `Queued the ${param} for ${r.title} to ${to}${ap?.edited ? ', as the approver edited it' : ''} (outbox ${item.id}). This installation has no outbound mail connector, so it is held in the outbox; nothing has left the server.`,
          summary: `${t.title.en}: queued for ${r.title}`,
          data: { outboxId: item.id, id: r.id },
        };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  });
}

export { getRecord };
