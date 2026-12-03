// The bridge the Sullam desktop app (Electron) puts on window. In a normal browser it is absent and
// every helper here falls back to the plain web behaviour, so pages never branch on it themselves.
import { navigate } from './router.tsx';

export interface SullamDesktop {
  platform: string;
  mode: 'local' | 'remote' | 'welcome';
  version: string;
  setBadge(count: number): void;
  notify(n: { id?: string; title: string; body?: string; href?: string }): void;
  /** Takes away a banner that is still showing (answered elsewhere); null takes away all of Sullam's. Older apps lack it. */
  closeNotice?(id: string | null): void;
  setTheme(theme: 'light' | 'dark' | 'system'): void;
  openExternal(url: string): void;
  onNavigate(fn: (to: string) => void): () => void;
  chooseServer(): void;
  /** The system folder picker; the folder's path, or null when the person cancelled. */
  pickFolder?(words: { title: string; button: string }): Promise<string | null>;
  /** Shows a file or folder in Finder. */
  reveal?(path: string): void;
  /** Called when a file the page downloaded (Save as…) has been saved; returns a function that stops listening. */
  onDownloaded?(fn: (d: { path: string; name: string }) => void): () => void;
  /** The page's language and kind of workspace, so the app's menus and menu-bar icon follow (stage 9D). */
  setUi?(p: { lang: 'en' | 'ar'; personal: boolean }): void;
  /** Which of the app's windows this page is in: the main one, or the small quick-ask box. */
  window?: 'main' | 'quick';
  /** Settings → General: the quick-ask shortcut, kept by the desktop app (desktop.json). */
  quickAsk?: { get(): Promise<QuickAskState>; set(p: Partial<Pick<QuickAskState, 'enabled' | 'shortcut'>>): Promise<QuickAskState> };
  /** Settings → Phone: the switch for phone access, kept by the desktop app, and what Tailscale reports. */
  phone?: { get(): Promise<PhoneAccess>; set(p: { enabled: boolean }): Promise<PhoneAccess>; onChange(fn: (s: PhoneAccess) => void): () => void };
  /** What macOS allows Sullam (stage 10). Older apps lack it. */
  privacy?: { get(): Promise<PrivacyState | null>; ask(what: 'microphone'): Promise<PrivacyState | null>; open(what: 'microphone' | 'automation'): void; reset(what: 'microphone'): Promise<PrivacyState | null> };
  /** The quick-ask window only: put it away, open the main window on a page, or stay up while a file picker has the focus. */
  quick?: { hide(): void; open(to: string): void; hold(on: boolean): void; /** Words from a sullam://ask link, for the box (stage 8E). */ onFill?(fn: (text: string) => void): () => void };
}
/**
 * Phone access as the desktop app sees it. state: 'off' (switched off), 'on' (the phone can reach this
 * computer at url), or why it is not on yet: 'no-tailscale', 'stopped', 'signed-out', 'no-https'
 * (link opens the page that enables it), 'port-busy', 'remote' (this window shows another server), 'error'.
 */
export interface PhoneAccess {
  enabled: boolean;
  state: 'off' | 'on' | 'no-tailscale' | 'stopped' | 'signed-out' | 'no-https' | 'port-busy' | 'remote' | 'error';
  host: string | null;
  url: string | null;
  link: string | null;
  message: string | null;
}
/** macOS's answer for the microphone, and how the app is signed (an ad hoc signature is a new app to macOS after each update). */
export type MacAccess = 'granted' | 'not-determined' | 'denied' | 'restricted' | 'unknown';
export interface PrivacyState {
  platform: string;
  microphone: MacAccess;
  signing: { kind: 'adhoc' | 'certificate' | 'unsigned' | 'dev'; signer: string | null };
  canReset: boolean;
}
/** `registered` is false when another app already holds the shortcut. */
export interface QuickAskState {
  enabled: boolean;
  shortcut: string;
  registered: boolean;
}

export const desktop: SullamDesktop | undefined = typeof window !== 'undefined' ? (window as any).sullamDesktop : undefined;
export const isDesktop = !!desktop;
/** True in the small quick-ask box of the desktop app; its pages open in the main window. */
export const inQuick = desktop?.window === 'quick';
/** Opens a page of Sullam: here, or in the main window when this is the quick-ask box. */
export const openPage = (to: string) => (inQuick && desktop?.quick ? desktop.quick.open(to) : navigate(to));

/** Opens a page in the system browser (desktop) or a new tab (web). Only http(s) addresses. */
export function openOutside(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (desktop) desktop.openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

/** Marks the page so desktop.css can lay out the window chrome (traffic lights, drag strip, glass). */
export function markDesktop() {
  if (!desktop) return;
  const root = document.documentElement;
  root.classList.add('desktop', `desktop-${desktop.platform}`);
  // The quick-ask window has no frame and no page behind its box (shell/quick.css).
  if (desktop.window === 'quick') return void root.classList.add('quick-window');
  // Links that sullam:// or the menu ask for land as hash routes.
  desktop.onNavigate((to) => {
    if (to.startsWith('/')) location.hash = `#${to}`;
  });
}
