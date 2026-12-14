// "Needs you": one list of everything waiting on a person, wherever it came from. The harness
// contributes approvals and questions; desks add reviews, lessons and ladder steps.
import type { User } from '../policy.ts';
import { principals } from '../policy.ts';
import { unreadCount } from '../notify.ts';
import { getUserById } from '../auth.ts';
import * as S from './store.ts';
import { clearedForCard } from './decisions.ts';
import { canManageGaps, openGapCount } from '../kb/gaps.ts';

export interface AttentionItem {
  id: string;
  kind: 'approval' | 'question' | 'review' | 'lesson' | 'rung' | 'gap' | string;
  title: string;
  titleAr?: string;
  detail?: string;
  detailAr?: string;
  href: string;
  at: string;
  deskId?: string | null;
  jobId?: string | null;
  from?: string; // who or what is asking
  fromAr?: string;
  risk?: string;
  count?: number; // a grouped item stands for this many things
  due?: string | null; // a deadline, e.g. a sign-off that escalates when it passes
}

type Source = (user: User) => AttentionItem[];
const sources = new Map<string, Source>();
export function registerAttentionSource(id: string, fn: Source) {
  sources.set(id, fn);
}

export function myApprovals(user: User) {
  const mine = principals(user);
  return S.listApprovals("status = 'pending'").filter((a) => mine.includes(a.assignee));
}

export function myQuestions(user: User) {
  return S.listQuestions("status = 'pending' AND job_id IN (SELECT id FROM jobs WHERE user_id = ?)", user.id);
}

/** The conversation for its owner; anyone else (an approver) opens the job itself, which they may see. */
function jobHref(jobId: string, viewer: User) {
  const j = S.getJob(jobId);
  return j?.thread_id && j.user_id === viewer.id ? `#/chat/${j.thread_id}` : `#/activity?job=${jobId}`;
}

export function needsYou(user: User): AttentionItem[] {
  const items: AttentionItem[] = [];
  // A card on work above the person's clearance is not theirs to act on: it waits for someone cleared for it.
  for (const a of myApprovals(user).filter((x) => clearedForCard(user, x))) {
    const j = S.getJob(a.job_id);
    const u = j ? getUserById(j.user_id) : undefined;
    const by = u?.name;
    items.push({ id: a.id, kind: 'approval', title: a.preview, titleAr: undefined, detail: a.reason, href: jobHref(a.job_id, user), at: a.created_at, deskId: a.desk_id, jobId: a.job_id, from: by && j?.user_id !== user.id ? by : undefined, fromAr: by && j?.user_id !== user.id ? u?.name_ar || by : undefined, risk: a.risk });
  }
  for (const q of myQuestions(user)) {
    items.push({ id: q.id, kind: 'question', title: q.question, detail: q.why || undefined, href: jobHref(q.job_id, user), at: q.created_at, jobId: q.job_id });
  }
  for (const [id, fn] of sources) {
    try {
      items.push(...fn(user));
    } catch (e) {
      console.warn('[attention]', id, (e as Error).message);
    }
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : -1));
}

export function activitySummary(user: User) {
  const items = needsYou(user);
  const n = (i: AttentionItem) => i.count || 1;
  const count = (k: string) => items.filter((i) => i.kind === k).reduce((a, i) => a + n(i), 0);
  const running = S.listJobs({ userId: user.id, status: ['queued', 'running', 'waiting'] }).length;
  return {
    counts: {
      needsYou: items.reduce((a, i) => a + n(i), 0),
      running,
      approvals: count('approval'),
      signoffs: count('signoff'),
      questions: count('question'),
      reviews: count('review'),
      lessons: count('lesson'),
      unread: unreadCount(user.id),
      libraryGaps: canManageGaps(user) ? openGapCount(user) : 0,
    },
    needsYou: items.slice(0, 50),
  };
}
