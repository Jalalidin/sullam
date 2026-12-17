// What each person sees of proactive Sullam: their morning briefing (needs your OK, done for you,
// for your information), the heartbeat that says what was looked at and kept quiet, the cards'
// details, mutes from "Not now" and "Never", tuning suggestions and the "Needs you" items.
import { now } from '../db.ts';
import { getRecordFor } from '../records.ts';
import type { User } from '../policy.ts';
import { personName } from '../modules/registry.ts';
import { listOutbox } from '../modules/store.ts';
import { outboxEditable } from '../modules/outbox.ts';
import { getDocumentFor } from '../kb/api.ts';
import * as St from '../desks/store.ts';
import { isMember } from '../desks/engine.ts';
import { stopActive } from './guard.ts';
import { deskOn, getInitiative, levelFor, selfImproving } from '../initiative.ts';
import { dubaiDate } from './dates.ts';
import { localToDate } from '../resident/when.ts';
import { getSettings, listChecks, listFeedback, listFindings, pushesSince, type FeedbackRow } from './store.ts';
import type { Bi, CheckRow, Evidence, FindingRow, Kind, Quiet } from './types.ts';
import type { AttentionItem } from '../agent/attention.ts';

type Lang = 'en' | 'ar';
const isAdmin = (u: User) => u.roles.includes('admin');
const SEV: Record<string, number> = { high: 0, normal: 1, low: 2 };
const bySeverity = (a: FindingRow, b: FindingRow) => SEV[a.severity] - SEV[b.severity] || b.created_at.localeCompare(a.created_at);

// ---- mutes ----------------------------------------------------------------------------------------
/** "Never for this" hides the subject (or the whole check, for a group finding); "Not now" hides it until the time it gave. */
export function mutedFor(user: User, f: FindingRow, fb: FeedbackRow[] = listFeedback('user_id = ? AND check_id = ?', user.id, f.check_id)) {
  const t = now();
  for (const x of fb) {
    if (x.check_id !== f.check_id) continue;
    if (x.kind === 'never' && (x.subject === f.subject || x.subject === '*')) return 'never';
    if (x.kind === 'not_now' && x.subject === f.subject && x.until && x.until > t) return 'not_now';
  }
  return null;
}

// ---- one card ---------------------------------------------------------------------------------
const deskName = (id: string): Bi => {
  const d = St.getDesk(id);
  return d ? d.name : { en: id, ar: id };
};

export function findingView(user: User, f: FindingRow, checks: Map<string, CheckRow> = new Map(listChecks().map((c) => [c.id, c]))) {
  const def = checks.get(f.check_id)?.def;
  const evidence: Evidence[] = f.evidence.filter((e) => !e.recordId || getRecordFor(user, e.recordId));
  const doc = f.cite?.doc ? getDocumentFor(user, f.cite.doc) : undefined;
  const cite = f.cite ? { en: f.cite.en, ar: f.cite.ar, href: doc?.href || null } : null;
  const outboxId = [...f.actions].reverse().find((a) => a.outboxId)?.outboxId;
  const item = outboxId && f.record_id ? listOutbox(f.record_id).find((x) => x.id === outboxId) : undefined;
  const act = f.action || null;
  const desk = St.getDesk(f.desk_id);
  const member = isAdmin(user) || (!!desk && isMember(user, desk));
  const ed = item?.data?.edited;
  const draft = item
    ? {
        id: item.id,
        to: item.to_addr,
        subject: item.subject,
        subject_ar: item.data?.subject_ar || null,
        body: item.body,
        body_ar: item.body_ar,
        status: item.status,
        // Members may change the text until it is approved; the recipient comes from the record.
        canEdit: member && f.status === 'open' && f.stage === 'drafted' && item.status === 'draft',
        editable: outboxEditable(item),
        edited: ed ? { by: ed.by, byName: { en: personName(ed.by, 'en') || ed.by, ar: personName(ed.by, 'ar') || ed.by }, at: ed.at, fields: ed.fields } : null,
      }
    : null;
  const stop = stopActive();
  const canApprove = f.status === 'open' && !!act && act.type !== 'open_review' && (f.stage === 'proposed' || f.stage === 'drafted') && !stop && member;
  // "Always do this" can lift the ladder or the check's mode, never the client's cap or Suggest mode.
  const canAlways = canApprove && f.stage === 'proposed' && f.guard?.decision === 'approve' && f.guard.by !== 'cap' && f.guard.by !== 'initiative';
  return {
    id: f.id,
    checkId: f.check_id,
    checkName: def?.name || { en: f.check_id, ar: f.check_id },
    kind: f.kind,
    desk: { id: f.desk_id, name: deskName(f.desk_id) },
    severity: f.severity,
    mode: f.mode,
    status: f.status,
    stage: f.stage,
    title: f.title,
    why: f.why,
    evidence,
    cite,
    basis: f.confidence >= 1 ? ('rule' as const) : ('pattern' as const),
    confidence: f.confidence,
    action: act ? { type: act.type, label: act.label, href: act.href || (act.type === 'open_review' ? null : f.record_id ? `#/record/${f.record_id}` : null) } : null,
    guard: f.guard,
    actions: f.actions.map((a) => ({ ...a, byName: a.by.startsWith('proactive:') ? { en: 'Sullam', ar: 'سُلّم' } : { en: personName(a.by, 'en') || a.by, ar: personName(a.by, 'ar') || a.by } })),
    draft,
    recordId: f.record_id,
    href: act?.href || (f.record_id ? `#/record/${f.record_id}` : null),
    metric: f.metric,
    canApprove,
    canAlways,
    canAnswer: f.status === 'open',
    seen: !!f.seen_at,
    created_at: f.created_at,
    updated_at: f.updated_at,
    resolved_at: f.resolved_at,
    resolved_by: f.resolved_by,
  };
}
export type FindingView = ReturnType<typeof findingView>;

// ---- the briefing -----------------------------------------------------------------------------
const QUIET_RANK: Record<Kind, number> = { missing_field: 0, expiring: 1, stale_review: 2, volume: 3, new_items: 4, deadline: 5, sla: 6 };

/** Checks this person's desks run (all of them, for an admin). */
function checksFor(user: User) {
  return listChecks().filter((c) => {
    const d = St.getDesk(c.desk_id);
    return isAdmin(user) || (d && isMember(user, d));
  });
}

/** Findings addressed to this person, on desks where proactive help is on, which they may see and have not muted. */
export function visibleFindings(user: User, where: string, ...params: any[]) {
  const st = getInitiative();
  if (st.mode === 'off' || levelFor(user.id) === 'off') return [];
  const fb = listFeedback('user_id = ?', user.id);
  return listFindings(where, ...params).filter((f) => {
    if (!f.audience.includes(user.id) || !deskOn(f.desk_id, st)) return false;
    if (f.record_id && !getRecordFor(user, f.record_id)) return false;
    return !mutedFor(
      user,
      f,
      fb.filter((x) => x.check_id === f.check_id),
    );
  });
}

export function briefingFor(user: User) {
  const s = getSettings();
  const checks = new Map(listChecks().map((c) => [c.id, c]));
  const today = dubaiDate();
  const open = visibleFindings(user, "status = 'open'").sort(bySeverity);
  const doneToday = visibleFindings(user, "status = 'done'").filter((f) => f.resolved_at && dubaiDate(f.resolved_at) === today);
  const view = (f: FindingRow) => findingView(user, f, checks);
  const ask = open.filter((f) => f.stage === 'proposed').map(view);
  const done = [...open.filter((f) => f.stage === 'drafted'), ...doneToday.sort((a, b) => (b.resolved_at || '').localeCompare(a.resolved_at || ''))].map(view);
  const notify = open.filter((f) => f.stage === 'noticed').map(view);

  // The heartbeat: what Sullam looked at on this person's desks, and a few things it kept quiet about.
  const st = getInitiative();
  const level = levelFor(user.id);
  const mine = st.mode === 'off' ? [] : checksFor(user).filter((c) => c.enabled && deskOn(c.desk_id, st));
  const runs = mine.filter((c) => c.last);
  const reasons: { check: Bi; kind: Kind; subject: string; recordId?: string; reason: Bi }[] = [];
  for (const c of [...runs].sort((a, b) => QUIET_RANK[a.def.kind] - QUIET_RANK[b.def.kind])) {
    const q = (c.last!.quiet || []).find((x: Quiet) => !x.recordId || getRecordFor(user, x.recordId));
    if (q) reasons.push({ check: c.def.name, kind: c.def.kind, subject: q.subject, recordId: q.recordId, reason: q.reason });
  }
  const lastRun = runs.reduce<string | null>((m, c) => (c.last!.at > (m || '') ? c.last!.at : m), null);
  return {
    ask,
    done,
    notify,
    heartbeat: {
      checks: mine.length,
      looked: runs.reduce((a, c) => a + (c.last!.looked || 0), 0),
      lastRun,
      worth: ask.length + done.length + notify.length,
      quiet: runs.reduce((a, c) => a + (c.last!.quietCount ?? c.last!.quiet?.length ?? 0), 0),
      quietReasons: reasons.slice(0, 3),
    },
    settings: {
      enabled: s.enabled,
      mode: st.mode,
      chosen: st.chosen,
      ceiling: st.ceiling,
      selfImprove: st.selfImprove,
      level,
      canChange: isAdmin(user),
      cap: s.cap,
      capNote: s.capNote,
      budget: s.budget,
      briefing: s.briefing,
      pushesToday: pushesSince(user.id, localToDate(`${today}T00:00`)!.toISOString()),
      stop: stopActive(),
    },
  };
}

// ---- tuning -----------------------------------------------------------------------------------
const round = (x: number) => Math.round(x * 100) / 100;

/** A check with a tunable threshold that people keep waving away: suggest the next step above what they dismissed. */
export function tuningSuggestions() {
  const out: { checkId: string; name: Bi; desk: string; param: string; from: number; to: number; count: number; because: Bi; note: Bi }[] = [];
  if (!selfImproving()) return out;
  for (const c of listChecks()) {
    const t = c.def.tune;
    if (!t) continue;
    const from = Number(c.def.params[t.param]);
    const fb = listFeedback("check_id = ? AND kind IN ('not_now','never') AND metric IS NOT NULL", c.id).filter((x) => (x.metric as number) >= from);
    if (fb.length < 3) continue;
    const top = Math.max(...fb.map((x) => x.metric as number));
    const to = round(Math.floor(round(top / t.step)) * t.step + t.step);
    if (!(to > from) || to > t.max) continue;
    const low = Math.min(...fb.map((x) => x.metric as number));
    const people = [...new Set(fb.map((x) => x.user_id))];
    const names = (l: Lang) => people.map((p) => (personName(p, l) || p).split(' ')[0]).join(l === 'ar' ? ' و' : ' and ');
    const range = low === top ? `${top}×` : `${low}×–${top}×`;
    const latest = listFindings('check_id = ? AND metric IS NOT NULL', c.id)[0];
    const m = latest?.metric;
    out.push({
      checkId: c.id,
      name: c.def.name,
      desk: c.desk_id,
      param: t.param,
      from,
      to,
      count: fb.length,
      because: {
        en: `${names('en')} said “Not now” or “Never” ${fb.length} times to alerts at ${range}`,
        ar: `ردّ ${names('ar')} بـ«ليس الآن» أو «أبدًا» ${fb.length} مرات على تنبيهات عند ${range}`,
      },
      note:
        m == null
          ? { en: `Sullam would speak up at ${to}× instead of ${from}×.`, ar: `سينبّه سُلّم عند ${to}× بدلًا من ${from}×.` }
          : m >= to
            ? { en: `At ${to}× it still catches this week's ${m}×.`, ar: `عند ${to}× يبقى تنبيه هذا الأسبوع (${m}×) قائمًا.` }
            : { en: `At ${to}× this week's ${m}× would have stayed quiet.`, ar: `عند ${to}× كان تنبيه هذا الأسبوع (${m}×) سيبقى صامتًا.` },
    });
  }
  return out;
}

// ---- "Needs you" ------------------------------------------------------------------------------
/** Proposals and drafts waiting on this person. Stale sign-offs are left out: the desk already lists the review. */
export function attentionItems(user: User): AttentionItem[] {
  return visibleFindings(user, "status = 'open' AND stage IN ('proposed','drafted') AND kind != 'stale_review'").map((f) => {
    const label = f.action?.label;
    const drafted = f.stage === 'drafted';
    return {
      id: `fnd-${f.id}`,
      kind: 'proactive',
      title: f.title.en,
      titleAr: f.title.ar,
      detail: drafted ? 'Sullam drafted it; approve to queue it. Nothing is sent on its own.' : label ? `Sullam suggests: ${label.en}` : f.why.en,
      detailAr: drafted ? 'صاغها سُلّم؛ اعتمدها لوضعها في قائمة الإرسال. لا يُرسل شيء تلقائيًا.' : label ? `يقترح سُلّم: ${label.ar}` : f.why.ar,
      href: '#/',
      at: f.created_at,
      deskId: f.desk_id,
      from: 'Sullam',
      fromAr: 'سُلّم',
    };
  });
}
