// Telling work something after the fact: a late answer to a question Sullam went on without, or a refused step
// the person allowed after all (routes.ts). One place, so the chat, the Agent page and a Telegram button do the same.
import { startJob } from './api.ts';
import { answerQuestion } from './harness.ts';
import { missionIdOfJob, missionLive } from './missions.ts';
import * as S from './store.ts';

/**
 * Tells the work in a conversation something after the fact. In a mission's own conversation nothing new is
 * started (a new piece of work there would carry no terms, no sites and no daily limit): the words are left in the
 * conversation, where the mission's next part reads them, and only while the mission still runs. `fixed`: the
 * words are Sullam's own, not the person's (never read as theirs by the second check or by memory).
 */
export async function tellWork(u: { id: string }, jobId: string | null, threadId: string, title: string, prompt: string, fixed: boolean): Promise<{ told: boolean; jobId: string | null }> {
  // A mission that has ended is still a mission: nothing is started in its conversation.
  const mission = missionIdOfJob(jobId);
  if (mission) {
    if (!missionLive(mission)) return { told: false, jobId: null };
    S.addMessage({ threadId, role: 'user', content: prompt, meta: fixed ? { from: 'sullam' } : null });
    return { told: true, jobId: null };
  }
  try {
    const r = await startJob({ title, prompt, userId: u.id, threadId, origin: 'chat', whenBusy: 'steer', ...(fixed ? { fixedWords: true } : {}) });
    return { told: true, jobId: r.jobId };
  } catch {
    return { told: false, jobId: null };
  }
}

/**
 * Answers a question. An answer that comes after Sullam went on with its own (at "Act and report") reaches the
 * work as a message from the person, when it differs from what was assumed; `told` says whether it did.
 */
export async function answerAndTell(u: { id: string; locale?: string | null }, id: string, answer: string, applySimilar = false) {
  const q = S.getQuestion(id);
  const r = answerQuestion(u as any, id, answer, applySimilar);
  if ('error' in r) return r;
  const late = 'late' in r ? r.late : null;
  let told = false;
  if (late?.changed && late.threadId) {
    const prompt = u.locale === 'ar' ? `جوابي عن سؤالك السابق: «${answer}». لقد افترضتَ غير ذلك، فعدّل العمل على هذا الأساس.` : `My answer to your earlier question is “${answer}”. You assumed otherwise: adjust the work to this.`;
    told = (await tellWork(u, q?.job_id ?? null, late.threadId, late.title, prompt, false)).told;
  }
  return { question: r.question, ...(late ? { told } : {}) };
}
