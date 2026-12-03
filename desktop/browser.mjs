// Sullam's own browser on the Mac (stages 5C and 5D), in the app's main process. The server asks over
// the IPC channel the app opened when it started it; each page is a hidden window with the person's own
// profile for Sullam's browser (persist:agent-<user>, never the app's session), every request sent
// through the server's checking proxy, and the Chrome DevTools Protocol relayed through
// webContents.debugger. Nothing on the page can open windows, download, or ask for the camera,
// microphone, location or notifications. A window is shown only to hand a step to the person.
import { BrowserWindow, session } from 'electron';

const pages = new Map(); // page id → { win, user, closing }
const ready = new Set(); // partitions already set up
let seq = 0;

const partitionOf = (user) => `persist:agent-${String(user).replace(/[^a-zA-Z0-9_-]/g, '_')}`;

async function prepare(user, proxyPort) {
  const partition = partitionOf(user);
  const ses = session.fromPartition(partition);
  const key = `${partition}:${proxyPort}`;
  if (!ready.has(key)) {
    await ses.setProxy({ proxyRules: `http=127.0.0.1:${proxyPort};https=127.0.0.1:${proxyPort}`, proxyBypassRules: '<-loopback>' });
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (e, item) => {
      e.preventDefault();
      item.cancel();
    });
    // Sites see an ordinary Chrome, not the app's name.
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|Sullam|sullam)\/\S+/g, ''));
    ready.add(key);
  }
  return partition;
}

/** Handles the server's messages; `send` writes one back to it. */
export function createBrowserHost(send) {
  const reply = (id, result) => send({ t: 'browser', id, result: result ?? {} });
  const fail = (id, e) => send({ t: 'browser', id, error: { message: String(e?.message || e) } });
  const event = (page, method, params) => send({ t: 'browser', method, params: params || {}, sessionId: page });

  async function open(p) {
    const partition = await prepare(p.user, p.proxyPort);
    const id = `p${++seq}`;
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      title: 'Sullam’s browser',
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    });
    const wc = win.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      event(id, 'Sullam.popup', { url });
      return { action: 'deny' };
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.debugger.attach('1.3');
    wc.debugger.on('message', (_e, method, params) => event(id, method, params));
    // Closing the window the person was shown hides it and gives the page back to Sullam.
    win.on('close', (e) => {
      if (pages.get(id)?.closing) return;
      e.preventDefault();
      win.hide();
      event(id, 'Sullam.handBack', { page: id });
    });
    win.on('closed', () => {
      pages.delete(id);
      event(id, 'Sullam.closed', {});
    });
    pages.set(id, { win, user: p.user, closing: false });
    await win.loadURL('about:blank');
    return { page: id };
  }

  function close(id) {
    const pg = pages.get(id);
    if (!pg) return;
    pg.closing = true;
    pg.win.destroy();
    pages.delete(id);
  }

  async function handle(m) {
    const p = m.params || {};
    try {
      switch (m.method) {
        case 'Sullam.open':
          return reply(m.id, await open(p));
        case 'Sullam.cdp': {
          const pg = pages.get(p.page);
          if (!pg) throw new Error('That page is closed.');
          return reply(m.id, await pg.win.webContents.debugger.sendCommand(String(p.method), p.params || {}));
        }
        case 'Sullam.close':
          close(p.page);
          return reply(m.id);
        case 'Sullam.show': {
          const pg = pages.get(p.page);
          if (!pg) throw new Error('That page is closed.');
          pg.win.setTitle(`Sullam’s browser — ${String(p.why || 'your turn').slice(0, 120)}`);
          pg.win.show();
          pg.win.focus();
          return reply(m.id);
        }
        case 'Sullam.hide':
          pages.get(p.page)?.win.hide();
          return reply(m.id);
        case 'Sullam.forget': {
          for (const [id, pg] of pages) if (pg.user === p.user) close(id);
          const ses = session.fromPartition(partitionOf(p.user));
          await ses.clearStorageData();
          await ses.clearCache();
          return reply(m.id);
        }
        default:
          throw new Error(`Unknown browser request ${m.method}.`);
      }
    } catch (e) {
      fail(m.id, e);
    }
  }

  return {
    handle,
    closeAll() {
      for (const id of [...pages.keys()]) close(id);
    },
  };
}
