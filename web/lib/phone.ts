// Sullam on the owner's phone: what kind of place this page is running in, and the small bridge the
// iPhone app puts on window (ios/, a thin native frame around this same page). On the Mac and in a
// plain browser the bridge is absent and every helper falls back, so pages never branch on it.

export interface SullamPhone {
  /** A short tap the person can feel: a light one for a choice, a firmer one when something finished or failed. */
  haptic?(kind: 'light' | 'success' | 'warning'): void;
  /** The number on the app's icon: things waiting for the person. */
  setBadge?(count: number): void;
  /** The system share sheet. */
  share?(item: { title?: string; text?: string; url?: string }): void;
  /** Opens a web address in Safari instead of inside the app. */
  openExternal?(url: string): void;
  /** A voice call started or ended: the app sets the phone's audio up for talking and keeps the screen awake. */
  call?(state: 'start' | 'end'): void;
  /** The page now listens for NATIVE_EVENT; the app sends what it was holding (a Talk tap, something shared). */
  ready?(): void;
}

export const phoneApp: SullamPhone | undefined = typeof window !== 'undefined' ? (window as any).sullamPhone : undefined;

/** Fired on the window by the iPhone app (ios/, docs/PHONE.md). Only the app sends it: listenToPhoneApp
 *  listens only where the app's bridge is there, so on the Mac and in a browser nothing acts on it. */
export const NATIVE_EVENT = 'sullam:native';
export interface SharedFile {
  name: string;
  type: string;
  /** The file's bytes, base64. */
  data: string;
}
export type NativeEvent =
  /** Talk to Sullam from the Action button, the Lock Screen, Control Center, Siri or a Shortcut: the call starts at once. */
  | { kind: 'talk' }
  /** "New chat with Sullam" and the like: a page of this app, as a path ("/?focus=1"). */
  | { kind: 'open'; path: string }
  /** Sent to Sullam from another app's share sheet: it waits in a new chat's box, nothing is sent by itself. */
  | { kind: 'share'; text?: string; url?: string; files?: SharedFile[] };

/** Listens for what the iPhone app sends and tells it the page is ready. Does nothing outside the app. */
export function listenToPhoneApp(on: (e: NativeEvent) => void) {
  if (!phoneApp) return () => {};
  const handler = (e: Event) => {
    const d = (e as CustomEvent<NativeEvent>).detail;
    if (d && typeof d === 'object') on(d);
  };
  window.addEventListener(NATIVE_EVENT, handler);
  phoneApp.ready?.();
  return () => window.removeEventListener(NATIVE_EVENT, handler);
}

/** A path inside this app, as the iPhone app may name one: never another site, never a script. */
export const safeAppPath = (p: unknown): p is string => typeof p === 'string' && p.length < 300 && /^\/(?![/\\])[\w\-./?=&%~+,:@]*$/.test(p);

/** What was shared into Sullam, waiting for Home's message box (Home takes it when it opens or is open). */
export interface SharedIn {
  text: string;
  files: File[];
}
export const SHARE_IN_EVENT = 'sullam:share-in';
let waiting: SharedIn | null = null;
export function offerShare(s: SharedIn) {
  waiting = s;
  window.dispatchEvent(new Event(SHARE_IN_EVENT));
}
export function takeShare(): SharedIn | null {
  const s = waiting;
  waiting = null;
  return s;
}

/** The shared files as File objects for the message box. A file that cannot be read is left out. */
export function sharedFiles(list: SharedFile[] = []): File[] {
  const out: File[] = [];
  for (const f of list.slice(0, 10)) {
    try {
      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      out.push(new File([bytes], String(f.name || 'file').slice(0, 120), { type: String(f.type || 'application/octet-stream') }));
    } catch {
      /* not base64: left out */
    }
  }
  return out;
}

/** Opened from the Home Screen (full screen, its own place) or inside the iPhone app, not in a browser tab. */
export function inApp() {
  if (phoneApp) return true;
  if (typeof window === 'undefined') return false;
  return (navigator as any).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
}

/** How this phone is using Sullam, for the list of paired phones on the Mac. */
export const phoneKind = (): 'native' | 'homescreen' | 'browser' => (phoneApp ? 'native' : inApp() ? 'homescreen' : 'browser');

/** A name for the list of paired phones. The browser says little about the device; the Mac shows when it was paired. */
export function phoneName() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  // An iPad says it is a Mac, but a Mac has no touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return 'Browser';
}

/** A light tap under the finger, where the phone can give one. Silent everywhere else. */
export const haptic = (kind: 'light' | 'success' | 'warning' = 'light') => phoneApp?.haptic?.(kind);
