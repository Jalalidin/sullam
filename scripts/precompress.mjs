// After `vite build`: writes .br and .gz copies of the web app's text files, so the server sends
// compressed files without compressing on every request. Usage: node scripts/precompress.mjs [dir]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2] || 'dist/web';
const TEXT = new Set(['.js', '.css', '.html', '.svg', '.json', '.map', '.txt', '.mjs', '.woff']);
let before = 0;
let after = 0;
let n = 0;
for (const f of fs.readdirSync(dir, { recursive: true })) {
  const p = path.join(dir, String(f));
  if (!fs.statSync(p).isFile() || !TEXT.has(path.extname(p)) || p.endsWith('.map')) continue;
  const raw = fs.readFileSync(p);
  if (raw.length < 1024) continue;
  const br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  const gz = zlib.gzipSync(raw, { level: 9 });
  // Only worth keeping when it saves at least a tenth.
  if (br.length < raw.length * 0.9) fs.writeFileSync(p + '.br', br);
  if (gz.length < raw.length * 0.9) fs.writeFileSync(p + '.gz', gz);
  before += raw.length;
  after += Math.min(raw.length, br.length);
  n++;
}
console.log(`precompressed ${n} files: ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB with brotli`);
