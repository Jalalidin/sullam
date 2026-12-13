// The guard decides, for each step Sullam would take on its own, whether it may go ahead (allow), must
// wait for a person (approve) or may not happen at all (deny). Order: emergency stop, initiative
// switched off (for the installation or the desk), the client's cap, Suggest mode, the check's autonomy
// and mode, then "always do this" grants. Grants never lift the cap or Suggest mode.
import { getSetting } from '../db.ts';
import { deskOn } from '../initiative.ts';
import { RUNG_LABEL, rungRank, type Risk } from '../policy.ts';
import { personName } from '../modules/registry.ts';
import { shortDate, dubaiDate } from './dates.ts';
import { listGrants } from './store.ts';
import { ACTION_RISK, type Bi, type CheckDef, type GuardResult, type Settings } from './types.ts';

const RISK_RANK: Record<Risk, number> = { read: 0, own: 0, draft: 1, write: 2, external: 3 };
const CAP_RANK: Record<Settings['cap'], number> = { suggest: 0, draft: 1 };

const out = (decision: GuardResult['decision'], step: GuardResult['step'], risk: Risk, by: GuardResult['by'], reason: Bi): GuardResult => ({ decision, step, risk, by, reason });

export function stopActive() {
  return !!getSetting<{ active: boolean }>('emergency_stop', { active: false })?.active;
}

function capReason(risk: Risk, s: Settings): Bi {
  if (risk === 'external') return s.capNote;
  if (risk === 'write') return { en: 'Changing a record on its own is off for this installation; a person confirms', ar: 'لا يغيّر سُلّم السجلات بنفسه في هذا التثبيت؛ يؤكد ذلك شخص' };
  return { en: 'In this installation Sullam suggests and a person approves each draft', ar: 'في هذا التثبيت يقترح سُلّم ويعتمد شخص كل مسودة' };
}

/** Decides one step for a check. `step: 'send'` is the external step after a draft. */
export function guard(def: CheckDef, s: Settings, step: 'act' | 'send' = 'act'): GuardResult {
  const risk: Risk = step === 'send' ? 'external' : def.action ? ACTION_RISK[def.action.type] : 'read';
  if (stopActive() && risk !== 'read') return out('deny', step, risk, 'stop', { en: 'Emergency stop is on, so Sullam only reads and reports', ar: 'إيقاف الطوارئ مفعّل، فيكتفي سُلّم بالقراءة والإبلاغ' });
  if (s.mode === 'off' && risk !== 'read') return out('deny', step, risk, 'off', { en: 'Proactive help is off for this installation', ar: 'المساعدة الاستباقية متوقفة في هذا التثبيت' });
  if (!deskOn(def.desk) && risk !== 'read') return out('deny', step, risk, 'off', { en: 'Proactive help is off for this desk', ar: 'المساعدة الاستباقية متوقفة لهذا المكتب' });
  if (risk === 'read') return out('allow', step, risk, 'ladder', { en: 'Opening it only reads', ar: 'الفتح قراءة فقط' });
  if (RISK_RANK[risk] > CAP_RANK[s.cap]) return out('approve', step, risk, 'cap', capReason(risk, s));
  if (s.mode === 'suggest') return out('approve', step, risk, 'initiative', { en: 'Suggest mode: Sullam proposes and a person says yes to each step', ar: 'وضع الاقتراح: يقترح سُلّم ويوافق شخص على كل خطوة' });

  // Within the cap: the check's own autonomy (Trust Ladder rung) and mode.
  const rung = def.autonomy;
  let res: GuardResult;
  if (rung === 'watch') res = out('approve', step, risk, 'ladder', { en: 'At Watch, Sullam only tells you; you decide', ar: 'في مستوى المراقبة يكتفي سُلّم بالتنبيه، والقرار لك' });
  else if (risk === 'draft' && rungRank(rung) < rungRank('draft')) res = out('approve', step, risk, 'ladder', { en: `At ${RUNG_LABEL[rung].en}, Sullam asks before it drafts`, ar: `في مستوى ${RUNG_LABEL[rung].ar} يستأذن سُلّم قبل الصياغة` });
  else if (risk !== 'draft' && rungRank(rung) < rungRank('act')) res = out('approve', step, risk, 'ladder', { en: `At ${RUNG_LABEL[rung].en}, a person approves this first`, ar: `في مستوى ${RUNG_LABEL[rung].ar} يعتمد شخص هذا أولًا` });
  else if (def.mode !== 'do') res = out('approve', step, risk, 'mode', { en: 'This watch is set to ask before it acts', ar: 'هذه المراقبة مضبوطة على الاستئذان قبل التنفيذ' });
  else res = out('allow', step, risk, 'ladder', risk === 'draft' ? { en: 'Drafting is allowed at the Draft rung; nothing leaves without a person', ar: 'الصياغة مسموحة في مستوى المسودة؛ ولا يخرج شيء دون موافقة شخص' } : { en: `Allowed at ${RUNG_LABEL[rung].en}`, ar: `مسموح في مستوى ${RUNG_LABEL[rung].ar}` });

  // A standing "always do this" from a person lifts a hold, never past the cap.
  if (res.decision === 'approve') {
    const g = listGrants('check_id = ? AND risk = ?', def.id, risk)[0];
    if (g) {
      const day = dubaiDate(g.created_at);
      return out('allow', step, risk, 'grant', { en: `${personName(g.user_id, 'en') || g.user_id} chose “Always do this” on ${shortDate(day, 'en')}`, ar: `اختار ${personName(g.user_id, 'ar') || g.user_id} «افعل ذلك دائمًا» في ${shortDate(day, 'ar')}` });
    }
  }
  return res;
}

/** The act step, plus what would follow it, for showing on a card. */
export function guardFor(def: CheckDef, s: Settings): GuardResult | null {
  if (!def.action) return null;
  const g = guard(def, s, 'act');
  return def.action.type === 'draft_message' ? { ...g, next: guard(def, s, 'send') } : g;
}
