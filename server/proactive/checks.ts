// The seven kinds of check. Each reads the records as they are now and returns what is worth raising
// (candidates) and what it looked at but kept quiet about, with the reason. Checks never write.
import crypto from 'node:crypto';
import { fillText } from '../fill.ts';
import { countRecords, listRecords, recordHistory, getRecord, type RecordRow } from '../records.ts';
import { entityFor, namer, personName } from '../modules/registry.ts';
import { formatValue, getField, pick, type EntityDef } from '../modules/manifest.ts';
import { listOutbox } from '../modules/store.ts';
import { getRoutine, runsForRecord } from '../routines/store.ts';
import { resolveTargets } from '../notify.ts';
import * as St from '../desks/store.ts';
import { assigneeLabel } from '../desks/engine.ts';
import { addDays, addWorkingDays, daysBetween, dubaiDate, isDate, longDate, shortDate, weekStart, workingDaysBetween } from './dates.ts';
import type { Bi, Candidate, CheckDef, CheckResult, Evidence, Kind, Quiet } from './types.ts';

type Lang = 'en' | 'ar';
const bi = (fn: (l: Lang) => string): Bi => ({ en: fn('en'), ar: fn('ar') });
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const nAr = (k: number, one: string, two: string, few: string, many = one) => (k === 1 ? one : k === 2 ? two : k >= 3 && k <= 10 ? `${k} ${few}` : `${k} ${many}`);
const daysAr = (k: number) => nAr(k, 'يوم واحد', 'يومان', 'أيام', 'يومًا');
const wdaysAr = (k: number) => nAr(k, 'يوم عمل واحد', 'يوما عمل', 'أيام عمل', 'يوم عمل');

// ---- reading records --------------------------------------------------------------------------
function entityOf(def: CheckDef) {
  const [module, entity] = String(def.entity || '').split('.');
  return { module, entity, e: module && entity ? entityFor(module, entity) : undefined };
}

function matches(rec: RecordRow, match: Record<string, any> = {}) {
  for (const [k, want] of Object.entries(match)) {
    if (k === 'status') continue;
    const v = rec.data[k];
    if (want === null) {
      if (v != null && v !== '') return false;
    } else if (want === '*') {
      if (v == null || v === '') return false;
    } else if (Array.isArray(want)) {
      if (!want.includes(v)) return false;
    } else if (typeof want === 'boolean') {
      if (!!v !== want) return false; // a field nobody filled in counts as false
    } else if (v !== want) return false;
  }
  return true;
}

// A check reads its whole list, a page at a time; past this many records (SULLAM_CHECK_MAX_RECORDS) it stops and
// its run says it was cut short, with how many it read of how many (issue 394). A run for one changed record
// reads that record (issue 393). A watch about the whole list (one finding for every match) still reads the list.
const PAGE = 2000;
const maxRecords = () => Number(process.env.SULLAM_CHECK_MAX_RECORDS) || 100_000;
let cutShort: { read: number; of: number } | null = null;
let listReads = 0;
/** How many times a run has read a whole list since the process started. A run for one record does not add. */
export function fullListReads() {
  return listReads;
}

const PER_RECORD: ReadonlySet<Kind> = new Set(['deadline', 'missing_field', 'expiring', 'stale_review']);
/** A watch about one record can be run for the records that changed. A watch about the whole list cannot. */
export function readsOneRecord(kind: Kind) {
  return PER_RECORD.has(kind);
}
let onlyRecords: string[] | null = null;
let scopedOpened = 0;

function rows(def: CheckDef, match: Record<string, any> = def.params.match || {}) {
  const { module, entity } = entityOf(def);
  if (!module || !entity) return [];
  const status = Array.isArray(match.status) ? match.status : match.status ? [match.status] : null;
  if (onlyRecords) {
    const out: RecordRow[] = [];
    for (const id of onlyRecords) {
      const rec = getRecord(id);
      if (!rec || rec.module !== module || rec.entity !== entity) continue;
      scopedOpened++;
      if (status && !status.includes(rec.status || '')) continue;
      if (!matches(rec, match)) continue;
      out.push(rec);
    }
    return out;
  }
  listReads++;
  const max = maxRecords();
  const out: RecordRow[] = [];
  for (let offset = 0; offset < max; offset += PAGE) {
    const want = Math.min(PAGE, max - offset);
    const page = listRecords(null, { module, entity, status, order: 'title', limit: want, offset });
    out.push(...page.filter((r) => matches(r, match)));
    if (page.length < want) return out;
  }
  const of = countRecords(module, entity, status || undefined);
  if (of > max) cutShort = { read: Math.max(cutShort?.read || 0, max), of: Math.max(cutShort?.of || 0, of) };
  return out;
}

// A screen keeps 60 quiet reasons (the dry run and the last-run note). The rest are counted, not worded (issue 393).
const QUIET_KEEP = 60;
let quietTotal = 0;
function takeQuiet(list: Quiet[], q: Quiet) {
  quietTotal++;
  if (list.length < QUIET_KEEP) list.push(q);
}

const refOf = (r: RecordRow) => String(r.data.ref || r.title);
const shortRef = (r: RecordRow) => refOf(r).replace(/^[A-Z]+-\d{4}-/, '');
/** What a person would call the record besides its reference: the list's subtitle field, else a name-like field. */
function bizOf(r: RecordRow, l: Lang) {
  const e = entityFor(r.module, r.entity);
  const sub = e?.subtitleField;
  if (sub) {
    const v = (l === 'ar' && r.data[`${sub}_ar`]) || r.data[sub];
    if (v == null || v === '') return '';
    const f = getField(e!, sub);
    return f && f.type !== 'text' && f.type !== 'longtext' && f.type !== 'email' ? formatValue(f, v, l, namer(l)) : String(v);
  }
  return String((l === 'ar' && r.data.business_name_ar) || r.data.business_name || r.data.citizen_name || r.data.subject || '');
}
// Arabic text that opens with a Latin reference would lay out left to right; a leading RLM keeps it RTL.
const withBiz = (r: RecordRow, l: Lang) => (bizOf(r, l) ? `${l === 'ar' ? '\u200F' : ''}${refOf(r)} (${bizOf(r, l)})` : refOf(r));
const chip = (r: RecordRow, label?: Bi, highlight?: boolean): Evidence => ({ label: label || { en: refOf(r), ar: refOf(r) }, href: `#/record/${r.id}`, recordId: r.id, highlight });
const quiet = (r: RecordRow, reason: Bi): Quiet => ({ subject: refOf(r), recordId: r.id, reason });

/** The record's fields formatted for one language, plus what message templates expect. */
export function recordVars(rec: RecordRow, lang: Lang, extra: Record<string, any> = {}) {
  const e = entityFor(rec.module, rec.entity);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(rec.data)) {
    const f = e ? getField(e, k) : undefined;
    out[k] = f && f.type !== 'text' && f.type !== 'longtext' && f.type !== 'email' ? formatValue(f, v, lang, namer(lang)) : v;
    if (isDate(v)) out[`${k}_short`] = shortDate(v, lang);
  }
  out.ref = refOf(rec);
  out.title = rec.title;
  out.date = longDate(dubaiDate(), lang);
  out.officer_name = (rec.data.assigned_to && personName(String(rec.data.assigned_to), lang)) || '';
  return { ...out, ...extra };
}

export const fillBi = (t: Bi | undefined, vars: Record<Lang, Record<string, any>>): Bi | undefined => (t ? bi((l) => fillText(String(t[l] || t.en || ''), vars[l])) : undefined);
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

function fieldLabel(e: EntityDef | undefined, id: string): Bi {
  const f = e && getField(e, id);
  return f ? { en: f.label.en, ar: f.label.ar || f.label.en } : { en: id, ar: id };
}
const statusText = (e: EntityDef | undefined, r: RecordRow, l: Lang) => (e ? formatValue(getField(e, 'status'), r.status, l) : r.status || '');

// ---- who hears about it -----------------------------------------------------------------------
export function audienceFor(def: CheckDef, rec?: RecordRow | null, reviewer?: string | null) {
  const desk = St.getDesk(def.desk);
  const out = new Set<string>();
  for (const a of def.audience) {
    if (a === 'assignee') {
      const who = rec?.data.assigned_to || desk?.owner;
      if (who) out.add(String(who));
    } else if (a === 'owner') {
      if (desk?.owner) out.add(desk.owner);
    } else if (a === 'members') {
      if (desk) [desk.owner, ...desk.members].forEach((u) => out.add(u));
    } else if (a === 'reviewer') {
      if (reviewer) resolveTargets(reviewer).forEach((u) => out.add(u));
    } else resolveTargets(a).forEach((u) => out.add(u));
  }
  return [...out];
}

// ---- shared evidence --------------------------------------------------------------------------
function runChips(rec: RecordRow): Evidence[] {
  return runsForRecord(rec.id, 5)
    .filter((r) => r.status !== 'skipped')
    .slice(0, 2)
    .map((r) => {
      const d = getRoutine(r.routine_id);
      const day = dubaiDate(r.started_at);
      return { label: bi((l) => `${d ? pick(d.name as any, l) : r.routine_id} · ${shortDate(day, l)}`), href: `#/routines/${r.routine_id}?run=${r.id}` };
    });
}

/** The day this record most recently entered one of the given statuses. */
function enteredStatusOn(rec: RecordRow, statuses: string[]) {
  for (const h of recordHistory(rec.id)) {
    const c = h.change || {};
    if (c.status && statuses.includes(c.status.to)) return dubaiDate(h.at);
    if (c.created && statuses.includes(c.created.status ?? rec.status)) return dubaiDate(h.at);
  }
  return dubaiDate(rec.updated_at);
}

const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);

// ---- wording ------------------------------------------------------------------------------------
// Every finding is worded from the check's own templates when the pack gives them (say, why, say_after,
// why_after, offer), otherwise from neutral sentences built from the list's and fields' names. Templates
// take {{var}} and plural forms {{n|one|many}} or {{n|one|two|few|many}} (Arabic), with # for the number.
type V = Record<Lang, Record<string, any>>;
const both = (fn: (l: Lang) => Record<string, any>): V => ({ en: fn('en'), ar: fn('ar') });
const pickT = (t: Bi | undefined, fallback: (l: Lang) => string, v: V): Bi => {
  const f = fillBi(t, v);
  return bi((l) => (t?.[l] && f ? f[l] : fallback(l)));
};
const nW = (k: number, l: Lang) => (l === 'en' ? n(k, 'working day') : wdaysAr(k));
const nD = (k: number, l: Lang) => (l === 'en' ? n(k, 'day') : daysAr(k));
const relative = (d: number, l: Lang) => (l === 'en' ? (d < 0 ? `${n(-d, 'day')} ago` : d === 0 ? 'today' : `in ${n(d, 'day')}`) : d < 0 ? `منذ ${daysAr(-d)}` : d === 0 ? 'اليوم' : `بعد ${daysAr(d)}`);
const officerOf = (rec: RecordRow, l: Lang) => (rec.data.assigned_to && personName(String(rec.data.assigned_to), l)) || '';
/** The record's own variables plus the ones every finding about one record can use. */
const recVars = (rec: RecordRow, e: EntityDef | undefined, extra: (l: Lang) => Record<string, any> = () => ({})): V =>
  both((l) => {
    const off = officerOf(rec, l);
    const st = statusText(e, rec, l);
    return {
      ...recordVars(rec, l),
      name: withBiz(rec, l),
      status: st,
      status_lower: l === 'en' ? st.toLowerCase() : st,
      assigned_part: off ? (l === 'en' ? `, assigned to ${off}` : `، والمكلَّف ${off}`) : '',
      with_officer: off ? (l === 'en' ? `, with ${off}` : `، لدى ${off}`) : '',
      ...extra(l),
    };
  });
const withAction = (def: CheckDef, v: V) => (def.action ? { ...def.action, vars: { en: { ...v.en, ...(def.action.vars?.en || {}) }, ar: { ...v.ar, ...(def.action.vars?.ar || {}) } } } : null);

// ---- the kinds --------------------------------------------------------------------------------
type Evaluate = (def: CheckDef, today: string) => CheckResult;

const deadline: Evaluate = (def, today) => {
  const p = def.params;
  const statuses: string[] = p.match?.status || [];
  const { e } = entityOf(def);
  const found: Candidate[] = [];
  const quiets: Quiet[] = [];
  const list = rows(def);
  for (const rec of list) {
    const ex = excepted(def, rec);
    if (ex) {
      takeQuiet(quiets, quiet(rec, ex.reason));
      continue;
    }
    const asked = enteredStatusOn(rec, statuses);
    const due = addWorkingDays(asked, p.working_days);
    const left = workingDaysBetween(today, due);
    if (left > p.warn_within) {
      takeQuiet(quiets, quiet(rec, { en: `${n(left, 'working day')} left (until ${shortDate(due, 'en')})`, ar: `بقي ${wdaysAr(left)} (حتى ${shortDate(due, 'ar')})` }));
      continue;
    }
    const lapsed = left < 0;
    const v = recVars(rec, e, (l) => ({
      asked_on: longDate(asked, l),
      deadline: longDate(due, l),
      since: shortDate(asked, l),
      until: shortDate(due, l),
      limit: nW(p.working_days, l),
      working_days: p.working_days,
      left: Math.max(0, left),
      left_sentence: left === 0 ? (l === 'en' ? 'Today is the last working day' : 'اليوم آخر يوم عمل في المهلة') : l === 'en' ? `${n(left, 'working day')} of ${p.working_days} left` : `بقي ${wdaysAr(left)} من ${wdaysAr(p.working_days)}`,
    }));
    const act = lapsed ? def.after : def.action;
    const x = (l: Lang) => v[l];
    found.push({
      fingerprint: `${rec.id}:deadline:${lapsed ? 'lapsed' : 'warn'}`,
      subject: rec.id,
      recordId: rec.id,
      title: lapsed
        ? pickT(def.say_after, (l) => (l === 'en' ? `${x(l).name}: the ${x(l).limit} allowed in “${x(l).status}” ended on ${x(l).until}` : `${x(l).name}: انتهت مهلة ${x(l).limit} في حالة «${x(l).status}» في ${x(l).until}`), v)
        : pickT(def.say, (l) => (l === 'en' ? `${x(l).name}: the ${x(l).limit} allowed in “${x(l).status}” end on ${x(l).until}` : `${x(l).name}: تنتهي مهلة ${x(l).limit} في حالة «${x(l).status}» في ${x(l).until}`), v),
      why: lapsed
        ? pickT(def.why_after, (l) => (l === 'en' ? `In “${x(l).status}” since ${x(l).since}; the ${x(l).limit} allowed have passed.` : `في حالة «${x(l).status}» منذ ${x(l).since}، وانقضت مهلة ${x(l).limit}.`), v)
        : pickT(def.why, (l) => (l === 'en' ? `In “${x(l).status}” since ${x(l).since}. ${x(l).left_sentence}.` : `في حالة «${x(l).status}» منذ ${x(l).since}. ${x(l).left_sentence}.`), v),
      evidence: [chip(rec, bi((l) => withBiz(rec, l))), ...runChips(rec)],
      severity: lapsed ? 'high' : def.severity,
      audience: audienceFor(def, rec),
      action: act ? { ...act, ...(act.type === 'draft_message' ? { vars: { en: { ...v.en, ...(act.vars?.en || {}) }, ar: { ...v.ar, ...(act.vars?.ar || {}) } } } : {}) } : null,
      confidence: 1,
      data: { askedOn: asked, deadline: due, left },
    });
  }
  return { found, quiet: quiets, looked: list.length };
};

const sla: Evaluate = (def, today) => {
  const p = def.params;
  const list = rows(def);
  const hits: { rec: RecordRow; due: string; left: number }[] = [];
  const quiets: Quiet[] = [];
  for (const rec of list) {
    const from = rec.data[p.from_field];
    if (!isDate(from)) continue;
    const due = addWorkingDays(from, p.working_days);
    const left = workingDaysBetween(today, due);
    if (left > 0) takeQuiet(quiets, quiet(rec, { en: `Due on ${shortDate(due, 'en')}`, ar: `يُستحق في ${shortDate(due, 'ar')}` }));
    else hits.push({ rec, due, left });
  }
  if (!hits.length) return { found: [], quiet: quiets, looked: list.length };
  hits.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : refOf(a.rec).localeCompare(refOf(b.rec))));
  const todayN = hits.filter((h) => h.left === 0).length;
  const over = hits.length - todayN;
  const oldest = hits[0];
  const refMatch = def.action?.refs?.match;
  const refList = refMatch ? hits.filter((h) => matches(h.rec, refMatch) && (!refMatch.status || refMatch.status.includes(h.rec.status))).map((h) => refOf(h.rec)) : undefined;
  const action = def.action && (!refMatch || refList?.length) ? { ...def.action, refList } : null;
  const { e } = entityOf(def);
  const what = (l: Lang) => (e ? pick(e.plural as any, l) : l === 'en' ? 'records' : 'سجلات');
  const short = (r: string) => r.replace(/^[A-Z]+-\d{4}-/, '');
  const offerVars = both((l) => ({ refs_n: refList?.length || 0, refs: (refList || []).map(short).join(l2sep(l)), task: action ? pick(action.label as any, l) : '' }));
  const offer = (l: Lang) =>
    !action || !refList?.length ? '' : def.offer ? fillBi(def.offer, offerVars)![l] : l === 'en' ? ` Sullam can ${lowerFirst(offerVars.en.task)} for ${refList.length} of them now (${offerVars.en.refs}).` : ` يمكن لسُلّم «${offerVars.ar.task}» لـ${refList.length} منها الآن (${offerVars.ar.refs}).`;
  const fl = fieldLabel(e, p.from_field);
  const v = both((l) => ({
    count: hits.length,
    what: what(l),
    what_lower: l === 'en' ? what(l).toLowerCase() : what(l),
    limit: nW(p.working_days, l),
    working_days: p.working_days,
    today_count: todayN,
    over_count: over,
    today_part: todayN ? (l === 'en' ? ` · ${todayN} reach it today` : ` · ${todayN} منها تبلغها اليوم`) : '',
    over_sentence: over ? (l === 'en' ? `${n(over, 'is', 'are')} already over. ` : `${over} منها تجاوزت المهلة. `) : '',
    oldest: refOf(oldest.rec),
    oldest_name: withBiz(oldest.rec, l),
    oldest_date: shortDate(oldest.rec.data[p.from_field], l),
    from: fl[l],
    offer: offer(l),
  }));
  const x = (l: Lang) => v[l];
  return {
    found: [
      {
        fingerprint: today,
        subject: '*',
        title: pickT(def.say, (l) => (l === 'en' ? `${hits.length} ${x(l).what_lower} are at or past the ${p.working_days}-working-day limit${x(l).today_part}` : `${hits.length} من ${x(l).what} بلغت مهلة ${wdaysAr(p.working_days)} أو تجاوزتها${x(l).today_part}`), v),
        why: pickT(def.why, (l) => (l === 'en' ? `${x(l).over_sentence}The oldest is ${x(l).oldest} (${x(l).from}: ${x(l).oldest_date}).${x(l).offer}` : `${x(l).over_sentence}أقدمها ${x(l).oldest} (${x(l).from}: ${x(l).oldest_date}).${x(l).offer}`), v),
        evidence: hits.slice(0, 8).map((h) => chip(h.rec, h.left === 0 ? { en: `${shortRef(h.rec)} · today`, ar: `${shortRef(h.rec)} · اليوم` } : { en: `${shortRef(h.rec)} · ${-h.left}d over`, ar: `${shortRef(h.rec)} · متأخر ${daysAr(-h.left)}` }, h.left === 0)),
        severity: def.severity,
        audience: audienceFor(def),
        action,
        metric: hits.length,
        confidence: 1,
        data: { refs: hits.map((h) => refOf(h.rec)), today: todayN, over },
      },
    ],
    quiet: quiets,
    looked: list.length,
  };
};

/** Was this record's contact already reached, by a person, a routine or another check? Our own drafts don't count. */
function contactedOn(def: CheckDef, rec: RecordRow): Bi | null {
  const out = listOutbox(rec.id).filter((o) => o.status !== 'cancelled' && o.by !== `proactive:${def.id}`);
  if (out.length) {
    const d = dubaiDate(out[out.length - 1].at);
    return { en: `Already contacted on ${shortDate(d, 'en')} (outbox)`, ar: `تم التواصل في ${shortDate(d, 'ar')} (صندوق الصادر)` };
  }
  const run = runsForRecord(rec.id, 5).find((r) => r.status !== 'skipped' && r.status !== 'failed');
  if (run) {
    const d = getRoutine(run.routine_id);
    const day = dubaiDate(run.started_at);
    return { en: `Already handled by “${d ? d.name.en : run.routine_id}” on ${shortDate(day, 'en')}`, ar: `تولّاه سير العمل «${d ? d.name.ar || d.name.en : run.routine_id}» في ${shortDate(day, 'ar')}` };
  }
  return null;
}

/** The pack's reason to keep a record that matches quiet ("except"), if one applies. */
const excepted = (def: CheckDef, rec: RecordRow) => (def.except || []).find((x) => new RegExp(x.matches, 'i').test(String(rec.data[x.field] ?? '')));

const missingField: Evaluate = (def, _today) => {
  const p = def.params;
  const list = rows(def);
  const found: Candidate[] = [];
  const quiets: Quiet[] = [];
  const { e } = entityOf(def);
  for (const rec of list) {
    const ex = excepted(def, rec);
    if (ex) {
      takeQuiet(quiets, quiet(rec, ex.reason));
      continue;
    }
    if (p.skip_if_contacted) {
      const c = contactedOn(def, rec);
      if (c) {
        takeQuiet(quiets, quiet(rec, c));
        continue;
      }
    }
    const v = recVars(rec, e);
    found.push({
      fingerprint: rec.id,
      subject: rec.id,
      recordId: rec.id,
      title: pickT(def.say, (l) => `${v[l].name}: ${pick(def.name as any, l)}`, v),
      why: pickT(def.why, (l) => (l === 'en' ? `Status: ${v[l].status}${v[l].assigned_part}.` : `الحالة: ${v[l].status}${v[l].assigned_part}.`), v),
      evidence: [chip(rec, bi((l) => withBiz(rec, l)))],
      severity: def.severity,
      audience: audienceFor(def, rec),
      action: withAction(def, v),
      confidence: 1,
    });
  }
  return { found, quiet: quiets, looked: list.length };
};

const staleReview: Evaluate = (def, today) => {
  const p = def.params;
  const reviews = St.listReviews("desk_id = ? AND status = 'pending'", def.desk).filter((rv) => !onlyRecords || (!!rv.record_id && onlyRecords.includes(rv.record_id)));
  const found: Candidate[] = [];
  const quiets: Quiet[] = [];
  for (const rv of reviews) {
    const since = dubaiDate(rv.created_at);
    const age = daysBetween(since, today);
    const ref = rv.ref || rv.record_id || rv.id;
    if (age < p.pending_days) {
      takeQuiet(quiets, { subject: ref, recordId: rv.record_id || undefined, reason: { en: `Waiting ${n(age, 'day')}; Sullam speaks up after ${p.pending_days}`, ar: `بانتظار منذ ${daysAr(age)}؛ ينبّه سُلّم بعد ${daysAr(p.pending_days)}` } });
      continue;
    }
    const rec = rv.record_id ? getRecord(rv.record_id) : undefined;
    const e = rec ? entityFor(rec.module, rec.entity) : undefined;
    const end = rec && p.deadline_field ? rec.data[p.deadline_field] : null;
    const toEnd = isDate(end) ? daysBetween(today, end) : null;
    const urgent = toEnd != null && toEnd <= p.urgent_within;
    const who = assigneeLabel(rv.assignee);
    const fl = fieldLabel(e, p.deadline_field);
    const v = both((l) => ({
      ...(rec ? recordVars(rec, l) : {}),
      name: rec ? withBiz(rec, l) : ref,
      age: nD(age, l),
      age_days: age,
      who: who[l],
      since: shortDate(since, l),
      head: (l === 'ar' && rv.head_ar) || rv.head || (l === 'en' ? 'Draft decision' : 'مسودة القرار'),
      end_sentence: toEnd == null ? '' : ` ${fl[l]}: ${shortDate(end, l)}${toEnd === 0 ? (l === 'en' ? ', today' : '، اليوم') : l === 'en' ? `, ${relative(toEnd, l)}` : `، ${relative(toEnd, l)}`}.`,
    }));
    const x = (l: Lang) => v[l];
    found.push({
      fingerprint: rv.id,
      subject: rv.id,
      recordId: rv.record_id,
      title: pickT(def.say, (l) => (l === 'en' ? `${x(l).name}: the sign-off has waited ${x(l).age}` : `${x(l).name}: طلب الاعتماد بانتظار منذ ${x(l).age}`), v),
      why: pickT(def.why, (l) => (l === 'en' ? `“${x(l).head}” has been waiting for the ${x(l).who} since ${x(l).since}.${x(l).end_sentence}` : `«${x(l).head}» بانتظار ${x(l).who} منذ ${x(l).since}.${x(l).end_sentence}`), v),
      evidence: [...(rec ? [chip(rec, bi((l) => withBiz(rec, l)))] : []), { label: { en: 'Sign-off', ar: 'طلب الاعتماد' }, href: `#/desk/${def.desk}/reviews?review=${rv.id}` }],
      severity: urgent ? 'high' : def.severity,
      audience: audienceFor(def, rec, rv.assignee),
      action: def.action ? { ...def.action, href: `#/desk/${def.desk}/reviews?review=${rv.id}` } : null,
      confidence: 1,
      data: { reviewId: rv.id, age, deadline: end || null },
    });
  }
  return { found, quiet: quiets, looked: reviews.length };
};

/** A date field coming up (within_days ≥ 0: that many days before) or gone by (within_days < 0: that many days after). */
const expiring: Evaluate = (def, today) => {
  const p = def.params;
  const list = rows(def);
  const { e } = entityOf(def);
  const fl = fieldLabel(e, p.field);
  const within = Number(p.within_days) || 0;
  const found: Candidate[] = [];
  const quiets: Quiet[] = [];
  for (const rec of list) {
    const val = rec.data[p.field];
    if (!isDate(val)) continue;
    const ex = excepted(def, rec);
    if (ex) {
      takeQuiet(quiets, quiet(rec, ex.reason));
      continue;
    }
    if (p.skip_if_review && St.pendingReviewFor(p.skip_if_review, rec.id)) {
      takeQuiet(quiets, quiet(rec, { en: 'A decision is already waiting for sign-off', ar: 'يوجد قرار بانتظار الاعتماد' }));
      continue;
    }
    const d = daysBetween(today, val);
    if (d > within) {
      takeQuiet(quiets, quiet(rec, { en: `${fl.en}: ${longDate(val, 'en')} (${relative(d, 'en')}); Sullam speaks up ${within >= 0 ? `${n(within, 'day')} before` : `${n(-within, 'day')} after`}`, ar: `${fl.ar}: ${longDate(val, 'ar')} (${relative(d, 'ar')})؛ ينبّه سُلّم ${within >= 0 ? `قبل ${daysAr(within)}` : `بعد ${daysAr(-within)}`}` }));
      continue;
    }
    const v = recVars(rec, e, (l) => ({ field: fl[l], date_short: shortDate(val, l), date_long: longDate(val, l), relative: relative(d, l), days: d, days_abs: Math.abs(d) }));
    const x = (l: Lang) => v[l];
    const past = d < 0;
    found.push({
      fingerprint: rec.id,
      subject: rec.id,
      recordId: rec.id,
      title: pickT(past ? def.say_after || def.say : def.say, (l) => `${x(l).name}: ${x(l).field} ${x(l).relative} (${x(l).date_short})`, v),
      why: pickT(past ? def.why_after || def.why : def.why, (l) => (l === 'en' ? `${x(l).field}: ${x(l).date_long} (${x(l).relative}). Status: ${x(l).status}${x(l).with_officer}.` : `${x(l).field}: ${x(l).date_long} (${x(l).relative}). الحالة: ${x(l).status}${x(l).with_officer}.`), v),
      evidence: [chip(rec, bi((l) => withBiz(rec, l)))],
      // A date it meant to warn ahead of has gone by: urgent. A watch about N days after a date expects it past.
      severity: past && within >= 0 ? 'high' : def.severity,
      audience: audienceFor(def, rec),
      action: withAction(def, v),
      confidence: 1,
      data: { date: val, days: d },
    });
  }
  return { found, quiet: quiets, looked: list.length };
};

const volume: Evaluate = (def, today) => {
  const p = def.params;
  const list = rows(def);
  const counts = new Map<string, number>();
  for (const rec of list) {
    const val = rec.data[p.field];
    if (!isDate(val)) continue;
    const w = weekStart(val);
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  const last = addDays(weekStart(today), -7);
  const before = Array.from({ length: p.weeks }, (_, i) => addDays(last, -7 * (p.weeks - i)));
  const cur = counts.get(last) || 0;
  const avg = before.reduce((a, w) => a + (counts.get(w) || 0), 0) / Math.max(1, before.length);
  const ratio = avg > 0 ? Math.round((cur / avg) * 10) / 10 : cur > 0 ? 99 : 0;
  const weeks = [...before, last].map((w) => ({ week: w, n: counts.get(w) || 0 }));
  const { e } = entityOf(def);
  // "renewals" when the check is about one choice of a field (kind: [renewal]); otherwise the list's name.
  const one = Object.entries<any>(p.match || {}).find(([k, val]) => k !== 'status' && Array.isArray(val) && val.length === 1 && e && getField(e, k)?.options);
  const what = (l: Lang) => {
    const m = one && e ? formatValue(getField(e, one[0]), one[1][0], l) : e ? pick(e.plural as any, l) : '';
    return l === 'en' ? (one ? `${m.toLowerCase()}s`.replace(/ss$/, 's') : m.toLowerCase()) : m;
  };
  const avgText = Number.isInteger(avg) ? String(avg) : avg.toFixed(1);
  if (cur < p.min_count || ratio < p.threshold) {
    const reason = { en: `Week of ${shortDate(last, 'en')}: ${cur} (usual ${avgText}, ${ratio}×; Sullam speaks up at ${p.threshold}×)`, ar: `أسبوع ${shortDate(last, 'ar')}: ${cur} (المعتاد ${avgText}، ${ratio}×؛ ينبّه سُلّم عند ${p.threshold}×)` };
    return { found: [], quiet: [{ subject: last, reason }], looked: list.length };
  }
  const v = both((l) => ({
    what: what(l),
    what_cap: l === 'en' ? `${what(l)[0]?.toUpperCase() || ''}${what(l).slice(1)}` : what(l),
    what_def: l === 'ar' && !what(l).startsWith('ال') ? `ال${what(l)}` : what(l),
    ratio,
    current: cur,
    usual: avgText,
    threshold: p.threshold,
    weeks: p.weeks,
    week: shortDate(last, l),
    weeks_text: l === 'en' ? n(p.weeks, 'week') : p.weeks === 3 ? 'الأسابيع الثلاثة' : `${p.weeks} أسابيع`,
  }));
  const x = (l: Lang) => v[l];
  return {
    found: [
      {
        fingerprint: last,
        subject: '*',
        title: pickT(def.say, (l) => (l === 'en' ? `${x(l).what_cap} ran at ${ratio}× the usual last week` : `بلغ عدد ${x(l).what_def} ${ratio}× المعتاد الأسبوع الماضي`), v),
        why: pickT(def.why, (l) => (l === 'en' ? `${cur} in the week of ${x(l).week}, against about ${avgText} a week in the ${p.weeks} weeks before. Sullam speaks up at ${p.threshold}× or more.` : `${cur} في أسبوع ${x(l).week}، مقابل نحو ${avgText} أسبوعيًا خلال ${x(l).weeks_text} السابقة. ينبّه سُلّم عند ${p.threshold}× أو أكثر.`), v),
        evidence: weeks.map((w) => ({ label: { en: `${shortDate(w.week, 'en')}: ${w.n}`, ar: `${shortDate(w.week, 'ar')}: ${w.n}` }, highlight: w.week === last })),
        severity: def.severity,
        audience: audienceFor(def),
        action: def.action || null,
        metric: ratio,
        confidence: 0.8,
        data: { weeks, ratio, avg, current: cur },
      },
    ],
    quiet: [],
    looked: list.length,
  };
};

const newItems: Evaluate = (def, today) => {
  const p = def.params;
  const all = rows(def);
  const quiets: Quiet[] = [];
  const list = all.filter((r) => {
    if (p.skip_if_review && St.pendingReviewFor(p.skip_if_review, r.id)) {
      takeQuiet(quiets, quiet(r, { en: 'A reply is already drafted for review', ar: 'صيغ رد بانتظار المراجعة' }));
      return false;
    }
    return true;
  });
  if (!list.length) return { found: [], quiet: quiets, looked: all.length };
  const { e } = entityOf(def);
  const hl = p.highlight;
  const re = hl ? new RegExp(hl.matches, 'i') : null;
  const isHit = (r: RecordRow) => !!re && (hl.fields || []).some((f: string) => re.test(String(r.data[f] || '')));
  const hits = list.filter(isHit);
  const groups = new Map<string, number>();
  if (p.breakdown) for (const r of list) groups.set(String(r.data[p.breakdown] ?? ''), (groups.get(String(r.data[p.breakdown] ?? '')) || 0) + 1);
  const bd = (l: Lang) =>
    [...groups.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, c]) => `${e ? formatValue(getField(e, p.breakdown), k, l) : k} ${c}`)
      .join(l === 'ar' ? '، ' : ', ');
  const fl = fieldLabel(e, p.breakdown);
  // The card shows eight rows. Name those, and how many more there are, rather than every match (issue 393).
  const shownHits = hits.slice(0, 8);
  const moreHits = hits.length - shownHits.length;
  const hitRefs = (l: Lang) => shownHits.map(shortRef).join(l2sep(l)) + (moreHits ? (l === 'ar' ? `، و${moreHits} غيرها` : `, and ${moreHits} more`) : '');
  const shown = [...shownHits, ...list.filter((r) => !isHit(r))].slice(0, 8);
  return {
    found: [
      {
        fingerprint: `${today}:${hash(list.map((r) => r.id).sort().join(','))}`,
        subject: '*',
        title: {
          en: `${def.name.en}: ${list.length}${hits.length ? ` · ${hits.length} ${hl.label.en}` : ''}`,
          ar: `${def.name.ar}: ${list.length}${hits.length ? ` · ${hits.length} ${hl.label.ar}` : ''}`,
        },
        why: {
          en: `${p.breakdown ? `${fl.en}: ${bd('en')}.` : ''}${hits.length ? ` ${hits.length === 1 ? 'One is' : `${hits.length} are`} ${hl.label.en} (${hitRefs('en')}).` : ''}`.trim(),
          ar: `${p.breakdown ? `${fl.ar}: ${bd('ar')}.` : ''}${hits.length ? ` ${hits.length} منها ${hl.label.ar} (${hitRefs('ar')}).` : ''}`.trim(),
        },
        evidence: shown.map((r) => chip(r, { en: shortRef(r), ar: shortRef(r) }, isHit(r))),
        severity: def.severity,
        audience: audienceFor(def),
        action: def.action || null,
        metric: list.length,
        confidence: 1,
        data: { ids: list.map((r) => r.id), highlighted: hits.map((r) => r.id) },
      },
    ],
    quiet: quiets,
    looked: all.length,
  };
};
const l2sep = (l: Lang) => (l === 'ar' ? '، ' : ', ');

export const EVALUATORS: Record<Kind, Evaluate> = { deadline, sla, missing_field: missingField, stale_review: staleReview, expiring, volume, new_items: newItems };

export function evaluate(def: CheckDef, today = dubaiDate(), scope?: { records?: string[] }): CheckResult {
  const fn = EVALUATORS[def.kind];
  if (!fn) throw new Error(`Unknown kind of check: ${def.kind}`);
  cutShort = null;
  quietTotal = 0;
  scopedOpened = 0;
  onlyRecords = scope?.records?.length && PER_RECORD.has(def.kind) ? scope.records : null;
  try {
    const result = fn(def, today);
    // A named record that no longer matches was still looked at: the finding for it can clear.
    const looked = onlyRecords ? Math.max(result.looked, scopedOpened) : result.looked;
    const quietCount = quietTotal || result.quiet.length;
    const out = { ...result, looked, quietCount };
    return cutShort ? { ...out, cut: cutShort } : out;
  } finally {
    onlyRecords = null;
  }
}
