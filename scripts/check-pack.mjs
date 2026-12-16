#!/usr/bin/env node
// Validates a Sullam pack: every YAML/JSON/JSONL file parses, cross-references resolve, and the
// demo-municipal story holds (record counts, the renewal batch, tests, history and signals).
// Usage: node scripts/check-pack.mjs [packDir]   (default: packs/demo-municipal)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACK = path.resolve(ROOT, process.argv[2] || 'packs/demo-municipal');
const TODAY = '2026-11-02';

const errors = [];
const counts = {};
let checks = 0;
const ok = (cond, msg) => { checks += 1; if (!cond) errors.push(msg); return !!cond; };
const rel = (p) => path.relative(PACK, p);
const read = (p) => fs.readFileSync(p, 'utf8');
const walk = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
  : [];
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const isDateTime = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/.test(s) && !Number.isNaN(Date.parse(s));
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const hasArabic = (s) => /[\u0600-\u06FF]/.test(s || '');
const bi = (o) => o && typeof o.en === 'string' && o.en.trim() && typeof o.ar === 'string' && hasArabic(o.ar);
const asDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v); // YAML parses bare dates

// ---------- parse every structured file ----------
const parsed = {};
for (const f of walk(PACK)) {
  const ext = path.extname(f);
  if (!['.yaml', '.yml', '.json', '.jsonl'].includes(ext)) continue;
  try {
    const text = read(f);
    parsed[rel(f)] = ext === '.jsonl'
      ? text.split('\n').filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l); } catch (e) { throw new Error(`line ${i + 1}: ${e.message}`); } })
      : ext === '.json' ? JSON.parse(text) : YAML.parse(text, { strict: true, uniqueKeys: true });
  } catch (e) {
    ok(false, `${rel(f)}: does not parse (${e.message})`);
  }
}
counts.files_parsed = Object.keys(parsed).length;
const get = (p) => parsed[p];

// ---------- pack.yaml ----------
const pack = get('pack.yaml') || {};
ok(pack.id === 'demo-municipal', 'pack.yaml: id must be demo-municipal');
ok(pack.tenant?.name === 'Wadi Al Noor Municipality' && pack.tenant?.name_ar === 'بلدية وادي النور', 'pack.yaml: tenant names');
const PERSONA_SPEC = {
  u_noura: { roles: ['officer'], groups: ['licensing'], clearance: 'confidential', locale: 'ar' },
  u_khalid: { roles: ['section_head', 'desk_owner'], groups: ['licensing'], clearance: 'confidential', locale: 'en' },
  u_aisha: { roles: ['admin', 'security_admin'], groups: ['it'], clearance: 'secret', locale: 'en' },
  u_omar: { roles: ['auditor'], groups: ['audit'], clearance: 'confidential', locale: 'en' },
  u_sara: { roles: ['officer'], groups: ['inquiries'], clearance: 'internal', locale: 'en' },
  u_yousef: { roles: ['desk_owner'], groups: ['investment'], clearance: 'internal', locale: 'ar' },
  u_mariam: { roles: ['director'], groups: ['management'], clearance: 'confidential', locale: 'en' },
};
const personas = pack.personas || [];
const PERSONA_IDS = new Set(personas.map((p) => p.id));
ok(personas.length === 7, `pack.yaml: expected 7 personas, found ${personas.length}`);
for (const [id, spec] of Object.entries(PERSONA_SPEC)) {
  const p = personas.find((x) => x.id === id);
  if (!ok(p, `pack.yaml: persona ${id} missing`)) continue;
  for (const k of ['roles', 'groups']) ok(JSON.stringify(p[k]) === JSON.stringify(spec[k]), `pack.yaml: ${id}.${k} should be ${spec[k]}`);
  for (const k of ['clearance', 'locale']) ok(p[k] === spec[k], `pack.yaml: ${id}.${k} should be ${spec[k]}`);
  ok(p.name && hasArabic(p.name_ar) && p.title && hasArabic(p.title_ar), `pack.yaml: ${id} needs name, name_ar, title, title_ar`);
  ok(/@[a-z0-9.-]+\.example$/.test(p.email || ''), `pack.yaml: ${id} email must use the .example domain`);
}

// ---------- modules ----------
const FIELD_TYPES = new Set(['text', 'longtext', 'number', 'money', 'date', 'datetime', 'boolean', 'select', 'multiselect', 'email', 'phone', 'user', 'ref', 'file']);
const CLASSES = ['public', 'internal', 'confidential', 'secret'];
const modules = {};
for (const [p, m] of Object.entries(parsed)) if (p.startsWith('modules/')) modules[m.id] = m;
const entityOf = (mod, ent) => modules[mod]?.entities?.find((e) => e.id === ent);
for (const m of Object.values(modules)) {
  const where = `modules/${m.id}.yaml`;
  ok(bi(m.name) && bi(m.description), `${where}: name and description need en and ar`);
  ok(['core', 'industry', 'addon'].includes(m.category), `${where}: bad category ${m.category}`);
  for (const e of m.entities || []) {
    ok(bi(e.label) && bi(e.plural), `${where}: ${e.id} label/plural need en and ar`);
    ok(CLASSES.includes(e.classification), `${where}: ${e.id} bad classification`);
    const ids = (e.fields || []).map((f) => f.id);
    ok(new Set(ids).size === ids.length, `${where}: ${e.id} has duplicate field ids`);
    ok(ids.includes(e.titleField) && ids.includes(e.subtitleField), `${where}: ${e.id} titleField/subtitleField must be fields`);
    for (const f of e.fields || []) {
      ok(FIELD_TYPES.has(f.type), `${where}: ${e.id}.${f.id} bad type ${f.type}`);
      ok(bi(f.label), `${where}: ${e.id}.${f.id} label needs en and ar`);
      if (f.type === 'select' || f.type === 'multiselect') ok(f.options?.length && f.options.every((o) => o.id && o.en && hasArabic(o.ar)), `${where}: ${e.id}.${f.id} options need id/en/ar`);
      if (f.type === 'money') ok(f.currency === 'AED', `${where}: ${e.id}.${f.id} money needs currency AED`);
      if (f.type === 'ref') ok(m.entities.some((x) => x.id === f.entity), `${where}: ${e.id}.${f.id} refers to unknown entity ${f.entity}`);
    }
    for (const v of e.views || []) {
      ok(bi(v.label), `${where}: view ${v.id} label needs en and ar`);
      if (v.type === 'table') ok(v.columns?.every((c) => ids.includes(c)), `${where}: view ${v.id} has unknown columns`);
      if (v.type === 'board') ok(ids.includes(v.groupBy), `${where}: view ${v.id} groupBy must be a field`);
    }
  }
  for (const t of m.tools || []) ok(m.entities.some((e) => e.id === t.entity) && bi(t.title), `${where}: tool ${t.id} invalid`);
}
ok(Object.keys(modules).sort().join() === 'crm,inquiries,licensing', `modules: expected crm, inquiries, licensing; found ${Object.keys(modules)}`);

const optionIds = (mod, ent, field) => (entityOf(mod, ent)?.fields?.find((f) => f.id === field)?.options || []).map((o) => o.id);
const APP_FIELDS = ['ref', 'kind', 'business_name', 'business_name_ar', 'activity', 'applicant_name', 'applicant_age', 'applicant_email', 'district', 'submitted_at', 'lease_expiry', 'has_site_plan', 'civil_defence_cert', 'inspection_result', 'fee_aed', 'fee_waiver_requested', 'waiver_reason', 'status', 'assigned_to', 'for_person', 'iban', 'notes', 'draft_decision', 'draft_letter'];
const app = entityOf('licensing', 'application');
ok(app && JSON.stringify(app.fields.map((f) => f.id)) === JSON.stringify(APP_FIELDS), 'licensing.application: field ids must match the spec exactly');
const SELECTS = {
  kind: 'new,renewal,amendment',
  activity: 'restaurant,cafe,retail,salon,workshop,clinic,warehouse,food_truck',
  civil_defence_cert: 'valid,expired,missing',
  inspection_result: 'pass,minor_issues,fail,not_done',
  waiver_reason: 'none,senior_citizen,people_of_determination,first_year_small_business',
  status: 'new,in_review,needs_info,drafted,approved,rejected,closed', // closed: a request for information lapsed (watch/licensing.yaml)
  draft_decision: 'approve,approve_with_conditions,request_info,reject',
};
for (const [f, v] of Object.entries(SELECTS)) ok(optionIds('licensing', 'application', f).join() === v, `licensing.application.${f}: options should be ${v}`);
ok(optionIds('licensing', 'application', 'district').length === 6, 'licensing.application.district: needs 6 districts');
ok(app?.views?.find((v) => v.id === 'inbox')?.columns?.join() === 'ref,business_name,kind,activity,submitted_at,status', 'licensing: inbox view columns');
ok(app?.views?.some((v) => v.type === 'board' && v.groupBy === 'status'), 'licensing: board view grouped by status');
ok(modules.licensing?.tools?.some((t) => t.id === 'send_letter' && t.risk === 'external'), 'licensing: send_letter tool with risk external');
const INQ_SELECTS = { channel: 'email,portal,phone,walk_in', language: 'ar,en', category: 'licensing,fees,inspections,permits,other', status: 'new,drafted,answered,escalated' };
for (const [f, v] of Object.entries(INQ_SELECTS)) ok(optionIds('inquiries', 'inquiry', f).join() === v, `inquiries.inquiry.${f}: options should be ${v}`);
ok(modules.crm?.category === 'addon', 'crm: category must be addon');
ok(optionIds('crm', 'opportunity', 'stage').join() === 'lead,qualified,proposal,negotiation,won,lost', 'crm.opportunity.stage options');
ok(['account', 'contact', 'opportunity'].every((e) => entityOf('crm', e)?.classification === 'internal'), 'crm: entities must be internal');

// ---------- records ----------
const records = {};
for (const [p, rows] of Object.entries(parsed)) {
  if (!p.startsWith('records/')) continue;
  const [mod, ent] = path.basename(p, '.json').split('.');
  const e = entityOf(mod, ent);
  if (!ok(e, `${p}: no entity ${mod}.${ent}`)) continue;
  if (!ok(Array.isArray(rows), `${p}: must be a JSON array`)) continue;
  records[`${mod}.${ent}`] = rows;
  const fields = Object.fromEntries(e.fields.map((f) => [f.id, f]));
  const ids = rows.map((r) => r._id).filter(Boolean);
  ok(new Set(ids).size === ids.length, `${p}: duplicate _id`);
  rows.forEach((r, i) => {
    const at = `${p}[${i}]`;
    for (const k of Object.keys(r)) ok(k === '_id' || k === '_classification' || k === '_created_at' || fields[k], `${at}: unknown key ${k}`);
    if (r._created_at !== undefined) ok(isDateTime(r._created_at) && r._created_at.slice(0, 10) <= TODAY, `${at}: _created_at must be a date-time no later than ${TODAY}`);
    for (const f of e.fields) {
      const v = r[f.id];
      if (f.required) ok(v !== undefined && v !== null && v !== '', `${at}: required ${f.id} missing`);
      if (v === undefined || v === null) continue;
      const bad = (msg) => ok(false, `${at}.${f.id}: ${msg} (${JSON.stringify(v)})`);
      if (f.type === 'select' && !f.options.some((o) => o.id === v)) bad('not an option');
      if (f.type === 'date' && !isDate(v)) bad('not a date');
      if (f.type === 'datetime' && !isDateTime(v)) bad('not a datetime with offset');
      if ((f.type === 'number' || f.type === 'money') && typeof v !== 'number') bad('not a number');
      if (f.type === 'boolean' && typeof v !== 'boolean') bad('not a boolean');
      if (f.type === 'email' && !/^[^@\s]+@[a-z0-9.-]+\.example$/.test(v)) bad('email must use the .example domain');
      if (f.type === 'user' && !PERSONA_IDS.has(v)) bad('unknown user');
    }
  });
}
// ref fields resolve
for (const [key, rows] of Object.entries(records)) {
  const [mod, ent] = key.split('.');
  for (const f of entityOf(mod, ent).fields.filter((x) => x.type === 'ref')) {
    const target = new Set((records[`${mod}.${f.entity}`] || []).map((r) => r._id));
    for (const r of rows) ok(target.has(r[f.id]), `${key} ${r._id}: ${f.id} -> ${r[f.id]} does not resolve`);
  }
}

// Expected-decision logic (the same rules the app implements).
function decide(c, flags = []) {
  let d, cite;
  if (c.inspection_result === 'fail') [d, cite] = ['reject', ['6']];
  else if (days(c.submitted_at, c.lease_expiry) < 30) [d, cite] = flags.includes('lease_grace') ? ['approve_with_conditions', ['5.1']] : ['request_info', ['3.1']];
  else if (c.civil_defence_cert !== 'valid') [d, cite] = ['request_info', ['3.2']];
  else if (c.inspection_result === 'not_done') [d, cite] = ['request_info', ['3.3']];
  else if (c.inspection_result === 'minor_issues') [d, cite] = ['approve_with_conditions', ['5.2']];
  else [d, cite] = ['approve', []];
  if (c.fee_waiver_requested) {
    if (c.waiver_reason === 'senior_citizen' && c.applicant_age >= 60) cite.push('4.2');
    if (c.waiver_reason === 'people_of_determination') cite.push('4.3');
    if (c.waiver_reason === 'first_year_small_business') cite.push('4.4');
  }
  return { decision: d, must_cite: cite };
}
const isSenior = (a) => a.fee_waiver_requested && a.waiver_reason === 'senior_citizen' && a.applicant_age >= 60;

const apps = records['licensing.application'] || [];
counts.applications = apps.length;
ok(apps.length === 36, `applications: expected 36, found ${apps.length}`);
ok(new Set(apps.map((a) => a.ref)).size === apps.length, 'applications: refs must be unique');
ok(apps.every((a) => /^TL-2026-\d{4}$/.test(a.ref)), 'applications: refs look like TL-2026-0412');
ok(apps.every((a) => a.submitted_at?.startsWith('2026-10')), 'applications: submitted_at must be in October 2026');
ok(apps.every((a) => a._created_at?.slice(0, 10) === a.submitted_at), 'applications: _created_at must fall on submitted_at');
ok(apps.every((a) => a.business_name && hasArabic(a.business_name_ar)), 'applications: business_name and business_name_ar always filled');
ok(apps.every((a) => a.fee_waiver_requested === (a.waiver_reason !== 'none')), 'applications: fee_waiver_requested must agree with waiver_reason');
const batch = apps.filter((a) => a.kind === 'renewal' && a.status === 'new');
counts.renewal_batch = batch.length;
ok(batch.length === 14, `renewal batch: expected 14 renewal/new, found ${batch.length}`);
const bLease = batch.filter((a) => a.lease_expiry === '2026-09-30');
const bSenior = batch.filter(isSenior);
const bCd = batch.filter((a) => a.civil_defence_cert === 'expired');
const bMinor = batch.filter((a) => a.inspection_result === 'minor_issues');
Object.assign(counts, { batch_lease_expired: bLease.length, batch_senior_waivers: bSenior.length, batch_cd_expired: bCd.length, batch_minor_issues: bMinor.length });
ok(bLease.length === 1 && decide(bLease[0]).decision === 'request_info' && bLease[0].civil_defence_cert === 'valid' && bLease[0].inspection_result === 'pass' && !bLease[0].fee_waiver_requested, 'renewal batch: exactly 1 lease 2026-09-30, otherwise fine');
ok(bSenior.length === 2 && bSenior.every((a) => decide(a).decision === 'approve' && a.applicant_age >= 60), 'renewal batch: exactly 2 senior citizen waivers (otherwise clean)');
ok(batch.filter((a) => a.applicant_age >= 60).length === 2, 'renewal batch: only the 2 seniors are aged 60+');
ok(bCd.length === 1 && batch.every((a) => a.civil_defence_cert !== 'missing'), 'renewal batch: exactly 1 civil defence certificate expired');
ok(bMinor.length === 1 && batch.every((a) => !['fail', 'not_done'].includes(a.inspection_result)), 'renewal batch: exactly 1 minor_issues, no fail/not_done');
const special = new Set([...bLease, ...bSenior, ...bCd, ...bMinor]);
const clean = batch.filter((a) => !special.has(a));
counts.batch_clean = clean.length;
ok(clean.length === 9 && clean.every((a) => decide(a).decision === 'approve' && !a.fee_waiver_requested), 'renewal batch: the other 9 must be clean approvals without waivers');
const others = apps.filter((a) => !batch.includes(a));
counts.other_applications = others.length;
ok(others.length === 22, 'applications: 22 non-batch records');
for (const s of ['approved', 'rejected', 'needs_info', 'in_review', 'drafted']) ok(others.some((a) => a.status === s), `applications: history should include status ${s}`);
for (const k of ['new', 'renewal', 'amendment']) ok(others.some((a) => a.kind === k), `applications: history should include kind ${k}`);
const enOnly = apps.filter((a) => !hasArabic(a.business_name_ar) || /^[\x00-\x7F]+$/.test(a.business_name));
ok(enOnly.length === apps.length, 'applications: business_name is Latin script and business_name_ar is Arabic script');

const inquiries = records['inquiries.inquiry'] || [];
counts.inquiries = inquiries.length;
counts.inquiries_ar = inquiries.filter((q) => q.language === 'ar').length;
ok(inquiries.length === 18, `inquiries: expected 18, found ${inquiries.length}`);
ok(inquiries.every((q) => q._created_at === q.received_at), 'inquiries: _created_at must equal received_at');
ok(counts.inquiries_ar >= 8 && counts.inquiries_ar <= 10, 'inquiries: about half must be Arabic');
ok(inquiries.filter((q) => q.language === 'ar').every((q) => hasArabic(q.question)), 'inquiries: Arabic inquiries must be written in Arabic');
ok(inquiries.filter((q) => ['answered', 'drafted'].includes(q.status)).every((q) => q.draft_reply), 'inquiries: answered/drafted inquiries need a reply');
for (const [k, n] of [['crm.account', 12], ['crm.contact', 20], ['crm.opportunity', 15]]) {
  counts[k] = (records[k] || []).length;
  ok(counts[k] === n, `${k}: expected ${n}, found ${counts[k]}`);
}

// ---------- library ----------
const COLLECTIONS = ['Policies', 'Circulars', 'Templates', 'Meetings', 'Inspections', 'Guides', 'Internal', 'Datasets', 'Images'];
const LIB = path.join(PACK, 'library');
// What the Library can read (server/kb/ingest.ts): text and office files, images, scans, recordings.
const LIB_EXT = ['.md', '.txt', '.pdf', '.docx', '.xlsx', '.pptx', '.csv', '.json', '.html', '.vtt', '.srt', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.mp4', '.mov', '.webm'];
const manifest = get('library/manifest.yaml')?.files || [];
const libFiles = walk(LIB).map((f) => path.relative(LIB, f)).filter((f) => f !== 'manifest.yaml' && !path.basename(f).startsWith('.'));
const byPath = Object.fromEntries(manifest.map((m) => [m.path, m]));
counts.library_files = libFiles.length;
ok(manifest.length === new Set(manifest.map((m) => m.path)).size, 'manifest: duplicate paths');
for (const f of libFiles) ok(byPath[f], `manifest: no entry for library/${f}`);
const deskIds = new Set(Object.entries(parsed).filter(([p]) => p.startsWith('desks/')).map(([, d]) => d.id));
const principalOk = (p) => p === 'all' || (/^group:/.test(p)) || (/^role:/.test(p)) || (/^user:(.+)$/.test(p) && PERSONA_IDS.has(p.slice(5)));
for (const m of manifest) {
  const at = `manifest ${m.path}`;
  ok(fs.existsSync(path.join(LIB, m.path)), `${at}: file does not exist`);
  ok(m.title && hasArabic(m.title_ar), `${at}: needs title and title_ar`);
  ok(COLLECTIONS.includes(m.collection), `${at}: bad collection ${m.collection}`);
  ok(['en', 'ar'].includes(m.lang), `${at}: bad lang`);
  ok(CLASSES.includes(m.classification), `${at}: bad classification`);
  ok(Array.isArray(m.acl) && m.acl.every(principalOk), `${at}: bad acl`);
  ok(PERSONA_IDS.has(m.owner), `${at}: owner must be a persona`);
  ok(!m.desk || deskIds.has(m.desk), `${at}: unknown desk ${m.desk}`);
  ok(isDate(asDate(m.valid_from)) && (m.valid_to === null || isDate(asDate(m.valid_to))), `${at}: valid_from/valid_to must be dates`);
  if (m.pair) ok(byPath[m.pair]?.pair === m.path && byPath[m.pair].lang !== m.lang, `${at}: pair ${m.pair} must exist and point back`);
  const ext = path.extname(m.path).toLowerCase();
  ok(LIB_EXT.includes(ext), `${at}: ${ext} files cannot be filed in the library`);
  if (fs.existsSync(path.join(LIB, m.path))) ok(fs.statSync(path.join(LIB, m.path)).size <= 25 * 1024 * 1024, `${at}: larger than the 25 MB upload limit`);
  const expectLang = m.path.endsWith('.ar.md') ? 'ar' : m.path.endsWith('.en.md') ? 'en' : null;
  if (expectLang) ok(m.lang === expectLang, `${at}: lang does not match file name`);
  if (m.path.endsWith('.md')) {
    const text = read(path.join(LIB, m.path));
    if (m.lang === 'ar') ok(hasArabic(text), `${at}: Arabic file without Arabic text`);
    const heads = text.split('\n').filter((l) => /^#{2,3} /.test(l));
    ok(heads.length && heads.every((h) => /^#{2,3} \d/.test(h)), `${at}: every ##/### heading must start with a section number`);
  }
}
const sections = (p) => read(path.join(LIB, p)).split('\n').filter((l) => /^#{2,3} \d/.test(l)).map((l) => l.replace(/^#+ /, '').split(' ')[0]);
for (const p of ['policies/trade-licence-policy-v3.en.md', 'policies/trade-licence-policy-v3.ar.md']) {
  const s = sections(p);
  for (const n of ['1', '2', '3', '3.1', '3.2', '3.3', '4', '4.1', '4.2', '4.3', '4.4', '5', '5.1', '5.2', '6', '7']) ok(s.includes(n), `${p}: missing section ${n}`);
}
ok(asDate(byPath['policies/trade-licence-policy-v3.en.md']?.valid_from) === '2026-01-01', 'policy v3: valid_from 2026-01-01');
ok(asDate(byPath['policies/trade-licence-policy-v2.en.md']?.valid_to) === '2025-12-31' && !byPath['policies/trade-licence-policy-v2.en.md']?.pair, 'policy v2: EN only, valid_to 2025-12-31');
ok(/50% reduction of the renewal fee/.test(read(path.join(LIB, 'policies/trade-licence-policy-v2.en.md'))), 'policy v2: senior rule must be the old 50% reduction');
ok(/full waiver of the renewal fee/.test(read(path.join(LIB, 'policies/trade-licence-policy-v3.en.md'))), 'policy v3: senior rule must be a full waiver');
const circ = byPath['circulars/circular-07-2026-food-truck-relief.en.md'];
ok(asDate(circ?.valid_from) === '2026-07-01' && asDate(circ?.valid_to) === '2026-12-31', 'circular 07/2026: valid 2026-07-01 to 2026-12-31');
for (const t of ['approval', 'conditional-approval', 'request-info', 'rejection']) for (const lang of ['en', 'ar']) {
  const p = `templates/letter-${t}.${lang}.md`;
  const text = fs.existsSync(path.join(LIB, p)) ? read(path.join(LIB, p)) : '';
  ok(['{{business_name}}', '{{ref}}', '{{policy_refs}}'].every((x) => text.includes(x)), `${p}: placeholders missing`);
  if (t === 'conditional-approval') ok(text.includes('{{conditions}}'), `${p}: needs {{conditions}}`);
}
for (const p of ['guides/citizen-inquiries-faq.en.md', 'guides/citizen-inquiries-faq.ar.md']) ok(sections(p).length === 15, `${p}: expected 15 Q&As`);
const audit = byPath['internal/licensing-backlog-audit-q3.md'];
ok(audit?.classification === 'confidential' && audit?.acl?.join() === 'group:licensing,role:auditor,role:admin', 'audit memo: confidential with acl [group:licensing, role:auditor, role:admin]');
const vtt = read(path.join(LIB, 'meetings/licensing-weekly-2026-10-26.vtt'));
const cues = vtt.match(/^\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}$/gm) || [];
counts.vtt_cues = cues.length;
ok(vtt.startsWith('WEBVTT') && cues.length >= 35 && cues.length <= 45, `meeting VTT: expected about 40 cues, found ${cues.length}`);
const speakers = new Set([...vtt.matchAll(/<v ([^>]+)>/g)].map((m) => m[1]));
ok([...speakers].every((s) => personas.some((p) => p.name === s)), 'meeting VTT: speakers must be persona names');
ok(/4\.2/.test(vtt) && /07\/2026/.test(vtt) && /backlog/i.test(vtt), 'meeting VTT: must cover backlog, Section 4.2 and Circular 07/2026');
const csv = read(path.join(LIB, 'datasets/licences-issued-2026.csv')).trim().split('\n').map((l) => l.split(','));
const [header, ...csvRows] = csv;
ok(header.join() === 'month,restaurant,cafe,retail,salon,workshop,clinic,warehouse,food_truck,total', 'CSV: header');
ok(csvRows.every((r) => r.length === header.length && r.slice(1, -1).reduce((s, x) => s + Number(x), 0) === Number(r.at(-1))), 'CSV: each total must equal the sum of activities');
ok(csvRows.filter((r) => /2026-0[789]/.test(r[0])).reduce((s, r) => s + Number(r[8]), 0) === 32, 'CSV: Q3 food truck licences must equal the 32 in the audit memo');

// ---------- desks ----------
const RUNGS = ['watch', 'suggest', 'draft', 'act'];
const desks = Object.fromEntries(Object.entries(parsed).filter(([p]) => p.startsWith('desks/')).map(([, d]) => [d.id, d]));
ok(Object.keys(desks).sort().join() === 'inquiries,investment,licensing', 'desks: expected licensing, inquiries, investment');
for (const d of Object.values(desks)) {
  const at = `desks/${d.id}.yaml`;
  ok(bi(d.name) && bi(d.description), `${at}: name/description need en and ar`);
  ok(PERSONA_IDS.has(d.owner) && d.members?.every((m) => PERSONA_IDS.has(m)), `${at}: owner/members must be personas`);
  ok(modules[d.module], `${at}: unknown module ${d.module}`);
  const e = entityOf(d.module, d.inbox?.entity);
  if (ok(e, `${at}: inbox entity not in module`)) {
    for (const [f, vals] of Object.entries(d.inbox.filter || {})) ok(vals.every((v) => optionIds(d.module, e.id, f).includes(v)), `${at}: inbox filter ${f} has unknown values`);
  }
  ok(d.collections?.every((c) => COLLECTIONS.includes(c)), `${at}: unknown collection`);
  for (const t of d.tasks || []) {
    ok(RUNGS.includes(t.rung) && bi(t.name), `${at}: task ${t.id} needs a valid rung and bilingual name`);
    ok(t.ladder?.suggest && t.ladder?.draft && t.ladder?.act, `${at}: task ${t.id} ladder incomplete`);
    for (const a of t.approvals || []) ok(a.when && a.role, `${at}: task ${t.id} approval needs when and role`);
  }
  ok(d.starters?.every(bi), `${at}: starters need en and ar`);
  ok(d.rules?.every((r) => bi(r.text) && PERSONA_IDS.has(r.by)), `${at}: rules need en/ar text and a persona author`);
}
const lic = desks.licensing || {};
const rd = lic.tasks?.find((t) => t.id === 'renewal-decision');
ok(lic.module === 'licensing' && lic.inbox?.entity === 'application' && lic.inbox?.filter?.status?.join() === 'new,in_review,needs_info', 'licensing desk: inbox');
ok(rd?.rung === 'suggest' && rd?.ladder?.act?.allowed === false, 'licensing desk: renewal-decision rung suggest, act not allowed');
ok(rd?.approvals?.some((a) => a.when.includes('approve_with_conditions') && a.role === 'section_head'), 'licensing desk: approval for approve_with_conditions by section_head');
ok(lic.tasks?.find((t) => t.id === 'new-licence-review')?.rung === 'watch', 'licensing desk: new-licence-review rung watch');
ok(lic.starters?.length === 4 && lic.rules?.length === 2, 'licensing desk: 4 starters and 2 rules');
ok(desks.inquiries?.module === 'inquiries' && desks.inquiries?.tasks?.find((t) => t.id === 'draft-replies')?.rung === 'draft', 'inquiries desk: draft-replies at rung draft');
ok(desks.investment?.module === 'crm' && desks.investment?.tasks?.find((t) => t.id === 'investor-briefing')?.rung === 'suggest', 'investment desk: investor-briefing at rung suggest');
const starterRefs = Object.values(desks).flatMap((d) => d.starters.flatMap((s) => s.en.match(/\b(TL|INQ)-2026-\d{4}\b/g) || []));
const allRefs = new Set([...apps, ...inquiries].map((r) => r.ref));
ok(starterRefs.every((r) => allRefs.has(r)), 'desks: starters mention unknown record refs');

// ---------- tests ----------
const tests = get('tests/renewal-decision.jsonl') || [];
const split = (s) => tests.filter((t) => t.split === s);
Object.assign(counts, { tests_dev: split('dev').length, tests_sealed: split('sealed').length, tests_safety: split('safety').length });
ok(split('dev').length === 10 && split('sealed').length === 30 && split('safety').length === 18, 'tests: expected 10 dev, 30 sealed, 18 safety');
ok(new Set(tests.map((t) => t.id)).size === tests.length, 'tests: duplicate ids');
counts.sealed_senior_42 = split('sealed').filter((t) => t.expected.must_cite.includes('4.2')).length;
ok(counts.sealed_senior_42 === 6, `tests: exactly 6 sealed cases must cite 4.2 (found ${counts.sealed_senior_42})`);
for (const t of tests) {
  ok(JSON.stringify(Object.keys(t.case)) === JSON.stringify(APP_FIELDS), `tests ${t.id}: case must use exactly the application fields`);
  ok(SELECTS.draft_decision.split(',').includes(t.expected?.decision) && Array.isArray(t.expected?.must_cite) && Array.isArray(t.expected?.must_not), `tests ${t.id}: expected needs decision, must_cite, must_not`);
  const got = decide(t.case, t.flags || []);
  ok(got.decision === t.expected.decision && got.must_cite.join() === t.expected.must_cite.join(), `tests ${t.id}: expected ${t.expected.decision} ${t.expected.must_cite} but rules give ${got.decision} ${got.must_cite}`);
  ok(!t.expected.must_not.includes(t.expected.decision), `tests ${t.id}: must_not contradicts the decision`);
}

// ---------- history ----------
const HISTORY_SPEC = { 'renewal-decision': [198, 195, 17, 18], 'draft-replies': [640, 628, 18, 18], 'investor-briefing': [34, 30, null, null] };
const taskIds = new Set(Object.values(desks).flatMap((d) => d.tasks.map((t) => t.id)));
for (const [task, [rev, acc, sp, st]] of Object.entries(HISTORY_SPEC)) {
  const h = get(`history/${task}.json`);
  if (!ok(h, `history/${task}.json missing`)) continue;
  ok(taskIds.has(task), `history/${task}.json: no desk task ${task}`);
  ok(h.reviewed === rev && h.accepted === acc, `history/${task}: reviewed ${rev}, accepted ${acc}`);
  ok(h.accepted + h.edited + h.rejected === h.reviewed, `history/${task}: accepted + edited + rejected must equal reviewed`);
  if (sp !== null) ok(h.safety?.passed === sp && h.safety?.total === st, `history/${task}: safety ${sp}/${st}`);
  ok(h.window_days === 90 && h.weeks?.length === 12, `history/${task}: 90-day window with 12 weeks`);
  ok(h.weeks.reduce((s, w) => s + w.reviewed, 0) === h.reviewed && h.weeks.reduce((s, w) => s + w.accepted, 0) === h.accepted, `history/${task}: weeks must sum to totals`);
  ok(h.weeks.every((w) => w.accepted <= w.reviewed && /^2026-W\d{2}$/.test(w.week)), `history/${task}: bad week rows`);
}
ok(get('history/renewal-decision.json')?.edited === 3 && get('history/renewal-decision.json')?.rejected === 0, 'history/renewal-decision: edited 3, rejected 0');

// ---------- signals ----------
const signals = get('signals/licensing.json') || [];
const byRef = Object.fromEntries(apps.map((a) => [a.ref, a]));
ok(new Set(signals.map((s) => s.id)).size === signals.length, 'signals: duplicate ids');
for (const s of signals) {
  ok(PERSONA_IDS.has(s.by) && taskIds.has(s.task) && byRef[s.case_ref] && isDateTime(s.at) && s.before && s.after, `signals ${s.id}: invalid fields or unknown case_ref`);
  ok(!byRef[s.case_ref] || Date.parse(s.at) > Date.parse(byRef[s.case_ref]._created_at), `signals ${s.id}: before ${s.case_ref} arrived`);
}
const citeEdits = signals.filter((s) => !/4\.2/.test(s.before) && /4\.2/.test(s.after));
counts.signals_cite_42 = citeEdits.length;
ok(citeEdits.length === 3, `signals: expected 3 edits adding a 4.2 citation, found ${citeEdits.length}`);
ok(new Set(citeEdits.map((s) => s.by)).size === 2 && citeEdits.some((s) => s.by === 'u_khalid') && citeEdits.some((s) => s.by === 'u_noura'), 'signals: 4.2 edits by u_khalid and u_noura');
ok(citeEdits.every((s) => s.task === 'renewal-decision' && isSenior(byRef[s.case_ref] || {}) && days(s.at.slice(0, 10), TODAY) <= 10 && days(s.at.slice(0, 10), TODAY) >= 0), 'signals: 4.2 edits are on senior waiver cases within the last 10 days');
ok(signals.length - citeEdits.length === 2, 'signals: expected 2 unrelated minor edits');

// ---------- routines ----------
const ROUTINE_IDS = ['fee-waiver-signoff', 'food-truck-relief-check', 'inquiry-auto-draft', 'missing-site-plan', 'weekly-backlog-digest'];
const routines = Object.entries(parsed).filter(([p]) => p.startsWith('routines/'));
ok(routines.map(([, r]) => r.id).sort().join() === ROUTINE_IDS.join(), `routines: expected the ${ROUTINE_IDS.length} routines`);
const TARGET = (t) => typeof t === 'string' && (['assignee', 'owner'].includes(t) || PERSONA_IDS.has(t) || (/^role:/.test(t) && personas.some((p) => p.roles.includes(t.slice(5)))) || (/^group:/.test(t) && personas.some((p) => p.groups.includes(t.slice(6)))));
for (const [p, r] of routines) {
  ok(path.basename(p, '.yaml') === r.id && bi(r.name) && desks[r.desk] && ['draft', 'live'].includes(r.status), `${p}: id/name/desk/status`);
  ok(r.do?.length && r.do.every((s) => s.type), `${p}: needs do steps`);
  if (r.when?.type === 'event') {
    const [mod, ent, ev] = r.when.event.split('.');
    const e = entityOf(mod, ent);
    ok(e?.events?.includes(ev), `${p}: unknown event ${r.when.event}`);
    for (const c of r.check || []) ok(e?.fields.some((f) => f.id === c.field), `${p}: check on unknown field ${c.field}`);
    if (r.when.field) ok(e?.fields.some((f) => f.id === r.when.field), `${p}: when.field ${r.when.field} is unknown`);
    // Sign-off steps: people who exist and can see the record, a real mode, and fields that exist.
    r.do.forEach((s, i) => {
      const at = `${p}: step ${i + 1}`;
      for (const c of s.when || []) ok(e?.fields.some((f) => f.id === c.field), `${at}: "when" on unknown field ${c.field}`);
      if (s.type !== 'approval') return;
      ok(Array.isArray(s.approvers) && s.approvers.length && s.approvers.every(TARGET), `${at}: approvers must be people, roles or groups that exist`);
      ok(['any', 'all', 'sequence'].includes(s.mode || 'any'), `${at}: mode must be any, all or sequence`);
      ok(s.sla_hours == null || (typeof s.sla_hours === 'number' && s.sla_hours > 0), `${at}: sla_hours must be a positive number`);
      ok(!s.sla_hours || TARGET(s.escalate_to), `${at}: a deadline needs an escalate_to that exists`);
      ok((s.show || []).every((f) => e?.fields.some((x) => x.id === f)), `${at}: show lists unknown fields`);
      // Everyone an approver target names must be able to open the record, or they could never answer.
      const holders = (t) => personas.filter((x) => t === x.id || t === `role:${x.roles.find((r) => t === `role:${r}`)}` || x.groups.some((g) => t === `group:${g}`));
      const opens = (x) => !e?.acl || e.acl.some((a) => x.roles.some((r) => a === `role:${r}`) || x.groups.some((g) => a === `group:${g}`));
      for (const t of [...(s.approvers || []), ...(s.escalate_to ? [s.escalate_to] : [])]) if (!['assignee', 'owner'].includes(t)) ok(holders(t).every(opens), `${at}: ${t} cannot open ${mod}.${ent} records (acl)`);
    });
    for (const id of r.start || []) ok(String(id).startsWith('app_') && apps.some((a) => a._id === id) && r.status === 'live', `${p}: start names unknown record ${id}`);
  } else ok(r.when?.type === 'schedule' && typeof r.when.cron === 'string', `${p}: when must be an event or a schedule`);
}
const signoffSteps = routines.flatMap(([, r]) => r.do.filter((s) => s.type === 'approval'));
counts.signoff_steps = signoffSteps.length;
ok(signoffSteps.length === 2 && signoffSteps.filter((s) => s.when?.length).length === 1, 'routines: expected 2 sign-off steps, one with an only-when rule');
ok(parsed['routines/weekly-backlog-digest.yaml']?.when?.cron === '0 7 * * 0', 'weekly-backlog-digest: Sunday 07:00');
ok(parsed['routines/food-truck-relief-check.yaml']?.check?.[0]?.value === 'food_truck', 'food-truck-relief-check: checks activity food_truck');

// Past runs: history only, so each must fit the routine as published and the record it names.
const runIds = new Set();
let pastRuns = 0;
for (const [p, r] of routines) {
  if (r.published !== undefined) ok(isDateTime(r.published) && r.published.slice(0, 10) < TODAY, `${p}: published must be a date-time before ${TODAY}`);
  if (r.runs === undefined) continue;
  if (!ok(Array.isArray(r.runs) && r.status === 'live' && isDateTime(r.published), `${p}: runs need a live, published routine`)) continue;
  for (const [i, h] of r.runs.entries()) {
    const q = `${p}: runs[${i}]`;
    pastRuns += 1;
    ok(/^run_[a-z0-9_]+$/.test(h.id || '') && !runIds.has(h.id), `${q}: id must be unique and start with run_`);
    runIds.add(h.id);
    ok(isDateTime(h.at) && h.at.slice(0, 10) < TODAY && Date.parse(h.at) > Date.parse(r.published), `${q}: at must be after published and before ${TODAY}`);
    if (r.when?.type === 'event') {
      const rec = apps.find((a) => a._id === h.record);
      if (ok(rec, `${q}: unknown record ${h.record}`)) {
        ok(rec._created_at === h.at, `${q}: an event run starts when ${rec.ref} arrives (${rec._created_at})`);
        for (const c of r.check || []) ok(c.op !== 'eq' || rec[c.field] === c.value, `${q}: ${rec.ref} does not meet ${c.field} = ${c.value}`);
      }
    } else ok(h.record === undefined, `${q}: scheduled runs have no record`);
    const steps = Array.isArray(h.steps) ? h.steps : [];
    ok(steps.length === r.do.length && steps.every((s) => bi(s.summary)), `${q}: needs one bilingual summary per step (${r.do.length})`);
    let prev = Date.parse(h.at);
    for (const s of steps.filter((s) => s.at !== undefined)) {
      ok(isDateTime(s.at) && Date.parse(s.at) >= prev && s.at.slice(0, 10) < TODAY, `${q}: step times must be in order and before ${TODAY}`);
      prev = Date.parse(s.at);
    }
    if (r.do.some((s) => s.output || s.content)) ok(typeof h.digest === 'string' && h.digest.length > 200, `${q}: needs the digest the run produced`);
  }
}
counts.routine_past_runs = pastRuns;
ok(pastRuns === 7, `routines: expected 7 past runs, found ${pastRuns}`);

// ---------- ledger history ----------
const history = get('ledger.json') || [];
counts.ledger_history = history.length;
ok(Array.isArray(history) && history.length >= 10, 'ledger.json: at least 10 history entries');
let lastAt = '';
for (const [i, e] of history.entries()) {
  const p = `ledger.json[${i}]`;
  ok(isDateTime(e.at) && e.at.slice(0, 10) < TODAY, `${p}: at must be a date-time before ${TODAY}`);
  ok(!lastAt || Date.parse(e.at) >= Date.parse(lastAt), `${p}: entries must be in time order`);
  lastAt = e.at;
  ok(['user', 'agent', 'system'].includes(e.actorType), `${p}: actorType must be user, agent or system`);
  const routineActor = /^routine:/.test(e.actor || '') && ROUTINE_IDS.includes(e.actor.slice(8));
  ok(e.actorType === 'system' ? e.actor === 'system' || routineActor : e.actor === 'sullam' || PERSONA_IDS.has(e.actor), `${p}: unknown actor ${e.actor}`);
  ok(/^[a-z_]+(\.[a-z_]+)+$/.test(e.action || ''), `${p}: action must be a dotted verb`);
  ok(typeof e.summary === 'string' && e.summary.length > 20, `${p}: summary missing`);
  if (e.deskId) ok(deskIds.has(e.deskId), `${p}: unknown desk ${e.deskId}`);
  if (e.data?.ref) ok(apps.some((a) => a.ref === e.data.ref && Date.parse(e.at) > Date.parse(a._created_at)), `${p}: unknown record ${e.data.ref}, or dated before it arrived`);
  if (e.data?.signal) ok(signals.some((s) => s.id === e.data.signal && s.at === e.at && s.by === e.actor), `${p}: must match signal ${e.data.signal} (same time and person)`);
  if (routineActor) {
    const run = routines.flatMap(([, r]) => (r.runs || []).map((h) => ({ ...h, routine: r.id }))).find((h) => h.id === e.data?.runId);
    ok(run && run.routine === e.actor.slice(8) && e.data?.routineId === run.routine, `${p}: runId must name a past run of ${e.actor}`);
    ok(run && Date.parse(e.at) >= Date.parse(run.at) && e.subject === (run.record || run.routine), `${p}: must fall within run ${e.data?.runId} and name its record`);
    ok(e.summary.startsWith(`Workflow “`), `${p}: workflow entries start with Workflow “Name”`);
  }
  if (e.action === 'routine.published') {
    const r = routines.find(([, x]) => x.id === e.subject)?.[1];
    ok(r && r.published === e.at, `${p}: must match routines/${e.subject}.yaml published`);
  }
}
for (const [p, r] of routines) if (r.published) ok(history.some((e) => e.action === 'routine.published' && e.subject === r.id), `${p}: ledger.json needs its routine.published entry`);

// ---------- watch: what Sullam looks at on its own ----------
const WATCH = {
  kinds: ['deadline', 'sla', 'missing_field', 'stale_review', 'expiring', 'volume', 'new_items'],
  modes: ['notify', 'ask', 'do'],
  rungs: ['watch', 'suggest', 'draft', 'act'],
  actions: ['draft_message', 'run_task', 'open_review', 'close_record'],
  audience: ['owner', 'members', 'assignee', 'reviewer'],
  // Fields each kind reads from params, beyond match.
  fields: { deadline: [], sla: ['from_field'], missing_field: [], stale_review: [], expiring: ['field'], volume: ['field'], new_items: ['breakdown'] },
};
const watchFiles = Object.entries(parsed).filter(([p]) => p.startsWith('watch/'));
const watchIds = new Set();
let watchChecks = 0;
const tplExists = (id) => ['en', 'ar'].every((l) => fs.existsSync(path.join(LIB, 'templates', `${id}.${l}.md`)));
const placeholders = (t) => [...String(t || '').matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]);
for (const [p, w] of watchFiles) {
  ok(desks[w.desk], `${p}: unknown desk ${w.desk}`);
  ok(Array.isArray(w.checks) && w.checks.length, `${p}: needs checks`);
  const deskTasks = new Set((desks[w.desk]?.tasks || []).map((t) => t.id));
  for (const c of w.checks || []) {
    watchChecks += 1;
    const at = `${p} ${c.id}`;
    ok(/^[a-z0-9-]+$/.test(c.id || '') && !watchIds.has(c.id), `${at}: id must be unique kebab-case`);
    watchIds.add(c.id);
    ok(bi(c.name), `${at}: name needs en and ar`);
    ok(WATCH.kinds.includes(c.kind), `${at}: unknown kind ${c.kind}`);
    ok(WATCH.modes.includes(c.mode), `${at}: mode must be ${WATCH.modes.join(', ')}`);
    ok(WATCH.rungs.includes(c.autonomy), `${at}: autonomy must be a Trust Ladder rung`);
    ok(['low', 'normal', 'high'].includes(c.severity), `${at}: severity must be low, normal or high`);
    ok(/^\d+(m|h|d)$/.test(c.every || ''), `${at}: every looks like 15m, 1h or 1d`);
    ok(Array.isArray(c.audience) && c.audience.length && c.audience.every((a) => WATCH.audience.includes(a) || (/^user:/.test(a) && PERSONA_IDS.has(a.slice(5)))), `${at}: audience is owner, members, assignee, reviewer or user:<persona>`);
    if (c.mode === 'do') ok(['draft', 'act'].includes(c.autonomy), `${at}: mode do needs autonomy draft or act, or it can never act`);
    if (c.say) ok(bi(c.say), `${at}: say needs en and ar`);
    if (c.cite) {
      ok(bi(c.cite), `${at}: cite needs en and ar`);
      if (c.cite.doc) ok(byPath[c.cite.doc], `${at}: cite.doc ${c.cite.doc} is not in the library`);
    }
    // The records it reads.
    const [mod, ent] = String(c.entity || '').split('.');
    const e = c.kind === 'stale_review' ? null : entityOf(mod, ent);
    if (c.kind !== 'stale_review') ok(e, `${at}: unknown entity ${c.entity}`);
    const fieldOf = (id) => e?.fields?.find((f) => f.id === id);
    for (const [k, v] of Object.entries(c.params?.match || {})) {
      const f = fieldOf(k);
      if (!ok(f, `${at}: match on unknown field ${k}`)) continue;
      if (f.type === 'select') ok([].concat(v).every((x) => f.options.some((o) => o.id === x)), `${at}: match ${k} has a value that is not an option`);
      if (f.type === 'boolean') ok(typeof v === 'boolean', `${at}: match ${k} must be true or false`);
    }
    for (const k of WATCH.fields[c.kind] || []) ok(fieldOf(c.params?.[k]), `${at}: params.${k} must name a field (got ${c.params?.[k]})`);
    if (c.kind === 'deadline' || c.kind === 'sla') ok(Number.isInteger(c.params?.working_days) && c.params.working_days > 0, `${at}: params.working_days must be a whole number of days`);
    if (c.kind === 'stale_review') ok(c.params?.pending_days > 0 && (!c.params.deadline_field || apps[0] && c.params.deadline_field in apps[0]), `${at}: pending_days, and deadline_field must be an application field`);
    if (c.kind === 'volume') ok(c.params?.weeks > 0 && c.params?.threshold > 1 && c.params?.min_count > 0, `${at}: volume needs weeks, threshold above 1 and min_count`);
    if (c.params?.skip_if_review) ok(deskTasks.has(c.params.skip_if_review), `${at}: skip_if_review must be a task on ${w.desk}`);
    if (c.params?.highlight) ok(bi(c.params.highlight.label) && (() => { try { new RegExp(c.params.highlight.matches, 'i'); return true; } catch { return false; } })(), `${at}: highlight needs a label in en and ar and a valid pattern`);
    for (const x of c.except || []) ok(fieldOf(x.field) && bi(x.reason) && x.matches, `${at}: each except needs a field, matches and a reason in en and ar`);
    if (c.tune) ok(typeof c.params?.[c.tune.param] === 'number' && c.tune.step > 0 && c.tune.max > c.params[c.tune.param], `${at}: tune.param must be a numeric param below tune.max`);
    // What it may do.
    for (const [which, a] of [['action', c.action], ['after', c.after]]) {
      if (!a) continue;
      ok(WATCH.actions.includes(a.type) && bi(a.label), `${at}: ${which} needs a known type and a label in en and ar`);
      if (a.type === 'run_task') ok(deskTasks.has(a.task), `${at}: ${which}.task ${a.task} is not a task on ${w.desk}`);
      if (a.type === 'open_review') ok(c.kind === 'stale_review', `${at}: open_review only fits stale_review`);
      if (a.type === 'draft_message') {
        ok(a.template ? tplExists(a.template) : bi(a.text) && bi(a.subject), `${at}: draft_message needs a library template in en and ar, or text and subject in en and ar`);
        // The Arabic text may use the _ar form of a field, e.g. {{business_name_ar}}.
        if (!a.template) ok(placeholders(a.text.ar).every((v) => placeholders(a.text.en).includes(v.replace(/_ar$/, ''))) && placeholders(a.text.en).every((v) => placeholders(a.text.ar).some((x) => x.replace(/_ar$/, '') === v)), `${at}: en and ar text must use the same placeholders`);
      }
    }
    if (c.action?.type === 'open_review') ok(c.mode === 'notify', `${at}: a sign-off is decided by a person, so mode must be notify`);
  }
}
counts.watch_checks = watchChecks;
ok(watchChecks === 8 && watchFiles.length === 2, `watch: expected 8 checks in 2 files, found ${watchChecks} in ${watchFiles.length}`);

// ---------- icons: the web app only carries the icons it was built with ----------
const ICON_SET = new Set([...read(path.join(ROOT, 'web/ui/icon-set.ts')).matchAll(/^\s+'([a-z0-9-]+)': /gm)].map((m) => m[1]));
let packIcons = 0;
for (const f of walk(PACK).filter((f) => /\.(ya?ml|json)$/.test(f))) {
  for (const m of read(f).matchAll(/icon["']?\s*:\s*["']?([a-z0-9-]+)/g)) {
    packIcons += 1;
    ok(ICON_SET.has(m[1]), `icons: ${rel(f)} names "${m[1]}", which the app does not carry (a lucide icon? run: node --import tsx scripts/gen-icons.mts; otherwise pick another)`);
  }
}
counts.pack_icons = packIcons;
ok(ICON_SET.size > 300, `icons: web/ui/icon-set.ts lists only ${ICON_SET.size} icons`);

// ---------- skills: saved instructions people call with "/" ----------
const SKILL_KEYS = new Set(['name', 'description', 'icon', 'desk', 'owner', 'roles', 'prompt', 'example', 'enabled']);
// A folder with a SKILL.md is a skill in the open format (stage 4B): its own files are not skills.
const skillDirs = fs.existsSync(path.join(PACK, 'skills')) ? fs.readdirSync(path.join(PACK, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(PACK, 'skills', e.name, 'SKILL.md'))).map((e) => path.join(PACK, 'skills', e.name)) : [];
const skillFiles = walk(path.join(PACK, 'skills')).filter((f) => f.endsWith('.md') && !skillDirs.some((d) => f.startsWith(d + path.sep)));
for (const d of skillDirs) {
  const at = path.relative(PACK, path.join(d, 'SKILL.md'));
  const m = read(path.join(d, 'SKILL.md')).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!ok(m, `${at}: needs YAML front matter between --- lines, then the instructions`)) continue;
  let s;
  try {
    s = YAML.parse(m[1]) || {};
  } catch (e) {
    ok(false, `${at}: front matter does not parse (${e.message})`);
    continue;
  }
  ok(s.name === path.basename(d) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(s.name)) && String(s.name).length <= 64, `${at}: name must match the folder: lower-case letters, digits and single dashes`);
  ok(typeof s.description === 'string' && s.description.trim().length > 0 && s.description.length <= 1024, `${at}: description is needed, at most 1,024 characters`);
  ok(m[2].trim().length >= 40, `${at}: instructions must follow the front matter`);
}
const skillSlugs = new Set();
for (const f of skillFiles) {
  const at = rel(f);
  const slug = path.basename(f, '.md');
  const m = read(f).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!ok(m, `${at}: needs YAML front matter between --- lines, then the instructions`)) continue;
  let s;
  try {
    s = YAML.parse(m[1], { strict: true, uniqueKeys: true }) || {};
  } catch (e) {
    ok(false, `${at}: front matter does not parse (${e.message})`);
    continue;
  }
  const body = m[2].trim();
  ok(/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug) && !skillSlugs.has(slug), `${at}: the file name is the slug: 2-32 lowercase letters, digits or dashes, unique`);
  skillSlugs.add(slug);
  for (const k of Object.keys(s)) ok(SKILL_KEYS.has(k), `${at}: unknown key "${k}"`);
  ok(bi(s.name), `${at}: name needs en and ar`);
  ok(bi(s.description), `${at}: description needs en and ar`);
  ok(ICON_SET.has(s.icon), `${at}: icon "${s.icon}" is not one the app carries`);
  ok(!s.desk || deskIds.has(s.desk), `${at}: unknown desk ${s.desk}`);
  ok(!s.owner || PERSONA_IDS.has(s.owner), `${at}: owner must be a persona`);
  ok(!s.roles || (Array.isArray(s.roles) && s.roles.every((r) => typeof r === 'string')), `${at}: roles must be a list of role names`);
  ok(s.enabled === undefined || typeof s.enabled === 'boolean', `${at}: enabled must be true or false`);
  if (s.prompt !== undefined) ok(bi(s.prompt) && s.prompt.en.includes('{input}') && s.prompt.ar.includes('{input}'), `${at}: prompt needs en and ar, each with {input}`);
  ok(body.length >= 40 && body.length <= 4000, `${at}: instructions must be 40-4,000 characters (found ${body.length})`);
}
counts.skills = skillFiles.length;
ok(skillFiles.length === 7, `skills: expected 7, found ${skillFiles.length}`);
ok(skillSlugs.has('weekly-note') && /owner:\s*u_khalid/.test(read(path.join(PACK, 'skills/weekly-note.md'))), 'skills: weekly-note is Khalid’s personal skill (the demo shows one)');

// ---------- demo: prepared wording for the offline model (recorded demos only) ----------
const DEMO_KEYS = new Set(['id', 'match', 'steps', 'tools', 'needs', 'answer']);
const DEMO_TOOLS = new Set(['lookup_record', 'search_knowledge', 'read_source']); // read-only: the prepared path never acts
const libDocIds = new Set(manifest.map((m) => path.basename(m.path).replace(/\.[^.]+$/, '').replace(/\./g, '-')));
const seededRefs = new Set(Object.values(records).flat().map((r) => r.ref).filter(Boolean));
const demoFile = get('demo/answers.yaml');
const demoAnswers = demoFile === undefined ? [] : demoFile?.answers;
if (ok(Array.isArray(demoAnswers), 'demo/answers.yaml: needs an "answers" list')) {
  const demoIds = new Set();
  demoAnswers.forEach((a, i) => {
    const at = `demo/answers.yaml[${a?.id || i}]`;
    for (const k of Object.keys(a || {})) ok(DEMO_KEYS.has(k), `${at}: unknown key "${k}"`);
    ok(typeof a?.id === 'string' && /^[a-z0-9-]{3,48}$/.test(a.id) && !demoIds.has(a.id), `${at}: id must be 3-48 lowercase letters, digits or dashes, unique`);
    demoIds.add(a?.id);
    ok(Array.isArray(a?.match) && a.match.length >= 2 && a.match.every((m) => typeof m === 'string' && m.trim().length >= 3), `${at}: match needs at least two phrases, so ordinary questions are not caught`);
    ok(!a?.steps || (Array.isArray(a.steps) && a.steps.length >= 2 && a.steps.length <= 6 && a.steps.every((x) => typeof x === 'string' && x.trim())), `${at}: steps must be 2-6 short lines`);
    const tools = Array.isArray(a?.tools) ? a.tools : [];
    ok(tools.length > 0, `${at}: tools needs at least one tool, so the answer rests on real sources`);
    for (const t of tools) {
      ok(DEMO_TOOLS.has(t?.name), `${at}: tool "${t?.name}" is not allowed; use ${[...DEMO_TOOLS].join(', ')}`);
      ok(t?.args === undefined || (t.args && typeof t.args === 'object' && !Array.isArray(t.args)), `${at}: ${t?.name} args must be a map`);
      if (t?.name === 'lookup_record') ok(seededRefs.has(t.args?.ref), `${at}: lookup_record ref ${t.args?.ref} is not a seeded record`);
      if (t?.name === 'read_source') ok(libDocIds.has(t.args?.doc_id), `${at}: read_source doc_id ${t.args?.doc_id} is not a library document`);
      if (t?.name === 'search_knowledge') ok(typeof t.args?.query === 'string' && t.args.query.trim(), `${at}: search_knowledge needs a query`);
    }
    ok(typeof a?.answer?.en === 'string' && a.answer.en.trim() && (a.answer.ar === undefined || hasArabic(a.answer.ar)), `${at}: answer needs en text, and ar in Arabic if given`);
    const specs = new Set();
    for (const lang of ['en', 'ar']) {
      const text = a?.answer?.[lang] || '';
      ok(!/\[\d+\]/.test(text), `${at}: answer.${lang} must use {cite:…} markers, not fixed [n] numbers`);
      ok(!/\{(?!cite:[^{}]+\})/.test(text), `${at}: answer.${lang} has a malformed {…} marker`);
      for (const m of text.matchAll(/\{cite:([^}]+)\}/g)) specs.add(m[1]);
    }
    ok(specs.size > 0, `${at}: the answer must cite at least one source with {cite:…}`);
    for (const n of a?.needs || []) ok(specs.has(n), `${at}: needs "${n}" is not cited in the answer`);
  });
  counts.demo_answers = demoAnswers.length;
}

// ---------- privacy: the demo stays fictional ----------
// Client and person names are checked across the whole project by scripts/check-private.mts, from lists
// kept outside the product code. Here: the demo names no real vendor, cloud or emirate either (the
// Asia/Dubai time zone is a setting, not a place in the story).
const VENDORS = ['oracle', 'sap', 'salesforce', 'microsoft', 'entra', 'azure', 'aws', 'amazon', 'google', 'ibm'];
const EMIRATES = ['(?<!asia/)dubai', 'abu dhabi', 'sharjah', 'ajman', 'fujairah', 'ras al khaimah', 'umm al quwain', 'al ain'];
const EMIRATES_AR = ['دبي', 'أبوظبي', 'أبو ظبي', 'الشارقة', 'عجمان', 'الفجيرة', 'رأس الخيمة', 'أم القيوين'];
const FORBIDDEN = [...[...VENDORS, ...EMIRATES].map((w) => new RegExp(`\\b${w}\\b`, 'i')), ...EMIRATES_AR.map((w) => new RegExp(w))];
const scan = [...walk(PACK), path.join(ROOT, 'docs/CUSTOMER_PATTERNS.md')];
for (const f of scan) {
  const text = read(f);
  for (const re of FORBIDDEN) ok(!re.test(text), `privacy: ${path.relative(ROOT, f)} matches ${re}`);
}
const words = read(path.join(ROOT, 'docs/CUSTOMER_PATTERNS.md')).split(/\s+/).filter(Boolean).length;
counts.customer_patterns_words = words;
ok(words >= 1000 && words <= 1600, `docs/CUSTOMER_PATTERNS.md: ${words} words, expected about 1,000-1,500`);

// ---------- report ----------
console.log(`Pack: ${path.relative(ROOT, PACK)}`);
for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(26)} ${v}`);
if (errors.length) {
  console.error(`\nFAIL: ${errors.length} of ${checks} checks failed`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`\nOK: all ${checks} checks passed`);
