// The call screen's captions (CallScreen.tsx): above the two lines of live words, one quiet line with what the
// other side said last, so both sides of the talk can be read, as in a captioned call.
import type { CallState } from './call.ts';

/** What each side said last in a call, and in what order: `youN` and `sullamN` grow each time that side's words change. */
export interface LastWords {
  you: string;
  sullam: string;
  youN: number;
  sullamN: number;
}

/** Whose words are the live line: what Sullam is saying, what you said, or the moment in words ("Listening").
 *  Listening that has lasted under a second (`settled` false) changes nothing, so the blip between Sullam's turn
 *  and the work it starts, or between your turns, does not flash; once it holds, after Sullam spoke, the screen
 *  says "Listening" with its words above. While Sullam works on your words they stay. */
export type CaptionSource = 'said' | 'heard' | 'state';
export function captionSource(status: CallState['status'], words: { said: string; heard: string }, last: LastWords, settled: boolean, prev: CaptionSource): CaptionSource {
  if (status === 'speaking' && words.said) return 'said';
  if (status === 'listening' && last.sullamN > last.youN) {
    if (settled) return 'state';
    if (prev === 'said' && last.sullam.trim()) return 'said';
    if (prev === 'heard' && words.heard) return 'heard';
    return 'state';
  }
  return words.heard ? 'heard' : 'state';
}

/** The line above the live words: what the other side said before them, so both sides of the talk can be read.
 *  Never something said after them (Sullam's "On it." while your question is still on screen). Between turns,
 *  with no live words, whatever was said last. */
export function earlierLine(who: 'sullam' | 'you' | 'state', last: LastWords): { text: string; who: 'sullam' | 'you' } | null {
  const you = last.you.trim() ? { text: last.you, who: 'you' as const } : null;
  const sullam = last.sullam.trim() ? { text: last.sullam, who: 'sullam' as const } : null;
  if (who === 'sullam') return you && last.youN < last.sullamN ? you : null;
  if (who === 'you') return sullam && last.sullamN < last.youN ? sullam : null;
  return last.youN > last.sullamN ? you || sullam : sullam || you;
}
