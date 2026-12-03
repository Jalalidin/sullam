// Sends a stored file to the browser: streamed from disk (never read whole into memory), with byte
// ranges so recordings can seek, and headers that stop a browser from running anything inside it.
import fs from 'node:fs';
import { Readable } from 'node:stream';

// Only these open in the browser; everything else downloads, whatever type the uploader claimed.
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|audio\/|video\/|text\/plain)/;

export function sendFile(req: Request, file: string, o: { type: string; name: string; inline: boolean; cache?: string }): Response {
  const size = fs.statSync(file).size;
  const inline = o.inline && INLINE_SAFE.test(o.type);
  const headers: Record<string, string> = {
    'content-type': inline || o.type.startsWith('text/') ? o.type : o.type || 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(o.name)}`,
    'x-content-type-options': 'nosniff',
    'cache-control': o.cache ?? 'private, max-age=300',
    'accept-ranges': 'bytes',
  };
  // Text is shown as text; if a browser were tricked into rendering it, it could still run nothing.
  if (o.type.startsWith('text/')) headers['content-security-policy'] = "default-src 'none'; sandbox";
  const m = req.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2]) && size) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
    headers['content-length'] = String(end - start + 1);
    return new Response(stream(file, start, end), { status: 206, headers });
  }
  headers['content-length'] = String(size);
  return new Response(size ? stream(file, 0, size - 1) : null, { headers });
}

const stream = (file: string, start: number, end: number) => Readable.toWeb(fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 })) as ReadableStream;
