// Sample files a pack ships for walk-throughs (demo/files/…), offered as "Use the sample file" on an
// import or document check. Read only, and never outside the pack folder. When the sample data has moved
// to follow today, dates in a sample's text move with it; a sample picture with a drawing of the same name
// beside it (cheque-210001.png + cheque-210001.svg) is redrawn with its dates moved.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import YAML from 'yaml';
import { config } from './config.ts';
import { demoShiftDays, shiftDatesInText } from './seed/demo-dates.ts';

const TYPES: Record<string, string> = {
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function resolve(rel: string | undefined | null) {
  if (!rel) return null;
  try {
    const base = fs.realpathSync(config.packDir);
    const p = fs.realpathSync(path.resolve(base, rel));
    return p.startsWith(base + path.sep) && fs.statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

/** Days the pack's sample data has moved to follow today, so a sample statement matches the records. */
function sampleShift() {
  try {
    const f = path.join(config.packDir, 'pack.yaml');
    return fs.existsSync(f) ? demoShiftDays(YAML.parse(fs.readFileSync(f, 'utf8'))) : 0;
  } catch {
    return 0;
  }
}

const require = createRequire(import.meta.url);

/** The picture redrawn from its drawing with the dates moved, or null to keep the stored picture. */
async function redrawn(p: string, ext: string, days: number) {
  const drawing = p.slice(0, -ext.length) + '.svg';
  if (!days || !fs.existsSync(drawing)) return null;
  try {
    // The image library comes with the on-server models; without it the stored picture is used.
    const sharp = require('sharp');
    const svg = Buffer.from(shiftDatesInText(fs.readFileSync(drawing, 'utf8'), days), 'utf8');
    const img = sharp(svg, { limitInputPixels: 40_000_000 });
    return (await (ext === '.png' ? img.png() : img.jpeg({ quality: 92 })).toBuffer()) as Buffer;
  } catch {
    return null;
  }
}

export async function packSample(rel: string | undefined | null) {
  const p = resolve(rel);
  if (!p) return null;
  try {
    const ext = path.extname(p).toLowerCase();
    let buf: Buffer = fs.readFileSync(p);
    if (ext === '.csv' || ext === '.txt') {
      const days = sampleShift();
      if (days) buf = Buffer.from(shiftDatesInText(buf.toString('utf8'), days), 'utf8');
    } else if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
      buf = (await redrawn(p, ext, sampleShift())) ?? buf;
    }
    return { name: path.basename(p), type: TYPES[ext] || 'application/octet-stream', buf };
  } catch {
    return null;
  }
}

export const sampleName = (rel: string | undefined | null) => (resolve(rel) ? path.basename(rel!) : null);
