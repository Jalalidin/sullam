// Chat or Work, in the desktop app only. Chat is a plain conversation with the model: Sullam answers from
// what it can read and changes nothing. Work is Sullam acting, on this Mac too: the sidebar adds the
// assistants, the tasks and the places work happens, and messages may lead to actions (each still asks
// first). On the web and the phone there are no tabs.
// Besides the tabs, each conversation has its own Chat or Work mode (0.11.0, server/agent/toolrun.ts chatTool),
// switched on Home and in the conversation's bar. A message from the Chat tab is answered only whatever that
// mode, so the Chat tab shows no mode switch; a conversation started there is a Chat one.
import { useSyncExternalStore } from 'react';
import { isDesktop } from '../lib/desktop.ts';

export type WorkMode = 'chat' | 'work';
const KEY = 'sullam.mode';
const subs = new Set<() => void>();
const read = (): WorkMode => (isDesktop && localStorage.getItem(KEY) === 'chat' ? 'chat' : 'work');
let mode: WorkMode = read();

export const getWorkMode = () => mode;
export function setWorkMode(m: WorkMode) {
  if (!isDesktop || m === mode) return;
  mode = m;
  localStorage.setItem(KEY, m);
  subs.forEach((f) => f());
}
// The quick-ask box is another window of the same app: it follows a change made in the main one.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || read() === mode) return;
    mode = read();
    subs.forEach((f) => f());
  });

export const useWorkMode = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    getWorkMode,
  );

/** Sent with a message (or a call) from the Chat tab: the server answers only, from what Sullam already holds. */
export const chatOnlyBody = (): { rung?: 'watch'; chatOnly?: true } => (mode === 'chat' ? { rung: 'watch', chatOnly: true } : {});

/** The places that belong to Work. Opening one switches to Work; switching to Chat leaves them. */
export const WORK_AREAS: ReadonlySet<string> = new Set(['agent', 'routines', 'activity', 'desks', 'apps']);
