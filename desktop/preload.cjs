// The only bridge between the Sullam page and the desktop app. It exposes a few named actions,
// never ipcRenderer itself; main.mjs checks that each message comes from the main frame of this
// window while it shows Sullam. Before anything is exposed, main is asked whether this page is one of
// Sullam's own: another site in the window (an identity provider's sign-in page) gets no bridge at all.
const { contextBridge, ipcRenderer } = require('electron');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
const onWelcome = location.protocol === 'file:';

if (ipcRenderer.sendSync('desktop:may-bridge') === true) contextBridge.exposeInMainWorld('sullamDesktop', {
  platform: process.platform,
  mode: onWelcome ? 'welcome' : location.hostname === '127.0.0.1' ? 'local' : 'remote',
  version: arg('sullam-version'),
  // 'quick' in the small quick-ask window, 'main' in the app's own window.
  window: arg('sullam-window') === 'quick' ? 'quick' : 'main',
  setBadge: (count) => ipcRenderer.send('desktop:badge', Number(count) || 0),
  notify: (n) => ipcRenderer.send('desktop:notify', { id: typeof n?.id === 'string' ? n.id : undefined, title: String(n?.title || ''), body: String(n?.body || ''), href: typeof n?.href === 'string' ? n.href : undefined }),
  closeNotice: (id) => ipcRenderer.send('desktop:notify-close', typeof id === 'string' ? id : null),
  setTheme: (theme) => ipcRenderer.send('desktop:theme', String(theme)),
  // The page's language and kind of workspace, for the menus and the menu-bar icon (stage 9D).
  setUi: (p) => ipcRenderer.send('desktop:ui', { lang: p?.lang === 'ar' ? 'ar' : 'en', personal: p?.personal !== false }),
  openExternal: (url) => ipcRenderer.send('desktop:open-external', String(url)),
  chooseServer: () => ipcRenderer.send('desktop:choose-server'),
  // Folders shared with Sullam: the system folder picker (returns a path or null), and Finder.
  pickFolder: (words) => ipcRenderer.invoke('desktop:pick-folder', { title: String(words?.title || ''), button: String(words?.button || '') }),
  reveal: (p) => ipcRenderer.send('desktop:reveal', String(p || '')),
  // A file saved from the page (Save as…): where it went, so the page can offer Show in Finder.
  onDownloaded: (fn) => {
    const h = (_e, d) => d && typeof d.path === 'string' && fn({ path: d.path, name: String(d.name || '') });
    ipcRenderer.on('desktop:downloaded', h);
    return () => ipcRenderer.removeListener('desktop:downloaded', h);
  },
  onNavigate: (fn) => {
    const h = (_e, to) => typeof to === 'string' && fn(to);
    ipcRenderer.on('desktop:navigate', h);
    return () => ipcRenderer.removeListener('desktop:navigate', h);
  },
  // Settings → General (main window only): the quick-ask shortcut.
  quickAsk: {
    get: () => ipcRenderer.invoke('desktop:quick-get'),
    set: (p) => ipcRenderer.invoke('desktop:quick-set', { enabled: typeof p?.enabled === 'boolean' ? p.enabled : undefined, shortcut: typeof p?.shortcut === 'string' ? p.shortcut : undefined }),
  },
  // Settings → Phone (main window only): the switch for reaching Sullam from the owner's phone, and what Tailscale reports.
  phone: {
    get: () => ipcRenderer.invoke('desktop:phone-get'),
    set: (p) => ipcRenderer.invoke('desktop:phone-set', { enabled: p?.enabled === true }),
    onChange: (fn) => {
      const h = (_e, s) => s && typeof s === 'object' && fn(s);
      ipcRenderer.on('desktop:phone-changed', h);
      return () => ipcRenderer.removeListener('desktop:phone-changed', h);
    },
  },
  // The quick-ask window only: put it away, or open the main window on a page.
  quick: {
    hide: () => ipcRenderer.send('desktop:quick-hide'),
    hold: (on) => ipcRenderer.send('desktop:quick-hold', on === true),
    open: (to) => ipcRenderer.send('desktop:quick-open', String(to || '/')),
    // Words from a sullam://ask link (stage 8E), for the box; the page never sends them by itself.
    onFill: (fn) => {
      const h = (_e, text) => fn(String(text || ''));
      ipcRenderer.on('desktop:quick-fill', h);
      return () => ipcRenderer.removeListener('desktop:quick-fill', h);
    },
  },
  // What macOS allows Sullam (stage 10): read, ask (macOS shows its own question), open a System
  // Settings pane by name, and "Ask again" (main window only).
  privacy: {
    get: () => ipcRenderer.invoke('desktop:privacy-get'),
    ask: (what) => ipcRenderer.invoke('desktop:privacy-ask', String(what || '')),
    open: (what) => ipcRenderer.send('desktop:privacy-open', String(what || '')),
    reset: (what) => ipcRenderer.invoke('desktop:privacy-reset', String(what || '')),
  },
  // Welcome screen only (main.mjs refuses these from any other page).
  start: (choice) => ipcRenderer.invoke('desktop:start', { mode: choice?.mode === 'remote' ? 'remote' : 'local', url: String(choice?.url || '') }),
  retry: () => ipcRenderer.send('desktop:retry'),
  showLog: () => ipcRenderer.send('desktop:show-log'),
});

// The start's last step (desktop/logs.mjs): the main window's page shows Sullam (its sign-in, setup or home; the
// same test as scripts/trial/measure-startup.mjs). Said once per page load, at the next frame after it appears.
if (!onWelcome && arg('sullam-window') !== 'quick') {
  const SHOWN = '.app, .signin-card';
  const shown = () => {
    if (!document.querySelector(SHOWN)) return false;
    requestAnimationFrame(() => ipcRenderer.send('desktop:content'));
    return true;
  };
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      if (shown()) return;
      const watch = new MutationObserver(() => shown() && watch.disconnect());
      watch.observe(document.body || document.documentElement, { childList: true, subtree: true });
      setTimeout(() => watch.disconnect(), 120_000);
    },
    { once: true },
  );
}
