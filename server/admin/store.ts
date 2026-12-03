// Admin-only configuration. Kept out of the shared settings table on purpose: settings are
// readable by any signed-in user through /api/settings/:key, so anything secret or sensitive
// (OIDC client secret, issuer, group mapping) lives here, with secrets sealed at rest.
import { registerMigration, get, run, now, J, P } from '../db.ts';
import { seal, unseal } from '../config.ts';

registerMigration(
  '060_admin',
  `
CREATE TABLE admin_kv (key TEXT PRIMARY KEY, value_json TEXT, secret_sealed TEXT, updated_at TEXT);
CREATE TABLE oidc_states (state TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL, return_to TEXT, created_at TEXT NOT NULL);
`,
);

export function getKv<T>(key: string, fallback: T): T {
  const r = get<any>('SELECT value_json FROM admin_kv WHERE key = ?', key);
  return r ? P<T>(r.value_json, fallback) : fallback;
}

/** secret: a new value seals it, null clears it, undefined keeps the stored one. */
export function setKv(key: string, value: any, secret?: string | null) {
  const prev = get<any>('SELECT secret_sealed FROM admin_kv WHERE key = ?', key);
  const sealed = secret === undefined ? (prev?.secret_sealed ?? null) : secret ? seal(secret) : null;
  run(
    'INSERT INTO admin_kv (key, value_json, secret_sealed, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, secret_sealed = excluded.secret_sealed, updated_at = excluded.updated_at',
    key,
    J(value),
    sealed,
    now(),
  );
}

export function getKvSecret(key: string): string | null {
  const r = get<any>('SELECT secret_sealed FROM admin_kv WHERE key = ?', key);
  try {
    return r?.secret_sealed ? unseal(r.secret_sealed) : null;
  } catch {
    return null; // sealed with another installation's key
  }
}

export function secretHint(key: string): string {
  const s = getKvSecret(key);
  if (!s) return '';
  return s.length <= 10 ? '••••' : `${s.slice(0, 3)}…${s.slice(-3)}`;
}
