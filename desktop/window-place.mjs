// Where the main window opens: the size and place it had when it was last an ordinary window (not maximised,
// not full screen), maximised again if it was. A saved place is used only when the window's top, where it is
// dragged, would land on a display that is there now; after a monitor was unplugged or the displays were
// rearranged, the window opens centred on the main display instead. Never larger than the display it opens on.
// Only plain values here: scripts/desktop-check.mts runs this without Electron.

export const MIN_SIZE = { width: 1024, height: 680 };
export const DEFAULT_SIZE = { width: 1440, height: 900 };
/** The window's top row, and how much of it must be on one display's work area to be reachable. */
const TOP = 40;
const REACHABLE = { width: 200, height: 20 };

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const overlap = (a, b) => ({
  width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
  height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
});

/**
 * @param {{ bounds?: { x?: number, y?: number, width?: number, height?: number }, maximized?: boolean }} saved  from desktop.json
 * @param {{ x: number, y: number, width: number, height: number }[]} areas  the work areas of the displays there now, the main one first
 * @returns {{ x?: number, y?: number, width: number, height: number, maximized: boolean }}
 */
export function windowPlace(saved, areas) {
  const b = saved?.bounds || {};
  let width = Math.max(MIN_SIZE.width, num(b.width) && b.width > 0 ? Math.round(b.width) : DEFAULT_SIZE.width);
  let height = Math.max(MIN_SIZE.height, num(b.height) && b.height > 0 ? Math.round(b.height) : DEFAULT_SIZE.height);
  let area = areas[0] || null;
  let at = null;
  if (num(b.x) && num(b.y)) {
    const top = { x: Math.round(b.x), y: Math.round(b.y), width, height: TOP };
    let best = null;
    for (const a of areas) {
      const o = overlap(top, a);
      if (o.width >= Math.min(REACHABLE.width, width) && o.height >= REACHABLE.height && (!best || o.width > best.o.width)) best = { a, o };
    }
    if (best) {
      area = best.a;
      at = { x: top.x, y: top.y };
    }
  }
  if (area) {
    width = Math.min(width, Math.max(MIN_SIZE.width, area.width));
    height = Math.min(height, Math.max(MIN_SIZE.height, area.height));
  }
  return { ...(at || {}), width, height, maximized: saved?.maximized === true };
}
