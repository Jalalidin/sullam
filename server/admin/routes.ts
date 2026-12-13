// /api/admin: health overview, people and roles, branding, emergency stop and demo reset.
// Identity (SSO) settings live in identity.ts and are mounted under /api/admin/identity; the AI-use notice
// and labels in notice.ts, under /api/admin/notice; the register of AI uses in register.ts, under /api/admin/register;
// incidents and their deadlines in incidents.ts, under /api/admin/incidents (#287);
// the records of processing and impact assessments in processing.ts, under /api/admin/processing.
import { clearGrants, narrowed } from '../agent/always.ts';
import { plainError } from '../errors.ts';
import { Hono, type Context } from 'hono';
import { classRank, config, DATA_CLASSES, APP_VERSION, type DataClass } from '../config.ts';
import { all, get, run, now, getSetting, setSetting, hydrate } from '../db.ts';
import { nameKey, personProblem, plainEmail } from '../invisible.ts';
import { actStatus, createSession, endSessions, freshBody, getUserById, mayActOn, mustStillAct, otherActiveAdmins, upsertUser, requirePerm, type AppEnv } from '../auth.ts';
import { disablePerson, enablePerson, endAccess, endedWords, pauseWorkflowsOf, refuseAndRecord, removePerson } from './access.ts';
import { hasPassword, isDemo, passwordProblem, setPassword, signInWays, switchPack, STARTER_PACK } from '../signin.ts';
import { can, ROLE_INFO, type User } from '../policy.ts';
import { record, verifyChain } from '../ledger.ts';
import { publish } from '../events.ts';
import { notify } from '../notify.ts';
import { forgetSignInsBy } from '../integrations/mcpAuth.ts';
import { resetAll } from '../lifecycle.ts';
import { listAliases, listConnections } from '../providers/store.ts';
import { routingPreview } from '../providers/service.ts';
import { trimSlash } from '../providers/http.ts';
import { CLASS_INFO } from '../providers/catalog.ts';
import { getOidc, identityAdminRoutes, ssoReady } from './identity.ts';
import { noticeAdminRoutes } from './notice.ts';
import { registerRoutes } from './register.ts';
import { incidentRoutes } from './incidents.ts';
import { processingRoutes } from './processing.ts';

class BadRequest extends Error {
  constructor(
    message: string,
    public ar?: string,
  ) {
    super(message);
  }
}
/** Refused because of who the person is: answered 403. */
class Refused extends BadRequest {}
const str = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** The body, and then the person acting asked about again (freshBody): an edit acts on who they are now. */
const json = freshBody;
const fail = (c: Context, e: unknown) => {
  const ar = (e as { ar?: string } | null)?.ar;
  return c.json({ error: plainError(e, undefined, `${c.req.method} ${c.req.path}`), ...(ar ? { error_ar: ar } : {}) }, actStatus(e) ?? (e instanceof Refused ? 403 : e instanceof BadRequest ? 400 : 500));
};
/** Those who look after people (platform admins and anyone who manages identity) who can still sign in, leaving some out. */
const peopleKeepers = (...except: string[]) =>
  all<{ id: string; roles_json: string }>("SELECT id, roles_json FROM users WHERE source != 'removed' AND disabled_at IS NULL")
    .filter((u) => !except.includes(u.id) && (JSON.parse(u.roles_json || '[]') as string[]).some((r) => r === 'admin' || ROLE_INFO[r]?.can.includes('identity')))
    .map((u) => u.id);
/** The others who look after people hear of every change to who may do what, as it happens. */
function tellKeepers(me: Pick<User, 'id'>, about: string, title: string, body: string) {
  const ids = peopleKeepers(me.id, about);
  if (ids.length) notify(ids, { kind: 'info', title, body, href: '#/settings/users' });
}
const count = (sql: string, ...p: any[]) => {
  try {
    return (get<any>(sql, ...p)?.n as number) || 0;
  } catch {
    return 0; // the table belongs to a feature that is not installed
  }
};

const ADMIN_ACTIONS = ['models.', 'identity.', 'admin.', 'emergency.', 'branding.', 'integrations.', 'tenant.', 'register.', 'processing.'];

function overview() {
  const conns = listConnections(false, null);
  const aliases = listAliases();
  const def = aliases.find((a) => a.isDefault && a.purpose === 'agent');
  const routes = routingPreview('agent');
  const oidc = getOidc();
  const users = all<any>('SELECT source, roles_json, last_seen FROM users').map(hydrate);
  const bySource: Record<string, number> = {};
  for (const u of users) bySource[u.source || 'local'] = (bySource[u.source || 'local'] || 0) + 1;
  const chain = verifyChain();
  const base = trimSlash(config.server.publicUrl);
  const recent = all<any>(
    `SELECT * FROM ledger WHERE ${ADMIN_ACTIONS.map(() => 'action LIKE ?').join(' OR ')} ORDER BY seq DESC LIMIT 8`,
    ...ADMIN_ACTIONS.map((a) => a + '%'),
  ).map(hydrate);
  return {
    tenant: getSetting('tenant', config.tenant),
    pack: getSetting('pack', null),
    models: {
      connections: conns.length,
      enabled: conns.filter((c) => c.enabled).length,
      failing: conns.filter((c: any) => c.enabled && c.status && c.status.ok === false).map((c: any) => ({ id: c.id, name: c.name, message: c.status.message })),
      aliases: aliases.length,
      defaultAlias: def ? { id: def.id, name: def.name, model: def.model } : null,
      personal: count('SELECT COUNT(*) AS n FROM connections WHERE owner IS NOT NULL'),
      routing: routes.map((r) => ({ dataClass: r.dataClass, ok: r.ok, aliasName: (r as any).aliasName || null, residency: (r as any).residency || null })),
    },
    users: {
      total: users.length,
      bySource,
      admins: users.filter((u) => (u.roles || []).includes('admin')).length,
      activeSessions: count('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', now()),
      activeToday: users.filter((u) => u.last_seen && Date.now() - Date.parse(u.last_seen) < 24 * 3600 * 1000).length,
    },
    sso: { mode: config.auth.mode, enabled: oidc.enabled, ready: ssoReady(oidc), issuerHost: oidc.issuer ? safeHost(oidc.issuer) : null, discoveryOk: oidc.discovery ? oidc.discovery.ok : null },
    emergency: getSetting('emergency_stop', { active: false }),
    ledger: { ...chain, entries: chain.checked },
    tokens: count('SELECT COUNT(*) AS n FROM api_tokens'),
    integrations: { mcpUrl: `${base}/mcp`, agentCard: `${base}/.well-known/agent-card.json`, mcpServers: count('SELECT COUNT(*) AS n FROM mcp_servers'), mcpConnected: count('SELECT COUNT(*) AS n FROM mcp_servers WHERE enabled = 1') },
    egress: config.egress,
    server: { publicUrl: base, version: APP_VERSION, node: process.version },
    recent,
  };
}

const safeHost = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

/** Who switched a person off, in both languages; null for the server's command line ("system"). */
function disabledBy(at: string, by: string | null) {
  const who = by && by !== 'system' ? getUserById(by) : undefined;
  return { at, by: who?.name || null, by_ar: who?.name_ar || who?.name || null };
}

function userRow(u: any) {
  return {
    id: u.id,
    name: u.name,
    name_ar: u.name_ar,
    email: u.email,
    title: u.title,
    title_ar: u.title_ar,
    roles: u.roles || [],
    groups: u.groups || [],
    clearance: u.clearance,
    locale: u.locale,
    source: u.source || 'local',
    linked: !!u.external_id,
    hasPassword: hasPassword(u.id),
    // Switched off (#414): when, and by whom ("system" for the server's command line).
    disabled: u.disabled_at ? disabledBy(u.disabled_at, u.disabled_by) : null,
    created_at: u.created_at,
    last_seen: u.last_seen,
    sessions: count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?', u.id, now()),
    tokens: count('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?', u.id),
    personal: count('SELECT COUNT(*) AS n FROM connections WHERE owner = ?', u.id),
  };
}

// ---- acting on a person who is cleared higher ----------------------------------------------------
// The cap on granting clearance means nothing if an administrator can reset, lower, sign out or remove
// someone cleared above them, so every route that acts on a person asks the same rule first, and a
// refused try is written down (refuseAndRecord).

/** Throws the refusal (403) when `me` is cleared below `target`. */
function mustActOn(me: User, target: User, tried: string) {
  const no = refuseAndRecord(me, target, tried);
  if (no) throw new Refused(no.error, no.error_ar);
}

/** Nobody grants a clearance above their own. */
const aboveOwn = (me: User) => {
  const mine = CLASS_INFO[me.clearance]?.label || { en: me.clearance, ar: me.clearance };
  return new BadRequest(`You can grant clearance up to your own (${mine.en}).`, `يمكنكم منح تصريح حتى مستوى تصريحكم («${mine.ar}»).`);
};

const TOP_CLASS = DATA_CLASSES[DATA_CLASSES.length - 1];
/** Whether anyone else who can still sign in is a platform admin with the highest clearance. */
const anotherTopAdmin = (exceptId: string) =>
  all<any>("SELECT roles_json FROM users WHERE id != ? AND clearance = ? AND source != 'removed' AND disabled_at IS NULL", exceptId, TOP_CLASS).some((u) => (JSON.parse(u.roles_json || '[]') as string[]).includes('admin'));
/** Someone must always be left who can grant the highest clearance again. `after` is null when the person goes. */
function keepTopAdmin(target: User, after: { roles: string[]; clearance: DataClass } | null) {
  if (!target.roles.includes('admin') || target.clearance !== TOP_CLASS) return;
  if (after && after.roles.includes('admin') && after.clearance === TOP_CLASS) return;
  if (anotherTopAdmin(target.id)) return;
  const top = CLASS_INFO[TOP_CLASS].label;
  throw new BadRequest(
    `${target.name} is the last platform admin cleared to ${top.en} who can sign in. Give another platform admin that clearance first.`,
    `${target.name_ar || target.name} آخر مسؤول منصة يحمل تصريح «${top.ar}» ويستطيع الدخول. امنحوا هذا التصريح لمسؤول منصة آخر أولًا.`,
  );
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Rough WCAG contrast of white text on the colour, so the screen can warn before saving. */
export function contrastOnWhite(hex: string) {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  return Math.round((1.05 / (L + 0.05)) * 10) / 10;
}

export function adminRoutes() {
  const r = new Hono<AppEnv>();

  r.route('/identity', identityAdminRoutes());
  r.route('/notice', noticeAdminRoutes());
  r.route('/register', registerRoutes());
  r.route('/incidents', incidentRoutes());
  r.route('/processing', processingRoutes());

  r.get('/overview', requirePerm('admin'), (c) => c.json(overview()));

  // ---- people and roles ------------------------------------------------------
  r.get('/users', requirePerm('identity'), (c) =>
    c.json({
      users: all<any>("SELECT * FROM users WHERE source IS NOT 'removed' ORDER BY name").map(hydrate).map(userRow),
      roles: Object.entries(ROLE_INFO).map(([id, x]) => ({ id, en: x.en, ar: x.ar, can: x.can })),
      classes: DATA_CLASSES,
      me: c.get('user').id,
      canGrantAdmin: c.get('user').roles.includes('admin'),
      canAdd: signInWays().password,
    }),
  );

  // Add a person who signs in with email and password. They choose their own password at first sign-in.
  r.post('/users', requirePerm('identity'), async (c) => {
    const me = c.get('user');
    try {
      if (!signInWays().password) throw new BadRequest('People here sign in through single sign-on. Add them in your identity provider.');
      const body = await json(c);
      const name = str(body.name, 120);
      const nameAr = str(body.name_ar, 120);
      // Kept in its plain form, so a full-width or composed spelling of an address already here is the same address.
      const email = plainEmail(str(body.email, 254));
      if (!name) throw new BadRequest('Enter the person\'s name.');
      // A name or address holding a character nobody sees, or an address mixing alphabets, could pass for someone else's.
      for (const [v, kind] of [[name, 'name'], [nameAr, 'name'], [email, 'email']] as const) {
        const p = personProblem(v, kind);
        if (p) throw new BadRequest(p.en, p.ar);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequest('Enter a valid email.');
      if (get('SELECT 1 FROM users WHERE lower(email) = ?', email)) throw new BadRequest('Someone already has that email.');
      // Two people may share a name, but the administrator is told first and says so, so that a second
      // "Aisha Al Ketbi" is never made by mistake (lists and the activity record would show them alike).
      if (body.sameNameOk !== true) {
        const keys = new Set([nameKey(name), nameAr ? nameKey(nameAr) : ''].filter(Boolean));
        const same = all<any>("SELECT name, name_ar, email FROM users WHERE source IS NOT 'removed'").filter((u) => keys.has(nameKey(u.name)) || (!!u.name_ar && keys.has(nameKey(u.name_ar))));
        if (same.length)
          return c.json(
            {
              error: `Someone here is already called ${name}. Add them only if this is a different person.`,
              error_ar: `يوجد هنا من اسمه ${nameAr || name}. أضيفوه فقط إن كان شخصًا آخر.`,
              sameName: same.slice(0, 5).map((u) => ({ name: u.name, name_ar: u.name_ar || null, email: u.email || null })),
            },
            409,
          );
      }
      let roles = [...new Set<string>((Array.isArray(body.roles) ? body.roles : []).filter((x: any) => typeof x === 'string' && ROLE_INFO[x] && x !== 'service'))];
      if (!roles.length) roles = ['staff'];
      if (roles.includes('admin') && !me.roles.includes('admin')) throw new BadRequest('Only a platform admin can grant the platform admin role.');
      const clearance = (DATA_CLASSES.includes(body.clearance) ? body.clearance : 'internal') as DataClass;
      if (!mayActOn(me, clearance)) throw aboveOwn(me);
      const bad = passwordProblem(body.password, { email, name, name_ar: nameAr || undefined });
      if (bad) throw new BadRequest(bad.en, bad.ar);
      const u = upsertUser({ name, name_ar: nameAr || undefined, email, title: str(body.title, 120) || undefined, roles, groups: [], clearance, locale: body.locale === 'ar' ? 'ar' : 'en', source: 'local' });
      await setPassword(u.id, body.password, me.id, true);
      record({ actor: me.id, actorType: 'user', action: 'identity.user.added', subject: u.id, summary: `${me.name} added ${u.name} (${roles.join(', ')}; clearance ${clearance}).`, data: { roles, clearance } });
      tellKeepers(me, u.id, `${me.name} added ${u.name}`, `Roles ${roles.join(', ')}; clearance ${clearance}.`);
      return c.json({ user: userRow(hydrate(get('SELECT * FROM users WHERE id = ?', u.id))) });
    } catch (e) {
      return fail(c, e);
    }
  });

  // A new temporary password for someone who forgot theirs. It signs them out everywhere.
  r.post('/users/:id/password', requirePerm('identity'), async (c) => {
    const me = c.get('user');
    if (!getUserById(c.req.param('id'))) return c.json({ error: 'Not found.' }, 404);
    /** The person as they are now, if this administrator may give them a new password. */
    const mayReset = () => {
      const target = getUserById(c.req.param('id'));
      if (!target) throw new BadRequest('That person is not here any more.');
      if (target.roles.includes('service')) throw new BadRequest('Integration accounts do not sign in.');
      if (target.id === me.id) throw new BadRequest('Change your own password from your account menu.');
      mustActOn(me, target, 'set a new password for');
      if (target.roles.includes('admin') && !me.roles.includes('admin')) throw new BadRequest('Only a platform admin can reset a platform admin\'s password.');
      return target;
    };
    try {
      mayReset();
      const body = await json(c);
      const target = mayReset();
      const bad = passwordProblem(body.password, target);
      if (bad) throw new BadRequest(bad.en, bad.ar);
      // Asked once more after the password is hashed, right before it is written: the administrator and the
      // person may both have changed while it was.
      await setPassword(target.id, body.password, me.id, true, () => {
        mustStillAct(c);
        mayReset();
      });
      endSessions(target.id);
      record({ actor: me.id, actorType: 'user', action: 'identity.password.reset', subject: target.id, summary: `${me.name} set a temporary password for ${target.name}.` });
      notify(target.id, { kind: 'info', title: 'Your password was reset', body: `${me.name} set a temporary password. Choose your own when you next sign in.`, href: '#/' });
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  // Who may switch off or remove a person (#414): not yourself, not an integration account, not someone
  // cleared above you, a platform admin only by a platform admin, and never the last one who can sign in.
  const mayEnd = (me: any, target: any, verb: 'remove' | 'switch off') => {
    const off = verb === 'switch off';
    if (target.id === me.id) throw new BadRequest(`You cannot ${verb} yourself.`, off ? 'لا يمكنكم إيقاف حسابكم.' : 'لا يمكنكم إزالة أنفسكم.');
    if (target.roles.includes('service')) throw new BadRequest('Integration accounts are set in the installation pack.', 'حسابات التكامل تُضبط في حزمة التثبيت.');
    mustActOn(me, target, verb);
    if (target.roles.includes('admin')) {
      if (!me.roles.includes('admin')) throw new BadRequest(`Only a platform admin can ${verb} a platform admin.`, off ? 'لا يوقف حسابَ مسؤول المنصة إلا مسؤولُ منصة.' : 'لا يزيل مسؤولَ المنصة إلا مسؤولُ منصة.');
      if (!otherActiveAdmins(target.id)) throw new BadRequest('This is the last platform admin who can sign in.', 'هذا آخر مسؤول منصة يستطيع الدخول.');
    }
    keepTopAdmin(target, null);
  };

  // Remove a person who has left. Their past work stays in the ledger under their name. A person who signs in
  // through single sign-on can be removed too: their identity then finds a removed person and is refused.
  r.delete('/users/:id', requirePerm('identity'), (c) => {
    const me = c.get('user');
    const target = getUserById(c.req.param('id'));
    if (!target) return c.json({ error: 'Not found.' }, 404);
    try {
      mayEnd(me, target, 'remove');
      const src = get<any>('SELECT source FROM users WHERE id = ?', target.id)?.source;
      if (src !== 'local' && src !== 'oidc') throw new BadRequest('Sample people belong to the demonstration and cannot be removed.', 'الأشخاص النموذجيون جزء من العرض التجريبي ولا تمكن إزالتهم.');
      const ended = removePerson(target, me);
      return c.json({ ok: true, ended: endedWords(ended) });
    } catch (e) {
      return fail(c, e);
    }
  });

  // Switch a person off, or on again (#414). Switched off, they keep their roles and past work and nothing lets them in.
  r.post('/users/:id/disable', requirePerm('identity'), (c) => {
    const me = c.get('user');
    const row = get<any>("SELECT * FROM users WHERE id = ? AND source IS NOT 'removed'", c.req.param('id'));
    if (!row) return c.json({ error: 'Not found.' }, 404);
    const target = getUserById(row.id)!;
    try {
      if (row.disabled_at) throw new BadRequest(`${target.name} is already switched off.`, `حساب ${target.name_ar || target.name} موقوف أصلًا.`);
      mayEnd(me, target, 'switch off');
      const ended = disablePerson(target, me);
      return c.json({ ok: true, ended: endedWords(ended), user: userRow(hydrate(get('SELECT * FROM users WHERE id = ?', target.id))) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/users/:id/enable', requirePerm('identity'), (c) => {
    const me = c.get('user');
    const row = get<any>("SELECT * FROM users WHERE id = ? AND source IS NOT 'removed'", c.req.param('id'));
    if (!row) return c.json({ error: 'Not found.' }, 404);
    const target = getUserById(row.id)!;
    try {
      if (!row.disabled_at) throw new BadRequest(`${target.name} is not switched off.`, `حساب ${target.name_ar || target.name} غير موقوف.`);
      mustActOn(me, target, 'switch on');
      if (target.roles.includes('admin') && !me.roles.includes('admin')) throw new BadRequest('Only a platform admin can switch a platform admin on.', 'لا يعيد تشغيل حساب مسؤول المنصة إلا مسؤولُ منصة.');
      enablePerson(target, me);
      return c.json({ ok: true, user: userRow(hydrate(get('SELECT * FROM users WHERE id = ?', target.id))) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.patch('/users/:id', requirePerm('identity'), async (c) => {
    const me = c.get('user');
    const first = getUserById(c.req.param('id'));
    if (!first) return c.json({ error: 'Not found.' }, 404);
    try {
      // The person's clearance as it is now, not only the one asked for: lowering someone cleared higher is acting on them too.
      mustActOn(me, first, 'change the access of');
      const body = await json(c);
      // Read again once the body is here: what is decided, written and recorded is the person as they are now,
      // not as they were when the request began (another administrator may have changed them meanwhile).
      // Nothing below waits, so nothing changes them between this read and the write.
      const target = getUserById(c.req.param('id'));
      if (!target) return c.json({ error: 'Not found.' }, 404);
      mustActOn(me, target, 'change the access of');
      let roles = target.roles;
      if (body.roles !== undefined) {
        if (!Array.isArray(body.roles)) throw new BadRequest('Roles must be a list.');
        roles = [...new Set<string>(body.roles.filter((x: any) => typeof x === 'string' && ROLE_INFO[x]))];
        if (!roles.length) roles = ['staff'];
        if ((roles.includes('service') || target.roles.includes('service')) && roles.join(',') !== target.roles.join(',')) throw new BadRequest('Integration accounts are set in the installation pack. A person cannot become one, and they cannot hold a person\'s role.');
        const adminChange = roles.includes('admin') !== target.roles.includes('admin');
        if (adminChange && !me.roles.includes('admin')) throw new BadRequest('Only a platform admin can grant or remove the platform admin role.');
        if (target.roles.includes('admin') && !roles.includes('admin')) {
          if (target.id === me.id) throw new BadRequest('You cannot remove your own admin role. Ask another admin.');
          if (!otherActiveAdmins(target.id)) throw new BadRequest('This is the last platform admin who can sign in.');
        }
      }
      let clearance = target.clearance;
      if (body.clearance !== undefined) {
        if (!DATA_CLASSES.includes(body.clearance)) throw new BadRequest('Unknown clearance.');
        clearance = body.clearance as DataClass;
        if (!mayActOn(me, clearance)) throw aboveOwn(me);
      }
      // Nobody raises their own access: more roles or a higher clearance come from someone else. Lowering stays open.
      if (target.id === me.id && (roles.some((r) => r !== 'staff' && !target.roles.includes(r)) || classRank(clearance) > classRank(target.clearance)))
        throw new Refused('You cannot give yourself more roles or a higher clearance. Ask another administrator.', 'لا يمكنكم منح أنفسكم أدوارًا إضافية أو مستوى اطلاع أعلى. اطلبوا ذلك من مسؤول آخر.');
      const rolesChanged = roles.join(',') !== target.roles.join(',');
      if (rolesChanged || clearance !== target.clearance) keepTopAdmin(target, { roles, clearance });
      if (!rolesChanged && clearance === target.clearance) return c.json({ user: userRow(hydrate(get('SELECT * FROM users WHERE id = ?', target.id))) });
      // Only what the request changes is written.
      if (rolesChanged) run('UPDATE users SET roles_json = ? WHERE id = ?', JSON.stringify(roles), target.id);
      if (clearance !== target.clearance) run('UPDATE users SET clearance = ? WHERE id = ?', clearance, target.id);
      // Less access takes back the "Always allow" choices given with more (#434): the person is asked again.
      const grants = narrowed(target, { roles, clearance }) ? clearGrants(target.id) : 0;
      // A workflow acts under its publisher's authority: once that right is gone, theirs pause until a desk owner publishes them again.
      const publishes = (r: string[]) => can({ ...target, roles: r }, 'admin') || can({ ...target, roles: r }, 'routine.publish');
      const paused = publishes(target.roles) && !publishes(roles) ? pauseWorkflowsOf(target.id, { published: true }) : [];
      // A connector they signed Sullam in to is used only while they manage connectors.
      const signIns = can(target, 'admin') && !can({ ...target, roles }, 'admin') ? forgetSignInsBy(target.id).length : 0;
      const parts = [
        rolesChanged ? `roles ${target.roles.join(', ')} → ${roles.join(', ')}` : '',
        clearance !== target.clearance ? `clearance ${target.clearance} → ${clearance}` : '',
      ].filter(Boolean);
      const taken =
        (grants ? ` Their ${grants} "Always allow" ${grants === 1 ? 'choice was' : 'choices were'} taken back, so Sullam asks them again.` : '') +
        (paused.length ? ` ${paused.length === 1 ? 'Their live workflow was' : `Their ${paused.length} live workflows were`} paused (${paused.map((w) => `“${w.name}”`).join(', ')}), since they may no longer publish.` : '') +
        (signIns ? ` ${signIns === 1 ? 'Their sign-in to a connector was' : `Their sign-ins to ${signIns} connectors were`} cleared, since they no longer manage connectors.` : '');
      record({ actor: me.id, actorType: 'user', action: 'identity.user.updated', subject: target.id, summary: `${me.name} changed ${target.name}'s ${parts.join('; ')}.${taken}`, data: { before: { roles: target.roles, clearance: target.clearance }, after: { roles, clearance }, ...(grants ? { grantsTaken: grants } : {}), ...(paused.length ? { workflowsPaused: paused.map((w) => w.id) } : {}), ...(signIns ? { connectorSignInsCleared: signIns } : {}) } });
      tellKeepers(me, target.id, `${me.name} changed ${target.name}'s access`, `${parts.join('; ')}.`);
      notify(target.id, { kind: 'info', title: 'Your access in Sullam changed', body: `${parts.join('; ')}${grants ? `. Sullam will ask again before what you had set to "Always allow".` : ''}`, href: '#/' });
      publish(`user:${target.id}`, 'me.changed', { roles, clearance });
      return c.json({ user: userRow(hydrate(get('SELECT * FROM users WHERE id = ?', target.id))) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/users/:id/signout', requirePerm('identity'), (c) => {
    const me = c.get('user');
    const target = getUserById(c.req.param('id'));
    if (!target) return c.json({ error: 'Not found.' }, 404);
    const above = target.id === me.id ? null : refuseAndRecord(me, target, 'sign out');
    if (above) return c.json(above, 403);
    // Every way of being signed in ends here (#871): sessions, paired phones and their notifications, the Telegram link.
    const ended = endAccess(target.id, { reach: 'signout', keepSession: target.id === me.id ? c.get('session') || '' : null });
    const what = endedWords(ended);
    record({ actor: me.id, actorType: 'user', action: 'identity.user.signed_out', subject: target.id, summary: `${me.name} signed ${target.id === me.id ? 'out their other sessions' : `${target.name} out everywhere`} (${what || 'nothing was open'}).`, data: { ended } });
    return c.json({ ok: true, sessions: ended.sessions, ended: what });
  });

  // ---- branding ---------------------------------------------------------------
  r.get('/branding', requirePerm('branding'), (c) => c.json({ branding: getSetting('branding', {}) }));

  r.put('/branding', requirePerm('branding'), async (c) => {
    try {
      const body = await json(c);
      const prev = getSetting<Record<string, any>>('branding', {});
      const next = { ...prev };
      for (const k of ['orgName', 'orgName_ar'] as const) if (body[k] !== undefined) next[k] = str(body[k], 120);
      if (body.logoText !== undefined) next.logoText = str(body.logoText, 4);
      if (body.accent !== undefined) {
        if (!HEX.test(body.accent)) throw new BadRequest('A colour must look like #rrggbb.');
        next.accent = body.accent.toLowerCase();
      }
      if (body.showPoweredBy !== undefined) next.showPoweredBy = !!body.showPoweredBy;
      if (body.letterArabicSide !== undefined) {
        if (body.letterArabicSide !== 'right' && body.letterArabicSide !== 'left') throw new BadRequest('The Arabic side of a letter is right or left.');
        next.letterArabicSide = body.letterArabicSide;
      }
      if (!next.orgName) throw new BadRequest('The organisation name cannot be empty.');
      setSetting('branding', next);
      const me = c.get('user');
      const changed = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(prev[k]));
      record({ actor: me.id, actorType: 'user', action: 'branding.changed', subject: 'branding', summary: `${me.name} updated branding${changed.length ? ` (${changed.join(', ')})` : ''}.`, data: { before: prev, after: next } });
      publish('global', 'branding.changed', next);
      return c.json({ branding: next });
    } catch (e) {
      return fail(c, e);
    }
  });

  // ---- emergency stop ----------------------------------------------------------
  r.get('/emergency', requirePerm('emergency'), (c) =>
    c.json({
      state: getSetting('emergency_stop', { active: false }),
      history: all<any>("SELECT * FROM ledger WHERE action LIKE 'emergency.%' ORDER BY seq DESC LIMIT 10").map(hydrate),
      running: count("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('running','queued','waiting')"),
    }),
  );

  r.post('/emergency', requirePerm('emergency'), async (c) => {
    const me = c.get('user');
    let body: any;
    try {
      body = await json(c);
    } catch (e) {
      return fail(c, e);
    }
    const active = !!body.active;
    const reason = str(body.reason, 300);
    if (active && !reason) return c.json({ error: 'Say why, in a few words. Everyone will see it.' }, 400);
    const prev = getSetting<any>('emergency_stop', { active: false });
    if (!!prev.active === active) return c.json({ state: prev });
    const state = active ? { active: true, by: me.id, byName: me.name, at: now(), reason } : { active: false, by: me.id, byName: me.name, at: now(), reason: reason || '', previous: { by: prev.by, at: prev.at, reason: prev.reason } };
    setSetting('emergency_stop', state);
    record({
      actor: me.id,
      actorType: 'user',
      action: active ? 'emergency.stopped' : 'emergency.released',
      subject: 'emergency_stop',
      summary: active ? `${me.name} turned on the emergency stop: ${reason}` : `${me.name} turned off the emergency stop${reason ? `: ${reason}` : ''}.`,
      data: state,
    });
    publish('global', 'emergency.changed', state);
    notify('all', {
      kind: 'info',
      title: active ? 'Emergency stop is on: agents can only read' : 'Emergency stop is off: agents are back to normal',
      body: active ? `${me.name}: ${reason}` : `${me.name} turned it off.`,
      href: '#/activity',
      data: { emergency: active },
    });
    return c.json({ state });
  });

  // ---- reset demo ----------------------------------------------------------------
  r.post('/reset', requirePerm('admin'), async (c) => {
    const me = c.get('user');
    let body: any;
    try {
      body = await json(c);
    } catch (e) {
      return fail(c, e);
    }
    // Only a demonstration can be wiped from the screen. A working installation is restored from a backup instead.
    if (!isDemo()) return c.json({ error: 'Reset is only for a demonstration installation.' }, 403);
    if (body.confirm !== 'RESET') return c.json({ error: 'Type RESET to confirm.' }, 400);
    // startFresh: leave the demonstration behind and set Sullam up for a real organisation.
    if (body.startFresh === true) {
      if (config.packExplicit) return c.json({ error: 'This installation names its pack in its settings. Change SULLAM_PACK_DIR to leave the demonstration.' }, 400);
      await switchPack(STARTER_PACK);
      publish('global', 'demo.reset', { by: me.id });
      return c.json({ ok: true, signedIn: false, setup: true });
    }
    await resetAll();
    // Sessions were wiped with everything else; keep the admin signed in if the persona still exists.
    const back = getUserById(me.id);
    if (back) createSession(c, back.id, 'demo');
    record({ actor: back ? me.id : 'system', actorType: back ? 'user' : 'system', action: 'admin.reset', subject: 'tenant', summary: `${me.name} reset the demo. Every table was cleared and the pack was loaded again.` });
    publish('global', 'demo.reset', { by: me.id });
    return c.json({ ok: true, signedIn: !!back });
  });

  return r;
}

