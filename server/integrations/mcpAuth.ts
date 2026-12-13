// Signing in to an outside MCP server that asks for it (OAuth, stage 5B). One shared sign-in per
// server, made by an admin: the MCP library does the discovery, the registration of Sullam as a client,
// PKCE and refreshing; this file keeps what it needs between steps, sealed like other secrets, and
// checks the returned `state` itself. The person's browser comes back to /oauth/mcp/callback on this
// server (on the Mac: 127.0.0.1, open without the launch token like the ChatGPT return page).
import crypto from 'node:crypto';
import { auth, IssuerMismatchError, type OAuthClientProvider, type FetchLike } from '@modelcontextprotocol/client';
import { registerMigration, all, get, run, now, J, P } from '../db.ts';
import { getActiveUser } from '../auth.ts';
import { can } from '../policy.ts';
import { config, seal, unseal } from '../config.ts';
import { publicBase } from './common.ts';

registerMigration(
  '150_mcp_auth',
  `
CREATE TABLE mcp_auth (
  server_id TEXT PRIMARY KEY, client_sealed TEXT, tokens_sealed TEXT, verifier_sealed TEXT,
  state TEXT, state_at TEXT, discovery_json TEXT, signed_in_by TEXT, signed_in_at TEXT, updated_at TEXT
);
CREATE INDEX mcp_auth_state ON mcp_auth(state);
`,
);

export const CALLBACK_PATH = '/oauth/mcp/callback';
export const redirectUrl = () => `${publicBase()}${CALLBACK_PATH}`;
const STATE_MS = 15 * 60_000;

interface Row {
  server_id: string;
  client_sealed: string | null;
  tokens_sealed: string | null;
  verifier_sealed: string | null;
  state: string | null;
  state_at: string | null;
  discovery_json: string | null;
  signed_in_by: string | null;
  signed_in_at: string | null;
}
const row = (id: string) => get<Row>('SELECT * FROM mcp_auth WHERE server_id = ?', id);
function patch(id: string, p: Partial<Row>) {
  if (!row(id)) run('INSERT INTO mcp_auth (server_id, updated_at) VALUES (?, ?)', id, now());
  const keys = Object.keys(p);
  if (keys.length) run(`UPDATE mcp_auth SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE server_id = ?`, ...keys.map((k) => (p as any)[k]), now(), id);
}
const sealJson = (v: any) => (v === undefined || v === null ? null : seal(JSON.stringify(v)));
const unsealJson = (s: string | null) => {
  const plain = unseal(s);
  if (!plain) return undefined;
  try {
    return JSON.parse(plain);
  } catch {
    return undefined;
  }
};

/**
 * A sign-in is used only while the person who made it may still hold the connector: someone active in Sullam who
 * manages connectors. Their sign-ins are cleared when they leave or lose that right (forgetSignInsBy), and this
 * holds even where that was not seen, such as roles changed at the identity provider. A sign-in that names nobody
 * (its return outlived a restart of Sullam) is judged by nobody.
 */
function signerHolds(r: Row | undefined): boolean {
  if (!r?.signed_in_by) return true;
  const u = getActiveUser(r.signed_in_by);
  return !!u && can(u, 'admin');
}

/** Where the last sign-in stands, for the page. Never any token. */
export function signInState(id: string): { signedIn: boolean; by: string | null; at: string | null } {
  const r = row(id);
  return { signedIn: !!r?.tokens_sealed && signerHolds(r), by: r?.signed_in_by || null, at: r?.signed_in_at || null };
}
export const hasSignIn = (id: string) => {
  const r = row(id);
  return !!r?.tokens_sealed && signerHolds(r);
};
/**
 * Clears the connector sign-ins a person made, when they leave or may no longer manage connectors: nobody's calls go
 * on with their outside account. Each connector then asks to be signed in to again. Returns those connectors' ids.
 */
export function forgetSignInsBy(userId: string): string[] {
  const ids = all<{ server_id: string }>('SELECT server_id FROM mcp_auth WHERE signed_in_by = ? AND tokens_sealed IS NOT NULL', userId).map((r) => r.server_id);
  if (ids.length) run('UPDATE mcp_auth SET tokens_sealed = NULL, verifier_sealed = NULL, state = NULL WHERE signed_in_by = ?', userId);
  return ids;
}
export function forgetSignIn(id: string) {
  run('DELETE FROM mcp_auth WHERE server_id = ?', id);
  pendingUrls.delete(id);
}

/** The address the library wanted to send the person to, kept until they press Sign in. */
const pendingUrls = new Map<string, { url: string; at: number }>();
export function pendingSignIn(id: string): string | null {
  const p = pendingUrls.get(id);
  return p && Date.now() - p.at < STATE_MS ? p.url : null;
}

/** What the MCP library asks of a client that signs in: Sullam's answers, per server. */
export class SullamOAuth implements OAuthClientProvider {
  constructor(private serverId: string) {}
  get redirectUrl() {
    return redirectUrl();
  }
  get clientMetadata() {
    return {
      client_name: config.desktop ? 'Sullam on this computer' : 'Sullam',
      redirect_uris: [redirectUrl()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    } as any;
  }
  state() {
    const s = crypto.randomBytes(24).toString('base64url');
    patch(this.serverId, { state: s, state_at: now() });
    return s;
  }
  clientInformation() {
    return unsealJson(row(this.serverId)?.client_sealed ?? null);
  }
  saveClientInformation(info: any) {
    patch(this.serverId, { client_sealed: sealJson(info) });
  }
  tokens() {
    const r = row(this.serverId);
    return r && signerHolds(r) ? unsealJson(r.tokens_sealed) : undefined;
  }
  saveTokens(tokens: any) {
    patch(this.serverId, { tokens_sealed: sealJson(tokens) });
  }
  redirectToAuthorization(url: URL) {
    // Sullam never opens a browser by itself: the admin presses Sign in and opens this address.
    pendingUrls.set(this.serverId, { url: url.href, at: Date.now() });
  }
  saveCodeVerifier(v: string) {
    patch(this.serverId, { verifier_sealed: seal(v) });
  }
  codeVerifier() {
    const v = unseal(row(this.serverId)?.verifier_sealed ?? null);
    if (!v) throw new Error('The sign-in was not started from Sullam, or it has expired.');
    return v;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all') return void run('UPDATE mcp_auth SET client_sealed = NULL, tokens_sealed = NULL, verifier_sealed = NULL, discovery_json = NULL WHERE server_id = ?', this.serverId);
    const col = { client: 'client_sealed', tokens: 'tokens_sealed', verifier: 'verifier_sealed', discovery: 'discovery_json' }[scope];
    if (col) run(`UPDATE mcp_auth SET ${col} = NULL WHERE server_id = ?`, this.serverId);
  }
  saveDiscoveryState(s: any) {
    patch(this.serverId, { discovery_json: J(s) });
  }
  discoveryState() {
    return P<any>(row(this.serverId)?.discovery_json, undefined) ?? undefined;
  }
}

/** Starts a sign-in: discovery and registration if needed, then the address to open. */
export async function beginSignIn(id: string, serverUrl: string, fetchFn: FetchLike): Promise<string> {
  const provider = new SullamOAuth(id);
  // A fresh start: an old half-finished attempt and old tokens are not reused.
  run('UPDATE mcp_auth SET tokens_sealed = NULL, verifier_sealed = NULL, state = NULL WHERE server_id = ?', id);
  pendingUrls.delete(id);
  const r = await auth(provider, { serverUrl, fetchFn });
  if (r === 'AUTHORIZED') return '';
  const url = pendingSignIn(id);
  if (!url) throw new Error('The server did not give a page to sign in on.');
  return url;
}

/** The server a returning `state` belongs to, if it is one Sullam handed out in the last 15 minutes. */
export function serverForState(state: string): string | null {
  if (!state) return null;
  const r = get<Row>('SELECT * FROM mcp_auth WHERE state = ?', state);
  if (!r?.state || !r.state_at) return null;
  const a = Buffer.from(r.state);
  const b = Buffer.from(state);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.now() - Date.parse(r.state_at) > STATE_MS) return null;
  return r.server_id;
}

/** Finishes a sign-in with the code the browser brought back. The state is used once. */
/** The return named a sign-in server other than the connector's own (RFC 9207): nothing it carried is used or shown. */
export const issuerMismatch = (e: unknown) => e instanceof IssuerMismatchError || (e as { mcpBrand?: unknown } | null)?.mcpBrand === 'mcp.IssuerMismatchError';

/** `iss`: the issuer the return names, checked against the server's own before the code is redeemed. */
export async function finishSignIn(id: string, serverUrl: string, code: string, fetchFn: FetchLike, by: string | null, iss?: string | null) {
  run('UPDATE mcp_auth SET state = NULL WHERE server_id = ?', id);
  const r = await auth(new SullamOAuth(id), { serverUrl, authorizationCode: code, fetchFn, ...(iss != null ? { iss } : {}) });
  if (r !== 'AUTHORIZED') throw new Error('The server did not accept the sign-in.');
  pendingUrls.delete(id);
  patch(id, { signed_in_by: by, signed_in_at: now(), verifier_sealed: null });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The page the browser lands on after signing in. */
export function callbackPage(ok: boolean, name: string, message: string) {
  const back = config.desktop ? `<a class="btn" href="sullam://open?to=%2Fsettings%2Fintegrations">Return to Sullam · العودة إلى سُلّم</a>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sullam · ${esc(name)}</title>
<style>
:root{color-scheme:light dark;--ink:#191919;--ink2:#666666;--paper:#fbfbfb;--card:#fff;--line:#e0e0e0;--ok:#191919;--bad:#b32322}
@media (prefers-color-scheme:dark){:root{--ink:#eeeeee;--ink2:#a0a0a0;--paper:#191919;--card:#1f1f1f;--line:#303030}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--paper);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.card{width:min(440px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:18px;padding:28px 28px 24px;box-shadow:0 12px 40px rgba(0,0,0,.08)}
.mark{width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:${ok ? 'var(--ok)' : 'var(--bad)'};color:#fff;font-size:20px;font-weight:700}
h1{font-size:19px;margin:16px 0 6px}p{margin:0;color:var(--ink2)}.ar{direction:rtl;margin-top:10px}
.btn{display:inline-block;margin-top:20px;padding:10px 16px;border-radius:10px;background:var(--ink);color:var(--paper);text-decoration:none;font-weight:600}
</style></head><body><main class="card"><div class="mark">${ok ? '✓' : '!'}</div>
<h1>${ok ? `Signed in to ${esc(name)}` : `Signing in to ${esc(name)} did not finish`}</h1><p>${esc(message)}</p>
<p class="ar">${ok ? 'تم تسجيل الدخول. يمكنك إغلاق هذه الصفحة والعودة إلى سُلّم.' : 'لم يكتمل تسجيل الدخول. ابدأ من جديد من سُلّم.'}</p>
${back}</main></body></html>`;
}
