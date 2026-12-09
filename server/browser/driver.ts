// Sullam's own browser, under the browser tools (stages 5C and 5D). Two ways to have one:
// - A real Chrome, Edge or Chromium on this computer, with a profile kept for Sullam and driven with
//   Playwright (chrome.ts). In the Mac app it is found by itself; on a server an administrator names it
//   (SULLAM_BROWSER_PATH, or "auto" to look in the usual places). This is the one that works on real sites.
// - In the Mac app where no such browser is installed: windows of the app itself (desktop/browser.mjs in
//   the main process), reached over the IPC channel the app opens when it starts this server and spoken to
//   in raw Chrome DevTools Protocol commands. It reads and acts on the page itself only: no frames, no new
//   tabs, no files.
// Each person has their own profile, never the app's own session or the person's own browser, and every
// request either browser makes goes through proxy.ts.
import fs from 'node:fs';
import { config } from '../config.ts';
import { inApp, onApp, toApp } from '../parent.ts';
import { ChromeDriver, findChrome } from './chrome.ts';
import { startProxy, type BrowserProxy } from './proxy.ts';
import type { Focused, Snapshot } from './reading.ts';

/** A file for a page: the name the site sees, and what is in it. */
export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** What a page on a real Chrome does itself, instead of taking raw protocol commands (chrome.ts). */
export interface RichPage {
  /** Goes to an address; the browser's own error text when it could not, or null. */
  goto(url: string): Promise<string | null>;
  /** Reads the page and every frame showing on it, numbering what can be used. */
  read(): Promise<Snapshot>;
  /** `confirm`: the page's question, as it was read, that this click may answer OK to. */
  click(ref: number, opts?: { confirm?: string }): Promise<void>;
  type(ref: number, text: string): Promise<void>;
  choose(ref: number, option: string): Promise<'ok' | 'none' | 'nomatch'>;
  press(key: string): Promise<void>;
  back(): Promise<void>;
  /** Puts a file into a file field, or into the picker a button opens. */
  upload(ref: number, file: UploadFile): Promise<void>;
  /** The page's last "are you sure?" that was answered Cancel, or ''. */
  asked(): string;
  /** The control that has the focus, in whichever frame holds it (`host`: that frame's site when it is another), or null. */
  focused(): Promise<(Focused & { host?: string }) | null>;
}

export interface Page {
  readonly id: string;
  send(method: string, params?: any, timeoutMs?: number): Promise<any>;
  /** Listens for a protocol event on this page; returns the way to stop listening. */
  on(method: string, fn: (params: any) => void): () => void;
  close(): Promise<void>;
  closed: boolean;
  /** Set on a real Chrome: page.ts asks this instead of sending protocol commands. */
  rich?: RichPage;
  /** Where the person sits at this computer: show the window to them (hand-over), and hide it again. */
  show?(why: string): Promise<void>;
  hide?(): Promise<void>;
  /** Set when the person closed the window they were shown. */
  onHandBack?: () => void;
}

export interface Driver {
  kind: 'mac' | 'chrome' | 'test';
  /** Whether the person can be shown the page (to sign in or finish a step themselves). */
  canShow: boolean;
  open(userId: string): Promise<Page>;
  /** Forgets one person's browser profile (cookies and sign-ins). */
  forget(userId: string): Promise<void>;
  stop(): Promise<void>;
}

const CALL_MS = 30_000;

// ---- the shared proxy ------------------------------------------------------------------------------

let proxy: Promise<BrowserProxy> | null = null;
export function browserProxy(): Promise<BrowserProxy> {
  proxy ??= startProxy().catch((e) => {
    proxy = null;
    throw e;
  });
  return proxy;
}

// ---- protocol messages ----------------------------------------------------------------------------

type Listener = (params: any) => void;
class Wire {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private listeners = new Map<string, Set<Listener>>(); // key: `${session}|${method}`
  constructor(private write: (msg: any) => void) {}
  send(method: string, params: any = {}, session?: string, timeoutMs = CALL_MS): Promise<any> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser did not answer ${method} in time.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params, ...(session ? { sessionId: session } : {}) });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }
  on(method: string, fn: Listener, session = '') {
    const k = `${session}|${method}`;
    if (!this.listeners.has(k)) this.listeners.set(k, new Set());
    this.listeners.get(k)!.add(fn);
    return () => this.listeners.get(k)?.delete(fn);
  }
  receive(m: any) {
    if (m && typeof m.id === 'number' && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message || String(m.error)));
      else p.resolve(m.result);
      return;
    }
    if (m?.method) for (const fn of this.listeners.get(`${m.sessionId || ''}|${m.method}`) || []) fn(m.params || {});
  }
  failAll(why: string) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    this.pending.clear();
  }
}

// ---- windows of the Mac app ----------------------------------------------------------------------------

class MacDriver implements Driver {
  kind = 'mac' as const;
  canShow = true;
  private wire: Wire;
  private handBack = new Map<string, () => void>();
  constructor() {
    this.wire = new Wire((m) => toApp({ t: 'browser', ...m }));
    onApp((m: any) => {
      if (m?.t !== 'browser') return;
      if (m.method === 'Sullam.handBack') this.handBack.get(m.params?.page)?.();
      this.wire.receive(m);
    });
  }
  async open(userId: string): Promise<Page> {
    const p = await browserProxy();
    const { page: id } = await this.wire.send('Sullam.open', { user: userId, proxyPort: p.port }, undefined, 20_000);
    const page: Page = {
      id,
      closed: false,
      send: (method, params, ms) => this.wire.send('Sullam.cdp', { page: id, method, params: params || {} }, undefined, ms),
      on: (method, fn) => this.wire.on(method, fn, id),
      close: async () => {
        page.closed = true;
        this.handBack.delete(id);
        await this.wire.send('Sullam.close', { page: id }).catch(() => {});
      },
      show: async (why) => void (await this.wire.send('Sullam.show', { page: id, why })),
      hide: async () => void (await this.wire.send('Sullam.hide', { page: id }).catch(() => {})),
    };
    this.handBack.set(id, () => page.onHandBack?.());
    this.wire.on('Sullam.closed', () => (page.closed = true), id);
    return page;
  }
  async forget(userId: string) {
    await this.wire.send('Sullam.forget', { user: userId }, undefined, 20_000);
  }
  async stop() {}
}

// ---- which one ------------------------------------------------------------------------------------------

let testDriver: Driver | null = null;
/** For checks: a stand-in browser. */
export function setDriverForTests(d: Driver | null) {
  testDriver = d;
  driver = null;
}

/** The real browser to drive here, if there is one: named by the administrator, or found (the Mac app, or "auto"). */
function chromeHere(): { exe: string | null; why: string } {
  const named = (process.env.SULLAM_BROWSER_PATH || '').trim();
  const inMacApp = config.desktop && inApp();
  // SULLAM_BROWSER_ENGINE=app keeps the Mac app on its own windows.
  if (inMacApp && process.env.SULLAM_BROWSER_ENGINE === 'app') return { exe: null, why: '' };
  if (named && named !== 'auto') return fs.existsSync(named) ? { exe: named, why: '' } : { exe: null, why: `No browser at SULLAM_BROWSER_PATH (${named}).` };
  if (named === 'auto' || inMacApp) return { exe: findChrome(), why: named === 'auto' ? 'SULLAM_BROWSER_PATH is "auto", but no Chrome, Edge or Chromium was found on this computer.' : '' };
  return { exe: null, why: '' };
}

/** Where Sullam's browser can come from here, or why it cannot. */
export function browserWhere(): { ok: boolean; kind: Driver['kind'] | null; why: string; canShow: boolean } {
  if (testDriver) return { ok: true, kind: 'test', why: '', canShow: testDriver.canShow };
  const c = chromeHere();
  if (c.exe) return { ok: true, kind: 'chrome', why: '', canShow: config.desktop };
  if (config.desktop && inApp()) return { ok: true, kind: 'mac', why: '', canShow: true };
  if (c.why) return { ok: false, kind: null, why: c.why, canShow: false };
  return { ok: false, kind: null, why: config.desktop ? 'Sullam’s browser needs the Sullam app for Mac.' : 'This server has no browser. An administrator can install Chrome or Chromium and set SULLAM_BROWSER_PATH.', canShow: false };
}

let driver: Driver | null = null;
export function getDriver(): Driver {
  if (testDriver) return testDriver;
  if (driver) return driver;
  const w = browserWhere();
  if (!w.ok) throw new Error(w.why);
  driver = w.kind === 'mac' ? new MacDriver() : new ChromeDriver(chromeHere().exe!, browserProxy);
  return driver;
}

export async function stopDriver() {
  await driver?.stop().catch(() => {});
  driver = null;
}
