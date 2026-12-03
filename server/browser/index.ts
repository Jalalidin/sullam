// Sullam's own browser (stages 5C and 5D): tools to read pages as they really appear and, when the
// workspace allows it, to act on them with approval. Off until an administrator (on the Mac: the
// person) switches it on under Settings → Tools and access.
import { plainError } from '../errors.ts';
import fs from 'node:fs';
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import type { AppEnv } from '../auth.ts';
import { can } from '../policy.ts';
import { record } from '../ledger.ts';
import { browserWhere, getDriver, stopDriver } from './driver.ts';
import { closeAll, peek, sessionIfAny, shotFile, trimShots } from './page.ts';
import { getJob } from '../agent/store.ts';
import { classRank, type DataClass } from '../config.ts';
import { browserCeiling, browserMode, chosenMode, registerBrowserTools, setBrowserMode, type BrowserMode } from './tools.ts';

const view = () => {
  const where = browserWhere();
  return { mode: browserMode(), chosen: chosenMode(), ceiling: browserCeiling(), available: where.ok, where: where.kind, why: where.why, canShow: where.kind === 'mac' };
};

function routes() {
  const r = new Hono<AppEnv>();
  r.get('/settings', (c) => c.json({ ...view(), canEdit: can(c.get('user'), 'admin') }));
  r.put('/settings', async (c) => {
    const u = c.get('user');
    if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can change Sullam’s browser.' }, 403);
    const b = await c.req.json().catch(() => ({}));
    if (!['off', 'read', 'act'].includes(b?.mode)) return c.json({ error: 'mode must be off, read or act.' }, 400);
    const before = chosenMode();
    setBrowserMode(b.mode as BrowserMode);
    if (b.mode === 'off') await closeAll();
    const words = { off: 'switched Sullam’s browser off', read: 'let Sullam’s browser read pages', act: 'let Sullam’s browser read pages and act on them with approval' }[b.mode as BrowserMode];
    if (before !== b.mode) record({ actor: u.id, actorType: 'user', action: 'browser.mode', subject: 'browser', summary: `${u.name} ${words}.`, data: { mode: b.mode, before } });
    return c.json({ ...view(), canEdit: true });
  });
  // Forgets the person's own browser profile: cookies, sign-ins, what sites stored.
  r.post('/forget', async (c) => {
    const u = c.get('user');
    try {
      await closeAll();
      if (browserWhere().ok) await getDriver().forget(u.id);
    } catch (e) {
      return c.json({ error: plainError(e, undefined, 'browser forget') }, 400);
    }
    record({ actor: u.id, actorType: 'user', action: 'browser.forgotten', subject: 'browser', summary: `${u.name} cleared Sullam’s browser: its sign-ins and what sites stored.` });
    return c.json({ ok: true });
  });
  // Watching the work (stage 9A): what this work's page shows now, for the person whose work it is only.
  // Never kept, never cached, and never for confidential work (which does not open pages anyway).
  r.get('/view/:jobId', async (c) => {
    const job = getJob(c.req.param('jobId'));
    const none = () => c.json({ error: 'No page is open for this work.' }, 404);
    if (!job || job.user_id !== c.get('user').id || classRank((job.data_class || 'internal') as DataClass) >= classRank('confidential')) return none();
    const s = sessionIfAny(job.id);
    if (!s) return none();
    try {
      const p = await peek(s);
      return c.body(new Uint8Array(p.buf), 200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'x-page-url': encodeURIComponent(p.url), 'x-page-title': encodeURIComponent(p.title.slice(0, 200)) });
    } catch {
      return none();
    }
  });
  // A picture of a page, for the person whose work took it.
  r.get('/shots/:id', (c) => {
    const file = shotFile(c.req.param('id'), c.get('user').id);
    if (!file) return c.json({ error: 'Not found.' }, 404);
    return c.body(fs.readFileSync(file), 200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' });
  });
  return r;
}

let trimTimer: NodeJS.Timeout | null = null;

export const feature: Feature = {
  id: 'browser',
  register(api) {
    api.route('/browser', routes());
  },
  start() {
    registerBrowserTools();
    trimShots();
    trimTimer = setInterval(() => trimShots(), 6 * 3_600_000);
    trimTimer.unref();
  },
  reset() {
    void closeAll();
    void stopDriver();
  },
};
