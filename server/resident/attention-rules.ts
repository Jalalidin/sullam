// The person's own rules for what reaches them, in their words (round 19). "Tell me at once about mail from
// my director", "Tell me less about newsletters". Kept verbatim and given to sorting (sort.ts) as written;
// code decides what each one may change: a loud rule may make an item "can't wait", a quiet one may lower
// it, and only a loud rule marked "even at night" may come through quiet hours (reach.ts).
//
// status: on (in use), proposed (offered by the weekly review or by work that read outside text: nothing
// changes until the person taps Apply), off. made_by: person (Settings or a chat), review, work.
import { all, get, now, registerMigration, run, uid } from '../db.ts';

registerMigration(
  '272_resident_rules',
  `
CREATE TABLE resident_rules (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, goal_id TEXT, text TEXT NOT NULL, effect TEXT NOT NULL,
  night INTEGER NOT NULL DEFAULT 0, made_by TEXT NOT NULL DEFAULT 'person', status TEXT NOT NULL DEFAULT 'on',
  why TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX resident_rules_user ON resident_rules(user_id, status);
`,
);

export type RuleEffect = 'loud' | 'quiet';
export type RuleStatus = 'on' | 'proposed' | 'off';
export interface RuleRow {
  id: string;
  user_id: string;
  goal_id: string | null;
  text: string;
  effect: RuleEffect;
  night: boolean;
  made_by: 'person' | 'review' | 'work';
  status: RuleStatus;
  /** For a proposal: why it is offered ("5 items from this sender were marked not useful"). */
  why: string | null;
  created_at: string;
  updated_at: string;
}
const row = (r: any): RuleRow => ({ ...r, night: !!r.night });

export const MAX_RULES = 40;
export class RuleError extends Error {}

export function readRule(b: any): { text: string; effect: RuleEffect; night: boolean; goalId: string | null } | string {
  const text = typeof b?.text === 'string' ? b.text.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (text.length < 3) return 'Say the rule in a few words.';
  if (b?.effect !== 'loud' && b?.effect !== 'quiet') return 'effect must be loud (tell me more) or quiet (tell me less).';
  // Only a rule that tells more can come through quiet hours.
  const night = b?.effect === 'loud' && !!b?.night;
  const goalId = typeof b?.goalId === 'string' && b.goalId ? b.goalId : null;
  return { text, effect: b.effect, night, goalId };
}

export function addRule(p: { userId: string; text: string; effect: RuleEffect; night?: boolean; goalId?: string | null; madeBy?: RuleRow['made_by']; status?: RuleStatus; why?: string | null }): RuleRow {
  const live = all<{ n: number }>("SELECT COUNT(*) AS n FROM resident_rules WHERE user_id = ? AND status != 'off'", p.userId)[0]?.n ?? 0;
  if (live >= MAX_RULES) throw new RuleError(`You have ${MAX_RULES} rules. Remove one first.`);
  // The same words again are the same rule: kept once.
  const same = get<any>("SELECT * FROM resident_rules WHERE user_id = ? AND lower(text) = lower(?) AND effect = ? AND IFNULL(goal_id, '') = IFNULL(?, '') AND status != 'off'", p.userId, p.text, p.effect, p.goalId ?? null);
  if (same) return row(same);
  const id = uid('rule_');
  const at = now();
  run(
    'INSERT INTO resident_rules (id, user_id, goal_id, text, effect, night, made_by, status, why, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    id,
    p.userId,
    p.goalId ?? null,
    p.text,
    p.effect,
    p.effect === 'loud' && p.night ? 1 : 0,
    p.madeBy ?? 'person',
    p.status ?? 'on',
    p.why ?? null,
    at,
    at,
  );
  return getRule(id)!;
}
export const getRule = (id: string) => {
  const r = get<any>('SELECT * FROM resident_rules WHERE id = ?', id);
  return r ? row(r) : undefined;
};
export const listRules = (userId: string, withOff = false) => all(`SELECT * FROM resident_rules WHERE user_id = ?${withOff ? '' : " AND status != 'off'"} ORDER BY created_at`, userId).map(row);
/** Rules in use for one goal's items: the person's rules for everything, and those for this goal. */
export const activeRules = (userId: string, goalId?: string | null) => all("SELECT * FROM resident_rules WHERE user_id = ? AND status = 'on' AND (goal_id IS NULL OR goal_id = ?) ORDER BY created_at", userId, goalId ?? '').map(row);
export function setRule(id: string, p: Partial<Pick<RuleRow, 'text' | 'effect' | 'night' | 'status' | 'goal_id'>>) {
  const r = getRule(id);
  if (!r) return undefined;
  const effect = p.effect ?? r.effect;
  run(
    'UPDATE resident_rules SET text = ?, effect = ?, night = ?, status = ?, goal_id = ?, updated_at = ? WHERE id = ?',
    p.text ?? r.text,
    effect,
    effect === 'loud' && (p.night ?? r.night) ? 1 : 0,
    p.status ?? r.status,
    p.goal_id !== undefined ? p.goal_id : r.goal_id,
    now(),
    id,
  );
  return getRule(id);
}
