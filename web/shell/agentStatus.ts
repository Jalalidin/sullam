// The agent's state in one look, for the sidebar link and the top of the Agent page. Refreshed when the
// agent's tickets or goals move, when a job changes, and when the emergency stop is switched.
import { useApi, useEvents } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import type { OrbState } from './Presence.tsx';

export type AgentState = 'working' | 'needs' | 'idle' | 'paused' | 'off';

export interface AgentStatus {
  state: AgentState;
  paused: boolean;
  off: boolean;
  working: number;
  queued: number;
  needsYou: number;
  goals: number;
  watching: number;
  next: { goalId: string; title: string; at: string } | null;
  current: string | null;
  /** Today's limit for Sullam's own work is reached (Settings → Usage). */
  ownPaused?: boolean;
}

export const agentEvent = (type: string) => type === 'agent.changed' || type === 'emergency.changed' || type.startsWith('job.') || type === 'notification';

export function useAgentStatus() {
  const { me } = useSession();
  const s = useApi<AgentStatus>(me?.user ? 'resident/status' : null);
  useEvents(['global', `user:${me?.user?.id}`], (ev) => {
    if (agentEvent(ev.type)) s.reload(true);
  });
  return s;
}

/** The orb's look for each state: it sweeps while it has goals to watch, breathes while working. */
export function orbFor(s: AgentStatus | undefined): OrbState {
  if (!s) return 'off';
  if (s.state === 'needs') return 'waiting';
  if (s.state === 'working') return 'working';
  if (s.off || s.paused) return 'off';
  return s.goals ? 'watching' : 'off';
}
