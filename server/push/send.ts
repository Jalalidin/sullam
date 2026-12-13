// Web Push to the Home Screen app, without any outside library: the message is encrypted to the phone
// (RFC 8291, "aes128gcm" content coding of RFC 8188) and the request is signed with this installation's
// own key (VAPID, RFC 8292, a token signed with jose). The push service (Apple's, for an iPhone) carries
// the message but cannot read it.
import crypto from 'node:crypto';
import { SignJWT, importJWK } from 'jose';
import { getSetting, setSetting } from '../db.ts';
import { seal, unseal } from '../config.ts';
import { assertEgress, egressFetch } from '../integrations/egress.ts';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');
const hmac = (key: Buffer, data: Buffer) => crypto.createHmac('sha256', key).update(data).digest();

// ---- this installation's key (VAPID) -----------------------------------------------------------------
interface Vapid {
  /** The public key as the browser takes it: 65 bytes, uncompressed point, base64url. */
  publicKey: string;
  /** The private key as a JWK, sealed. */
  privateJwk: string;
}
const VAPID_KEY = 'push.vapid';

/** The key pair, made on first use. The private half is sealed like every other secret. */
export function vapid(): { publicKey: string; jwk: crypto.JsonWebKey } {
  const kept = getSetting<Vapid | null>(VAPID_KEY, null);
  const open = kept && unseal(kept.privateJwk);
  if (kept && open) return { publicKey: kept.publicKey, jwk: JSON.parse(open) };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const raw = publicKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
  const point = Buffer.concat([Buffer.from([4]), unb64u(raw.x!), unb64u(raw.y!)]);
  const jwk = privateKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
  setSetting(VAPID_KEY, { publicKey: b64u(point), privateJwk: seal(JSON.stringify(jwk))! } satisfies Vapid);
  return { publicKey: b64u(point), jwk };
}

/** The signed token a push service checks: who sends (this key), to which service, until when. */
export async function vapidToken(endpoint: string, at = Date.now()) {
  const { publicKey, jwk } = vapid();
  const key = await importJWK({ ...jwk, alg: 'ES256' } as any, 'ES256');
  const aud = new URL(endpoint).origin;
  // Apple and the others ask for a contact; a reserved address names no one.
  const jwt = await new SignJWT({ aud, sub: 'mailto:push@sullam.invalid' })
    .setProtectedHeader({ typ: 'JWT', alg: 'ES256' })
    .setExpirationTime(Math.floor(at / 1000) + 12 * 3600)
    .sign(key);
  return { authorization: `vapid t=${jwt}, k=${publicKey}`, publicKey };
}

// ---- the message, encrypted to the phone (RFC 8291) -----------------------------------------------------
export interface Encrypted {
  body: Buffer;
  /** For tests: what went into it. */
  salt: Buffer;
  asPublic: Buffer;
}

/**
 * Encrypts `plain` for one subscription. `opts` fixes the sender's key pair and the salt, for the RFC's own
 * example; normally both are new for every message.
 */
export function encrypt(plain: Buffer, uaPublicB64: string, authB64: string, opts: { asPrivate?: string; asPublic?: string; salt?: Buffer; rs?: number } = {}): Encrypted {
  const uaPublic = unb64u(uaPublicB64);
  const auth = unb64u(authB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('The phone’s key is not a P-256 public key.');
  if (auth.length < 16) throw new Error('The phone’s secret is too short.');
  const ecdh = crypto.createECDH('prime256v1');
  if (opts.asPrivate) ecdh.setPrivateKey(unb64u(opts.asPrivate));
  else ecdh.generateKeys();
  const asPublic = opts.asPublic ? unb64u(opts.asPublic) : ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPublic);
  // IKM = HKDF(auth, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const prkKey = hmac(auth, secret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const salt = opts.salt ?? crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  // One record: the text, then 0x02 (the last record's delimiter).
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(opts.rs ?? 4096);
  const head = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return { body: Buffer.concat([head, sealed]), salt, asPublic };
}

// ---- sending ------------------------------------------------------------------------------------------
/** Push services an endpoint may belong to. Anything else is refused before a subscription is kept. */
const PUSH_HOSTS = [/\.push\.apple\.com$/i, /^fcm\.googleapis\.com$/i, /^updates\.push\.services\.mozilla\.com$/i, /\.notify\.windows\.com$/i];
/** For check scripts: a stand-in push service on this computer (plain http is allowed only for these). */
const testHosts = () => (process.env.SULLAM_PUSH_TEST_HOSTS || '').split(',').filter(Boolean);

export function endpointAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (testHosts().includes(u.hostname)) return u.protocol === 'http:' || u.protocol === 'https:';
    return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type SendResult = { ok: true } | { ok: false; gone: boolean; status: number; error: string };

/** Sends one message to one subscription. `gone` means the subscription no longer exists and should be dropped. */
export async function sendPush(sub: Subscription, payload: object, opts: { ttl?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}): Promise<SendResult> {
  if (!endpointAllowed(sub.endpoint)) return { ok: false, gone: true, status: 0, error: 'Not a push service Sullam sends to.' };
  try {
    assertEgress(sub.endpoint);
  } catch (e) {
    return { ok: false, gone: false, status: 0, error: (e as Error).message };
  }
  const { body } = encrypt(Buffer.from(JSON.stringify(payload)), sub.p256dh, sub.auth);
  const { authorization } = await vapidToken(sub.endpoint);
  try {
    const res = await egressFetch(sub.endpoint, {
      method: 'POST',
      headers: { authorization, 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(opts.ttl ?? 24 * 3600), urgency: opts.urgency || 'normal' },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    const text = (await res.text().catch(() => '')).slice(0, 200);
    return { ok: false, gone: res.status === 404 || res.status === 410, status: res.status, error: text || `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, gone: false, status: 0, error: (e as Error).message };
  }
}
