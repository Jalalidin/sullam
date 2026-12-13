// What a lock screen, a Telegram chat or the Mac's banner may show of a notification (round 19). With the
// person's "Hide details", or for work at confidential or above, every channel shows the same fixed line
// that says what kind of thing it is and nothing more. The bell inside Sullam always shows it in full.
// Registered with server/notify.ts (setPreviewRule); push, Telegram and the Mac banner all ask previewFor.
import { getUserById } from '../auth.ts';
import { classRank } from '../config.ts';
import type { NoticeRow, Preview } from '../notify.ts';
import * as A from '../agent/store.ts';
import { getPrefs } from './prefs.ts';

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const T = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);

/** A line that says what kind of thing it is and nothing more, for a screen that should not tell. */
export function fixedLine(n: Pick<NoticeRow, 'user_id' | 'kind'>) {
  const u = n.user_id;
  switch (n.kind) {
    case 'approval':
      return T(u, 'Needs your OK', 'يحتاج موافقتك');
    case 'question':
      return T(u, 'A question for you', 'سؤال لك');
    case 'agent.long':
      return T(u, 'Long work needs you', 'عمل طويل يحتاجك');
    case 'reminder':
      return T(u, 'A reminder', 'تذكير');
    case 'agent.report':
    case 'job.done':
      return T(u, 'A report is ready', 'تقرير جاهز');
    case 'job.failed':
      return T(u, 'Something did not finish', 'لم يكتمل أمر ما');
    default:
      return T(u, 'Something new in Sullam', 'جديد في سُلّم');
  }
}

/** Whether this notification's words stay inside Sullam: the person hides details, or the work is confidential. */
export function hiddenFor(n: Pick<NoticeRow, 'user_id' | 'data'>) {
  if (getPrefs(n.user_id).hideDetails) return true;
  const job = n.data?.jobId ? A.getJob(n.data.jobId) : undefined;
  return !!job && classRank(job.data_class as any) >= classRank('confidential');
}

export function preview(n: NoticeRow): Preview {
  if (hiddenFor(n)) return { title: 'Sullam', body: fixedLine(n), hidden: true };
  return { title: n.title, body: n.body ?? '', hidden: false };
}
