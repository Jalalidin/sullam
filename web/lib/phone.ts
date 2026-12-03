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
}

export const phoneApp: SullamPhone | undefined = typeof window !== 'undefined' ? (window as any).sullamPhone : undefined;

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
