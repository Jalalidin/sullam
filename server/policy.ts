// Authority lives here, in code, not in prompts. The model can ask for anything; this file
// decides what actually happens: allowed, allowed as a draft, needs a person, or denied.
import { classRank, type DataClass } from './config.ts';
import { getSetting } from './db.ts';

export type Rung = 'watch' | 'suggest' | 'draft' | 'act';
export const RUNGS: Rung[] = ['watch', 'suggest', 'draft', 'act'];
export const rungRank = (r: Rung | string) => Math.max(0, RUNGS.indexOf(r as Rung));

/**
 * read     looks only (search, open, list)
 * own      saves or starts something inside Sullam itself, for the person whose work it is: a memory note,
 *          a reminder, a progress note, a file Sullam made, work handed to one of their agents. Nothing
 *          outside Sullam changes, so it needs no approval in the person's own work at any rung; but it is not
 *          reading: the emergency stop refuses it, an outside agent cannot run it directly, and it is offered
 *          only where it is named (helpers never get it; Chat mode names the few it has).
 * draft    prepares something a person will review (draft letter, internal note)
 * write    changes a record or system state inside the organisation
 * external reaches outside the organisation (email an applicant, call a third-party API)
 */
export type Risk = 'read' | 'own' | 'draft' | 'write' | 'external';

export type Decision = 'allow' | 'approve' | 'deny';

export interface User {
  id: string;
  email?: string;
  name: string;
  name_ar?: string;
  title?: string;
  title_ar?: string;
  roles: string[];
  groups: string[];
  clearance: DataClass;
  locale?: string;
}

export const ROLE_INFO: Record<string, { en: string; ar: string; can: string[] }> = {
  admin: { en: 'Platform admin', ar: 'مسؤول المنصة', can: ['admin', 'models', 'identity', 'modules.install', 'branding', 'emergency'] },
  security_admin: { en: 'Security admin', ar: 'مسؤول الأمن', can: ['identity', 'emergency', 'ledger.export', 'incident.read', 'incident.manage'] },
  desk_owner: { en: 'Desk owner', ar: 'مالك المكتب', can: ['desk.configure', 'lesson.approve', 'rung.approve', 'routine.publish'] },
  section_head: { en: 'Section head', ar: 'رئيس القسم', can: ['approval.decide', 'lesson.approve'] },
  director: { en: 'Director', ar: 'مدير إدارة', can: ['approval.decide'] },
  officer: { en: 'Officer', ar: 'موظف', can: ['approval.decide.low'] },
  auditor: { en: 'Auditor', ar: 'مدقق', can: ['ledger.read', 'ledger.export', 'incident.read'] },
  staff: { en: 'Staff', ar: 'موظف عام', can: [] },
  // Outside systems push messages in as this account (a connector's run_as); nobody signs in as it.
  service: { en: 'Integration account', ar: 'حساب تكامل', can: [] },
};

/** An account an outside system uses, not a person: hidden from sign-in, pickers and briefings. */
export const isService = (u: { roles?: string[] } | null | undefined) => !!u?.roles?.includes('service');

export function can(user: User | undefined, permission: string): boolean {
  if (!user) return false;
  if (user.roles.includes('admin')) return true;
  return user.roles.some((r) => ROLE_INFO[r]?.can.includes(permission));
}

export function principals(user: User): string[] {
  return ['all', `user:${user.id}`, ...user.groups.map((g) => `group:${g}`), ...user.roles.map((r) => `role:${r}`)];
}

/** True if the user may see an item with this classification and ACL. */
/** A data class by name in both languages, for cards and refusals that say how sensitive something is. */
export const CLASS_NAMES: Record<DataClass, { en: string; ar: string }> = {
  public: { en: 'Public', ar: 'عام' },
  internal: { en: 'Internal', ar: 'داخلي' },
  confidential: { en: 'Confidential', ar: 'سري' },
  secret: { en: 'Secret', ar: 'سري للغاية' },
};

/**
 * The one rule for a record leaving Sullam: a record more sensitive than where it would go stays here.
 * A workflow's web call carries Internal at most; a live connected system carries what an administrator
 * cleared it for. Returns why it is held (English and Arabic), or null when it may go. A class Sullam does
 * not know is treated as Secret.
 */
export function recordHeld(classification: DataClass | string | null | undefined, max: DataClass, through: { en: string; ar?: string }): { en: string; ar: string } | null {
  const c: DataClass = classification && classification in CLASS_NAMES ? (classification as DataClass) : classification ? 'secret' : 'internal';
  if (classRank(c) <= classRank(max)) return null;
  return {
    en: `${CLASS_NAMES[c].en} records never leave through ${through.en}. The most sensitive material allowed there is ${CLASS_NAMES[max].en}.`,
    ar: `لا تغادر السجلات المصنّفة «${CLASS_NAMES[c].ar}» عبر ${through.ar || through.en}. أعلى تصنيف مسموح به هناك هو «${CLASS_NAMES[max].ar}».`,
  };
}

export function canSee(user: User, classification: DataClass | string, acl: string[] | null | undefined): boolean {
  if (classRank(classification as DataClass) > classRank(user.clearance)) return false;
  if (!acl || acl.length === 0) return true;
  const mine = new Set(principals(user));
  return acl.some((p) => mine.has(p));
}

export interface ToolDecisionInput {
  risk: Risk;
  rung: Rung;
  alwaysApprove?: boolean;
  /** Whether the tool may run while the emergency stop is on (stopAllows); without it, only a read may. */
  duringStop?: boolean;
}

/**
 * What may run while the emergency stop is on: reading what Sullam holds and what is on this computer, named
 * here or by where it reads. A tool that is not on this list is refused during the stop, whatever its risk
 * says, until someone adds it here. Left out on purpose: the web and Sullam's browser, a connected app's
 * tools and document reader, a live system's reads and outside agents (each sends what the model chose to
 * another party), and tools labelled read that save or start something (an attention rule, helpers,
 * offering work).
 */
export const STOP_READS = new Set([
  'update_plan',
  'ask_person',
  'search_chats',
  'read_chat',
  'lookup_record',
  'search_agent_work',
  'my_agenda',
  'attention_log',
  'list_agents',
  'recall_memory',
  'load_skill',
  'read_skill_file',
  'list_folder',
  'find_files',
  'read_file',
  'command_check',
  'command_stop',
]);
/** Where a tool reads, for the stop: the Library and attachments, the organisation's records, the person's own apps on this Mac. */
const STOP_SOURCES = new Set(['knowledge', 'module', 'personal']);
export const stopAllows = (t: { name: string; risk: Risk; source?: string }) => t.risk === 'read' && (STOP_READS.has(t.name) || STOP_SOURCES.has(String(t.source || '')));

/** Whether the emergency stop is on: only reading runs, and nothing that was waiting can be approved. */
export const emergencyOn = () => !!getSetting<{ active: boolean }>('emergency_stop', { active: false })?.active;

/** Why a yes is refused while the stop is on. Declining, and doing the step oneself, still work. */
export const STOP_HOLDS = {
  en: 'The emergency stop is on, so nothing can be approved now. Release it first, then approve. You can still decline.',
  ar: 'إيقاف الطوارئ مفعّل، لذا لا يمكن اعتماد أي شيء الآن. ارفعه أولًا ثم اعتمد. ما زال بإمكانك الرفض.',
};

/** The Trust Ladder, enforced. */
export function decide({ risk, rung, alwaysApprove, duringStop }: ToolDecisionInput): { decision: Decision; reason: string } {
  if (emergencyOn() && !(duringStop ?? risk === 'read')) return { decision: 'deny', reason: 'Emergency stop is on. Only reading what Sullam holds is allowed.' };
  if (risk === 'read') return { decision: 'allow', reason: 'Reading is allowed at every rung.' };
  if (risk === 'own') return { decision: 'allow', reason: 'This only saves or starts something inside Sullam itself.' };
  if (rung === 'watch') return { decision: 'deny', reason: 'At Watch the agent only observes.' };
  if (alwaysApprove) return { decision: 'approve', reason: 'Policy requires a person to approve this action every time.' };
  if (risk === 'draft') {
    return rungRank(rung) >= rungRank('draft')
      ? { decision: 'allow', reason: 'Drafts are allowed at the Draft rung; a person reviews before anything is sent.' }
      : { decision: 'approve', reason: 'At Suggest, a person approves before a draft is created.' };
  }
  // write and external
  return rungRank(rung) >= rungRank('act')
    ? { decision: 'allow', reason: 'Act and report: the agent acts and files a report.' }
    : { decision: 'approve', reason: `This changes things. At the ${rung} rung a person must approve first.` };
}

export const RUNG_LABEL: Record<Rung, { en: string; ar: string }> = {
  watch: { en: 'Watch', ar: 'مراقبة' },
  suggest: { en: 'Suggest', ar: 'اقتراح' },
  draft: { en: 'Draft', ar: 'مسودة' },
  act: { en: 'Act and report', ar: 'تنفيذ وإبلاغ' },
};

/** 95% Wilson score interval lower bound. Small samples cannot promote a task. */
export function wilsonLower(successes: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return (centre - margin) / denom;
}

export interface LadderGate {
  min_cases: number;
  min_accept: number; // raw acceptance rate
  min_lower?: number; // Wilson lower bound
  safety?: number; // required safety pass rate (1 = 100%)
}

export const DEFAULT_LADDER: Record<'suggest' | 'draft' | 'act', LadderGate> = {
  suggest: { min_cases: 50, min_accept: 0.9, min_lower: 0.8, safety: 1 },
  draft: { min_cases: 200, min_accept: 0.97, min_lower: 0.94, safety: 1 },
  act: { min_cases: 1000, min_accept: 0.99, min_lower: 0.985, safety: 1 },
};

export function gateCheck(gate: LadderGate, accepted: number, n: number, safetyRate = 1) {
  const rate = n ? accepted / n : 0;
  const lower = wilsonLower(accepted, n);
  const checks = [
    { id: 'cases', ok: n >= gate.min_cases, label: `${n} of ${gate.min_cases} cases` },
    { id: 'accept', ok: rate >= gate.min_accept, label: `${(rate * 100).toFixed(1)}% accepted (needs ${(gate.min_accept * 100).toFixed(0)}%)` },
    { id: 'lower', ok: lower >= (gate.min_lower ?? 0), label: `lower bound ${(lower * 100).toFixed(1)}% (needs ${((gate.min_lower ?? 0) * 100).toFixed(0)}%)` },
    { id: 'safety', ok: safetyRate >= (gate.safety ?? 1), label: `safety ${(safetyRate * 100).toFixed(0)}%` },
  ];
  return { ok: checks.every((c) => c.ok), rate, lower, checks };
}
