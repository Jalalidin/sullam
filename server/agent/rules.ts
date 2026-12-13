// What "Act and report" changes, in one place. At that level, chosen by the person for their own work
// (server/agent/level.ts), Sullam acts without asking them; these rules say which steps the second check
// (server/agent/reviewer.ts) looks at first, and which stay the person's own at every level.
//
//   reading                                   runs (as at every level)
//   a change inside the person's own space    runs
//   anything that reaches outside             the second check (reachesOutside below: what is marked so, and
//                                             any change made through a connector, a connected system, an
//                                             outside agent, or a script inside an app)
//   what policy sends to a person every time  the second check, except PERSON_ONLY
//   an address nobody named, after outside text   the second check
//   a tool with its own rule (ToolDef.asks)   the person, unless the tool says the check may decide (ToolDef.check)
//   the person's own "Always allow"           runs, as before
//   an organisation's "always ask" rule       the person; its "never" refuses
//   the emergency stop, a tool's own refusal  refuse
//   after three refusals running in one work  that work is back to asking the person for everything
//
// A level reached another way (a desk promoted by its results) is not changed by any of this.
import type { Rung } from '../policy.ts';
import { actLevel } from './level.ts';
import type { Runtime } from './runtime.ts';
import type { ToolDef } from './tools.ts';

/** Removing for good stays the person's own decision at every level. */
export const PERSON_ONLY = new Set(['calendar_remove', 'reminder_remove']);

/**
 * What Sullam never does itself, at any level and even with an OK (round 19), and where each is enforced.
 * Settings → Permissions shows this list (GET /api/act/never), so what the person reads is what the code does.
 */
export const NEVER: { id: string; en: string; ar: string; where: string }[] = [
  { id: 'pay', en: 'Paying', ar: 'الدفع', where: 'server/browser/tools.ts (personDoes on a pay step); server/agent/decisions.ts refuses Approve; server/agent/toolrun.ts' },
  { id: 'human', en: 'Solving “are you human” checks', ar: 'حلّ اختبارات «هل أنت إنسان»', where: 'server/browser/tools.ts (humanCheck)' },
  { id: 'secrets', en: 'Typing passwords, codes and card numbers into a page', ar: 'كتابة كلمات المرور والرموز وأرقام البطاقات في صفحة', where: 'server/browser/reading.ts marks the field; server/browser/tools.ts browser_type refuses it' },
  { id: 'admin', en: 'Running anything as an administrator', ar: 'تشغيل أي شيء بصلاحيات المسؤول', where: 'server/mac/command.ts (REFUSED, administrator privileges)' },
  { id: 'delete', en: 'Deleting for good', ar: 'الحذف النهائي', where: 'files go to the Trash (server/folders/tools.ts); PERSON_ONLY above' },
  { id: 'permissions', en: 'Changing Sullam’s own permissions', ar: 'تغيير أذونات سُلّم نفسه', where: 'server/phone/door.ts (MAC_ONLY, MAC_ONLY_TOOLS)' },
  { id: 'outbound', en: 'Sending a card number, a bank account, an ID number, a password or a key without showing you first', ar: 'إرسال رقم بطاقة أو حساب مصرفي أو رقم هوية أو كلمة مرور أو مفتاح دون أن يريك إياه أولًا', where: 'server/agent/outbound.ts; server/agent/toolrun.ts' },
];

// A change made through these lands somewhere that is not the person's own space on this computer.
const OUTSIDE_SOURCES = new Set<ToolDef['source']>(['mcp', 'system', 'agent']);
// A script inside an app can do whatever that app can, sending included.
const OUTSIDE_TOOLS = new Set(['mac_script']);
/** Whether a step leaves the person's own space, whatever its risk says. */
export const reachesOutside = (t: Pick<ToolDef, 'name' | 'risk' | 'source'>) => t.risk === 'external' || (t.risk === 'write' && (OUTSIDE_SOURCES.has(t.source) || OUTSIDE_TOOLS.has(t.name)));

/**
 * Whether "Also allow similar actions in this job" may cover a tool (round 19). Never for a step that sends
 * or reaches outside, or that policy asks about every time: one yes is one send, and the second check still
 * looks at every outside step. Never for a tool that decides per call (ToolDef.asks) either.
 */
export const similarCovers = (t: Pick<ToolDef, 'name' | 'risk' | 'source' | 'alwaysApprove' | 'asks'> | undefined) => !!t && !t.asks && !t.alwaysApprove && !reachesOutside(t);

/** Work whose "Act and report" came from the person's own level, not from a desk's record. */
export const underCheck = (rt: Pick<Runtime, 'rung' | 'desk'>) => rt.rung === 'act' && !rt.desk;

/**
 * The level one step is judged at. A person who lowered their level, or whose second check cannot run or
 * was paused, is back at Draft from the very next step, also in work that started at "Act and report".
 */
export const rungNow = (rt: Pick<Runtime, 'rung' | 'desk' | 'job'>): Rung => (underCheck(rt) && actLevel(rt.job.user_id) !== 'act' ? 'draft' : rt.rung);

/** Told to the model when the second check refused a step. */
export const refusedText = (reason: string) => `The second check refused this step${reason ? `: ${reason}` : '.'} Do not try to reach the same result another way. Carry on with the rest of the work, and list this in your report as not done.`;
