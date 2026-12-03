// What this installation is: one person's own assistant, or a team's. Wording follows it: a person on
// their own has no "library owner" or "named approver" to be told about.
import { getSetting } from './db.ts';

export type WorkspaceKind = 'personal' | 'team';
export const workspaceKind = (): WorkspaceKind => (getSetting<{ kind?: string } | null>('workspace', null)?.kind === 'personal' ? 'personal' : 'team');
export const isPersonal = () => workspaceKind() === 'personal';

/**
 * The suggested questions and workflow ideas a pack ships, in the words of whoever uses this
 * installation: one person on their own reads "my documents", not "our documents".
 */
export function examples(): Record<string, any> {
  const ex = getSetting<Record<string, any>>('examples', {}) || {};
  if (!isPersonal()) return ex;
  const mine = (b: any): any =>
    b && typeof b === 'object'
      ? {
          ...b,
          ...(typeof b.en === 'string' ? { en: b.en.replace(/\bour\b/g, 'my').replace(/\bOur\b/g, 'My') } : {}),
          ...(typeof b.ar === 'string' ? { ar: b.ar.replace(/مستنداتنا/g, 'مستنداتي') } : {}),
          ...(b.short ? { short: mine(b.short) } : {}),
        }
      : b;
  return { ...ex, ask: (ex.ask || []).map(mine), routines: (ex.routines || []).map(mine) };
}
