// On a phone the on-screen keyboard covers the bottom of the page without telling the layout (iOS
// keeps the page its full height and scrolls it instead). This keeps the app exactly as tall as what
// can be seen, so the message box sits on top of the keyboard and the conversation stays above it.
//   --vvh       the visible height, in pixels (styles/phone.css sizes the app with it)
//   html.kb-open  the keyboard is up (the home bar's inset is dropped while it is)
// Only where a finger is the pointer; a computer's window is left alone.
import { useSyncExternalStore } from 'react';

/** Starts watching once; safe to call anywhere. */
export function watchViewport() {
  const vv = window.visualViewport;
  if (!vv || !window.matchMedia?.('(pointer: coarse)').matches) return;
  const root = document.documentElement;
  let frame = 0;
  // The page's height with no keyboard: the tallest seen at this width. Safari keeps the page this tall
  // while the keyboard is up, but a web view inside an app (the iPhone app, ios/) is made shorter with it,
  // so the page's own height cannot tell. Turning the phone changes the width and starts again.
  let full = 0;
  let width = 0;
  const apply = () => {
    frame = 0;
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      full = 0;
    }
    full = Math.max(full, window.innerHeight);
    root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    // A keyboard takes a third of the screen or more; a browser's own bars coming and going do not.
    root.classList.toggle('kb-open', full - vv.height > 120);
    // iOS scrolls the page to bring the field into view. The app already fits what is visible, so put it back.
    if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
  };
  const soon = () => {
    frame ||= requestAnimationFrame(apply);
  };
  vv.addEventListener('resize', soon);
  vv.addEventListener('scroll', soon);
  window.addEventListener('orientationchange', soon);
  apply();
}

/** True while a media query matches, kept up to date (e.g. the phone layout: '(max-width: 720px)'). */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (fn) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', fn);
      return () => m.removeEventListener('change', fn);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
/** The phone layout: one column, the message box at the bottom (styles/phone.css). */
export const useNarrow = () => useMedia('(max-width: 720px)');

/** How a scripted scroll moves: at once when the system asks for reduced motion, smoothly otherwise. Every
 *  scrollIntoView and scrollTo that may glide takes its behavior from here, so a later choice in Settings
 *  can follow it too (check-style part 8 fails on a smooth scroll written anywhere else). */
export function scrollBehavior(): ScrollBehavior {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}
