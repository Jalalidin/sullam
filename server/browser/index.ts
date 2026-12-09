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
import { closeAll, goto, hostOf, peek, serial, sessionFor, sessionIfAny, shotFile, trimShots } from './page.ts';
import { LinkError, checkLink } from '../attachments/fetchLink.ts';
import { getJob } from '../agent/store.ts';
import { classRank, type DataClass } from '../config.ts';
import { browserCeiling, browserMode, chosenMode, prepareOnlySites, registerBrowserTools, setBrowserMode, setPrepareOnlySites, type BrowserMode } from './tools.ts';
import { siteOf } from '../agent/missions.ts';
import { MAC_ONLY_ERROR, onPhone } from '../phone/door.ts';

const view = () => {
  const where = browserWhere();
  return { mode: browserMode(), chosen: chosenMode(), ceiling: browserCeiling(), available: where.ok, where: where.kind, why: where.why, canShow: where.canShow, prepareOnly: prepareOnlySites() };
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
  // "Prepare only" sites (tools.ts): adding one narrows what Sullam does and works from anywhere; taking one
  // off widens it, so that is done at the computer Sullam runs on.
  r.put('/prepare-only', async (c) => {
    const u = c.get('user');
    if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can change Sullam’s browser.' }, 403);
    const b = await c.req.json().catch(() => ({}));
    if (!Array.isArray(b?.sites) || b.sites.length > 100) return c.json({ error: 'sites must be a list of sites.' }, 400);
    const bad = b.sites.find((x: unknown) => !siteOf(x));
    if (bad !== undefined) return c.json({ error: `${String(bad).slice(0, 80)} is not a site, like example.com.` }, 400);
    const before = prepareOnlySites();
    const after = [...new Set(b.sites.map((x: unknown) => siteOf(x)!))] as string[];
    const removed = before.filter((x) => !after.includes(x));
    const added = after.filter((x) => !before.includes(x));
    if (removed.length && onPhone(c)) return c.json(MAC_ONLY_ERROR, 403);
    setPrepareOnlySites(after);
    if (added.length || removed.length)
      record({
        actor: u.id,
        actorType: 'user',
        action: 'browser.prepare_only',
        subject: 'browser',
        summary: `${u.name} changed the sites where Sullam only prepares: ${[...added.map((x) => `added ${x}`), ...removed.map((x) => `took off ${x}`)].join(', ')}.`,
        data: { added, removed },
      });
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
  // The sign-in window: the person opens Sullam's browser on a site themself and signs in there. Sullam is
  // not on that page and sees nothing typed in it; the sign-in stays in its browser for later work. At the
  // computer only (server/phone/door.ts).
  r.post('/window', async (c) => {
    const u = c.get('user');
    const b = await c.req.json().catch(() => ({}));
    const where = browserWhere();
    if (browserMode() === 'off') return c.json({ error: 'Sullam’s browser is switched off.' }, 400);
    if (!where.ok || !where.canShow) return c.json({ error: where.why || 'There is no window to show on this computer.' }, 400);
    let url: URL;
    try {
      const raw = String(b?.url || '').trim();
      url = checkLink(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch (e) {
      return c.json({ error: e instanceof LinkError ? e.message : 'That is not a web address.' }, 400);
    }
    try {
      const s = await sessionFor(`window:${u.id}`, u.id);
      await serial(s, () => goto(s, url.href));
      await s.page.show?.('Sign in yourself; Sullam does not see what you type.');
    } catch (e) {
      return c.json({ error: plainError(e, undefined, 'browser window') }, 400);
    }
    const site = hostOf(url.href);
    record({ actor: u.id, actorType: 'user', action: 'browser.window', subject: site, summary: `${u.name} opened Sullam’s browser on ${site} to sign in themself.`, data: { site } });
    return c.json({ ok: true, site });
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
