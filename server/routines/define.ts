// Turns pack YAML, editor input and drafted routines into one clean RoutineDef shape, and gives the
// describer the entity, people and template names it needs on the server.
import { getSetting } from '../db.ts';
import { workCalendar } from '../calendar.ts';
import crypto from 'node:crypto';
import { slug, getEntity, type EntityDef } from '../modules/manifest.ts';
import { entityFor, manifestFor, people } from '../modules/registry.ts';
import { resolveTargets } from '../notify.ts';
import type { DescribeCtx, DEntity } from './describe.ts';
import { cronValid } from './describe.ts';
import { listTemplates } from './templates.ts';
import { getConnector } from '../connectors/store.ts';
import { APPROVAL_MODES, OPS, STEP_TYPES, type Bi, type Condition, type Step, type Trigger } from './types.ts';

const bi = (v: any, fallback = ''): Bi => (v == null ? { en: fallback } : typeof v === 'string' ? { en: v } : { en: String(v.en ?? v.ar ?? fallback), ...(v.ar ? { ar: String(v.ar) } : {}) });

/** A list in the form the sentence builder reads. With its app id, conditions can also name fields on linked records. */
export function toDEntity(e: EntityDef | undefined, module?: string): DEntity | undefined {
  if (!e) return undefined;
  const link = (id: string) => {
    const f = e.fields.find((x) => x.id === id && x.type === 'ref');
    const m = f?.module || module;
    return f?.entity && m ? toDEntity(entityFor(m, f.entity), m) : undefined;
  };
  return { label: e.label, plural: e.plural, statusField: e.statusField || null, fields: e.fields.map((f) => ({ id: f.id, type: f.type, label: f.label, options: f.options, ...(f.type === 'ref' ? { module: f.module, entity: f.entity } : {}) })), link };
}

export function serverCtx(): DescribeCtx {
  return {
    entity: (m, e) => (m && e ? toDEntity(entityFor(m, e), m) : undefined),
    person: (id) => {
      const p = people().get(id);
      return p ? { en: p.name, ar: p.name_ar || p.name } : undefined;
    },
    template: (id) => listTemplates().find((t) => t.id === id)?.title,
    system: (c, op) => {
      const d = getConnector(c);
      const o = d?.operations.find((x) => x.id === op);
      return d && o ? { system: d.name, operation: o.name, mode: d.mode } : undefined;
    },
    group: (id) => getSetting<Record<string, Bi>>('groups', {})?.[id],
    weekend: workCalendar().weekend,
  };
}

/** "licensing.application.created" → module, entity, on. */
export function parseEvent(ev: string | undefined): Pick<Trigger, 'module' | 'entity' | 'on'> {
  const [module, entity, on] = String(ev || '').split('.');
  return { module, entity, on: (['created', 'updated', 'status_changed'].includes(on) ? on : 'created') as Trigger['on'] };
}

export function normalizeTrigger(raw: any): Trigger {
  const type = ['event', 'schedule', 'webhook', 'manual'].includes(raw?.type) ? raw.type : raw?.type === 'form' ? 'manual' : raw?.cron ? 'schedule' : raw?.event || raw?.module ? 'event' : 'manual';
  const t: Trigger = { type };
  if (type === 'event') {
    const parsed = raw.event ? parseEvent(raw.event) : { module: raw.module, entity: raw.entity, on: raw.on || 'created' };
    Object.assign(t, parsed);
    if (!t.module || !t.entity) throw new Error('Choose which records start this workflow.');
    if (raw.to) t.to = String(raw.to);
    if (raw.field) t.field = String(raw.field);
    if (!['created', 'updated', 'status_changed'].includes(t.on!)) t.on = 'created';
  } else if (type === 'schedule') {
    t.cron = String(raw.cron || '').trim();
    if (!cronValid(t.cron)) throw new Error('The schedule needs five parts, for example “0 7 * * 1” (Mondays at 07:00).');
    if (raw.catchUp === true || raw.catch_up === true) t.catchUp = true;
  }
  // Optional scope for record-less triggers (the digest reads this module).
  if (type !== 'event' && raw?.module && raw?.entity) Object.assign(t, { module: String(raw.module), entity: String(raw.entity) });
  if (type === 'schedule' && (raw?.each || raw?.for_each)) {
    if (!t.module || !t.entity) throw new Error('A schedule that runs for each record needs to say which records.');
    t.each = true;
  }
  return t;
}

export function normalizeConditions(list: any): Condition[] {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && c.field)
    // "contract.returned_cheque_fine" names a field on a linked record: each part is cleaned, the dot kept.
    .map((c) => ({ field: String(c.field).split('.').map(slug).join('.'), op: (OPS.includes(c.op) ? c.op : 'eq') as Condition['op'], ...(c.value !== undefined ? { value: c.value } : {}) }));
}

const stepId = () => 's_' + crypto.randomBytes(4).toString('hex');

export function normalizeSteps(list: any): Step[] {
  const out: Step[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || !STEP_TYPES.includes(raw.type)) continue;
    const s: Step = { id: String(raw.id || stepId()), type: raw.type };
    if (raw.label) s.label = bi(raw.label);
    const when = normalizeConditions(raw.when || raw.only_when);
    if (when.length && s.type !== 'check') s.when = when;
    const fail = raw.on_fail;
    if (fail && typeof fail === 'object' && s.type !== 'check') {
      s.on_fail = { then: fail.then === 'continue' || fail.continue === true ? 'continue' : 'stop' };
      if (fail.notify) s.on_fail.notify = String(fail.notify);
      if (fail.text) s.on_fail.text = typeof fail.text === 'string' ? { en: fail.text } : bi(fail.text);
      if (fail.set?.field) s.on_fail.set = { field: slug(fail.set.field), value: fail.set.value };
    }
    switch (s.type) {
      case 'check':
        s.conditions = normalizeConditions(raw.conditions || raw.check);
        break;
      case 'approval': {
        const list = (Array.isArray(raw.approvers) ? raw.approvers : raw.approvers ? [raw.approvers] : raw.to ? [raw.to] : []).map((x: any) => String(x).trim()).filter(Boolean);
        if (!list.length) throw new Error('A sign-off step needs at least one approver.');
        s.approvers = [...new Set<string>(list)];
        s.mode = APPROVAL_MODES.includes(raw.mode) ? raw.mode : 'any';
        const min = Math.round(Number(raw.min ?? raw.at_least));
        if (s.mode === 'any' && min >= 2) s.min = Math.min(10, min);
        const sla = Number(raw.sla_hours ?? raw.within_hours);
        if (sla > 0) s.sla_hours = Math.min(24 * 30, Math.round(sla * 10) / 10);
        if (raw.escalate_to) s.escalate_to = String(raw.escalate_to);
        if (Array.isArray(raw.show)) s.show = raw.show.map((f: any) => slug(String(f))).slice(0, 12);
        if (raw.require_comment === true) s.require_comment = true;
        if (raw.maker_checker === true) s.maker_checker = true;
        else if (raw.maker_checker === false) {
          s.maker_checker = false;
          const reason = String(raw.maker_checker_reason || '').trim().slice(0, 500);
          if (reason) s.maker_checker_reason = reason;
        }
        if (raw.on_reject?.field) s.on_reject = { field: slug(raw.on_reject.field), value: raw.on_reject.value };
        break;
      }
      case 'set_field':
        if (!raw.field) throw new Error('A “set field” step needs a field.');
        s.field = slug(raw.field);
        s.value = raw.value;
        if (raw.target) s.target = slug(raw.target);
        break;
      case 'add_note':
        s.text = typeof raw.text === 'string' ? { en: raw.text } : bi(raw.text);
        if (!s.text.en?.trim() && !s.text.ar?.trim()) throw new Error('A note step needs some text.');
        break;
      case 'draft_message':
        s.to = String(raw.to || 'applicant');
        if (raw.template) s.template = String(raw.template);
        if (raw.text) s.text = typeof raw.text === 'string' ? { en: raw.text } : bi(raw.text);
        if (raw.write_to) s.write_to = slug(raw.write_to);
        break;
      case 'wait': {
        // '{{acceptance_days}}' is read from the record when the step runs.
        const fieldRef = (v: any) => typeof v === 'string' && /^\{\{\s*[\w.]+\s*\}\}$/.test(v.trim());
        for (const k of ['days', 'hours', 'minutes', 'working_days'] as const) {
          if (fieldRef(raw[k])) s[k] = String(raw[k]).trim();
          else if (raw[k] != null && Number(raw[k]) > 0) s[k] = Number(raw[k]);
        }
        if (raw.weeks) s.days = (Number(s.days) || 0) + Number(raw.weeks) * 7;
        if (!s.days && !s.hours && !s.minutes && !s.working_days) s.days = 1;
        break;
      }
      case 'remind':
        if (raw.to) s.to = String(raw.to);
        if (raw.text) s.text = typeof raw.text === 'string' ? { en: raw.text } : bi(raw.text);
        break;
      case 'notify':
        // Several recipients: a list in YAML, kept as "a, b" (each is u_x, role:x, group:x, assignee or owner).
        s.to = Array.isArray(raw.to) ? raw.to.map(String).filter(Boolean).join(', ') || 'owner' : String(raw.to || 'owner');
        if (raw.title) s.title = bi(raw.title);
        if (raw.text) s.text = typeof raw.text === 'string' ? { en: raw.text } : bi(raw.text);
        if (raw.content) s.content = slug(raw.content);
        break;
      case 'run_agent':
        s.prompt = String(raw.prompt || '').trim();
        if (!s.prompt) throw new Error('An “ask Sullam” step needs instructions.');
        if (raw.task) s.task = String(raw.task);
        if (raw.always) s.always = true;
        if (raw.may_change) s.may_change = true;
        if (Array.isArray(raw.outside)) s.outside = raw.outside.map(String).filter(Boolean).slice(0, 6);
        if (raw.write_to) s.write_to = slug(raw.write_to);
        if (raw.output) s.output = slug(raw.output);
        break;
      case 'create_record':
        if (!raw.module || !raw.entity) throw new Error('A “create record” step needs an app and a list.');
        s.module = slug(raw.module);
        s.entity = slug(raw.entity);
        s.data = raw.data && typeof raw.data === 'object' ? raw.data : {};
        if (raw.output) s.output = slug(raw.output);
        break;
      case 'create_series': {
        if (!raw.module || !raw.entity) throw new Error('A “create a schedule” step needs an app and a list.');
        if (!raw.link) throw new Error('A “create a schedule” step needs the field that links each new record back.');
        s.module = slug(raw.module);
        s.entity = slug(raw.entity);
        s.link = slug(raw.link);
        const n = Number(raw.count);
        s.count = Number.isFinite(n) && n > 0 ? Math.min(240, Math.round(n)) : String(raw.count || '').trim();
        if (!s.count) throw new Error('A “create a schedule” step needs how many records to create.');
        if (raw.start) s.start = String(raw.start);
        s.every_months = Math.max(1, Math.min(24, Math.round(Number(raw.every_months) || 1)));
        s.data = raw.data && typeof raw.data === 'object' ? raw.data : {};
        break;
      }
      case 'update_related': {
        if (!raw.entity || !raw.link) throw new Error('An “update linked records” step needs the list and the field that links back.');
        if (raw.module) s.module = slug(raw.module);
        s.entity = slug(raw.entity);
        s.link = slug(raw.link);
        const where = raw.where ?? raw.conditions;
        s.conditions = normalizeConditions(where);
        const set = raw.set ?? raw.data;
        s.data = set && typeof set === 'object' ? set : {};
        if (!Object.keys(s.data!).length) throw new Error('An “update linked records” step needs at least one value to set.');
        break;
      }
      case 'call_system':
        if (!raw.connector || !raw.operation) throw new Error('A “call a system” step needs the system and what to ask it.');
        s.connector = slug(raw.connector);
        s.operation = slug(raw.operation);
        if (raw.output) s.output = slug(raw.output);
        if (raw.input && typeof raw.input === 'object' && !Array.isArray(raw.input)) s.input = Object.fromEntries(Object.entries(raw.input).map(([k, v]) => [slug(k), v]));
        break;
      case 'webhook':
        s.url = String(raw.url || '').trim();
        if (!/^https?:\/\//i.test(s.url)) throw new Error('A web call needs an address starting with https://.');
        s.method = ['POST', 'PUT', 'PATCH'].includes(String(raw.method).toUpperCase()) ? String(raw.method).toUpperCase() : 'POST';
        break;
    }
    out.push(s);
  }
  return out;
}

/** Plain-language problems with a definition (unknown fields etc.). Empty when it is ready. */
export function lint(def: { trigger: Trigger; check: Condition[]; steps: Step[] }): Bi[] {
  const issues: Bi[] = [];
  const e = def.trigger.module && def.trigger.entity ? entityFor(def.trigger.module, def.trigger.entity) : undefined;
  if (def.trigger.type === 'event' && !e) issues.push({ en: 'The app or list that starts this workflow is not installed.', ar: 'التطبيق أو القائمة التي تبدأ سير العمل هذا غير مثبتة.' });
  const has = (f?: string) => !!e && !!f && e.fields.some((x) => x.id === f);
  // Checks may also read when the record was added or last changed.
  // A condition may read a field on a record this one links to ("contract.returned_cheque_fine").
  const linked = (f?: string) => {
    const [head, tail] = String(f || '').split('.', 2);
    const lf = tail ? e?.fields.find((x) => x.id === head && x.type === 'ref') : undefined;
    const le = lf?.entity ? entityFor(lf.module || def.trigger.module!, lf.entity) : undefined;
    return !!le?.fields.some((x) => x.id === tail);
  };
  const readable = (f?: string) => f === 'created_at' || f === 'updated_at' || has(f) || linked(f);
  for (const c of def.check) if (e && !readable(c.field)) issues.push({ en: `The check uses an unknown field “${c.field}”.`, ar: `يستخدم الشرط حقلًا غير معروف «${c.field}».` });
  if (!def.steps.length) issues.push({ en: 'Add at least one step.', ar: 'أضف خطوة واحدة على الأقل.' });
  for (const s of def.steps) {
    if (((s.type === 'set_field' && !s.target) || (s.type === 'run_agent' && s.write_to)) && e && !has(s.field || s.write_to)) issues.push({ en: `A step writes to an unknown field “${s.field || s.write_to}”.`, ar: `تكتب إحدى الخطوات في حقل غير معروف «${s.field || s.write_to}».` });
    if ((s.type === 'create_record' || s.type === 'create_series') && !(s.module && s.entity && manifestFor(s.module) && getEntity(manifestFor(s.module)!, s.entity))) issues.push({ en: 'A “create record” step points to a list that is not installed.', ar: 'تشير خطوة «إنشاء سجل» إلى قائمة غير مثبتة.' });
    if (s.type === 'update_related') {
      const ue = e ? entityFor(s.module || def.trigger.module!, s.entity!) : undefined;
      const lf = ue?.fields.find((f) => f.id === s.link);
      if (!def.trigger.entity) issues.push({ en: 'An “update linked records” step needs a trigger that starts from a record.', ar: 'تحتاج خطوة «تحديث السجلات المرتبطة» إلى مُشغّل يبدأ من سجل.' });
      else if (!ue) issues.push({ en: 'An “update linked records” step points to a list that is not installed.', ar: 'تشير خطوة «تحديث السجلات المرتبطة» إلى قائمة غير مثبتة.' });
      else {
        if (!lf || lf.type !== 'ref' || lf.entity !== def.trigger.entity || (lf.module || s.module || def.trigger.module) !== def.trigger.module) issues.push({ en: `“${s.link}” on ${ue.plural.en.toLowerCase()} does not point to the record that starts the workflow.`, ar: `الحقل «${s.link}» لا يشير إلى السجل الذي يبدأ سير العمل.` });
        for (const c of s.conditions || []) if (!ue.fields.some((f) => f.id === c.field)) issues.push({ en: `An “update linked records” filter uses an unknown field “${c.field}”.`, ar: `يستخدم مرشّح «تحديث السجلات المرتبطة» حقلًا غير معروف «${c.field}».` });
        for (const k of Object.keys(s.data || {})) if (!ue.fields.some((f) => f.id === k)) issues.push({ en: `An “update linked records” step sets an unknown field “${k}”.`, ar: `تعيّن خطوة «تحديث السجلات المرتبطة» حقلًا غير معروف «${k}».` });
      }
    }
    if (s.type === 'create_series' && s.module && s.entity && s.link) {
      const se = entityFor(s.module, s.entity);
      const lf = se?.fields.find((f) => f.id === s.link);
      if (se && (!lf || lf.type !== 'ref')) issues.push({ en: `A schedule step links back through “${s.link}”, which is not a reference field on ${se.plural.en.toLowerCase()}.`, ar: `تربط خطوة الجدول عبر «${s.link}»، وهو ليس حقل مرجع.` });
      if (!def.trigger.entity) issues.push({ en: 'A schedule step needs a trigger that starts from a record.', ar: 'تحتاج خطوة الجدول إلى مُشغّل يبدأ من سجل.' });
    }
    if (s.type === 'set_field' && s.target && e) {
      const tf = e.fields.find((f) => f.id === s.target);
      const te = tf?.type === 'ref' && tf.entity ? entityFor(tf.module || def.trigger.module!, tf.entity) : undefined;
      if (!te) issues.push({ en: `A step changes the record linked through “${s.target}”, which is not a reference field.`, ar: `تغيّر إحدى الخطوات السجل المرتبط عبر «${s.target}»، وهو ليس حقل مرجع.` });
      else if (!te.fields.some((f) => f.id === s.field)) issues.push({ en: `A step writes to an unknown field “${s.field}” on ${te.label.en.toLowerCase()}.`, ar: `تكتب إحدى الخطوات في حقل غير معروف «${s.field}».` });
    }
    if (s.type === 'call_system' && !getConnector(s.connector!)?.operations.some((o) => o.id === s.operation)) issues.push({ en: `A step calls “${s.connector} · ${s.operation}”, which is not a connected system.`, ar: `تستدعي إحدى الخطوات «${s.connector} · ${s.operation}»، وهو نظام غير مرتبط.` });
    if (['set_field', 'add_note', 'draft_message', 'remind'].includes(s.type) && !def.trigger.entity) issues.push({ en: 'Record steps need a trigger that starts from a record or a chosen list.', ar: 'تحتاج خطوات السجل إلى مُشغّل يبدأ من سجل أو من قائمة محددة.' });
    for (const c of s.when || []) if (e && !readable(c.field)) issues.push({ en: `An “only when” rule uses an unknown field “${c.field}”.`, ar: `تستخدم قاعدة «فقط عندما» حقلًا غير معروف «${c.field}».` });
    if (s.type === 'approval') {
      // Pre-publish checks for sign-offs: someone must be able to answer, and a deadline needs a next person.
      const empty = (s.approvers || []).filter((t) => !['assignee', 'owner'].includes(t) && !resolveTargets(t).some((id) => people().has(id)));
      const holders = new Set((s.approvers || []).flatMap((t) => (['assignee', 'owner'].includes(t) ? [t] : resolveTargets(t).filter((id) => people().has(id)))));
      if (s.min && holders.size < s.min) issues.push({ en: `This sign-off needs ${s.min} approvals but only ${holders.size} ${holders.size === 1 ? 'person holds' : 'people hold'} the approver roles, so it could never be settled.`, ar: `يحتاج هذا الاعتماد إلى ${s.min} موافقات، ولا يشغل أدوار المعتمدين إلا ${holders.size}، فلن يكتمل أبدًا.` });
      for (const t of empty) issues.push({ en: `No one holds the approver “${t}” yet, so that sign-off could never be answered.`, ar: `لا يوجد أحد في دور المعتمد «${t}» بعد، فلن يُرد على هذا الاعتماد.` });
      if (s.sla_hours && !s.escalate_to) issues.push({ en: 'A sign-off has a deadline but no one to escalate to. When it runs late it will only remind the workflow owner.', ar: 'لاعتماد موعد نهائي دون جهة تصعيد. عند التأخر سيكتفي بتذكير مالك سير العمل.' });
      if (s.escalate_to && !['assignee', 'owner'].includes(s.escalate_to) && !resolveTargets(s.escalate_to).some((id) => people().has(id))) issues.push({ en: `No one holds the escalation contact “${s.escalate_to}”.`, ar: `لا يوجد أحد في جهة التصعيد «${s.escalate_to}».` });
      for (const f of s.show || []) if (e && !has(f)) issues.push({ en: `A sign-off card shows an unknown field “${f}”.`, ar: `تعرض بطاقة الاعتماد حقلًا غير معروف «${f}».` });
      if (s.on_reject?.field && e && !has(s.on_reject.field)) issues.push({ en: `A sign-off writes to an unknown field “${s.on_reject.field}” when declined.`, ar: `يكتب الاعتماد عند الرفض في حقل غير معروف «${s.on_reject.field}».` });
    }
  }
  return issues;
}

export { bi };
