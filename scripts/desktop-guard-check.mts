// What the desktop windows trust (desktop/guard.mjs): which messages count as coming from Sullam's own
// page, and where a window may go, including the single sign-on round trip to an identity provider.
// The case that started it: Sullam's sign-in start answered with a redirect to the identity provider,
// a redirect fires no will-navigate, so that page loaded in the main window with the whole bridge.
// Usage: node --import tsx scripts/desktop-guard-check.mts
import { afterNavigation, navDecision, originOf, sullamPage, trustedSender } from '../desktop/guard.mjs';

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : ''}`);
}

const SULLAM = 'https://sullam.example.ae';
const LOCAL = 'http://127.0.0.1:47310';
const IDP = 'https://login.idp.example';
const WELCOME = 'file:///Applications/Sullam.app/Contents/Resources/app/desktop/welcome.html';
const PANEL = 'file:///Applications/Sullam.app/Contents/Resources/app/desktop/panel.html';

// ---- messages over the bridge -----------------------------------------------------------
const main = { mainFrame: null as any };
const frameAt = (url: string, parent: any = null) => ({ url, parent });
const ev = (wc: any, frame: any) => ({ sender: wc, senderFrame: frame });
const other = {};
const page = { origin: SULLAM };

check("Sullam's own page, main frame, right window: trusted", trustedSender(ev(main, frameAt(`${SULLAM}/#/settings`)), main, page));
check('the same page in a frame inside it: not trusted', !trustedSender(ev(main, frameAt(`${SULLAM}/x`, frameAt(`${SULLAM}/`))), main, page));
check("the identity provider's page in the main window: not trusted", !trustedSender(ev(main, frameAt(`${IDP}/authorize`)), main, page));
check('a frame that has gone (navigated after sending): not trusted', !trustedSender(ev(main, null), main, page));
check('another window: not trusted', !trustedSender(ev(other, frameAt(`${SULLAM}/`)), main, page));
check('no window: not trusted', !trustedSender(ev(main, frameAt(`${SULLAM}/`)), null, page));
check('no Sullam open yet: no web page is trusted', !trustedSender(ev(main, frameAt(`${LOCAL}/`)), main, { origin: null }));
check('another port on this computer: not trusted', !trustedSender(ev(main, frameAt('http://127.0.0.1:47311/')), main, { origin: LOCAL }));
check('a look-alike address: not trusted', !trustedSender(ev(main, frameAt('https://sullam.example.ae.evil.example/')), main, page));
check('http instead of https: not trusted', !trustedSender(ev(main, frameAt('http://sullam.example.ae/')), main, page));
check('the welcome screen, with its query, for its own actions: trusted', trustedSender(ev(main, frameAt(`${WELCOME}?view=error&message=x`)), main, { files: [WELCOME] }));
check("the welcome screen for Sullam's page actions: not trusted", !trustedSender(ev(main, frameAt(WELCOME)), main, page));
check('another file in the window: not trusted', !trustedSender(ev(main, frameAt('file:///tmp/evil.html')), main, { origin: SULLAM, files: [WELCOME] }));
check("the screen panel's Stop: trusted only from panel.html", trustedSender(ev(main, frameAt(`${PANEL}?app=Mail`)), main, { files: [PANEL] }) && !trustedSender(ev(main, frameAt(WELCOME)), main, { files: [PANEL] }));
check('file addresses have no web origin', originOf(WELCOME) === null && originOf('about:blank') === null && originOf('not a url') === null);
check('sullamPage agrees with the sender check', sullamPage(`${SULLAM}/a?b#c`, page) && !sullamPage(`${IDP}/`, page));

// ---- where the main window may go -------------------------------------------------------
const t0 = 1_000_000;
const go = (url: string, kind: string, sso: any, now = t0, o: any = {}) => navDecision({ url, kind, origin: SULLAM, files: [WELCOME], sso, now, signIn: true, ...o });

let d = go(`${SULLAM}/#/chat/1`, 'navigate', null);
check("Sullam's own pages: allowed, no sign-in under way", d.action === 'allow' && d.sso === null, d);
d = go('https://example.com/article', 'navigate', null);
check('another site the page links to: the system browser', d.action === 'outside', d);
d = go(`${IDP}/authorize?client_id=x`, 'redirect', null);
check('a redirect to another site that no sign-in started: refused (the old hole)', d.action === 'outside', d);
d = go(WELCOME, 'navigate', null);
check('the welcome screen: allowed in the main window', d.action === 'allow', d);
d = navDecision({ url: WELCOME, kind: 'navigate', origin: SULLAM, files: [], sso: null, now: t0 });
check('…and not in the quick window', d.action === 'outside', d);

// The sign-in round trip.
let s = go(`${SULLAM}/api/auth/oidc/start?login_hint=a%40b.ae`, 'navigate', null);
check('going to Sullam\'s sign-in start arms single sign-on', s.action === 'allow' && !!s.sso && s.sso.until > t0, s);
d = go(`${IDP}/authorize?client_id=x`, 'redirect', s.sso, t0 + 2_000);
check("…so its redirect to the identity provider is allowed", d.action === 'allow' && d.sso.until >= t0 + 2_000 + 14 * 60_000, d);
let live = d.sso;
d = go('https://adfs.example.ae/adfs/ls', 'navigate', live, t0 + 30_000);
check("the provider's own steps on another site (a federation): allowed during the sign-in", d.action === 'allow', d);
live = d.sso;
check('the provider page stays a sign-in page after it loads', afterNavigation({ url: `${IDP}/login`, origin: SULLAM, files: [WELCOME], sso: live }) === live);
d = go(`${SULLAM}/api/auth/oidc/callback?code=c&state=s`, 'redirect', live, t0 + 60_000);
check('back to Sullam\'s callback: allowed', d.action === 'allow', d);
const after = afterNavigation({ url: `${SULLAM}/#/`, origin: SULLAM, files: [WELCOME], sso: d.sso });
check('arriving back on Sullam ends the sign-in', after === null);
d = go(`${IDP}/authorize`, 'redirect', after, t0 + 61_000);
check('after it ended, the provider is outside again', d.action === 'outside', d);

d = go(`${IDP}/authorize`, 'redirect', s.sso, t0 + 61_000);
check('an armed sign-in that never left Sullam lapses after a minute', d.action === 'outside', d);
d = go('https://evil.example/', 'navigate', s.sso, t0 + 1_000);
check('the first step to another site must be the server\'s redirect: a page going there itself is refused', d.action === 'outside', d);
// Steps on the provider's side keep the deadline set when it was reached: 15 minutes in all, not 15 quiet minutes.
let hop = go(`${IDP}/authorize`, 'redirect', s.sso, t0 + 2_000).sso;
const reached = hop.until;
for (const m of [5, 10, 14]) hop = go(`https://www.microsoft.example/page-${m}`, 'navigate', hop, t0 + m * 60_000).sso;
check('steps during a sign-in do not move its deadline', hop.until === reached, { reached, until: hop.until });
d = go('https://www.microsoft.example/page-16', 'navigate', hop, t0 + 16 * 60_000);
check('…so 15 minutes after reaching the provider the window is back to Sullam alone, however busy it was', d.action === 'outside', d);
d = go(`${IDP}/next`, 'navigate', { until: t0 + 15 * 60_000, started: true, provider: true }, t0 + 16 * 60_000);
check('a sign-in left open lapses after 15 minutes', d.action === 'outside', d);
d = go('http://idp.example/authorize', 'redirect', s.sso, t0 + 1_000);
check('plain http to another computer, even during a sign-in: refused', d.action === 'outside', d);
d = go('http://127.0.0.1:8080/authorize', 'redirect', s.sso, t0 + 1_000);
check('http on this computer (a test identity provider): allowed during a sign-in', d.action === 'allow', d);
for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'msauth://x']) {
  d = go(url, 'redirect', live, t0 + 40_000);
  check(`not a web address during a sign-in (${url.split(':')[0]}): refused`, d.action === 'outside', d);
}
d = go(`${SULLAM}/api/auth/oidc/start`, 'redirect', null);
check('a redirect to the sign-in start does not arm it (only the page going there does)', d.action === 'allow' && d.sso === null, d);
d = navDecision({ url: `${SULLAM}/api/auth/oidc/start`, kind: 'navigate', origin: SULLAM, files: [], sso: null, now: t0, signIn: false });
check('the quick window never starts a sign-in', d.action === 'allow' && d.sso === null, d);
d = navDecision({ url: `${IDP}/authorize`, kind: 'redirect', origin: null, files: [WELCOME], sso: null, now: t0 });
check('no Sullam open: every web address is outside', d.action === 'outside', d);
check('arriving on the welcome screen ends a sign-in', afterNavigation({ url: WELCOME, origin: SULLAM, files: [WELCOME], sso: live }) === null);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll desktop guard checks passed');
process.exit(failures ? 1 : 0);
