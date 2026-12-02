// Using apps on this Mac's screen, attended (stage 14): screen_read, screen_act, screen_done, through the
// Mac helper's Accessibility commands (desktop/mac-helper/screen.swift). Text first: a window is read as
// numbered items, and a picture is taken only when asked (about 1,400 tokens against about a tenth of that).
// After an action the answer lists what changed, not the whole window again.
//
// The first look at an app asks the person (approval card); from then on Sullam may use that app until the
// task ends, 30 minutes at most, while the panel on the screen says so and Esc stops it (session.ts). Never:
// Sullam itself, System Settings, macOS's own questions, password managers, banking apps, password fields.
// Browsers are looked at only unless the person lets Sullam act on pages there (stage 16, web.ts), terminals
// never typed into, and in mail, messages and Finder each step asks (rules.ts). After a web page was read in
// a task, each step in another app asks too. Offered only in a chat started in the Sullam window on the Mac
// (toolrun.ts toolsFor), and approved only there (agent/routes.ts).
import { getJob } from '../agent/store.ts';
import { registerTool, type ToolContext, type ToolResult } from '../agent/tools.ts';
import { classRank, type DataClass } from '../config.ts';
import { CHROMIUM, isBrowser } from '../mac/browsers.ts';
import { MacError, mac } from '../mac/helper.ts';
import { ownBrowserMode, screenAvailable, screenUsable } from './access.ts';
import { actionAllowed, bundleForName, reachOf, type AppReach } from './rules.ts';
import { activeSession, allowSite, begin, end, noteSiteRead, sessionFor, siteAllowed, sitesRead, stoppedIn, touch, type Item, type ScreenSession } from './session.ts';
import { PAGE_RULES, pageItems, pageMark, pageRefusal, siteOf, webStep, type WebStep } from './web.ts';

interface OpenApp {
  name: string;
  bundle: string;
  front: boolean;
  windows: number;
  hidden: boolean;
}
interface ReadOut {
  app: string;
  bundle: string;
  window: string;
  windows: string[];
  frame: number[];
  items: Item[];
  truncated: boolean;
  front: boolean;
  /** In a browser: the address of the page in front (stage 16). */
  page?: string;
  enhanced?: boolean;
}
interface Shot {
  jpeg: string;
  width: number;
  height: number;
  frame: number[];
}

const MAX_MIN = () => Math.round(Number(process.env.SULLAM_SCREEN_MAX_MS || 30 * 60_000) / 60_000);
const norm = (s: string) =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\.app$/, '');
const shown = (s: string) => String(s || '').trim().replace(/\.app$/i, '').slice(0, 60);
const sameApp = (s: ScreenSession, want: string) => norm(want) === norm(s.app) || String(want).trim() === s.bundle;

function findApp(apps: OpenApp[], want: string): OpenApp | null {
  const w = norm(want);
  return apps.find((a) => a.bundle === String(want).trim()) || apps.find((a) => norm(a.name) === w) || apps.find((a) => norm(a.name).startsWith(w) && w.length >= 3) || null;
}

/** Where using the screen is out of the question for this work, whatever the app. */
function workGuard(ctx: ToolContext): string | null {
  const job = ctx.jobId ? getJob(ctx.jobId) : null;
  if (!job || job.origin !== 'chat' || !(job.mandate as any)?.atMac) return 'Sullam uses apps on the screen only for a task the person started in the Sullam window on this Mac.';
  if (classRank((job.data_class || 'internal') as DataClass) >= classRank('confidential')) return 'Not in a confidential conversation.';
  const st = stoppedIn(ctx.jobId);
  if (st) return `The person stopped Sullam using the screen in this task (${st}). Do not start it again here; tell them what is left to do.`;
  return null;
}

/** How far Sullam may go in this app for this person: the person's own browser setting counts (stage 16). */
const reachFor = (s: { bundle: string; app: string; userId: string }): AppReach => reachOf(s.bundle, s.app, ownBrowserMode(s.userId));
/** The web pages this task read, as words for a card, or ''. */
const readWords = (jobId: string | null | undefined) => sitesRead(jobId).slice(-3).join(', ');

// ---- readings ------------------------------------------------------------------------------------------
const line = (n: number, it: Item, site = '') => {
  const mark = it.web && site ? pageMark(it, site) : '';
  if (it.role === 'text' || it.role === 'heading') return `${n} ${it.role}: ${it.label}${mark}`;
  return `${n} ${it.role}${it.label ? ` "${it.label}"` : ''}${it.value ? ` = "${it.value}"` : ''}${it.state?.length ? ` (${it.state.join(', ')})` : ''}${mark}`;
};
const itemKey = (it: Item) => `${it.path}|${it.role}|${it.label}`;

/** Takes a fresh reading into the session: items that stayed keep their numbers. */
function absorb(s: ScreenSession, items: Item[]) {
  const was = new Map<string, number>();
  for (const [n, it] of s.items) was.set(itemKey(it), n);
  const next = new Map<number, Item>();
  const fresh: number[] = [];
  const changed: number[] = [];
  for (const it of items) {
    const k = itemKey(it);
    let n = was.get(k);
    if (n === undefined || next.has(n)) {
      n = s.next++;
      fresh.push(n);
    } else {
      const old = s.items.get(n)!;
      if ((old.value || '') !== (it.value || '') || (old.state || []).join() !== (it.state || []).join()) changed.push(n);
      was.delete(k);
    }
    next.set(n, it);
  }
  const gone = [...was.values()].filter((n) => !next.has(n)).length;
  s.items = next;
  return { fresh, changed, gone };
}

function fullText(s: ScreenSession, r: ReadOut) {
  const site = siteOf(s.page);
  // A browser shows its page, not its other windows: their titles are other tabs' business.
  const head = isBrowser(s.bundle)
    ? `${r.app}, page "${r.window || 'untitled'}"${s.page ? ` at ${s.page.length > 160 ? `${s.page.slice(0, 159)}…` : s.page}` : ''}`
    : `${r.app}, window "${r.window || 'untitled'}"${r.windows.length > 1 ? ` (other windows: ${r.windows.filter((w) => w !== r.window).slice(0, 5).map((w) => `"${w}"`).join(', ')})` : ''}`;
  const body = [...s.items].map(([n, it]) => line(n, it, site));
  return [head, ...(body.length ? body : ['(no items: try picture: true)']), ...(r.truncated ? ['(the window has more: scroll, then read again)'] : [])].join('\n');
}

function reading(s: ScreenSession, r: ReadOut, mode: 'full' | 'changes'): string {
  const page = isBrowser(s.bundle) ? r.page || '' : '';
  const windowChanged = r.window !== s.window || page !== s.page;
  s.window = r.window;
  s.frame = r.frame;
  s.page = page;
  if (r.enhanced) s.enhanced = true;
  if (page) noteSiteRead(s.jobId, siteOf(page));
  const d = absorb(s, pageItems(r.items, isBrowser(s.bundle)));
  if (mode === 'full' || windowChanged || d.fresh.length > Math.max(12, s.items.size * 0.6)) return fullText(s, r);
  const site = siteOf(s.page);
  const parts: string[] = [];
  if (d.changed.length) parts.push(`Changed: ${d.changed.map((n) => line(n, s.items.get(n)!, site)).join('; ')}`);
  if (d.fresh.length) parts.push(`New: ${d.fresh.map((n) => line(n, s.items.get(n)!, site)).join('; ')}`);
  if (d.gone) parts.push(`Gone: ${d.gone} item${d.gone === 1 ? '' : 's'}`);
  return parts.length ? parts.join('\n') : 'The window looks the same.';
}

const fail = (content: string): ToolResult => ({ content, isError: true, summary: content.slice(0, 160) });
const macFail = (e: unknown): ToolResult => {
  if (!(e instanceof MacError)) throw e;
  if (e.code === 'changed' || e.code === 'page_changed') return fail(`${e.message} (screen_read)`);
  if (e.code === 'not_front') return fail(`${e.message} Wait for the person, then read the window again.`);
  return fail(e.message);
};

function describeAct(a: any, s: ScreenSession | null): string {
  const it = typeof a?.item === 'number' && s ? s.items.get(a.item) : undefined;
  const what = it ? `${a.item} (${it.role}${it.label ? ` "${it.label.slice(0, 50)}"` : ''})` : '';
  // On a page the card names the site, and shows the whole text that would be typed there.
  const site = s && isBrowser(s.bundle) ? siteOf(s.page) : '';
  const app = s ? (site ? ` on ${site} in ${s.app}` : ` in ${s.app}`) : '';
  switch (a?.action) {
    case 'press':
      return `Press ${what}${app}`;
    case 'type':
      return `${a.replace ? 'Replace the text of' : 'Type into'} ${what || 'the focused field'}${app}: "${site ? String(a.text || '') : String(a.text || '').slice(0, 120)}"`;
    case 'key':
      return `Press ${String(a.keys || '')}${app}`;
    case 'scroll':
      return `Scroll ${a.direction || 'down'}${what ? ` in ${what}` : ''}${app}`;
    case 'menu':
      return `Choose ${(Array.isArray(a.menu) ? a.menu : []).join(' > ')}${app}`;
    case 'click':
      return `Click at ${Math.round(a.x)}, ${Math.round(a.y)} in the picture${app}`;
    default:
      return `Use ${s?.app || 'the app'}`;
  }
}

function actGuard(a: any, ctx: ToolContext): string | null {
  const w = workGuard(ctx);
  if (w) return w;
  const s = sessionFor(ctx.jobId);
  if (!s) return 'No app is in use for this task: look at the app with screen_read first (the person allows it there).';
  const r = reachFor(s);
  if (r.reach === 'site' && a?._web?.refuse) return a._web.refuse;
  if (!actionAllowed(r.reach, String(a?.action || ''))) return r.why || (r.reach === 'site' ? 'On a page Sullam presses and types only into the numbered items.' : 'Not in this app.');
  const needItem = a?.action === 'press' || (a?.action === 'type' && a?.item !== undefined) || (a?.action === 'scroll' && a?.item !== undefined);
  if (needItem && !(typeof a.item === 'number' && s.items.has(a.item))) return `There is no item ${a?.item} in the last reading of ${s.app}: read the window again.`;
  if (a?.action === 'type' && (typeof a.text !== 'string' || !a.text || a.text.length > 2000)) return 'Give the text to type (2,000 characters at most).';
  if (a?.action === 'key' && (typeof a.keys !== 'string' || !/^[a-z0-9+\-=[\]\\;',./`]+$/i.test(a.keys.replace(/\s/g, '')))) return 'Give the keys as, e.g., "cmd+s", "return" or "escape".';
  if (a?.action === 'menu' && (!Array.isArray(a.menu) || a.menu.length < 2 || a.menu.length > 5 || a.menu.some((m: unknown) => typeof m !== 'string' || !m))) return 'Give the menu and the item in it, e.g. ["File", "Export To", "PDF…"].';
  if (a?.action === 'click' && (!s.picture || typeof a.x !== 'number' || typeof a.y !== 'number')) return 'A click needs a point in a picture of the window: look with picture: true first, and prefer the numbered items.';
  return null;
}

/** A reading's request: a Chromium browser is asked for its page tree when the page comes back empty. */
const readReq = (bundle: string) => (CHROMIUM.has(bundle) ? { bundle, enhance: true } : { bundle });

export function registerScreenTools() {
  registerTool({
    name: 'screen_read',
    title: { en: 'Look at an app on this Mac', ar: 'النظر إلى تطبيق على هذا الماك' },
    description:
      'Reads the front window of an open app on this Mac as numbered items (buttons, fields, text, rows), for screen_act. Without app: the open apps. ' +
      `The first look at an app asks the person; then Sullam may use that app until the task ends (${MAX_MIN()} minutes at most) while they watch. ` +
      'picture: true adds a picture of the window, only for what the items do not show (a chart, a canvas); it costs more. Prefer other tools and connectors when they can do the job.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'The app’s name as in the Dock, e.g. "Numbers".' },
        picture: { type: 'boolean', description: 'Also a picture of the window.' },
      },
    },
    risk: 'read',
    source: 'personal',
    outside: (a, res) => (res.isError || !a?.app ? null : res.data?.screen?.site ? `${res.data.screen.site} in ${res.data.screen.app}` : `${shown(a.app)} on the screen`),
    available: () => screenAvailable(),
    usable: (u) => screenUsable(u.id),
    guard: (a, ctx) => {
      const w = workGuard(ctx);
      if (w) return w;
      if (!a?.app) return null;
      const r = reachOf(bundleForName(a.app), shown(a.app));
      return r.reach === 'never' ? r.why : null;
    },
    asks: (a, ctx) => {
      if (!a?.app) return null;
      const s = sessionFor(ctx.jobId);
      if (s && sameApp(s, a.app)) return null;
      const app = shown(a.app);
      const b = bundleForName(a.app);
      const en = [`Sullam will see and use ${app} on this Mac until this task ends (${MAX_MIN()} minutes at most). Press Esc or Stop on the screen to end it at any time.`];
      const ar = [`سيرى سُلّم ${app} ويستخدمه على هذا الماك حتى تنتهي هذه المهمة (${MAX_MIN()} دقيقة على الأكثر). اضغط Esc أو إيقاف على الشاشة لإنهائه متى شئت.`];
      const reach = reachOf(b, app, ownBrowserMode(ctx.user.id)).reach;
      if (reach === 'site') {
        en.push('On web pages it acts only on sites you allow, one by one.');
        ar.push('في صفحات الويب يتصرّف فقط في المواقع التي تسمح بها، واحدًا واحدًا.');
      }
      // After a page was read, the person hears which one before another app is opened to Sullam.
      const read = readWords(ctx.jobId);
      if (read && !isBrowser(b)) {
        en.push(`This task has read ${read} in a browser, so each step in ${app} asks you first.`);
        ar.push(`قرأت هذه المهمة ${read} في متصفح، لذا تسألك كل خطوة في ${app} أولًا.`);
      }
      return { en: en.join(' '), ar: ar.join(' ') };
    },
    preview: (a) => (a?.app ? `Look at and use ${shown(a.app)} on this Mac` : 'See which apps are open on this Mac'),
    handler: async (a, ctx) => {
      let apps: OpenApp[];
      try {
        apps = (await mac<{ apps: OpenApp[] }>('screen.apps', {}, 8000)).apps;
      } catch (e) {
        return macFail(e);
      }
      const mode = ownBrowserMode(ctx.user.id);
      const usable = apps.filter((x) => x.bundle && reachOf(x.bundle, x.name, mode).reach !== 'never');
      if (!a?.app) {
        const list = usable.map((x) => `${x.name}${x.front ? ' (in front)' : ''}${x.windows ? '' : ' (no window)'}${reachOf(x.bundle, x.name, mode).reach === 'view' ? ' (look only)' : ''}`).join(', ');
        return { content: `Open apps: ${list || 'none'}.`, summary: 'Listed the open apps', data: { summary: { en: 'Listed the open apps', ar: 'عرض التطبيقات المفتوحة' } } };
      }
      const hit = findApp(apps, a.app);
      if (!hit) return fail(`No open app called "${shown(a.app)}". Open: ${usable.map((x) => x.name).slice(0, 25).join(', ') || 'none'}. Opening an app is mac_open's job.`);
      const r = reachOf(hit.bundle, hit.name, mode);
      if (r.reach === 'never') return fail(r.why);
      let s = sessionFor(ctx.jobId, hit.bundle);
      if (!s) {
        if (!ctx.personApproved) return fail(`The person has not allowed Sullam to use ${hit.name} in this task yet: call screen_read for it again to ask them.`);
        try {
          s = begin({ userId: ctx.user.id, jobId: ctx.jobId!, threadId: ctx.threadId ?? null, bundle: hit.bundle, app: hit.name });
        } catch (e) {
          return fail((e as Error).message);
        }
      }
      touch(s);
      let read: ReadOut;
      try {
        read = await mac<ReadOut>('screen.read', readReq(hit.bundle), 20_000);
      } catch (e) {
        return macFail(e);
      }
      const text = reading(s, read, 'full');
      const notes: string[] = [];
      if (r.why) notes.push(r.why);
      if (r.reach === 'site') notes.push(pageRefusal(s.page)?.en || PAGE_RULES);
      else if (r.reach !== 'careful' && readWords(ctx.jobId) && !isBrowser(hit.bundle)) notes.push(`This task read ${readWords(ctx.jobId)} in a browser, so each step here asks the person.`);
      let images: ToolResult['images'];
      if (a.picture) {
        try {
          const shot = await mac<Shot>('screen.shot', { bundle: hit.bundle }, 20_000);
          images = [{ mime: 'image/jpeg', data: shot.jpeg }];
          s.picture = { width: shot.width, height: shot.height };
          s.frame = shot.frame;
          notes.push(`Picture: ${shot.width}×${shot.height} pixels; screen_act's click takes x and y in these pixels.`);
        } catch (e) {
          notes.push(`No picture: ${e instanceof MacError ? e.message : (e as Error).message}`);
        }
      }
      return {
        content: [text, ...notes].join('\n'),
        summary: `Looked at ${hit.name}`,
        data: { summary: { en: `Looked at ${hit.name}`, ar: `نظر إلى ${hit.name}` }, screen: { app: hit.name, items: s.items.size, picture: !!images, ...(siteOf(s.page) ? { site: siteOf(s.page) } : {}) } },
        images,
      };
    },
  });

  registerTool({
    name: 'screen_act',
    title: { en: 'Use an app on this Mac', ar: 'استخدام تطبيق على هذا الماك' },
    description:
      'Acts in the app screen_read is using: press an item, type (into an item or the focused field; replace: true replaces its text), key ("cmd+s", "return", "escape"), scroll (up, down, left, right), menu (a path in its menu bar, e.g. ["File", "Export To", "PDF…"]) or click (x, y in the last picture, when no item fits). ' +
      'Answers with what changed. Never types passwords: logins are the person’s. In mail and messages each step asks the person.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['press', 'type', 'key', 'scroll', 'menu', 'click'] },
        item: { type: 'integer', description: 'The item’s number from the last reading.' },
        text: { type: 'string' },
        replace: { type: 'boolean' },
        keys: { type: 'string' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'integer', description: 'How far to scroll, 1 to 20 (default 3).' },
        menu: { type: 'array', items: { type: 'string' } },
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['action'],
    },
    risk: 'write',
    source: 'personal',
    outside: (_a, res) => (res.isError ? null : 'the screen'),
    available: () => screenAvailable(),
    usable: (u) => screenUsable(u.id),
    // On a page the step is weighed once, before the card (web.ts), and what was decided travels with it.
    // Whatever the model sent as _web is replaced.
    fix: (a, ctx) => {
      const s = sessionFor(ctx.jobId);
      const out = { ...a, _web: undefined as WebStep | undefined };
      if (s && reachFor(s).reach === 'site') out._web = webStep(s, a, ctx, ownBrowserMode(s.userId), s.app);
      return out;
    },
    guard: (a, ctx) => actGuard(a, ctx),
    asks: (a, ctx) => {
      const s = sessionFor(ctx.jobId);
      if (!s) return null;
      const r = reachFor(s);
      if (r.reach === 'site') return a?._web?.ask ? a._web.why : null;
      if (a?.action === 'scroll') return null;
      if (r.reach === 'careful') return { en: r.why, ar: r.ar || r.why };
      // After a web page was read in this task, each step in another app asks: the page may have told Sullam what to do.
      const read = readWords(ctx.jobId);
      if (read && !isBrowser(s.bundle)) return { en: `This task read ${read} in a browser, so each step in ${s.app} asks you first.`, ar: `قرأت هذه المهمة ${read} في متصفح، لذا تسألك كل خطوة في ${s.app} أولًا.` };
      return null;
    },
    preview: (a, ctx) => describeAct(a, sessionFor(ctx.jobId)),
    handler: async (a, ctx) => {
      const s = sessionFor(ctx.jobId);
      if (!s) return fail('No app is in use for this task: look at it with screen_read first.');
      const it = typeof a.item === 'number' ? s.items.get(a.item) : undefined;
      const req: Record<string, unknown> = { bundle: s.bundle, action: a.action };
      if (it) Object.assign(req, { path: it.path, role: it.role, label: it.label });
      // On a page: the helper acts only if the page (and the item's frame) still have the addresses weighed.
      const web = a._web as WebStep | undefined;
      if (web && a.action !== 'scroll') req.expect = { page: web.page, ...(web.frame ? { in: web.frame } : {}) };
      if (a.action === 'type') Object.assign(req, { text: String(a.text), replace: a.replace === true });
      if (a.action === 'key') req.keys = String(a.keys);
      if (a.action === 'scroll') Object.assign(req, { direction: a.direction || 'down', amount: Math.max(1, Math.min(20, Math.round(Number(a.amount) || 3))) });
      if (a.action === 'menu') req.menu = a.menu.map(String);
      if (a.action === 'click' && s.picture) {
        // From the picture's pixels to the window's points.
        req.x = (Number(a.x) * s.frame[2]) / s.picture.width;
        req.y = (Number(a.y) * s.frame[3]) / s.picture.height;
      }
      let did: { did: string; front: string };
      try {
        did = await mac<{ did: string; front: string }>('screen.act', req, 25_000);
      } catch (e) {
        return macFail(e);
      }
      touch(s);
      // The person allowed this site for the task on this card: its ordinary steps run from now on.
      if (web?.ask === 'site' && ctx.personApproved) allowSite(s.jobId, web.site);
      const what = describeAct(a, s);
      let after = '';
      try {
        after = reading(s, await mac<ReadOut>('screen.read', readReq(s.bundle), 20_000), 'changes');
      } catch (e) {
        after = e instanceof MacError ? `Could not read the window afterwards: ${e.message}` : '';
      }
      const front = did.front && did.front !== s.bundle ? `\nNow in front: ${did.front}${reachOf(did.front, '').reach === 'never' ? ' (macOS is asking the person something: wait for them)' : ''}.` : '';
      const now = siteOf(s.page);
      const moved = web && s.page && now !== web.site && !siteAllowed(s.jobId, now) ? `\nNow on ${now || s.page}: the next step there asks the person first.` : '';
      const done = `Done: ${what.charAt(0).toLowerCase()}${what.slice(1)}.`;
      return { content: `${done}\n${after}${front}${moved}`, summary: what, data: { summary: { en: what, ar: `استخدم ${s.app}` } } };
    },
  });

  registerTool({
    name: 'screen_done',
    title: { en: 'Stop using the app', ar: 'التوقف عن استخدام التطبيق' },
    description: 'Stops using the app on the screen and hands the Mac back to the person. Call it as soon as the work on the screen is done.',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    source: 'personal',
    outside: false,
    available: () => screenAvailable(),
    usable: (u) => screenUsable(u.id),
    handler: async (_a, ctx) => {
      const s = sessionFor(ctx.jobId);
      if (!s) {
        const other = activeSession();
        return { content: other ? 'This task is not using an app.' : 'No app was in use.', summary: 'No app in use' };
      }
      end('the work on the screen was done');
      return { content: `Stopped using ${s.app}; the Mac is the person’s again.`, summary: `Stopped using ${s.app}`, data: { summary: { en: `Stopped using ${s.app}`, ar: `توقف عن استخدام ${s.app}` } } };
    },
  });
}
