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

// A sign-in started by someone already signed in with their password, to link their single sign-on account to
// the account they are in (identity.ts): who, and on which session, so the return links nothing else.
registerMigration(
  '313_oidc_states_link',
  `
ALTER TABLE oidc_states ADD COLUMN link_user TEXT;
ALTER TABLE oidc_states ADD COLUMN link_session TEXT;
`,
);
// Sessions are now kept by their hash (auth.ts sessionKey): a link started before names one by its old id, and
// is started again.
registerMigration('319_oidc_states_link_rehashed', 'DELETE FROM oidc_states WHERE link_session IS NOT NULL;');

// Incidents (#287, server/admin/incidents.ts): one row each, with its clock, checklist, the facts for the notice,
// the reminders it set and its scoping results. What was done about it is in the ledger (subject: the incident's
// id), not here, so the record of it cannot be changed afterwards.
registerMigration(
  '233_incidents',
  `
CREATE TABLE incidents (
  id TEXT PRIMARY KEY, ref TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  aware_at TEXT NOT NULL, regime_json TEXT NOT NULL, deadline_at TEXT NOT NULL, owner_id TEXT NOT NULL, second_id TEXT,
  supplier_json TEXT, notice_json TEXT, checklist_json TEXT, reminders_json TEXT, scoping_json TEXT,
  created_by TEXT, created_at TEXT, updated_at TEXT, closed_at TEXT, closed_by TEXT
);
CREATE INDEX incidents_status ON incidents(status, deadline_at);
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
