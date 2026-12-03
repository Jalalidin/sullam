// Sullam's presence in a call: a round black tile (the app icon, grown) with one of the looks drawn on
// it, moved every frame by the call's signal. The only frame loop in Sullam (docs/DESIGN_SYSTEM.md,
// rule 6): it runs only while the presence is on screen and the page is visible, and under reduced
// motion it shows one still picture per moment whose brightness alone follows the voice.
import { useEffect, useState, type CSSProperties } from 'react';
import { call } from '../call.ts';
import { createSignal, demoSource, liveSource, type Source } from '../signal.ts';
import { ladder } from './ladder.ts';
import { DEFAULT_LOOK, type Look, type PresenceVisual } from './types.ts';
import './presence.css';

/** Looks that need more than the page always has (a WebGL canvas, a face) are loaded when first shown. */
const loaders: Record<Look, () => Promise<() => PresenceVisual>> = {
  ladder: async () => ladder,
  ember: async () => (await import('./ember.ts')).ember,
  face: async () => (await import('./face.ts')).face,
};

/** The live call, read straight from its analysers. */
export const callSource = (): Source => liveSource(call.get, call.analysers);

export function Presence({ look = DEFAULT_LOOK, size, source, onTap, label, className }: { look?: Look; size: number; source?: 'call' | 'demo'; onTap?: () => void; label?: string; className?: string }) {
  // Held in state, not a ref: the tile is a button while it can be tapped and a plain element otherwise,
  // and when that swaps the look has to be drawn again on the new element.
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!el) return;
    let visual: PresenceVisual | null = null;
    let raf = 0;
    let last = 0;
    let gone = false;
    let onScreen = true;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const src: Promise<Source> = source === 'demo' ? import('./demo.ts').then((m) => demoSource(m.DEMO)) : Promise.resolve(callSource());
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // Small sizes, and anything that fails to load, fall back to the Ladder.
    const choose = size < 64 ? Promise.resolve(ladder) : loaders[look]().catch(() => ladder);
    void Promise.all([src, choose]).then(([s, make]) => {
      if (gone) return;
      const sig = createSignal(s);
      const mountWith = (m: () => PresenceVisual) => {
        visual?.unmount();
        visual = m();
        try {
          visual.mount(el, { size, dpr });
        } catch {
          visual = ladder();
          visual.mount(el, { size, dpr });
        }
      };
      mountWith(make);
      // A look that loses its drawing surface (WebGL taken away) carries on as the Ladder.
      el.addEventListener('presence-fallback', () => mountWith(ladder));
      let stillAt = 0;
      const tick = (now: number) => {
        raf = 0;
        if (gone) return;
        const dt = last ? (now - last) / 1000 : 1 / 60;
        last = now;
        const signal = sig.frame(dt);
        if (calm?.matches) {
          // At most three changes a second, and no movement.
          if (now - stillAt > 333) {
            stillAt = now;
            visual?.still(signal);
          }
        } else visual?.frame(signal);
        if (onScreen && document.visibilityState === 'visible') raf = requestAnimationFrame(tick);
      };
      const wake = () => {
        if (!raf && onScreen && document.visibilityState === 'visible' && !gone) {
          last = 0;
          raf = requestAnimationFrame(tick);
        }
      };
      const io = new IntersectionObserver((entries) => {
        onScreen = entries.some((e) => e.isIntersecting);
        wake();
      });
      io.observe(el);
      document.addEventListener('visibilitychange', wake);
      wake();
      cleanup = () => {
        io.disconnect();
        document.removeEventListener('visibilitychange', wake);
        sig.dispose();
      };
    });
    let cleanup = () => {};
    return () => {
      gone = true;
      if (raf) cancelAnimationFrame(raf);
      cleanup();
      visual?.unmount();
    };
  }, [el, look, size, source]);

  const style = { '--size': `${size}px` } as CSSProperties;
  return onTap ? (
    <button type="button" ref={setEl} className={`presence ${className || ''}`} style={style} onClick={onTap} aria-label={label} />
  ) : (
    <div ref={setEl} className={`presence ${className || ''}`} style={style} role="img" aria-label={label} aria-hidden={label ? undefined : true} />
  );
}
