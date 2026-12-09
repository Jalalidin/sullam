// What the desktop windows trust (main.mjs): which page may use the bridge, and where a window may go.
// Kept free of Electron so scripts/desktop-guard-check.mts can try every case.
//
// The bridge (preload.cjs) is for Sullam's own pages only: the Sullam address this window was opened on,
// or a file the app ships (the welcome screen, the screen panel). A message counts only when it comes
// from the main frame of the expected window while that frame still shows one of those. A missing frame
// (it navigated or closed after sending) counts as untrusted.
//
// Single sign-on runs in the main window: Sullam's own /api/auth/oidc/start answers with a redirect to
// the organisation's identity provider, whose pages may then move between its own sites (a federation,
// a second factor) before they send the person back to Sullam. While that sign-in is under way the
// window may show those pages; they never get the bridge, because the preload asks main first and main
// says no to any address that is not Sullam's.

export const SSO_START = '/api/auth/oidc/start';
const SSO_FIRST_HOP_MS = 60_000; // from the click on "Continue with single sign-on" to the provider's page
const SSO_MS = 15 * 60_000; // time a person may take on the provider's pages

/** The address without query or fragment. */
export const bare = (url) => String(url || '').split(/[?#]/)[0];

/** The web origin of an address, or null for one without (file:, about:, data:, nonsense). */
export function originOf(url) {
  try {
    const o = new URL(String(url)).origin;
    return o && o !== 'null' ? o : null;
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** https anywhere, or http on this computer (a test identity provider). */
function webAddress(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
}

/**
 * Does this page belong to Sullam? `origin` is the Sullam address the window was opened on (null while
 * none is open), `files` the exact file addresses the app ships for this window.
 */
export function sullamPage(url, { origin = null, files = [] } = {}) {
  if (files.includes(bare(url))) return true;
  return !!origin && originOf(url) === origin;
}

/**
 * May a bridge message be trusted? `e` is the IPC event, `wc` the window's webContents it must come from.
 * The frame has to be that window's main frame and still on a Sullam page.
 */
export function trustedSender(e, wc, allow) {
  if (!wc || !e || e.sender !== wc) return false;
  const frame = e.senderFrame;
  if (!frame || frame.parent) return false;
  return sullamPage(frame.url, allow);
}

/**
 * Where may a window go? `kind` is 'navigate' (the page asked) or 'redirect' (a server answered with a
 * redirect). `sso` is the sign-in under way, as returned last time (null when none). Returns
 * `{ action, sso }`: action 'allow', or 'outside' (refuse here; main opens http(s) addresses in the
 * system browser), and the sign-in state to keep.
 */
export function navDecision({ url, kind = 'navigate', origin = null, files = [], sso = null, now = Date.now(), signIn = true }) {
  const live = sso && now < sso.until ? sso : null;
  if (files.includes(bare(url))) return { action: 'allow', sso: null };
  if (origin && originOf(url) === origin) {
    let path = '/';
    try {
      path = new URL(url).pathname;
    } catch {
      /* unreachable: originOf parsed it */
    }
    // Going to Sullam's own sign-in start arms single sign-on for the redirect that follows.
    if (signIn && kind === 'navigate' && path === SSO_START) return { action: 'allow', sso: { until: now + SSO_FIRST_HOP_MS, started: true } };
    return { action: 'allow', sso: live };
  }
  // Another site: only as part of a sign-in this window started, and only over https (or http on this computer).
  if (signIn && live && webAddress(url)) {
    // The first step out is the server's own redirect from the sign-in start: a script on the page cannot take it
    // by going to the start and straight on somewhere else.
    if (!live.provider && kind !== 'redirect') return { action: 'outside', sso: live };
    // At most 15 minutes from reaching the provider, however many steps it takes, so the window never turns into
    // a browser for the open web (a provider's footer links lead there).
    return { action: 'allow', sso: live.provider ? live : { until: now + SSO_MS, started: true, provider: true } };
  }
  return { action: 'outside', sso: live };
}

/** After the window has arrived somewhere: a sign-in ends once it is back on a Sullam page past the start. */
export function afterNavigation({ url, origin = null, files = [], sso = null }) {
  if (!sso) return null;
  if (files.includes(bare(url))) return null;
  if (origin && originOf(url) === origin) {
    try {
      if (new URL(url).pathname === SSO_START) return sso; // the start page itself (an error page from it)
    } catch {
      /* fall through */
    }
    return null;
  }
  return sso;
}
