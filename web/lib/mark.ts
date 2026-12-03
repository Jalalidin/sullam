// The ladder (sullam): one geometry for the mark inside the app, the app icon and the favicon.
// Colours are not here: they come from web/lib/palette.ts, so the icon cannot drift from the app.
// scripts/gen-appicon.mts draws the icon files from this; web/ui/index.tsx draws the in-app mark.

/** The in-app mark on a 24-unit grid: four rungs, listed from the bottom up, strengthening as they climb. */
export const MARK = {
  box: 24,
  rung: { x: 4, width: 16, height: 2.4, rx: 1.2 },
  rungs: [
    { y: 17.2, opacity: 0.5 },
    { y: 12.6, opacity: 0.68 },
    { y: 8, opacity: 0.84 },
    { y: 3.4, opacity: 1 },
  ],
} as const;

/**
 * The app icon on its own tile, 824 units square: two rails and four rungs, listed from the top down.
 * The top rung is the spark; the others are white, fading as they go down. macOS sets the tile inside
 * a 1024 canvas with a margin and a shadow; iOS and the web scale it to the full square.
 */
export const ICON = {
  tile: 824,
  radius: 185,
  rail: { xs: [200, 584], y: 96, width: 40, height: 594, opacity: 0.28 },
  rung: { x: 232, width: 360, height: 54 },
  rungs: [
    { y: 173, opacity: 1 },
    { y: 297, opacity: 0.84 },
    { y: 421, opacity: 0.68 },
    { y: 545, opacity: 0.5 },
  ],
} as const;

/** The ladder at 16 and 32 pixels, on a 32-unit grid: no rails, four bars, top one the spark. */
export const COMPACT = {
  box: 32,
  bar: { x: 9, width: 14, height: 3, rx: 1.5 },
  bars: [
    { y: 7, opacity: 1 },
    { y: 12, opacity: 1 },
    { y: 17, opacity: 0.8 },
    { y: 22, opacity: 0.6 },
  ],
} as const;
