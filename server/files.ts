// Sends a stored file to the browser: streamed from disk (never read whole into memory), with byte
// ranges so recordings can seek, and headers that stop a browser from running anything inside it.
import fs from 'node:fs';
import { Readable } from 'node:stream';

// Only these open in the browser, each written exactly; everything else downloads as plain bytes.
const INLINE = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/flac',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

// Whatever the file holds, nothing in it runs and it reaches nothing: a browser that opens it as a page gets
// a document with no scripts, no forms and no origin of its own. Pictures, recordings and Chrome's PDF and
// picture viewers still show (their own inline styles and the file itself are allowed).
export const FILE_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

const TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]*$/;
/**
 * One type, written plainly: `type/subtype`, with at most a `charset`. A list (`audio/x,text/html`, where a
 * browser reads the last one), any other parameter or a stray character gives null.
 */
export function plainType(raw: string | null | undefined): string | null {
  const [type, ...params] = String(raw ?? '').toLowerCase().split(';').map((x) => x.trim());
  const [a, b, ...rest] = (type || '').split('/');
  if (rest.length || !a || !b || !TOKEN.test(a) || !TOKEN.test(b) || params.length > 1) return null;
  if (!params.length) return `${a}/${b}`;
  const cs = params[0].match(/^charset=("?)([a-z0-9._-]+)\1$/);
  return cs ? `${a}/${b}; charset=${cs[2]}` : null;
}

export function sendFile(req: Request, file: string, o: { type: string; name: string; inline: boolean; cache?: string }): Response {
  const size = fs.statSync(file).size;
  const type = plainType(o.type);
  const inline = o.inline && !!type && INLINE.has(type.split(';')[0]);
  const headers: Record<string, string> = {
    'content-type': inline ? type! : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(o.name)}`,
    'content-security-policy': FILE_CSP,
    'x-content-type-options': 'nosniff',
    'cache-control': o.cache ?? 'private, max-age=300',
    'accept-ranges': 'bytes',
  };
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
