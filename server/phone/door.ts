// The two doors of the desktop app's server.
//
// The local door is the Sullam window on this computer: Host 127.0.0.1:<port> and the launch token the
// app made for this run (see launchGuard in app.ts). The phone door is the owner's own phone, arriving
// through Tailscale: `tailscale serve` terminates HTTPS on this computer's tailnet name and passes the
// request on to 127.0.0.1 with the original Host. Any other Host is refused, as before.
//
// The rule for the phone door: a paired phone can use Sullam and approve what it asks, but only the
// Mac can widen what Sullam may do or who may get in. MAC_ONLY below is that rule, in one place.
import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../auth.ts';
import { voiceSettings } from '../voice/call.ts';

const clean = (h?: string | null) => (h || '').trim().toLowerCase().replace(/\.$/, '');

// The launch token never reaches the phone door: it is compared only on the local one.
const LAUNCH = process.env.SULLAM_LAUNCH_TOKEN || '';
export const launchTokenSet = () => !!LAUNCH;
export const launchToken = () => LAUNCH;
export const sameToken = (v?: string | null) => {
  if (!v || !LAUNCH) return false;
  const a = Buffer.from(v);
  const b = Buffer.from(LAUNCH);
  return a.length === b.length && crypto.timingSafeEqual(a, b); // byte lengths: timingSafeEqual throws on a mismatch
};

// This computer's name on the owner's tailnet while phone access is on, else ''. The desktop app sets it
// after it has switched `tailscale serve` on (PUT /api/phone/door); the variable is for tests and trials.
let phoneHost = clean(process.env.SULLAM_PHONE_HOST);
export const phoneHostName = () => phoneHost;
export function setPhoneHost(host: string | null) {
  phoneHost = clean(host);
}
export const phoneOrigin = () => (phoneHost ? `https://${phoneHost}` : '');
export const onPhone = (c: Context<AppEnv>) => c.get('door') === 'phone';

/** The web app's own files: public, the same for everyone, and all an unpaired phone may load. */
const SHELL = /^\/(?:$|index\.html$|assets\/|favicon\.svg$|manifest\.json$|sw\.js$|theme\.js$|apple-touch-icon[\w.-]*\.png$|icon-[\w.-]+\.png$)/;

/**
 * Admits a request that arrived by the phone door, or answers it. Called by launchGuard once the Host
 * matched. Returns null to let the request through.
 */
export function phoneDoor(c: Context<AppEnv>): Response | null {
  // Funnel would put this on the public internet, and plain http means something other than
  // `tailscale serve` is in front: neither is the owner's phone on the owner's tailnet.
  if (c.req.header('tailscale-funnel-request') || c.req.header('x-forwarded-proto') !== 'https') return c.text('Sullam only answers your own devices.', 403);
  c.set('door', 'phone');
  const { method, path } = c.req;
  const read = method === 'GET' || method === 'HEAD';
  if (path.startsWith('/api/')) {
    // A page on another site cannot make this phone's browser change anything here.
    if (!read && c.req.header('origin') !== phoneOrigin()) return c.json({ error: 'That request did not come from Sullam.' }, 403);
    return null;
  }
  if (read && SHELL.test(path)) return null;
  // /mcp, /a2a, /.well-known and the sign-in return page stay on this computer.
  return c.text('Not found.', 404);
}

type Rule = { methods: RegExp; path: RegExp; when?: (body: any) => boolean };
const WRITE = /^(POST|PUT|PATCH|DELETE)$/;
const ANY = /./;
const MAC_ONLY: Rule[] = [
  // Getting in, and who may get in.
  { methods: ANY, path: /^\/api\/auth\/(personas|demo|login)$/ },
  { methods: ANY, path: /^\/api\/auth\/oidc(\/|$)/ },
  { methods: WRITE, path: /^\/api\/(setup|setup\/sample|me\/password|workspace)$/ },
  // Settings an administrator changes: people, sign-in, branding, reset. Turning the emergency stop
  // ON is the one exception, so the owner can stop everything from anywhere; releasing it is not.
  { methods: WRITE, path: /^\/api\/admin\/emergency$/, when: (b) => !b?.active },
  { methods: WRITE, path: /^\/api\/admin\/(?!emergency$)/ },
  // What Sullam may reach on this computer: folders, programs, sign-ins that open on the Mac.
  { methods: /^(POST)$/, path: /^\/api\/folders(\/(peek|locate))?$/ },
  // The apps on this Mac (stage 11): macOS asks at the Mac, so connecting them happens there; off is fine anywhere.
  { methods: /^(POST)$/, path: /^\/api\/mac\/(allow|open|try)$/ },
  { methods: /^(POST)$/, path: /^\/api\/mac\/folders\/check$/ },
  // Using apps on the screen (stage 14): macOS asks at the Mac and it is switched on there; off and Stop work anywhere.
  { methods: /^(POST)$/, path: /^\/api\/mac\/screen\/allow$/ },
  { methods: /^(PUT)$/, path: /^\/api\/mac\/screen$/, when: (b) => b?.on !== false },
  // Acting on pages in the person's own browser (stage 16): raised at the Mac; back to look only anywhere.
  { methods: /^(PUT)$/, path: /^\/api\/mac\/screen\/browser$/, when: (b) => b?.mode !== 'look' },
  { methods: /^(PUT)$/, path: /^\/api\/mac\/access$/, when: (b) => b?.on !== false },
  // How freely Sullam acts on this Mac: raised at the Mac only; switching it off works anywhere.
  { methods: /^(PUT)$/, path: /^\/api\/mac\/level$/, when: (b) => b?.level !== 'off' },
  // How far Sullam goes in the person's own work: "Act and report" is chosen at the Mac only; back to Draft from anywhere.
  { methods: /^(PUT)$/, path: /^\/api\/act\/level$/, when: (b) => b?.level !== 'draft' },
  // What is off limits (round 19): taking a line away widens what Sullam may do, so the list is set at the Mac.
  { methods: /^(PUT)$/, path: /^\/api\/act\/offlimits$/ },
  // Switching on something Sullam can use (its browser, the Mac's apps): server/agent/ready.ts.
  { methods: /^(POST)$/, path: /^\/api\/ready\/[^/]+$/ },
  // Allowing a step the second check refused: at the computer, like raising the level.
  { methods: /^(POST)$/, path: /^\/api\/reviews\/[^/]+\/overrule$/ },
  // Mail accounts with an app password are added on the Mac; removing one works anywhere.
  { methods: /^(POST|PUT|PATCH)$/, path: /^\/api\/mail\/accounts(\/|$)/ },
  { methods: /^(PATCH)$/, path: /^\/api\/folders\/[^/]+$/ },
  { methods: /^(POST)$/, path: /^\/api\/accounts\/(tools\/[^/]+\/(signin|use)|tools\/use-ready|chatgpt\/start)$/ },
  { methods: /^(POST|PUT|PATCH)$/, path: /^\/api\/agents(\/[^/]+(\/(enable|test))?)?$/ },
  // Where Sullam may send things: models, connectors, systems, web search, outside tokens, Telegram.
  { methods: /^(POST|PUT|PATCH)$/, path: /^\/api\/models\/(policy|connections(\/[^/]+(\/test)?)?|draft\/[^/]+|mine(\/[^/]+)?)$/ },
  { methods: /^(POST|PUT)$/, path: /^\/api\/integrations\/(policy|tokens|servers(\/[^/]+(\/(connect|signin))?)?)$/ },
  // Sullam's own browser: switching it on or letting it act; switching it off is fine from anywhere.
  { methods: /^(PUT)$/, path: /^\/api\/browser\/settings$/, when: (b) => b?.mode !== 'off' },
  // Its sign-in window opens on the Mac's screen.
  { methods: /^(POST)$/, path: /^\/api\/browser\/window$/ },
  { methods: /^(POST|PATCH)$/, path: /^\/api\/connectors(\/|$)/ },
  { methods: /^(PUT|POST)$/, path: /^\/api\/web(\/test)?$/ },
  { methods: /^(POST)$/, path: /^\/api\/resident\/reach\/telegram(\/pair)?$/ },
  // Where a call's voice is heard: switching the engine (this computer, Grok, Gemini) and fetching
  // the speech models. Voices and the look stay changeable from the phone.
  { methods: /^(PUT)$/, path: /^\/api\/voice$/, when: (b) => b?.engine !== undefined && b.engine !== voiceSettings().engine },
  { methods: /^(POST)$/, path: /^\/api\/voice\/models\/(download|stop)$/ },
  // How far Sullam may go on its own with agents: letting it add them without asking, and how many.
  { methods: /^(PATCH)$/, path: /^\/api\/resident\/prefs$/, when: (b) => b?.makeAgents === 'free' || b?.maxAgents !== undefined },
  // "Always allow": going back to "ask every time" is fine from anywhere; stopping the asking is not.
  { methods: /^(POST)$/, path: /^\/api\/always\/ladder$/, when: (b) => b?.state === 'always' },
  { methods: /^(POST)$/, path: /^\/api\/approvals\/[^/]+$/, when: (b) => !!b?.always },
  { methods: /^(POST)$/, path: /^\/api\/resident\/notices\/[^/]+\/always$/ },
];

/** What an unpaired phone may call: enough to say what this is and to pair. */
const OPEN_UNPAIRED = new Set(['/api/health', '/api/me', '/api/phone/pair', '/api/phone/session']);

export const MAC_ONLY_ERROR = { error: 'Do this on your Mac, in the Sullam app.', macOnly: true } as const;
export const MAC_ONLY_AR = 'افعل ذلك على جهاز Mac، في تطبيق سُلّم.';
/**
 * Cards only the Mac may say yes to: one that switches something on (server/agent/ready.ts). Not from the phone
 * door, not from a Telegram button. Anyone may say no, from anywhere.
 */
export const MAC_ONLY_TOOLS = new Set(['request_capability']);

/** After the user is loaded: an unpaired phone can only pair, and a paired one cannot widen access. */
export const phoneGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!onPhone(c)) return next();
  const { method, path } = c.req;
  if (!c.get('user')) {
    if (OPEN_UNPAIRED.has(path)) return next();
    return c.json({ error: 'Pair this phone with your Mac first.', pair: true }, 401);
  }
  for (const rule of MAC_ONLY) {
    if (!rule.methods.test(method) || !rule.path.test(path)) continue;
    // Hono keeps the parsed body, so the route reads the same one afterwards.
    if (rule.when && !rule.when(await c.req.json().catch(() => ({})))) continue;
    return c.json(MAC_ONLY_ERROR, 403);
  }
  return next();
};

/** For a route that only the Mac may call at all (pairing codes, the device list). */
export const localOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (onPhone(c)) return c.json(MAC_ONLY_ERROR, 403);
  await next();
};
