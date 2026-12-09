// What this workspace has that one tap switches on (server/agent/ready.ts): Sullam's own browser, commands
// and the screen on this Mac, and the Mac's own apps. First-run setup offers them as its last step, and
// "What Sullam can do" switches the browser on from its own row. Both go through this one hook.
import { useState } from 'react';
import { api, useApi } from '../lib/api.ts';
import { ApiError } from '../lib/errors.ts';

export interface Capability {
  id: string;
  name: { en: string; ar: string };
  /** What it adds, in English only: completes "Sullam could then …". */
  adds: string;
  on: boolean;
  /** Where the person finds it in Settings. */
  settings: string;
}
export interface ReadyView {
  capabilities: Capability[];
  /** This person may switch them on (the one person of a personal workspace, or an administrator). */
  canSwitch: boolean;
}

/**
 * The list, and a way to switch one on. `enabled` false asks the server nothing. `failed` keeps the failure
 * itself per capability, so the caller words it when shown and it follows a change of language.
 */
export function useReady(enabled = true) {
  const q = useApi<ReadyView>(enabled ? 'ready' : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, unknown>>({});
  /** Switches one on. True when it is on now; false leaves it off, with the reason under `failed[id]`. */
  const switchOn = async (id: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(id);
    setFailed(({ [id]: _was, ...rest }) => rest);
    try {
      const r = await api<ReadyView>(`ready/${id}`, { method: 'POST' });
      q.setData({ capabilities: r.capabilities, canSwitch: r.canSwitch });
      return true;
    } catch (e) {
      // A refusal still carries the list as it is now.
      const d = e instanceof ApiError ? e.data : null;
      if (d && Array.isArray(d.capabilities)) q.setData({ capabilities: d.capabilities, canSwitch: !!d.canSwitch });
      setFailed((f) => ({ ...f, [id]: e ?? new Error() }));
      return false;
    } finally {
      setBusy(null);
    }
  };
  /** The list as it is now: what is already here, or one read when nothing is yet. Null when it cannot be read. */
  const read = async (): Promise<ReadyView | null> => {
    if (q.data) return q.data;
    try {
      const v = await api<ReadyView>('ready');
      q.setData(v);
      return v;
    } catch {
      return null;
    }
  };
  return { view: q.data ?? null, busy, failed, switchOn, read };
}
