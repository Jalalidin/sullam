// REST for proactive Sullam: /api/proactive. Everyone gets their briefing and answers cards;
// admins tune the checks, the push budget and quiet hours, and revoke "always do this" grants.
import { Hono, type Context } from 'hono';
import { freshBody, requirePerm, requireUser, type AppEnv } from '../auth.ts';
import { record as ledger } from '../ledger.ts';
import { RUNGS, type Rung } from '../policy.ts';
import { personName } from '../modules/registry.ts';
import * as St from '../desks/store.ts';
import { ProactiveError, applyTuning, approveFinding, discardFindingDraft, editFindingDraft, feedbackFinding, queueChecks, queueDepth, reconsider, runCheck, scheduleBriefing, seenFinding } from './engine.ts';
import { presenceFor } from './presence.ts';
import { publish } from '../events.ts';
import { INITIATIVES, LEVELS, getInitiative, initiativeRank, saveInitiative, setLevel, type Initiative, type Level } from '../initiative.ts';
import { briefingFor, findingView, tuningSuggestions } from './briefing.ts';
import { deleteGrant, getCheck, getSettings, listChecks, listFindings, listGrants, saveCheck, saveSettings } from './store.ts';
import { MODES, type Mode, type TunableSettings } from './types.ts';

type Handler = (c: Context<AppEnv>) => any;
/** Runs a handler and turns ProactiveError into { error } with its status. */
const h = (fn: Handler) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof ProactiveError) return c.json({ error: e.message }, e.status as any);
    throw e;
  }
};
const P = (c: Context<AppEnv>, k: string) => c.req.param(k) as string;
const body = async (c: Context<AppEnv>) => (await c.req.json().catch(() => ({}))) as any;
const bad = (msg: string): never => {
  throw new ProactiveError(400, msg);
};
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const proactiveRouter = new Hono<AppEnv>();
proactiveRouter.use('*', requireUser);

proactiveRouter.get('/briefing', h((c) => briefingFor(c.get('user'))));
proactiveRouter.get('/presence', h((c) => presenceFor(c.get('user'))));

const LEVEL_SAID: Record<Level, string> = { all: 'the briefing and urgent pings', briefing: 'the morning briefing only', off: 'nothing proactive' };
proactiveRouter.patch(
  '/me',
  h(async (c) => {
    const b = await body(c);
    const user = c.get('user');
    if (!LEVELS.includes(b.level)) bad('Level is all, briefing or off.');
    setLevel(user.id, b.level);
    ledger({ actor: user.id, actorType: 'user', action: 'proactive.level_changed', subject: user.id, summary: `${user.name} chose to get ${LEVEL_SAID[b.level as Level]} from Sullam.`, data: { level: b.level } });
    publish('global', 'proactive.changed', { userId: user.id });
    return presenceFor(user);
  }),
);

proactiveRouter.post(
  '/findings/:id/approve',
  h(async (c) => {
    const b = await body(c);
    const user = c.get('user');
    const r = await approveFinding(user, P(c, 'id'), { always: !!b.always, edits: b.edits });
    return { finding: r.finding ? findingView(user, r.finding) : null, granted: r.granted };
  }),
);
// Sullam's draft stays editable until someone approves it: save changes, or discard it.
proactiveRouter.patch(
  '/findings/:id/draft',
  h(async (c) => {
    const b = await body(c);
    const user = c.get('user');
    const f = editFindingDraft(user, P(c, 'id'), b.edits ?? b);
    return { finding: f ? findingView(user, f) : null };
  }),
);
proactiveRouter.post(
  '/findings/:id/discard',
  h((c) => {
    const user = c.get('user');
    const f = discardFindingDraft(user, P(c, 'id'));
    return { finding: f ? findingView(user, f) : null };
  }),
);
proactiveRouter.post(
  '/findings/:id/feedback',
  h(async (c) => {
    const b = await body(c);
    return { feedback: feedbackFinding(c.get('user'), P(c, 'id'), String(b.kind || '')) };
  }),
);
proactiveRouter.post(
  '/findings/:id/seen',
  h((c) => {
    const user = c.get('user');
    const f = seenFinding(user, P(c, 'id'));
    return { finding: f ? findingView(user, f) : null };
  }),
);

// ---- admin ------------------------------------------------------------------------------------
const admin = requirePerm('admin');

const settingsView = () => ({ settings: getSettings(), initiative: getInitiative(), desks: St.listDesks().map((d) => ({ id: d.id, name: d.name })) });
const MODE_SAID: Record<Initiative, string> = { off: 'Off (Sullam answers when asked)', suggest: 'Suggest (Sullam proposes, a person says yes)', autonomous: 'Autonomous (Sullam may draft on its own, up to the cap)' };

proactiveRouter.get('/settings', admin, h(() => settingsView()));
proactiveRouter.patch(
  '/settings',
  admin,
  h(async (c) => {
    const b = await freshBody(c);
    const user = c.get('user');
    if (b.cap !== undefined && b.cap !== getSettings().cap) throw new ProactiveError(409, 'The cap is set when Sullam is installed, not here.');
    const st = getInitiative();
    const patch: Partial<TunableSettings> = {};
    const init: { mode?: Initiative; selfImprove?: boolean; desksOff?: string[] } = {};
    const said: string[] = [];
    // `enabled` is the older on/off switch: on means as much initiative as the installation allows.
    const mode = b.mode !== undefined ? b.mode : b.enabled !== undefined ? (b.enabled ? st.ceiling : 'off') : undefined;
    if (mode !== undefined && mode !== st.chosen) {
      if (!INITIATIVES.includes(mode)) bad('Initiative is off, suggest or autonomous.');
      if (initiativeRank(mode) > initiativeRank(st.ceiling))
        throw new ProactiveError(409, `This installation allows up to ${st.ceiling === 'off' ? 'Off' : st.ceiling === 'suggest' ? 'Suggest' : 'Autonomous'}. It is set in sullam.config.yaml (proactivity.mode) by whoever runs the server.`);
      init.mode = mode;
      said.push(`set Sullam's initiative to ${MODE_SAID[mode as Initiative]}`);
    }
    if (b.selfImprove !== undefined && !!b.selfImprove !== st.selfImproveChosen) {
      if (b.selfImprove && !st.selfImproveAllowed) throw new ProactiveError(409, 'Self-improvement is switched off for this installation in sullam.config.yaml (proactivity.selfImprove).');
      init.selfImprove = !!b.selfImprove;
      said.push(init.selfImprove ? 'let Sullam learn from people’s edits and answers' : 'stopped Sullam learning from people’s edits and answers (lessons already in use stay)');
    }
    if (b.desks && typeof b.desks === 'object') {
      const off = new Set(st.desksOff);
      for (const [id, on] of Object.entries(b.desks)) {
        const d = St.getDesk(id);
        if (!d) bad(`There is no desk “${id}”.`);
        if (on ? !off.has(id) : off.has(id)) continue;
        on ? off.delete(id) : off.add(id);
        said.push(`${on ? 'switched proactive help on' : 'switched proactive help off'} for ${d!.name.en}`);
      }
      init.desksOff = [...off];
    }
    if (b.budget !== undefined) {
      const n = Number(b.budget);
      if (!Number.isInteger(n) || n < 0 || n > 10) bad('The push budget is a whole number from 0 to 10.');
      patch.budget = n;
      said.push(`set the push budget to ${n} a day`);
    }
    // Quiet hours are each person's own now (Settings → Reaching you); a desk setting would do nothing.
    if (b.briefing !== undefined) {
      const t = String(b.briefing);
      if (!HHMM.test(t)) bad('The briefing time looks like 07:30.');
      patch.briefing = t;
      said.push(`moved the morning briefing to ${t}`);
    }
    if (!said.length) return settingsView();
    if (Object.keys(patch).length) saveSettings(patch);
    if (patch.briefing) scheduleBriefing();
    const initChanged = Object.keys(init).length > 0;
    if (initChanged) saveInitiative(init);
    const action = init.mode ? 'proactive.mode_changed' : initChanged ? 'proactive.initiative_changed' : 'proactive.settings_changed';
    ledger({ actor: user.id, actorType: 'user', action, subject: 'proactive', summary: `${user.name} ${said.join(', ')}.`, data: { ...patch, ...init, before: init.mode ? st.chosen : undefined } });
    if (initChanged) {
      reconsider();
      publish('global', 'proactive.changed', { initiative: true });
      // Back on: look again now rather than at the next round. The watches queue and this request returns (issue 393).
      if (init.mode && init.mode !== 'off' && st.mode === 'off') {
        queueChecks(listChecks().filter((c) => c.enabled).map((c) => c.id));
        return { ...settingsView(), rerun: 'queued' as const };
      }
    }
    return settingsView();
  }),
);

function checkView(id: string) {
  const c = getCheck(id)!;
  const open = listFindings("check_id = ? AND status = 'open'", id);
  const d = St.getDesk(c.desk_id);
  return {
    id: c.id,
    desk: { id: c.desk_id, name: d?.name || { en: c.desk_id, ar: c.desk_id } },
    def: c.def,
    enabled: !!c.enabled,
    updated_at: c.updated_at,
    updated_by: c.updated_by,
    updatedByName: c.updated_by && c.updated_by !== 'pack' ? { en: personName(c.updated_by, 'en') || c.updated_by, ar: personName(c.updated_by, 'ar') || c.updated_by } : null,
    last: c.last,
    open: open.length,
    waiting: open.filter((f) => f.stage === 'proposed' || f.stage === 'drafted').length,
  };
}

proactiveRouter.get('/checks', admin, h(() => ({ checks: listChecks().map((c) => checkView(c.id)) })));
proactiveRouter.post(
  '/checks/run',
  admin,
  h(() => {
    // issue 393: queue every watch and answer. The page updates as each one finishes.
    const ids = listChecks().map((c) => c.id);
    queueChecks(ids, { manual: true });
    return { queued: true, checks: ids.length, pending: queueDepth() };
  }),
);
proactiveRouter.post(
  '/checks/:id/run',
  admin,
  h((c) => {
    const dry = c.req.query('dry') === '1';
    const r = runCheck(P(c, 'id'), { dry, manual: true });
    const res = r.result;
    return {
      dry,
      ran: r.ran,
      skipped: r.skipped || null,
      error: r.error || null,
      created: r.created || 0,
      looked: res?.looked || 0,
      cut: res?.cut || null,
      found: (res?.found || []).map((x) => ({ subject: x.subject, title: x.title, severity: x.severity, recordId: x.recordId || null })),
      quiet: (res?.quiet || []).slice(0, 60),
      quietCount: res?.quietCount ?? (res?.quiet || []).length,
      check: checkView(P(c, 'id')),
    };
  }),
);
proactiveRouter.patch(
  '/checks/:id',
  admin,
  h(async (c) => {
    const b = await freshBody(c);
    const user = c.get('user');
    const cur = getCheck(P(c, 'id'));
    if (!cur) throw new ProactiveError(404, 'No such check.');
    const def = { ...cur.def, params: { ...cur.def.params } };
    const said: string[] = [];
    if (b.mode !== undefined) {
      if (!MODES.includes(b.mode)) bad('Mode is notify, ask or do.');
      if (b.mode !== def.mode) said.push(`mode ${def.mode} → ${b.mode}`);
      def.mode = b.mode as Mode;
    }
    if (b.autonomy !== undefined) {
      if (!RUNGS.includes(b.autonomy)) bad('Autonomy is watch, suggest, draft or act.');
      if (b.autonomy !== def.autonomy) said.push(`autonomy ${def.autonomy} → ${b.autonomy}`);
      def.autonomy = b.autonomy as Rung;
    }
    if (b.params && typeof b.params === 'object') {
      for (const [k, v] of Object.entries(b.params)) {
        if (!(k in def.params) || typeof def.params[k] !== 'number') bad(`“${k}” is not a number this check takes.`);
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) bad(`“${k}” must be a positive number.`);
        if (n !== def.params[k]) said.push(`${k} ${def.params[k]} → ${n}`);
        def.params[k] = n;
      }
    }
    let enabled: boolean | undefined;
    if (b.enabled !== undefined) {
      enabled = !!b.enabled;
      if (enabled !== !!cur.enabled) said.push(enabled ? 'switched on' : 'switched off');
    }
    if (!said.length) return { check: checkView(cur.id) };
    saveCheck(cur.id, { def, enabled }, user.id);
    ledger({ actor: user.id, actorType: 'user', action: 'proactive.check_changed', subject: cur.id, deskId: cur.desk_id, summary: `${user.name} changed “${def.name.en}”: ${said.join(', ')}.`, data: { mode: def.mode, autonomy: def.autonomy, params: def.params, enabled: enabled ?? !!cur.enabled } });
    return { check: checkView(cur.id) };
  }),
);

proactiveRouter.get(
  '/grants',
  admin,
  h(() => ({
    grants: listGrants().map((g) => {
      const c = getCheck(g.check_id);
      return { ...g, checkName: c?.def.name || { en: g.check_id, ar: g.check_id }, desk: c?.desk_id || null, userName: { en: personName(g.user_id, 'en') || g.user_id, ar: personName(g.user_id, 'ar') || g.user_id } };
    }),
  })),
);
proactiveRouter.delete(
  '/grants/:id',
  admin,
  h((c) => {
    const user = c.get('user');
    const g = listGrants('id = ?', P(c, 'id'))[0];
    if (!g || !deleteGrant(g.id)) throw new ProactiveError(404, 'No such grant.');
    const name = getCheck(g.check_id)?.def.name.en || g.check_id;
    ledger({ actor: user.id, actorType: 'user', action: 'proactive.grant_revoked', subject: g.check_id, summary: `${user.name} revoked ${personName(g.user_id, 'en') || g.user_id}'s “Always do this” on “${name}”. Sullam asks again from now on.`, data: { grant: g } });
    return { ok: true };
  }),
);

proactiveRouter.get('/tuning', admin, h(() => ({ suggestions: tuningSuggestions() })));
proactiveRouter.post(
  '/tuning/:checkId/apply',
  admin,
  h((c) => {
    applyTuning(c.get('user'), P(c, 'checkId'));
    return { check: checkView(P(c, 'checkId')), suggestions: tuningSuggestions() };
  }),
);
