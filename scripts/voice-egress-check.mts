// Voice follows the rule for where Sullam may call. On an installation set to call only addresses inside its
// network (SULLAM_EGRESS=local-only), an xAI (Grok) or Gemini key does not carry a call or voice typing to the
// cloud: nothing is sent there, the page may not connect there, and Settings → Voice says why. Opened again,
// the same keys are used as before; an address the administrator allowed by name is used under local-only too.
// Every outbound request and socket is recorded and answered here; nothing leaves.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/voice-egress-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropProviderKeys } from './kit.mts';

dropProviderKeys();
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-voice-egress-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_EGRESS = 'local-only';
for (const k of ['SULLAM_VOICE_XAI_BASE', 'SULLAM_VOICE_LIVE_BASE']) delete process.env[k];

// Every request and socket to a cloud voice is written down and answered with something plausible.
const CLOUD = /api\.x\.ai|generativelanguage\.googleapis\.com/;
const asked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url instanceof Request ? url.url : url);
  if (CLOUD.test(u)) {
    asked.push(u);
    const body = /client_secrets/.test(u) ? { value: 'made-up-secret', expires_at: Math.floor(Date.now() / 1000) + 300 } : /auth_tokens/.test(u) ? { name: 'auth_tokens/made-up' } : { voices: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
}) as any;
class RecordedSocket extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  onmessage: any = null;
  onopen: any = null;
  onclose: any = null;
  onerror: any = null;
  constructor(url: string) {
    super();
    asked.push(String(url));
    setTimeout(() => this.onerror?.({ message: 'not here' }), 10);
  }
  send() {}
  close() {}
}
(globalThis as any).WebSocket = RecordedSocket;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { config } = await import('../server/config.ts');
const { saveConnection } = await import('../server/providers/store.ts');
const { liveConnectSrc } = await import('../server/voice/call.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `  ${JSON.stringify(detail).slice(0, 600)}`}`);
};
const cookies: Record<string, string> = {};
const as = async (user: string, method: string, p: string, body?: unknown) => {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { cookie: cookies[user], 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any, csp: res.headers.get('content-security-policy') || '' };
};
const ME = 'u_omar';
const ADMIN = 'u_aisha';

// An organisation key for Grok and a person's own key for Gemini: either alone would carry a call before.
saveConnection({ id: 'conn_xai_org', kind: 'xai', name: 'Grok for the team', apiKey: 'xai-made-up-0123456789', residency: 'global-cloud', maxClass: 'internal', enabled: true } as any);
saveConnection({ id: 'conn_gemini_own', kind: 'gemini', name: 'My Gemini', apiKey: 'gemini-made-up-0123456789', residency: 'global-cloud', maxClass: 'internal', enabled: true, owner: ME } as any);
await as(ADMIN, 'PUT', '/api/voice', { enabled: true, engine: 'auto', dictation: 'auto' });

// 1. Inside the network only: no cloud voice.
{
  check('the rule is "inside your network only"', config.egress === 'local-only', config.egress);
  const v = await as(ME, 'GET', '/api/voice');
  check('Settings → Voice: Grok and Gemini are not available, and the page is told why', v.status === 200 && v.body.xai.available === false && v.body.xai.blocked === true && v.body.gemini.available === false && v.body.gemini.blocked === true, { xai: v.body?.xai, gemini: v.body?.gemini });
  check('the page may not connect to a cloud voice', !liveConnectSrc().some((h) => CLOUD.test(h)), liveConnectSrc());
  const page = await app.fetch(new Request('http://x/'));
  const csp = page.headers.get('content-security-policy') || '';
  check("the page's own security rule names no cloud voice", !CLOUD.test(csp), csp.match(/connect-src[^;]*/)?.[0]);
  const s = await as(ME, 'POST', '/api/voice/session', {});
  check('a call uses the voice on this computer, or says what is missing; never Grok or Gemini', (s.status === 200 && s.body.engine === 'local') || (s.status === 409 && s.body.reason !== 'held'), s.body);
  if (s.body?.callId) await as(ME, 'POST', '/api/voice/end', { callId: s.body.callId });
  for (const engine of ['xai', 'gemini']) {
    await as(ADMIN, 'PUT', '/api/voice', { engine });
    const named = await as(ME, 'POST', '/api/voice/session', {});
    check(`with ${engine === 'xai' ? 'Grok' : 'Gemini'} chosen by name, a call is refused with the reason, not sent there`, named.status === 409 && named.body?.reason === 'blocked' && /inside your network/.test(named.body?.error || '') && !named.body?.live, named.body);
  }
  await as(ADMIN, 'PUT', '/api/voice', { engine: 'auto' });
  const d = await as(ME, 'POST', '/api/dictate/live');
  check('voice typing is done on this computer: the streaming service is not set up here', d.status === 409 && d.body.reason === 'none', d.body);
  check('no request or socket went to a cloud voice', asked.length === 0, asked);
}

// 2. Opened again: the same keys carry a call to Grok, so the check above is not empty.
{
  (config as any).egress = 'open';
  const v = await as(ME, 'GET', '/api/voice');
  check('with the rule open, Grok and Gemini are available again', v.body.xai.available === true && v.body.xai.blocked === false && v.body.gemini.available === true, { xai: v.body?.xai, gemini: v.body?.gemini });
  check('and the page may connect to them', liveConnectSrc().some((h) => /x\.ai/.test(h)), liveConnectSrc());
  const s = await as(ME, 'POST', '/api/voice/session', {});
  check('a call on Automatic goes to Grok', s.status === 200 && s.body.engine === 'xai' && asked.some((u) => /api\.x\.ai\/v1\/realtime\/client_secrets/.test(u)), { body: s.body, asked });
  if (s.body?.callId) await as(ME, 'POST', '/api/voice/end', { callId: s.body.callId });
}

// 3. Inside the network only, with the voice service allowed by name: it is used.
{
  (config as any).egress = 'local-only';
  // The allow list is read from the setting each time it is asked for.
  process.env.SULLAM_EGRESS_ALLOW = 'api.x.ai';
  const v = await as(ME, 'GET', '/api/voice');
  check('an address the administrator allowed by name is used under "inside your network only"', v.body.xai.available === true && v.body.xai.blocked === false && v.body.gemini.blocked === true, { xai: v.body?.xai, gemini: v.body?.gemini });
  delete process.env.SULLAM_EGRESS_ALLOW;
}

globalThis.fetch = realFetch;
console.log(failed ? `\n${failed} voice egress check(s) failed` : '\nAll voice egress checks passed');
process.exit(failed ? 1 : 0);
