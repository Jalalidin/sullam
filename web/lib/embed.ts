// Sullam shown inside another system's page (see server/embed.ts). The host page tells the panel what
// the person has on screen; the first message of a conversation carries that context in plain sight.
import { useSyncExternalStore } from 'react';

export const EMBED = new URLSearchParams(location.search).get('embed') === '1';

export interface EmbedContext {
  system: string;
  label: string;
  detail: string;
}
let ctx: EmbedContext = { system: '', label: '', detail: '' };
const subs = new Set<() => void>();
let allowed: string[] | null = null;

export const embedContext = () => ctx;
export function useEmbedContext() {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => ctx,
  );
}
/** The note added to a first message: "(On screen in Leasing System: Contract LC-2026-0142)". */
export function contextNote() {
  if (!EMBED || !ctx.label) return '';
  return `\n\n(On screen${ctx.system ? ` in ${ctx.system}` : ''}: ${ctx.label}${ctx.detail ? ` · ${ctx.detail}` : ''})`;
}
export const closeEmbed = () => window.parent?.postMessage({ type: 'sullam:close' }, '*');

export function startEmbed() {
  if (!EMBED) return;
  document.documentElement.classList.add('embed');
  window.addEventListener('message', async (e) => {
    if (!e.data || e.data.type !== 'sullam:context') return;
    if (!allowed) {
      try {
        allowed = ((await (await fetch('/api/embed/config')).json()).origins as string[]) || [];
      } catch {
        allowed = [];
      }
    }
    if (!allowed.includes(e.origin)) return;
    const s = (v: unknown, n: number) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, n);
    ctx = { system: s(e.data.system, 80), label: s(e.data.label, 160), detail: s(e.data.detail, 400) };
    subs.forEach((f) => f());
  });
  window.parent?.postMessage({ type: 'sullam:ready' }, '*');
}
