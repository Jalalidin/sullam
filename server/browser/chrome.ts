// Sullam's browser on a real Chrome: the Chrome, Edge or Chromium already on this computer, started with a
// profile kept for Sullam alone (never the person's own) and driven with Playwright. That brings what the
// home-written driver could not do: forms inside frames, pages built from components, links that open a new
// tab, files put into file fields, and the page's own "are you sure?" questions answered deliberately.
// Every request still goes through proxy.ts, and Chrome's own sandbox stays on.
// The browser says what it is. Nothing here hides that a program drives it, and a site's check that a
// person is there is the person's to pass (hand-over).
// It runs without a window, so nothing appears on the screen while the person works. When they have to do a
// step themselves it comes back as a window with the same sign-ins and the same pages reopened, and stays one
// (minimised) until it has been idle.
// A sign-in lasts until the site ends it or the person clears Sullam's browser: the ones a browser forgets
// when it closes are kept, sealed, beside the profile and given back at the next start.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, CDPSession, Dialog, Frame, Locator, Page as Tab } from 'playwright-core';
import { config, seal, unseal } from '../config.ts';
import type { Driver, Page, RichPage, UploadFile } from './driver.ts';
import type { BrowserProxy } from './proxy.ts';
import { focusedJs, MAX_ITEMS, NO_SITE, readingJs, type Focused, type Item, type Snapshot } from './reading.ts';

const LOAD_MS = 15_000;
const ACT_MS = 8_000;
const MAX_FRAMES = 8;
/** With no page open for this long, a person's browser is closed; the next page starts it again. */
const IDLE_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const firstLine = (e: unknown) => String(e instanceof Error ? e.message : e).split('\n')[0].replace(/^[a-zA-Z.]+: /, '');
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
/** Sullam's world in a frame: made once per document, on the session that frame belongs to. */
interface World {
  s: CDPSession;
  frameId: string;
  loaderId: string;
  contextId: number;
}
const WORLD = 'sullam-reader';
/** A script that finds the element numbered `ref` in this frame, inside components too, or null. */
const findRefJs = (ref: number) =>
  `(() => { const want = '[data-sullam-ref="${Number(ref)}"]'; const look = (root) => { const hit = root.querySelector(want); if (hit) return hit; for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { const h = look(el.shadowRoot); if (h) return h; } return null; }; return look(document); })()`;
/** Resolves with what `p` gives, or null when it takes longer than `ms`. */
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p.catch(() => null), sleep(ms).then(() => null)]);

// ---- which Chrome ---------------------------------------------------------------------------------

const PLACES: Record<string, string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium'],
  win32: [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ],
};
let found: string | null | undefined;
/** A Chromium-family browser installed on this computer, or null. */
export function findChrome(): string | null {
  if (found !== undefined) return found;
  found = (PLACES[process.platform] || []).find((p) => p && fs.existsSync(p)) || null;
  return found;
}

// ---- one person's browser ---------------------------------------------------------------------------

interface Box {
  userId: string;
  ctx: BrowserContext;
  windowed: boolean;
  pages: Set<ChromePage>;
  /** The blank tab a new browser starts with, given to the first page asked for. */
  spare: Tab | null;
  /** How many of its pages the person is being shown now. */
  showing: number;
  idle?: NodeJS.Timeout;
  /** While it is a window the person may quit at any moment: its sign-ins are kept as they change. */
  saver?: NodeJS.Timeout;
  keptJson?: string;
  dead: boolean;
}

let seq = 0;

class ChromePage implements Page, RichPage {
  readonly id = `c${++seq}`;
  closed = false;
  readonly rich: RichPage = this;
  onHandBack?: () => void;
  /** Set while the browser is being reopened as a window: the tabs go and come back. */
  moving = false;
  /** The page, then any tab it opened and Sullam followed, newest last. */
  private tabs: Tab[] = [];
  private frames = new Map<number, Frame>();
  private notes: string[] = [];
  private question = '';
  /** The "are you sure?" this click may answer OK to, as it was read: '' for none. */
  private sayYes = '';
  private fileFor: UploadFile | null = null;
  private filed: Promise<boolean> | null = null;
  /** The person has this page's window in front of them now. */
  private showing = false;
  private sessions = new WeakMap<Tab, Promise<CDPSession>>();
  /** A frame from another site runs in a process of its own, with a session of its own; null: it shares its tab's. */
  private ownSessions = new WeakMap<Frame, Promise<CDPSession | null>>();
  /** A click or a key of Sullam's is under way (settle): only then is a new tab the page opens followed. */
  private acting = false;
  private worlds = new WeakMap<Frame, World>();

  constructor(
    private driver: ChromeDriver,
    public box: Box,
    readonly userId: string,
    first: Tab,
  ) {
    this.adopt(first);
  }

  private get cur(): Tab {
    const t = this.tabs[this.tabs.length - 1];
    if (!t) throw new Error('The page is no longer open. Open it again with browser_open.');
    return t;
  }

  /** Follows a tab: its new tabs, its questions, its downloads and file pickers. */
  private adopt(tab: Tab) {
    this.tabs.push(tab);
    tab.on('popup', (p) => {
      // A tab the page opens by itself (on a timer, as it loads) could put any site in front of Sullam: closed.
      // While the person has the window (a hand-over, signing in) the tabs they open are theirs: kept.
      if (!this.acting && !this.showing) {
        void p.close().catch(() => {});
        this.notes.push('The page opened a new tab by itself. Sullam closed it and stayed on this page.');
        return;
      }
      this.adopt(p);
      this.notes.push('That opened a new tab, and Sullam is on it now. browser_back returns to the page that opened it.');
    });
    tab.on('close', () => {
      this.tabs = this.tabs.filter((t) => t !== tab);
      if (this.tabs.length || this.moving || this.closed) return;
      // The person closed it themself: it no longer holds the window, and the browser may stop when idle.
      this.closed = true;
      if (this.showing) this.box.showing = Math.max(0, this.box.showing - 1);
      this.showing = false;
      this.driver.left(this);
    });
    tab.on('dialog', (d) => void this.answer(d));
    tab.on('download', (d) => {
      this.notes.push(`The page offered a file to download (“${clean(d.suggestedFilename()).slice(0, 80)}”). Sullam’s browser does not download files.`);
      void d.cancel().catch(() => {});
    });
    tab.on('filechooser', (c) => {
      const file = this.fileFor;
      this.fileFor = null;
      if (file) this.filed = c.setFiles(file).then(
        () => true,
        () => false,
      );
      else this.notes.push('That opened a file picker. To put a file there, use browser_upload with the same number.');
    });
  }

  /** The page's own pop-up questions. A message is acknowledged; "are you sure?" gets Cancel unless this step said yes. */
  private async answer(d: Dialog) {
    const text = clean(d.message()).slice(0, 300);
    const type = d.type();
    try {
      if (type === 'beforeunload') return await d.accept();
      if (type === 'alert') {
        this.notes.push(`The page showed a message: “${text}”.`);
        return await d.accept();
      }
      if (type === 'confirm') {
        // OK only to the question that was read and said yes to; another one gets Cancel, and is said.
        if (this.sayYes && text.slice(0, 200) === this.sayYes) {
          this.sayYes = '';
          this.question = '';
          this.notes.push(`The page asked “${text}” and Sullam answered OK.`);
          return await d.accept();
        }
        const other = !!this.sayYes;
        this.sayYes = '';
        this.question = text;
        if (other) {
          this.notes.push(`The page asked “${text}”, which is not the question the OK was for, so Sullam answered Cancel and nothing was done.`);
          return await d.dismiss();
        }
        this.notes.push(`The page asked “${text}” and Sullam answered Cancel, so nothing was done. To answer OK, click the same thing again with confirm: true.`);
        return await d.dismiss();
      }
      this.notes.push(`The page asked for something to be typed in a pop-up (“${text}”). Sullam does not answer those: hand the step to the person.`);
      await d.dismiss();
    } catch {
      /* the page went away with its question */
    }
  }

  asked() {
    return this.question;
  }

  /** The control that has the focus, in whichever frame holds it; a frame from another site says which. */
  async focused(): Promise<(Focused & { host?: string }) | null> {
    const tab = this.cur;
    const top = hostOf(tab.url());
    let inFrame = false;
    for (const f of tab.frames()) {
      if (f.isDetached()) continue;
      const r = await within(this.inWorld<Focused | null>(f, focusedJs).catch(() => null), 2_000);
      if (!r) continue;
      if (r.inFrame) {
        inFrame = true;
        continue;
      }
      const site = r.origin === 'null' ? NO_SITE : hostOf(r.origin || '') || hostOf(f.url());
      return { ...r, ...(site && site !== top ? { host: site } : {}) };
    }
    // The focus is inside a frame that could not be read: nobody can say what a key would do there.
    return inFrame ? { kind: 'frame', label: '', inFrame: true } : null;
  }

  // ---- raw protocol commands, for pictures of the page ----
  private session(tab: Tab) {
    let s = this.sessions.get(tab);
    if (!s) {
      s = this.box.ctx.newCDPSession(tab);
      this.sessions.set(tab, s);
    }
    return s;
  }
  async send(method: string, params: any = {}, timeoutMs = 30_000): Promise<any> {
    const s = await this.session(this.cur);
    const r = await within(s.send(method as any, params) as Promise<any>, timeoutMs);
    if (r === null) throw new Error(`The browser did not answer ${method} in time.`);
    return r;
  }
  on(): () => void {
    return () => {};
  }

  async close() {
    if (this.showing) this.box.showing = Math.max(0, this.box.showing - 1);
    this.showing = false;
    this.closed = true;
    const tabs = this.tabs;
    this.tabs = [];
    for (const t of tabs) await t.close().catch(() => {});
    this.driver.left(this);
  }

  // ---- the window, for the person ----
  async show(_why: string) {
    await this.driver.asWindow(this.userId);
    const tab = this.cur;
    await tab.bringToFront().catch(() => {});
    await this.windowState('normal');
    if (!this.showing) this.box.showing++;
    this.showing = true;
  }
  async hide() {
    if (this.showing) this.box.showing = Math.max(0, this.box.showing - 1);
    this.showing = false;
    if (this.closed || !this.box.windowed || this.box.showing) return;
    await this.windowState('minimized');
  }
  async windowState(state: 'normal' | 'minimized') {
    try {
      const s = await this.session(this.cur);
      const { windowId } = (await s.send('Browser.getWindowForTarget' as any)) as any;
      await s.send('Browser.setWindowBounds' as any, { windowId, bounds: { windowState: state } });
    } catch {
      /* no window to move */
    }
  }

  /** After the browser was reopened as a window: this page again, at the address it was on. */
  async rehome(box: Box, url: string) {
    this.box = box;
    this.tabs = [];
    this.frames.clear();
    const tab = box.spare || (await box.ctx.newPage());
    box.spare = null;
    this.adopt(tab);
    this.moving = false;
    if (/^https?:/i.test(url)) await tab.goto(url, { waitUntil: 'load', timeout: LOAD_MS }).catch(() => {});
    this.notes.push('Sullam’s browser was reopened as a window for the person, so this page was loaded afresh: anything filled in before that is gone.');
  }
  address() {
    try {
      return this.cur.url();
    } catch {
      return '';
    }
  }

  // ---- reading ----
  async goto(url: string): Promise<string | null> {
    try {
      await this.cur.goto(url, { waitUntil: 'load', timeout: LOAD_MS });
    } catch (e) {
      const m = String(e instanceof Error ? e.message : e);
      // Slow to finish is not a failure: what has loaded is read.
      if (!/Timeout .* exceeded/i.test(m)) return /net::[A-Z_]+/.exec(m)?.[0] || firstLine(e);
    }
    await sleep(400);
    return null;
  }

  private async readFrame(f: Frame, start: number, room: number) {
    return await this.inWorld<Snapshot & { next: number }>(f, readingJs(start, room, true));
  }

  // ---- Sullam's own world in each frame ----
  // Sullam's scripts run in a world of their own in every frame (an isolated world, as browser extensions use),
  // never in the page's. A page can rewrite what its own scripts see of its text, controls and layout
  // (innerText, querySelectorAll, getBoundingClientRect), or watch for Sullam's calls, in its own world only;
  // here it can neither feed Sullam a false reading nor tell that it is being read. Playwright's evaluate runs
  // in the page's world, so reading and looking at a control go through the DevTools protocol instead (as
  // page.ts does on the other drivers); Playwright's own clicking and typing already keep to a world of their own.
  // The page and Sullam still share the elements themselves, so the numbers it writes on them are found again.
  private frameSession(f: Frame): Promise<{ s: CDPSession; own: boolean }> {
    const tab = f.page();
    if (f === tab.mainFrame()) return this.session(tab).then((s) => ({ s, own: false }));
    let own = this.ownSessions.get(f);
    if (!own) {
      own = this.box.ctx.newCDPSession(f).catch(() => null);
      this.ownSessions.set(f, own);
    }
    return own.then(async (s) => (s ? { s, own: true } : { s: await this.session(tab), own: false }));
  }

  /** The frame's protocol id and current document. Playwright does not give the id, so a frame inside the page is found by its address and name. */
  private async frameIds(f: Frame, s: CDPSession, own: boolean): Promise<{ id: string; loaderId: string } | null> {
    const { frameTree } = (await s.send('Page.getFrameTree' as any)) as any;
    const root = frameTree?.frame;
    if (!root) return null;
    if (own || f === f.page().mainFrame()) return { id: root.id, loaderId: root.loaderId };
    const flat: any[] = [];
    const walk = (n: any) => {
      for (const c of n?.childFrames || []) {
        flat.push(c.frame);
        walk(c);
      }
    };
    walk(frameTree);
    const key = (url: string, name: string) => `${url}\n${name}`;
    const want = key(f.url(), f.name());
    const same = flat.filter((x) => key(`${x.url}${x.urlFragment || ''}`, x.name || '') === want);
    if (same.length <= 1) return same[0] ? { id: same[0].id, loaderId: same[0].loaderId } : null;
    // Frames with the same address and name are told apart by their order. A wrong guess reads the other one,
    // and its numbers are then not found in this frame, so a step on them fails instead of landing elsewhere.
    const twins = f.page().frames().filter((g) => g !== f.page().mainFrame() && key(g.url(), g.name()) === want);
    const x = same[Math.max(0, twins.indexOf(f))] || same[0];
    return { id: x.id, loaderId: x.loaderId };
  }

  private async world(f: Frame): Promise<World> {
    const { s, own } = await this.frameSession(f);
    const ids = await this.frameIds(f, s, own);
    if (!ids) throw new Error('The page could not be read apart from its own scripts.');
    const had = this.worlds.get(f);
    if (had && had.s === s && had.frameId === ids.id && had.loaderId === ids.loaderId) return had;
    const made = (await s.send('Page.createIsolatedWorld' as any, { frameId: ids.id, worldName: WORLD })) as any;
    if (typeof made?.executionContextId !== 'number') throw new Error('The page could not be read apart from its own scripts.');
    const w = { s, frameId: ids.id, loaderId: ids.loaderId, contextId: made.executionContextId };
    this.worlds.set(f, w);
    return w;
  }

  /** Runs `expression` in Sullam's world in the frame and gives back its value. */
  private async inWorld<T>(f: Frame, expression: string): Promise<T> {
    for (let i = 0; i < 2; i++) {
      let w: World;
      try {
        w = await this.world(f);
      } catch (e) {
        // A frame from another site that moved to a new process leaves its old session closed: a new one, once.
        if (i === 0 && /closed|detached|target/i.test(String(e))) {
          this.ownSessions.delete(f);
          this.worlds.delete(f);
          continue;
        }
        throw e;
      }
      const r = (await within(
        (w.s.send('Runtime.evaluate' as any, { expression, contextId: w.contextId, returnByValue: true, awaitPromise: true }) as Promise<any>).catch((e: unknown) => ({ failed: e })),
        10_000,
      )) as any;
      // The world went with its document between the two calls: make a new one, once.
      // Or its session went with an old process: a new session too.
      if (r?.failed && /context|closed|detached|target/i.test(String(r.failed))) {
        this.worlds.delete(f);
        if (!/context/i.test(String(r.failed))) this.ownSessions.delete(f);
        continue;
      }
      if (r?.failed) throw r.failed;
      if (r === null) throw new Error('The page did not answer in time.');
      if (r.exceptionDetails) throw new Error(firstLine(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'The page could not be read.'));
      return r.result?.value as T;
    }
    throw new Error('The page could not be read apart from its own scripts.');
  }

  /** What Sullam's world says about the thing numbered `ref`; `look` is a function of the element, as a script. */
  private async lookAt<T>(ref: number, look: string): Promise<T> {
    const f = this.frames.get(ref);
    if (!f || f.isDetached()) throw new Error(`Nothing numbered ${ref} is on the page any more. Read the page again.`);
    return await this.inWorld<T>(f, `((el) => (el ? (${look})(el) : null))(${findRefJs(ref)})`);
  }

  async read(): Promise<Snapshot> {
    const tab = this.cur;
    const main = tab.mainFrame();
    let first: (Snapshot & { next: number }) | null = null;
    // A page on its way somewhere else answers once it has arrived.
    for (let i = 0; i < 3 && !first; i++) {
      first = await this.readFrame(main, 0, MAX_ITEMS).catch(() => null);
      if (!first) await tab.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
    }
    if (!first) throw new Error('The page could not be read just now. Try browser_read again.');
    this.frames.clear();
    let items: Item[] = first.items;
    let text = first.text;
    let n = first.next;
    for (const it of items) this.frames.set(it.ref, main);
    let read = 0;
    for (const f of tab.frames()) {
      if (f === main || f.isDetached() || read >= MAX_FRAMES || items.length >= MAX_ITEMS) continue;
      const got = await within(
        (async () => {
          const el = await f.frameElement();
          const box = await el.boundingBox();
          if (!box || box.width < 40 || box.height < 30 || !(await el.isVisible())) return null;
          const name = clean((await el.getAttribute('title')) || (await el.getAttribute('aria-label')) || (await el.getAttribute('name')));
          const r = await this.readFrame(f, n, MAX_ITEMS - items.length);
          // The frame's real origin, from inside it: a blank or srcdoc frame shares its maker's, which its address does not say.
          const origin = await this.inWorld<string>(f, 'self.origin').catch(() => '');
          return r.text || r.items.length ? { name, r, origin } : null;
        })(),
        3_000,
      );
      if (!got) continue;
      read++;
      const label = (got.name || got.r.title || hostOf(f.url()) || 'frame').slice(0, 60);
      const site = got.origin === 'null' ? NO_SITE : hostOf(got.origin || '') || hostOf(f.url());
      for (const it of got.r.items) {
        it.frame = label;
        if (site && site !== hostOf(first.url)) it.host = site;
        this.frames.set(it.ref, f);
      }
      items = items.concat(got.r.items);
      n = got.r.next;
      if (got.r.text) text += `\n\n[Inside the frame “${label}”]\n${got.r.text}`;
    }
    const notes = this.notes.splice(0);
    return { title: first.title, url: first.url, text, items, ...(notes.length ? { notes } : {}) };
  }

  // ---- acting ----
  private async loc(ref: number): Promise<Locator> {
    const gone = new Error(`Nothing numbered ${ref} is on the page any more. Read the page again.`);
    const f = this.frames.get(ref);
    if (!f || f.isDetached()) throw gone;
    const l = f.locator(`[data-sullam-ref="${Number(ref)}"]`);
    if (!(await l.count().catch(() => 0))) throw gone;
    return l.first();
  }

  private why(e: unknown, ref: number, doing: string): Error {
    const m = String(e instanceof Error ? e.message : e);
    if (/intercepts pointer events/.test(m)) return new Error(`Something on the page is covering number ${ref} (often a cookie notice or a pop-up). Read the page again and deal with that first.`);
    if (/not visible/.test(m)) return new Error(`Number ${ref} is not showing on the page now. Read the page again.`);
    if (/not enabled|disabled/.test(m)) return new Error(`Number ${ref} is switched off on the page.`);
    if (/detached|not attached|Target (page|closed)|has been closed/.test(m)) return new Error(`Nothing numbered ${ref} is on the page any more. Read the page again.`);
    if (/not an? <?(input|select|textarea)|cannot be filled|not editable|contenteditable/i.test(m)) return new Error(`Number ${ref} is not a box to type in.`);
    if (/Timeout/.test(m)) return new Error(`The page did not let Sullam ${doing} number ${ref} in time. Read the page again.`);
    return new Error(firstLine(e));
  }

  /** Does one thing, then waits for the page to arrive if that sent it somewhere (or opened a tab). */
  private async settle(act: () => Promise<void>) {
    const tab = this.cur;
    const main = tab.mainFrame();
    let started = false;
    let arrived = false;
    let popped = false;
    const onRequest = (r: any) => {
      if (r.isNavigationRequest() && r.frame() === main) started = true;
    };
    const onNav = (f: Frame) => {
      if (f === main) arrived = true;
    };
    const onPopup = () => (popped = true);
    tab.on('request', onRequest);
    tab.on('framenavigated', onNav);
    tab.on('popup', onPopup);
    this.acting = true;
    try {
      await act();
      await sleep(700);
      for (let i = 0; started && !arrived && i < 100 && !tab.isClosed(); i++) await sleep(100);
    } finally {
      this.acting = false;
      tab.off('request', onRequest);
      tab.off('framenavigated', onNav);
      tab.off('popup', onPopup);
    }
    if (started || arrived || popped) {
      const now = this.tabs[this.tabs.length - 1];
      await now?.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
      await sleep(400);
    } else await sleep(300);
  }

  async click(ref: number, opts: { confirm?: string } = {}) {
    const l = await this.loc(ref);
    this.sayYes = opts.confirm || '';
    try {
      await this.settle(() => l.click({ timeout: ACT_MS }));
    } catch (e) {
      throw this.why(e, ref, 'click');
    } finally {
      this.sayYes = '';
    }
  }

  async type(ref: number, text: string) {
    const l = await this.loc(ref);
    try {
      await l.fill(text, { timeout: ACT_MS });
    } catch (e) {
      throw this.why(e, ref, 'type into');
    }
    await sleep(200);
  }

  async choose(ref: number, option: string): Promise<'ok' | 'none' | 'nomatch'> {
    const l = await this.loc(ref);
    const opts = await this.lookAt<{ text: string; value: string }[] | null>(
      ref,
      `(el) => (el.tagName === 'SELECT' ? Array.from(el.options).map((o) => ({ text: String(o.text).trim().toLowerCase(), value: String(o.value).toLowerCase() })) : null)`,
    );
    if (!opts) return 'none';
    const want = option.trim().toLowerCase();
    let i = opts.findIndex((o) => o.text === want || o.value === want);
    if (i < 0) i = opts.findIndex((o) => o.text.includes(want));
    if (i < 0) return 'nomatch';
    try {
      await l.selectOption({ index: i }, { timeout: ACT_MS });
    } catch (e) {
      throw this.why(e, ref, 'choose in');
    }
    await sleep(200);
    return 'ok';
  }

  async press(key: string) {
    const tab = this.cur;
    await this.settle(() => tab.keyboard.press(key));
  }

  async back() {
    const tab = this.cur;
    const before = tab.url();
    const r = await tab.goBack({ waitUntil: 'load', timeout: 10_000 }).catch(() => null);
    // Nothing to go back to in a tab Sullam followed: close it, and the page that opened it is the page again.
    if (!r && tab.url() === before && this.tabs.length > 1) {
      await tab.close().catch(() => {});
      this.notes.push('That tab had nothing to go back to, so it was closed. This is the page that opened it.');
    }
    await sleep(400);
  }

  async upload(ref: number, file: UploadFile) {
    const l = await this.loc(ref);
    // 'field', 'sends' (a button that submits its form), 'goes' (a link to another page) or 'button'.
    const what = await this.lookAt<string | null>(
      ref,
      `(el) => el.tagName === 'INPUT' && el.type === 'file' ? 'field' : (el.tagName === 'BUTTON' && (el.getAttribute('type') || 'submit').toLowerCase() === 'submit' && el.form) || (el.tagName === 'INPUT' && ['submit', 'image'].includes(el.type)) ? 'sends' : el.tagName === 'A' && /^https?:/i.test(el.href) && !/#/.test(el.getAttribute('href') || '') ? 'goes' : 'button'`,
    ).catch(() => null);
    if (what === 'sends') throw new Error(`Number ${ref} is a button that sends its form, not one that opens a file picker. Put the file into the form's file field.`);
    if (what === 'goes') throw new Error(`Number ${ref} is a link to another page, not one that opens a file picker. Look for the file field.`);
    try {
      if (what === 'field') await l.setInputFiles(file, { timeout: ACT_MS });
      else {
        // A button that opens a file picker: the picker never shows, the file goes straight in.
        this.fileFor = file;
        this.filed = null;
        await this.settle(() => l.click({ timeout: ACT_MS }));
        for (let i = 0; i < 50 && !this.filed; i++) await sleep(100);
        const pending = this.filed as Promise<boolean> | null;
        this.fileFor = null;
        if (!pending) throw new Error(`Number ${ref} did not open a file picker. Read the page again and look for the file field.`);
        if (!(await pending)) throw new Error('The page did not take the file.');
      }
    } catch (e) {
      this.fileFor = null;
      if (e instanceof Error && /file picker|did not take/.test(e.message)) throw e;
      throw this.why(e, ref, 'put a file into');
    }
    await sleep(400);
  }
}

// ---- the driver -------------------------------------------------------------------------------------

export class ChromeDriver implements Driver {
  kind = 'chrome' as const;
  /** A window can be shown only where the person sits at this computer. */
  canShow = config.desktop;
  private boxes = new Map<string, Box>();
  private starting = new Map<string, Promise<Box>>();

  constructor(
    private exe: string,
    private proxy: () => Promise<BrowserProxy>,
  ) {}

  private profile(userId: string) {
    return path.join(config.dataDir, 'browser', userId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  }

  /** A profile left locked by a browser that is no longer running is unlocked. */
  private unlock(dir: string) {
    try {
      const pid = Number(fs.readlinkSync(path.join(dir, 'SingletonLock')).split('-').pop());
      if (pid) process.kill(pid, 0);
      return false; // that browser is running
    } catch (e: any) {
      if (e?.code !== 'ESRCH') return false;
    }
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.rmSync(path.join(dir, f), { force: true });
    return true;
  }

  /** The sign-ins a browser forgets when it closes (cookies with no end date), kept sealed in the data folder. */
  private kept(userId: string) {
    return path.join(config.dataDir, 'browser', `${userId.replace(/[^a-zA-Z0-9_-]/g, '_')}.session`);
  }
  private async keep(box: Box) {
    if (box.dead) return;
    try {
      const json = JSON.stringify((await box.ctx.cookies()).filter((c) => c.expires === -1));
      if (json === box.keptJson) return;
      const sealed = seal(json);
      if (!sealed) return;
      fs.writeFileSync(this.kept(box.userId), sealed, { mode: 0o600 });
      box.keptJson = json;
    } catch {
      /* the browser went away first: what was kept before stays */
    }
  }
  private async giveBack(box: Box) {
    try {
      const plain = unseal(fs.readFileSync(this.kept(box.userId), 'utf8'));
      const list = plain ? JSON.parse(plain) : [];
      if (Array.isArray(list) && list.length) await box.ctx.addCookies(list);
    } catch {
      /* nothing kept, or not readable any more */
    }
  }

  private async launch(userId: string, windowed: boolean, fresh = true): Promise<Box> {
    const { chromium } = await import('playwright-core');
    const p = await this.proxy();
    const dir = this.profile(userId);
    fs.mkdirSync(dir, { recursive: true });
    const start = () =>
      chromium.launchPersistentContext(dir, {
        executablePath: this.exe,
        headless: !windowed,
        // Playwright switches Chrome's sandbox off unless told otherwise. This browser opens any site: it stays on.
        chromiumSandbox: true,
        proxy: { server: `http://127.0.0.1:${p.port}` },
        viewport: { width: 1280, height: 900 },
        acceptDownloads: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        timeout: 30_000,
        args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-sync', '--disable-domain-reliability', '--deny-permission-prompts', '--no-pings', '--mute-audio', ...(windowed ? ['--window-size=1300,1000'] : [])],
      });
    let ctx: BrowserContext;
    try {
      ctx = await start();
    } catch (e) {
      if (!this.unlock(dir)) throw new Error(`The browser could not start: ${firstLine(e)}`);
      ctx = await start().catch((e2) => {
        throw new Error(`The browser could not start: ${firstLine(e2)}`);
      });
    }
    ctx.setDefaultTimeout(10_000);
    ctx.setDefaultNavigationTimeout(LOAD_MS);
    const box: Box = { userId, ctx, windowed, pages: new Set(), spare: ctx.pages()[0] || null, showing: 0, dead: false };
    ctx.on('close', () => {
      box.dead = true;
      if (box.idle) clearTimeout(box.idle);
      if (box.saver) clearInterval(box.saver);
      if (this.boxes.get(userId) === box) this.boxes.delete(userId);
      // The person quit the browser, or it stopped: its pages are gone (unless they are on their way to a window).
      for (const pg of box.pages) if (!pg.moving) pg.closed = true;
    });
    this.boxes.set(userId, box);
    if (fresh) await this.giveBack(box);
    if (windowed) {
      box.saver = setInterval(() => void this.keep(box), 10_000);
      box.saver.unref();
    }
    return box;
  }

  private async boxFor(userId: string): Promise<Box> {
    const have = this.boxes.get(userId);
    if (have && !have.dead) return have;
    let s = this.starting.get(userId);
    if (!s) {
      s = this.launch(userId, config.desktop && process.env.SULLAM_BROWSER_WINDOW === '1').finally(() => this.starting.delete(userId));
      this.starting.set(userId, s);
    }
    return s;
  }

  async open(userId: string): Promise<Page> {
    const box = await this.boxFor(userId);
    if (box.idle) clearTimeout(box.idle);
    const tab = box.spare || (await box.ctx.newPage());
    box.spare = null;
    const page = new ChromePage(this, box, userId, tab);
    box.pages.add(page);
    // A new tab brings a minimised window back up: put it away again unless the person is using it.
    if (box.windowed && !box.showing && process.env.SULLAM_BROWSER_WINDOW !== '1') await page.windowState('minimized');
    return page;
  }

  /** A page was closed: with none left, the browser stops after a while. */
  left(page: ChromePage) {
    const box = page.box;
    box.pages.delete(page);
    if (box.pages.size || box.dead) return;
    if (box.idle) clearTimeout(box.idle);
    box.idle = setTimeout(() => {
      if (!box.pages.size && !box.dead) void this.keep(box).then(() => box.ctx.close().catch(() => {}));
    }, IDLE_MS);
    box.idle.unref();
  }

  /**
   * Brings one person's browser back as a window, for a step they do themselves. Its sign-ins come along
   * (the ones a browser forgets when it closes are carried over by hand) and each open page is reopened at
   * its address; what was half filled in on a page is lost, and the page says so when it is next read.
   */
  asWindow(userId: string): Promise<void> {
    // One at a time for a person: two hand-overs at once would each close and reopen the same browser.
    const busy = this.windowing.get(userId);
    if (busy) return busy;
    const p = this.toWindow(userId).finally(() => this.windowing.delete(userId));
    this.windowing.set(userId, p);
    return p;
  }
  private windowing = new Map<string, Promise<void>>();

  private async toWindow(userId: string) {
    const old = await this.boxFor(userId);
    if (old.windowed) return;
    const pages = [...old.pages].filter((p) => !p.closed);
    const where = pages.map((p) => p.address());
    const cookies = await old.ctx.cookies().catch(() => []);
    for (const p of pages) p.moving = true;
    old.pages.clear();
    await old.ctx.close().catch(() => {});
    let box: Box;
    try {
      box = await this.launch(userId, true, false);
    } catch (e) {
      for (const p of pages) {
        p.moving = false;
        p.closed = true;
      }
      throw e;
    }
    await box.ctx.addCookies(cookies.filter((c) => c.expires === -1)).catch(() => {});
    for (let i = 0; i < pages.length; i++) {
      box.pages.add(pages[i]);
      await pages[i].rehome(box, where[i]);
    }
  }

  async forget(userId: string) {
    const box = this.boxes.get(userId);
    if (box) {
      for (const p of box.pages) p.closed = true;
      await box.ctx.close().catch(() => {});
    }
    fs.rmSync(this.profile(userId), { recursive: true, force: true });
    fs.rmSync(this.kept(userId), { force: true });
  }

  async stop() {
    const all = [...this.boxes.values()];
    this.boxes.clear();
    for (const b of all) {
      await this.keep(b);
      await b.ctx.close().catch(() => {});
    }
  }
}
