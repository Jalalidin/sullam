// The right-hand panel beside the page. It has up to three tabs: the work behind an answer (plan,
// steps, approvals, proof), a side chat about the conversation on screen, and that conversation's
// files and sources. openJob(id) opens it on the work from anywhere; the last two tabs exist only
// while a conversation is on screen (the chat page says which with setDockThread).
import { useSyncExternalStore } from 'react';

export type DockTab = 'work' | 'side' | 'files';
export interface DockState {
  open: boolean;
  tab: DockTab;
  /** The job the Work tab shows. */
  jobId: string | null;
  /** The conversation on screen, when there is one. */
  threadId: string | null;
  /** The side chat that is open in the Side chat tab; null shows the list and a box for a new one. */
  sideId: string | null;
}

let dock: DockState = { open: false, tab: 'work', jobId: null, threadId: null, sideId: null };
const subs = new Set<() => void>();
function setDock(patch: Partial<DockState>) {
  const next = { ...dock, ...patch };
  if ((Object.keys(next) as (keyof DockState)[]).every((k) => next[k] === dock[k])) return;
  dock = next;
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

export function useDock(): DockState {
  return useSyncExternalStore(subscribe, () => dock);
}
/** Opens the panel on a tab. Side chat and Files need a conversation on screen. */
export function openDock(tab: DockTab, patch: Partial<Pick<DockState, 'jobId' | 'sideId'>> = {}) {
  setDock({ open: true, tab: tab !== 'work' && !dock.threadId ? 'work' : tab, ...patch });
}
export const closeDock = () => setDock({ open: false });
/** The chat page on screen names its conversation, so the panel can offer Side chat and Files for it. */
export function setDockThread(threadId: string) {
  if (dock.threadId !== threadId) setDock({ threadId, sideId: null });
}
/** The chat page left the screen. Called a moment later, so moving between two chats keeps the panel open. */
export function releaseDockThread(threadId: string) {
  if (dock.threadId !== threadId) return;
  // Side chat and Files belong to the conversation, so they close with it; an open job stays on show.
  setDock({ threadId: null, sideId: null, ...(dock.tab === 'work' ? {} : { tab: 'work' as const, open: false }) });
}

/** Opens the panel on the work behind an answer; null closes the panel. */
export function openJob(jobId: string | null) {
  if (jobId) setDock({ open: true, tab: 'work', jobId });
  else closeDock();
}
export const closeJob = closeDock;
/** The job on show in the panel, or null while the panel is closed or on another tab. */
export function useOpenJob() {
  return useSyncExternalStore(subscribe, () => (dock.open && dock.tab === 'work' ? dock.jobId : null));
}

// The waiting cards (a step to OK, a question) the chat on screen is showing right now, by the work they
// belong to. The Work tab beside that chat leaves those cards to it and says so in one line, so nothing is
// asked twice (agent/JobPanel.tsx). A card the chat does not show stays in the Work tab.
const chatAsks = new Map<string, string[]>();
/** One word for a waiting card, the same in the chat and in the Work tab. */
export const askKey = (kind: 'approval' | 'question', id: string) => `${kind}:${id}`;
/** The chat shows these waiting cards of this work (`keys`: their askKey words, a space between). Call what it returns when it stops showing them. */
export function showAsksInChat(jobId: string, keys: string) {
  chatAsks.set(jobId, [...(chatAsks.get(jobId) || []), keys]);
  subs.forEach((f) => f());
  return () => {
    const rest = [...(chatAsks.get(jobId) || [])];
    const i = rest.indexOf(keys);
    if (i >= 0) rest.splice(i, 1);
    if (rest.length) chatAsks.set(jobId, rest);
    else chatAsks.delete(jobId);
    subs.forEach((f) => f());
  };
}
/** The waiting cards of this work that the chat on screen shows: their askKey words, a space between. Empty when it shows none. */
export function useAsksInChat(jobId: string | null) {
  return useSyncExternalStore(subscribe, () => (jobId ? (chatAsks.get(jobId) || []).join(' ') : ''));
}

// Command palette open state.
let paletteOpen = false;
const psubs = new Set<() => void>();
export function setPalette(open: boolean) {
  paletteOpen = open;
  psubs.forEach((f) => f());
}
export function usePalette() {
  return useSyncExternalStore(
    (f) => {
      psubs.add(f);
      return () => psubs.delete(f);
    },
    () => paletteOpen,
  );
}

// The sidebar as a drawer: on a narrow window, and on pages that take the whole width.
let sideOpen = false;
const ssubs = new Set<() => void>();
export function setSideOpen(open: boolean) {
  sideOpen = open;
  ssubs.forEach((f) => f());
}
export function useSideOpen() {
  return useSyncExternalStore(
    (f) => {
      ssubs.add(f);
      return () => ssubs.delete(f);
    },
    () => sideOpen,
  );
}

// Sullam's presence panel (the name at the top of the sidebar, or the briefing's "Activity" button).
let presenceOpen = false;
const prsubs = new Set<() => void>();
export function setPresence(open: boolean) {
  presenceOpen = open;
  prsubs.forEach((f) => f());
}
export function usePresence() {
  return useSyncExternalStore(
    (f) => {
      prsubs.add(f);
      return () => prsubs.delete(f);
    },
    () => presenceOpen,
  );
}

// Desktop sidebar collapsed (⌘\ or the sidebar button), remembered on this device like the ChatGPT
// and Claude apps. On narrow screens the same toggle opens and closes the drawer instead.
const SIDE_KEY = 'sullam.side';
let sideCollapsed = (() => {
  try {
    return localStorage.getItem(SIDE_KEY) === 'collapsed';
  } catch {
    return false;
  }
})();
const scsubs = new Set<() => void>();
export function setSideCollapsed(v: boolean) {
  sideCollapsed = v;
  try {
    localStorage.setItem(SIDE_KEY, v ? 'collapsed' : 'open');
  } catch {
    /* private mode */
  }
  scsubs.forEach((f) => f());
}
// A page that needs the whole width (a document reader) shows the sidebar as a drawer at any width.
let sideDrawer = false;
export function setSideDrawer(v: boolean) {
  sideDrawer = v;
}
export function toggleSide() {
  if (sideDrawer || window.matchMedia('(max-width: 980px)').matches) setSideOpen(!sideOpen);
  else setSideCollapsed(!sideCollapsed);
}
export function useSideCollapsed() {
  return useSyncExternalStore(
    (f) => {
      scsubs.add(f);
      return () => scsubs.delete(f);
    },
    () => sideCollapsed,
  );
}
