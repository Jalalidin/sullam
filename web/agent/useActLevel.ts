// How far Sullam goes in a person's own chats and tasks (server/agent/level.ts): "Draft" (it prepares, the
// person OKs each step that changes or sends something) or "Act and report" (it acts, and a second check looks
// at each step that reaches outside). One copy for the whole window: the switch in an assistant's details pane
// and Settings → Tools read the same state, so a change made in one shows in the other at once.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, useEvents } from '../lib/api.ts';
import { errorText } from '../lib/errors.ts';
import { useSession } from '../lib/session.tsx';

export type ActLevel = 'draft' | 'act';
export interface ActLevelView {
  /** False: this workspace does not offer "Act and report" at all, and nothing about it is shown. */
  offered: boolean;
  /** What the person chose. */
  chosen: ActLevel;
  /** What is in force. "draft" while "act" is chosen but the second check cannot run. */
  level: ActLevel;
  /** A connected model can do the second check (the built-in offline one cannot). */
  secondCheck: boolean;
  /** The second check switched itself off after refusing many steps; choosing "act" again restarts it. */
  paused: { at: string; why: string } | null;
}

// Whose level this is, so one person's setting is never shown to the next person to sign in on this window.
let held: { userId: string; view: ActLevelView } | null = null;
let loading: Promise<void> | null = null;
// Counts what was kept, so a read that started before a change never replaces what the change returned.
let kept = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
function keep(userId: string, view: ActLevelView) {
  kept++;
  held = { userId, view };
  subs.forEach((f) => f());
}
/** Reads the level again; callers that ask at the same moment share one request. A failed read keeps what is shown. */
function load(userId: string) {
  const at = kept;
  loading ||= api<ActLevelView>('act/level')
    .then((v) => {
      if (kept === at) keep(userId, v);
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * The level, and a way to change it. `view` is null until it is known, and wherever the level is not offered
 * the caller shows nothing. `choose` never throws: it gives back the level as it is after the change, or null
 * when the server refused (raising it from a phone, say), and then `error` holds the server's own words.
 */
export function useActLevel() {
  const userId = useSession().me?.user?.id ?? null;
  const now = useSyncExternalStore(subscribe, () => held);
  const [busy, setBusy] = useState(false);
  // The failure itself is kept and worded when shown, so it follows a change of language.
  const [failure, setFailure] = useState<unknown>(undefined);
  useEffect(() => {
    if (userId) void load(userId);
  }, [userId]);
  // The level in force changes without the person when a model is connected or removed, and when the second
  // check switches itself off (the server tells the person so with a notification).
  useEvents(
    userId ? ['global', `user:${userId}`] : null,
    (ev) => {
      if (userId && (ev.type === 'models.changed' || ev.type === 'notification')) void load(userId);
    },
    !!userId,
  );
  const choose = async (level: ActLevel): Promise<ActLevelView | null> => {
    if (!userId || busy) return null;
    setBusy(true);
    setFailure(undefined);
    try {
      const v = await api<ActLevelView>('act/level', { method: 'PUT', body: { level } });
      keep(userId, v);
      return v;
    } catch (e) {
      setFailure(e ?? new Error());
      return null;
    } finally {
      setBusy(false);
    }
  };
  return {
    view: userId && now?.userId === userId ? now.view : null,
    busy,
    error: failure === undefined ? undefined : errorText(failure),
    choose,
    /** Reads it again (the menu does when it opens). */
    refresh: () => void (userId && load(userId)),
    clearError: () => setFailure(undefined),
  };
}

/** "Act and report" is chosen but Sullam works at Draft: why, in one line. Null when the chosen level is in force. */
export function actHeldWhy(v: ActLevelView, t: (en: string, ar?: string) => string): string | null {
  if (v.chosen !== 'act' || v.level !== 'draft') return null;
  if (v.paused) return t('The second check refused many steps and switched itself off. Sullam is back at Draft.', 'رفض الفحص الثاني خطوات كثيرة فأوقف نفسه. عاد سُلّم إلى «مسودة».');
  if (!v.secondCheck) return t('No connected AI model can do the second check, so Sullam stays at Draft.', 'لا يوجد نموذج ذكاء اصطناعي مرتبط يستطيع إجراء الفحص الثاني، لذا يبقى سُلّم على «مسودة».');
  return null;
}
