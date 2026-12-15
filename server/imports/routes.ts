// REST for imports: /api/imports. Reading a file never changes data; commit does, once.
import { Hono, type Context } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { personName } from '../modules/registry.ts';
import { ValidationError } from '../modules/registry.ts';
import { MAX_IMPORT_BYTES } from './parse.ts';
import { getImport } from './store.ts';
import { packSample } from '../pack-files.ts';
import { ImportError, candidates, commit, importView, importsForUser, matchByHand, preview } from './engine.ts';

type Handler = (c: Context<AppEnv>) => any;
const P = (c: Context<AppEnv>, k: string) => c.req.param(k) as string;
const h = (fn: Handler) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof ImportError) return c.json({ error: e.message, error_ar: e.ar, details: e.details, details_ar: e.detailsAr }, e.status as any);
    if (e instanceof ValidationError) return c.json({ error: e.message, errors: e.errors }, 400);
    throw e;
  }
};

export const importsRouter = new Hono<AppEnv>();
importsRouter.use('*', requireUser);

/** Imports that fill one list (?target=<app>.<list>), limited to what this person may run. */
importsRouter.get(
  '/',
  h((c) => {
    const [module, ...rest] = String(c.req.query('target') || '').split('.');
    const list = module && rest.length ? importsForUser(c.get('user'), module, rest.join('.')) : [];
    return {
      imports: list.map((d) => {
        const v = importView(d);
        return { ...v, recent: v.recent.map((r: any) => ({ ...r, byName: { en: personName(r.by, 'en'), ar: personName(r.by, 'ar') } })) };
      }),
    };
  }),
);

/** The pack's sample file for this import, for walk-throughs. */
importsRouter.get('/:id/sample', async (c) => {
  const def = getImport(P(c, 'id'));
  const mine = def ? importsForUser(c.get('user'), def.module, def.entity).find((d) => d.id === def.id) : undefined;
  const f = mine && (await packSample(mine.sample));
  if (!f) return c.json({ error: 'This import has no sample file.', error_ar: 'لا يوجد ملف تجريبي لهذا الاستيراد.' }, 404);
  return new Response(new Uint8Array(f.buf), { headers: { 'content-type': f.type, 'content-disposition': `attachment; filename="${f.name}"`, 'cache-control': 'no-store' } });
});

importsRouter.post(
  '/:id/preview',
  h(async (c) => {
    const body = await c.req.parseBody().catch(() => null);
    const f = body?.file;
    if (!f || typeof f === 'string') throw new ImportError('Choose a file to read.', 'اختر ملفًا لقراءته.');
    if (f.size > MAX_IMPORT_BYTES) throw new ImportError(`The file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`, `الملف أكبر من ${MAX_IMPORT_BYTES / 1024 / 1024} ميغابايت.`, 413);
    if (!getImport(P(c, 'id'))) throw new ImportError('This import does not exist.', 'هذا الاستيراد غير موجود.', 404);
    return preview(c.get('user'), P(c, 'id'), { name: f.name || 'import.csv', type: f.type, buf: Buffer.from(await f.arrayBuffer()) });
  }),
);

importsRouter.post(
  '/runs/:run/commit',
  h(async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as any;
    return commit(c.get('user'), P(c, 'run'), { unreadable: typeof b?.unreadable === 'string' ? b.unreadable : undefined });
  }),
);

importsRouter.get(
  '/lines/:id/candidates',
  h((c) => candidates(c.get('user'), P(c, 'id'), c.req.query('rule'), c.req.query('q'))),
);

importsRouter.post(
  '/lines/:id/match',
  h(async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as any;
    if (!b.targetId) throw new ImportError('Pick the record this line belongs to.', 'اختر السجل الذي ينتمي إليه هذا البند.');
    return matchByHand(c.get('user'), P(c, 'id'), { targetId: String(b.targetId), rule: b.rule ? String(b.rule) : null });
  }),
);
