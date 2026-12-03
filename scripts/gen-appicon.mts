// Draws every app icon from one description: the ladder in web/lib/mark.ts and the colours in
// web/lib/palette.ts. Run: node --import tsx scripts/gen-appicon.mts   (npm run appicon)
//
// Writes the Mac icon (desktop/assets/icon.svg, icon.png, icon.icns), the browser tab icon
// (web/public/favicon.svg) and the icons a phone uses when Sullam is added to its Home Screen
// (web/public/apple-touch-icon.png, icon-192.png, icon-512.png, icon-maskable-512.png). When the
// iOS app's asset catalogue exists it fills its AppIcon set too.
// scripts/check-colors.mts fails npm test if the two SVG files are stale; the PNGs are committed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { COMPACT, ICON } from '../web/lib/mark.ts';
import { ICON_TILE, SPARK_GLOW } from '../web/lib/palette.ts';

const WHITE = '#ffffff';
const tileGradient = `<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ICON_TILE[0]}"/><stop offset="1" stop-color="${ICON_TILE[1]}"/></linearGradient>`;

type Paint = { spark: string; rest: string };
const COLOUR: Paint = { spark: SPARK_GLOW, rest: WHITE };
/** One colour only: what iOS tints, and what a monochrome slot needs. */
const GREY: Paint = { spark: WHITE, rest: WHITE };

/** Rails and rungs in the tile's own 824-unit space. */
function ladder(paint: Paint = COLOUR) {
  const { rail, rung, rungs } = ICON;
  const rails = rail.xs.map((x) => `<rect x="${x}" y="${rail.y}" width="${rail.width}" height="${rail.height}" rx="${rail.width / 2}" fill="${paint.rest}" opacity="${rail.opacity}"/>`);
  const bars = rungs.map((r, i) => `<rect x="${rung.x}" y="${r.y}" width="${rung.width}" height="${rung.height}" rx="${rung.height / 2}" fill="${i === 0 ? paint.spark : paint.rest}"${r.opacity < 1 ? ` opacity="${r.opacity}"` : ''}/>`);
  return [...rails, ...bars].join('');
}

const svg = (box: number, px: number, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${box} ${box}">${body}</svg>\n`;

/** macOS: the tile sits inside a 1024 canvas with the system's margin, a hairline edge so it holds on a dark Dock, and a soft shadow. */
export function macIconSvg(px = 1024) {
  const { tile, radius } = ICON;
  const m = (1024 - tile) / 2;
  return svg(
    1024,
    px,
    `<defs>${tileGradient}<filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter></defs>` +
      `<rect x="${m}" y="${m + 12}" width="${tile}" height="${tile}" rx="${radius}" fill="#000000" opacity="0.35" filter="url(#soft)"/>` +
      `<rect x="${m}" y="${m}" width="${tile}" height="${tile}" rx="${radius}" fill="url(#tile)"/>` +
      `<rect x="${m + 1}" y="${m + 1}" width="${tile - 2}" height="${tile - 2}" rx="${radius - 1}" fill="none" stroke="${WHITE}" stroke-opacity="0.08" stroke-width="2"/>` +
      `<g transform="translate(${m} ${m})">${ladder()}</g>`,
  );
}

/** iOS and the web: the same tile scaled to the full square. The system rounds the corners itself, so no margin, edge, shadow or transparency. */
export function squareIconSvg(px = 1024, opts: { scale?: number; background?: boolean; paint?: Paint } = {}) {
  const { scale = 1, background = true, paint = COLOUR } = opts;
  const k = (1024 / ICON.tile) * scale;
  const off = (1024 - ICON.tile * k) / 2;
  return svg(1024, px, `<defs>${tileGradient}</defs>${background ? '<rect width="1024" height="1024" fill="url(#tile)"/>' : ''}<g transform="translate(${off} ${off}) scale(${k})">${ladder(paint)}</g>`);
}

const compactBars = (paint: Paint = COLOUR) =>
  COMPACT.bars.map((b, i) => `<rect x="${COMPACT.bar.x}" y="${b.y}" width="${COMPACT.bar.width}" height="${COMPACT.bar.height}" rx="${COMPACT.bar.rx}" fill="${i === 0 ? paint.spark : paint.rest}"${b.opacity < 1 ? ` opacity="${b.opacity}"` : ''}/>`).join('');

/** The browser tab: the compact ladder on a full tile with rounded corners. */
export function faviconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs>${tileGradient}</defs><rect width="32" height="32" rx="8" fill="url(#tile)"/>${compactBars()}</svg>\n`;
}

/** The Mac icon at 16 and 32 pixels: the compact ladder on a tile with the same margin as the large one. */
function macCompactSvg(px: number) {
  return svg(32, px, `<defs>${tileGradient}</defs><rect x="3" y="3" width="26" height="26" rx="6" fill="url(#tile)"/><g transform="translate(3 3) scale(${26 / 32})">${compactBars()}</g>`);
}

/** At 16 pixels every bar and gap is exactly one pixel, or the ladder turns to a grey smudge. */
function macTinySvg() {
  const bars = COMPACT.bars.map((b, i) => `<rect x="5" y="${4 + i * 2}" width="6" height="1" fill="${i === 0 ? COLOUR.spark : COLOUR.rest}"${b.opacity < 1 ? ` opacity="${b.opacity}"` : ''}/>`).join('');
  return svg(16, 16, `<defs>${tileGradient}</defs><rect x="1" y="1" width="14" height="14" rx="3.5" fill="url(#tile)"/>${bars}`);
}

const png = (source: string, px: number) => sharp(Buffer.from(source)).resize(px, px).png({ compressionLevel: 9 }).toBuffer();
/** A Home Screen icon must be opaque: a transparent corner would show as black, or as white on some launchers. */
const opaquePng = (source: string, px: number) => sharp(Buffer.from(source)).resize(px, px).flatten({ background: ICON_TILE[1] }).png({ compressionLevel: 9 }).toBuffer();

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = (...p: string[]) => join(root, ...p);
  const wrote: string[] = [];
  const write = (file: string, data: string | Buffer) => {
    writeFileSync(file, data);
    wrote.push(file.slice(root.length));
  };

  // The Mac app.
  write(out('desktop/assets/icon.svg'), macIconSvg());
  write(out('desktop/assets/icon.png'), await png(macIconSvg(), 1024));
  if (process.platform === 'darwin') {
    const dir = mkdtempSync(join(tmpdir(), 'sullam-icon-'));
    const set = join(dir, 'icon.iconset');
    mkdirSync(set);
    for (const [name, px] of [
      ['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128],
      ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024],
    ] as const)
      writeFileSync(join(set, `icon_${name}.png`), await png(px === 16 ? macTinySvg() : px === 32 ? macCompactSvg(px) : macIconSvg(), px));
    execFileSync('iconutil', ['-c', 'icns', set, '-o', out('desktop/assets/icon.icns')]);
    rmSync(dir, { recursive: true, force: true });
    wrote.push('desktop/assets/icon.icns');
  } else console.warn('gen-appicon: icon.icns is only built on macOS (it needs iconutil); the other files were written.');

  // The browser tab and the Home Screen.
  write(out('web/public/favicon.svg'), faviconSvg());
  write(out('web/public/apple-touch-icon.png'), await opaquePng(squareIconSvg(), 180));
  write(out('web/public/icon-192.png'), await opaquePng(squareIconSvg(), 192));
  write(out('web/public/icon-512.png'), await opaquePng(squareIconSvg(), 512));
  // "Maskable": a launcher may crop to any shape, so the ladder keeps to the middle four-fifths.
  write(out('web/public/icon-maskable-512.png'), await opaquePng(squareIconSvg(1024, { scale: 0.8 }), 512));

  // The iOS app, once its asset catalogue exists (ios/ is created with the Xcode project).
  const catalogue = out('ios/Sullam/Assets.xcassets');
  if (existsSync(catalogue)) {
    const set = join(catalogue, 'AppIcon.appiconset');
    mkdirSync(set, { recursive: true });
    write(join(set, 'icon-1024.png'), await opaquePng(squareIconSvg(), 1024));
    // Dark: the ladder alone, the system supplies its own dark tile. Tinted: one colour for the system to tint.
    write(join(set, 'icon-1024-dark.png'), await png(squareIconSvg(1024, { background: false }), 1024));
    write(join(set, 'icon-1024-tinted.png'), await sharp(Buffer.from(squareIconSvg(1024, { paint: GREY }))).resize(1024, 1024).flatten({ background: '#000000' }).greyscale().png({ compressionLevel: 9 }).toBuffer());
    const image = (filename: string, appearance?: string) => ({ filename, idiom: 'universal', platform: 'ios', size: '1024x1024', ...(appearance ? { appearances: [{ appearance: 'luminosity', value: appearance }] } : {}) });
    write(join(set, 'Contents.json'), JSON.stringify({ images: [image('icon-1024.png'), image('icon-1024-dark.png', 'dark'), image('icon-1024-tinted.png', 'tinted')], info: { author: 'xcode', version: 1 } }, null, 2) + '\n');
  }

  console.log(`gen-appicon: wrote ${wrote.length} files\n  ${wrote.join('\n  ')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
