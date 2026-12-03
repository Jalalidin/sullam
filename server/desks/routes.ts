// REST for desks, reviews and lessons: /api/desks, /api/reviews, /api/lessons.
import { Hono, type Context } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { RUNGS, type Rung } from '../policy.ts';
import * as E from './engine.ts';
import * as St from './store.ts';

type Handler = (c: Context<AppEnv>) => any;
/** Runs a handler and turns DeskError into { error } with its status. */
const h = (fn: Handler) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof E.DeskError) return c.json({ error: e.message }, e.status as any);
    throw e;
  }
};
/** Route params are always present on matched routes; this Hono types them as optional. */
const P = (c: Context<AppEnv>, k: string) => c.req.param(k) as string;
const body = async (c: Context<AppEnv>) => (await c.req.json().catch(() => ({}))) as any;
const job = (j: { jobId: string; threadId: string }) => ({ jobId: j.jobId, threadId: j.threadId });

// ---- /api/desks -------------------------------------------------------------------------------------
export const desksRouter = new Hono<AppEnv>();
desksRouter.use('*', requireUser);

desksRouter.get('/', h((c) => ({ desks: E.listDesksFor(c.get('user')) })));
desksRouter.get('/:id', h((c) => E.deskView(c.get('user'), P(c, 'id'))));

desksRouter.post(
  '/:id/tasks/:task/run',
  h(async (c) => {
    const b = await body(c);
    const refs = Array.isArray(b.refs) ? b.refs.map(String).slice(0, 50) : undefined;
    return job(await E.runTask(c.get('user'), P(c, 'id'), P(c, 'task'), { prompt: b.prompt ? String(b.prompt).slice(0, 4000) : undefined, refs }));
  }),
);

desksRouter.post(
  '/:id/tasks/:task/rung',
  h(async (c) => {
    const b = await body(c);
    if (!RUNGS.includes(b.to)) throw new E.DeskError(400, 'Say which rung: watch, suggest, draft or act.');
    const t = E.setRung(c.get('user'), P(c, 'id'), P(c, 'task'), b.to as Rung, b.note ? String(b.note).slice(0, 500) : undefined);
    const d = St.getDesk(t.desk_id)!;
    return { task: t, ladder: E.ladderFor(d, t) };
  }),
);

// ---- /api/reviews -----------------------------------------------------------------------------------
export const reviewsRouter = new Hono<AppEnv>();
reviewsRouter.use('*', requireUser);

reviewsRouter.post(
  '/bulk-accept',
  h(async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.ids) || !b.ids.length) throw new E.DeskError(400, 'Choose at least one draft.');
    return E.bulkAccept(c.get('user'), b.ids.map(String));
  }),
);
reviewsRouter.get('/:id', h((c) => E.reviewDetail(c.get('user'), P(c, 'id'))));
reviewsRouter.post(
  '/:id/accept',
  h(async (c) => {
    const b = await body(c);
    E.acceptReview(c.get('user'), P(c, 'id'), b.note ? String(b.note) : undefined);
    return E.reviewDetail(c.get('user'), P(c, 'id'));
  }),
);
reviewsRouter.post(
  '/:id/edit',
  h(async (c) => {
    const b = await body(c);
    const r = E.editReview(c.get('user'), P(c, 'id'), {
      letter_en: typeof b.letter_en === 'string' ? b.letter_en : undefined,
      letter_ar: typeof b.letter_ar === 'string' ? b.letter_ar : undefined,
      note: b.note ? String(b.note) : undefined,
    });
    return { ...E.reviewDetail(c.get('user'), P(c, 'id')), signal: r.signal, lesson: r.lesson };
  }),
);
reviewsRouter.post(
  '/:id/reject',
  h(async (c) => {
    const b = await body(c);
    E.rejectReview(c.get('user'), P(c, 'id'), b.note ? String(b.note) : undefined);
    return E.reviewDetail(c.get('user'), P(c, 'id'));
  }),
);

// ---- /api/lessons -----------------------------------------------------------------------------------
export const lessonsRouter = new Hono<AppEnv>();
lessonsRouter.use('*', requireUser);

lessonsRouter.get('/:id', h((c) => E.lessonDetail(c.get('user'), P(c, 'id'))));
lessonsRouter.post('/:id/test', h(async (c) => job(await E.testLesson(c.get('user'), P(c, 'id')))));
lessonsRouter.post('/:id/canary', h(async (c) => job(await E.runCanary(c.get('user'), P(c, 'id')))));
lessonsRouter.post(
  '/:id/approve',
  h(async (c) => {
    const b = await body(c);
    E.approveLesson(c.get('user'), P(c, 'id'), b.note ? String(b.note) : undefined);
    return E.lessonDetail(c.get('user'), P(c, 'id'));
  }),
);
lessonsRouter.post(
  '/:id/reject',
  h(async (c) => {
    const b = await body(c);
    E.rejectLesson(c.get('user'), P(c, 'id'), b.note ? String(b.note) : undefined);
    return E.lessonDetail(c.get('user'), P(c, 'id'));
  }),
);
