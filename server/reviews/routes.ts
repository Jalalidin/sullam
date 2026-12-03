// REST for document checks: /api/reviews. Reading saves the files and suggests values; only confirm
// creates records.
import { Hono, type Context } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { ValidationError } from '../modules/registry.ts';
import { getRecordFor } from '../records.ts';
import { ReviewError, MAX_REVIEW_BYTES, assess, confirm, read, reviewSample, reviewsExtra } from './engine.ts';

type Handler = (c: Context<AppEnv>) => any;
const P = (c: Context<AppEnv>) => c.req.param('id') as string;
const h = (fn: Handler) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof ReviewError) return c.json({ error: e.message, details: e.details }, e.status as any);
    if (e instanceof ValidationError) return c.json({ error: e.message, errors: e.errors }, 400);
    throw e;
  }
};

export const reviewsRouter = new Hono<AppEnv>();
reviewsRouter.use('*', requireUser);

reviewsRouter.get(
  '/',
  h((c) => {
    const rec = getRecordFor(c.get('user'), String(c.req.query('parent') || ''));
    if (!rec) throw new ReviewError('This record is not available.', 404);
    return { reviews: reviewsExtra(c.get('user'), rec) || [] };
  }),
);

/** The pack's n-th sample file for this check (?parent=), for walk-throughs. */
reviewsRouter.get('/:id/samples/:n', async (c) => {
  try {
    const f = await reviewSample(c.get('user'), P(c), String(c.req.query('parent') || ''), Number(c.req.param('n')));
    if (!f) return c.json({ error: 'This document check has no such sample file.' }, 404);
    return new Response(new Uint8Array(f.buf), { headers: { 'content-type': f.type, 'content-disposition': `attachment; filename="${f.name}"`, 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof ReviewError) return c.json({ error: e.message }, e.status as any);
    throw e;
  }
});

reviewsRouter.post(
  '/:id/read',
  h(async (c) => {
    const body = await c.req.parseBody({ all: true }).catch(() => null);
    const raw = body?.['file[]'] ?? body?.file;
    const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f !== 'string');
    let total = 0;
    const files: { name: string; type: string; buf: Buffer }[] = [];
    for (const f of list) {
      total += f.size;
      if (f.size > MAX_REVIEW_BYTES) throw new ReviewError(`${f.name} is larger than 20 MB.`, 413);
      if (total > MAX_REVIEW_BYTES * 3) throw new ReviewError('These documents are too large to read at once. Upload fewer at a time.', 413);
      files.push({ name: f.name || 'document', type: f.type, buf: Buffer.from(await f.arrayBuffer()) });
    }
    return read(c.get('user'), P(c), String(body?.parentId || ''), files);
  }),
);

reviewsRouter.post(
  '/:id/assess',
  h(async (c) => {
    const b = await c.req.json().catch(() => ({}));
    return assess(c.get('user'), P(c), String(b.parentId || ''), Array.isArray(b.docs) ? b.docs.slice(0, 40) : []);
  }),
);

reviewsRouter.post(
  '/:id/confirm',
  h(async (c) => {
    const b = await c.req.json().catch(() => ({}));
    return confirm(c.get('user'), P(c), String(b.parentId || ''), Array.isArray(b.docs) ? b.docs.slice(0, 40) : []);
  }),
);
