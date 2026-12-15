// What the web app learns about the person and the installation when it opens (GET /api/me). Also sent
// back by the phone's quiet sign-in (POST /api/phone/session), so opening the app on the phone after its
// session ran out takes one request instead of two.
import { config } from './config.ts';
import { get, getSetting } from './db.ts';
import { ROLE_INFO, RUNG_LABEL } from './policy.ts';
import { signInInfo, signInWays, workspaceKind } from './signin.ts';
import { examples } from './workspace.ts';
import { noticeFor } from './admin/notice.ts';

export function mePayload(u: any | null, door: string | null) {
  return {
    user: u || null,
    door,
    tenant: config.tenant,
    // One person's own assistant shows Desks and Apps in the sidebar once there is a desk or an installed app.
    workspace: {
      kind: workspaceKind(),
      desks: get<{ n: number }>('SELECT COUNT(*) AS n FROM desks')?.n || 0,
      apps: get<{ n: number }>('SELECT COUNT(*) AS n FROM modules WHERE installed = 1')?.n || 0,
    },
    authMode: config.auth.mode === 'auto' ? (signInWays().personas ? 'both' : 'password') : config.auth.mode,
    ...signInInfo(u),
    branding: getSetting('branding', {}),
    terms: getSetting('terms', {}),
    examples: examples(),
    emergency: getSetting('emergency_stop', { active: false }),
    roles: ROLE_INFO,
    rungs: RUNG_LABEL,
    sso: getSetting('sso_public', null),
    // The organisation's AI-use notice, once an administrator has published one (server/admin/notice.ts).
    aiNotice: u ? noticeFor(u.id) : null,
  };
}
