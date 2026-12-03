// Sullam's own browser, under the browser tools (stages 5C and 5D). Two ways to have one, behind one
// small interface (a page that takes Chrome DevTools Protocol commands):
// - In the Mac app: windows of the app itself (desktop/browser.mjs in the main process), reached over
//   the IPC channel the app opens when it starts this server. Each person has their own profile
//   (persist:agent-<user>), never the app's own session or the person's own browser.
// - On a server: a Chromium the administrator installed (SULLAM_BROWSER_PATH), started without a
//   window and spoken to over --remote-debugging-pipe, with a profile per person in the data folder.
// Every request either browser makes goes through proxy.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { config } from '../config.ts';
import { inApp, onApp, toApp } from '../parent.ts';
import { startProxy, type BrowserProxy } from './proxy.ts';

export interface Page {
  readonly id: string;
  send(method: string, params?: any, timeoutMs?: number): Promise<any>;
  /** Listens for a protocol event on this page; returns the way to stop listening. */
  on(method: string, fn: (params: any) => void): () => void;
  close(): Promise<void>;
  closed: boolean;
  /** The Mac app only: show the window to the person (hand-over), and hide it again. */
  show?(why: string): Promise<void>;
  hide?(): Promise<void>;
  /** Set when the person closed the window they were shown. */
  onHandBack?: () => void;
}

export interface Driver {
  kind: 'mac' | 'chromium' | 'test';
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

// ---- a Chromium started by the server ----------------------------------------------------------------

class ChromiumDriver implements Driver {
  kind = 'chromium' as const;
  canShow = false;
  private procs = new Map<string, { child: ChildProcess; wire: Wire; dead: boolean }>();
  constructor(private bin: string) {}

  private profile(userId: string) {
    return path.join(config.dataDir, 'browser', userId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  }

  private async start(userId: string) {
    const have = this.procs.get(userId);
    if (have && !have.dead) return have;
    const p = await browserProxy();
    fs.mkdirSync(this.profile(userId), { recursive: true });
    const args = [
      '--headless=new',
      '--remote-debugging-pipe',
      `--user-data-dir=${this.profile(userId)}`,
      `--proxy-server=http://127.0.0.1:${p.port}`,
      '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--password-store=basic',
      '--disable-sync',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-domain-reliability',
      '--disable-client-side-phishing-detection',
      '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,AutofillServerCommunication',
      '--deny-permission-prompts',
      '--no-pings',
      '--mute-audio',
      '--window-size=1280,900',
      'about:blank',
    ];
    const child = spawn(this.bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const out = child.stdio[3] as Writable;
    const inp = child.stdio[4] as Readable;
    const rec = { child, wire: new Wire((m) => out.write(JSON.stringify(m) + '\0')), dead: false };
    let buf = '';
    inp.setEncoding('utf8');
    inp.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\0')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          rec.wire.receive(JSON.parse(line));
        } catch {
          /* not a message */
        }
      }
    });
    out.on('error', () => {});
    const gone = (why: string) => {
      rec.dead = true;
      rec.wire.failAll(why);
      if (this.procs.get(userId) === rec) this.procs.delete(userId);
    };
    child.once('error', (e) => gone(`The browser could not start: ${e.message}`));
    child.once('exit', () => gone('The browser stopped.'));
    this.procs.set(userId, rec);
    await rec.wire.send('Browser.getVersion', {}, undefined, 15_000);
    await rec.wire.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    return rec;
  }

  async open(userId: string): Promise<Page> {
    const rec = await this.start(userId);
    const { targetId } = await rec.wire.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await rec.wire.send('Target.attachToTarget', { targetId, flatten: true });
    const page: Page = {
      id: targetId,
      closed: false,
      send: (method, params, ms) => rec.wire.send(method, params, sessionId, ms),
      on: (method, fn) => rec.wire.on(method, fn, sessionId),
      close: async () => {
        page.closed = true;
        await rec.wire.send('Target.closeTarget', { targetId }).catch(() => {});
      },
    };
    rec.wire.on('Target.detachedFromTarget', (p) => {
      if (p.sessionId === sessionId) page.closed = true;
    });
    return page;
  }

  async forget(userId: string) {
    const rec = this.procs.get(userId);
    if (rec) {
      rec.child.kill('SIGTERM');
      this.procs.delete(userId);
    }
    fs.rmSync(this.profile(userId), { recursive: true, force: true });
  }

  async stop() {
    for (const r of this.procs.values()) r.child.kill('SIGTERM');
    this.procs.clear();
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

/** Where Sullam's browser can come from here, or why it cannot. */
export function browserWhere(): { ok: boolean; kind: Driver['kind'] | null; why: string } {
  if (testDriver) return { ok: true, kind: 'test', why: '' };
  if (config.desktop && inApp()) return { ok: true, kind: 'mac', why: '' };
  const bin = process.env.SULLAM_BROWSER_PATH;
  if (bin && fs.existsSync(bin)) return { ok: true, kind: 'chromium', why: '' };
  if (bin) return { ok: false, kind: null, why: `No browser at SULLAM_BROWSER_PATH (${bin}).` };
  return { ok: false, kind: null, why: config.desktop ? 'Sullam’s browser needs the Sullam app for Mac.' : 'This server has no browser. An administrator can install Chromium and set SULLAM_BROWSER_PATH.' };
}

let driver: Driver | null = null;
export function getDriver(): Driver {
  if (testDriver) return testDriver;
  if (driver) return driver;
  const w = browserWhere();
  if (!w.ok) throw new Error(w.why);
  driver = w.kind === 'mac' ? new MacDriver() : new ChromiumDriver(process.env.SULLAM_BROWSER_PATH!);
  return driver;
}

export async function stopDriver() {
  await driver?.stop().catch(() => {});
  driver = null;
}
