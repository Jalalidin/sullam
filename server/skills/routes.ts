// REST for skills: /api/skills. Everyone lists what they may use and keeps personal skills;
// admins add organisation skills and can switch any shared one off. Every change is in the ledger.
import { Hono, type Context } from 'hono';
import { freshBody, mustStillAct, requireUser, type AppEnv } from '../auth.ts';
import { record as ledger } from '../ledger.ts';
import { getDesk } from '../desks/store.ts';
import { can, type User } from '../policy.ts';
import { ICON_NAME, LIMITS, SLUG, deleteSkill, getSkill, getSkillFile, insertSkill, listSkillFiles, personalCount, setSkillFiles, skillsFor, slugTaken, updateSkill, visibleTo, type Bi, type Skill } from './store.ts';
import { holdsSecret, isTextPath, parseSkillMd, readPackage, toSkillMd, writePackage } from './package.ts';
import { accept, decline, listProposals } from './learn.ts';

export const skillsRouter = new Hono<AppEnv>();
skillsRouter.use('*', requireUser);

/** The body, and then the person acting asked about again (freshBody): a change acts on who they are when it arrives. */
const body = async (c: Context<AppEnv>) => (await freshBody(c)) as any;
const bi = (v: any, max: number): Bi | undefined => {
  if (v == null) return undefined;
  const en = String(typeof v === 'string' ? v : v.en || '').trim().slice(0, max);
  const ar = String(typeof v === 'string' ? v : v.ar || '').trim().slice(0, max);
  return { en: en || ar, ar: ar || en };
};
/** May this person change the skill (pack skills can only be switched off, by an admin)? */
const mayEdit = (u: User, s: Skill) => (s.source === 'personal' ? s.owner === u.id : can(u, 'admin'));

export const view = (u: User, s: Skill) => ({ ...s, desk_name: s.desk_id ? getDesk(s.desk_id)?.name || null : null, mine: s.source === 'personal' && s.owner === u.id, canEdit: mayEdit(u, s) && s.source !== 'pack', canToggle: mayEdit(u, s), files: listSkillFiles(s.id).map((f) => ({ path: f.path, size: f.size })) });

skillsRouter.get('/', (c) => {
  const u = c.get('user');
  const all = c.req.query('all') === '1';
  return c.json({ skills: skillsFor(u, { includeOff: all }).map((s) => view(u, s)), canShare: can(u, 'admin'), limits: LIMITS });
});

// ---- what Sullam proposes (stage 4D) ------------------------------------------------------------------
skillsRouter.get('/proposals', (c) => {
  const u = c.get('user');
  return c.json({ proposals: listProposals(u.id).map((p) => ({ ...p, source: p.source ? { ...p.source, threadId: p.source.threadId || null } : null })) });
});
skillsRouter.post('/proposals/:id/accept', (c) => {
  const u = c.get('user');
  const r = accept(u, c.req.param('id'));
  if ('error' in r) return c.json({ error: r.error }, /not found/i.test(r.error) ? 404 : 409);
  return c.json({ proposal: r.proposal, skill: view(u, r.skill) });
});
skillsRouter.post('/proposals/:id/decline', (c) => {
  const u = c.get('user');
  const r = decline(u, c.req.param('id'));
  if ('error' in r) return c.json({ error: r.error }, /not found/i.test(r.error) ? 404 : 409);
  return c.json({ proposal: r });
});

// ---- the open SKILL.md format (stage 4B) ----------------------------------------------------------
/** A skill as a zip with its folder: SKILL.md (Sullam's own fields under metadata) and its files. */
skillsRouter.get('/:id/export', async (c) => {
  const u = c.get('user');
  const s = getSkill(c.req.param('id'));
  if (!s || !visibleTo(u, s)) return c.json({ error: 'Skill not found' }, 404);
  const files = listSkillFiles(s.id).map((f) => getSkillFile(s.id, f.path)!).map((f) => ({ path: f.path, data: f.data }));
  const zip = await writePackage([{ slug: s.slug, md: toSkillMd(s), files }]);
  ledger({ actor: u.id, actorType: 'user', action: 'skill.exported', subject: s.id, summary: `${u.name} exported the skill /${s.slug}.`, data: { slug: s.slug, files: files.length } });
  return new Response(new Uint8Array(zip), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${s.slug}.zip"` } });
});

/**
 * Skills from a zip of SKILL.md folders, or one SKILL.md. Each is checked (limits, links, paths,
 * secrets), kept as the person's own (or the organisation's, for an admin who asks) and switched off,
 * so nothing is used until someone has read it and switched it on.
 */
skillsRouter.post('/import', async (c) => {
  const u = c.get('user');
  const form = await c.req.parseBody().catch(() => null);
  mustStillAct(c); // a file can take long to arrive: the person is asked about again
  const file = form?.file;
  if (!file || typeof file === 'string') return c.json({ error: 'Choose a .zip of skill folders or a SKILL.md file.' }, 400);
  const shared = form?.shared === '1' || form?.shared === 'true';
  if (shared && !can(u, 'admin')) return c.json({ error: 'Only an admin can share a skill with the organisation.' }, 403);
  const pkg = await readPackage(Buffer.from(await file.arrayBuffer()), file.name || '');
  if ('error' in pkg) return c.json({ error: pkg.error }, 400);
  const owner = shared ? null : u.id;
  const imported: Skill[] = [];
  const errors = [...pkg.errors];
  for (const one of pkg.skills) {
    const p = parseSkillMd(one.md, one.folder || undefined);
    if ('error' in p) {
      errors.push(p.error);
      continue;
    }
    const secret = [{ path: 'SKILL.md', data: Buffer.from(one.md) }, ...one.files].find((f) => isTextPath(f.path) && holdsSecret(f.data.toString('utf8')));
    if (secret) {
      errors.push(`${p.slug}: ${secret.path} looks like it holds a password, key or card number, so the skill was not imported.`);
      continue;
    }
    if (p.instructions.length > LIMITS.instructions) {
      errors.push(`${p.slug}: its instructions are longer than ${LIMITS.instructions.toLocaleString('en')} characters. Move detail into references/ files.`);
      continue;
    }
    if (!SLUG.test(p.slug)) {
      errors.push(`${p.slug}: the name must be at least two characters.`);
      continue;
    }
    if (slugTaken(p.slug, owner)) {
      errors.push(`/${p.slug} is already used. Rename the skill's folder and its name, or delete the one you have.`);
      continue;
    }
    if (!shared && personalCount(u.id) >= LIMITS.personal) {
      errors.push(`You can keep up to ${LIMITS.personal} personal skills; /${p.slug} and any after it were not imported.`);
      break;
    }
    const s = insertSkill({
      slug: p.slug,
      name: p.name,
      description: p.description,
      instructions: p.instructions,
      prompt: p.prompt,
      example: p.example,
      icon: p.icon && ICON_NAME.test(p.icon) ? p.icon : 'wand-sparkles',
      desk_id: shared && p.desk_id && getDesk(p.desk_id) ? p.desk_id : null,
      source: shared ? 'org' : 'personal',
      owner,
      roles: shared ? p.roles : [],
      license: p.license,
      compatibility: p.compatibility,
      extra: Object.keys(p.extra).length ? p.extra : null,
      enabled: false,
      created_by: u.id,
    });
    setSkillFiles(s.id, one.files);
    imported.push(s);
    ledger({ actor: u.id, actorType: 'user', action: 'skill.imported', subject: s.id, summary: `${u.name} imported the ${shared ? 'organisation' : 'personal'} skill /${s.slug}; it is off until switched on.`, data: { slug: s.slug, source: s.source, files: one.files.length } });
  }
  return c.json({ imported: imported.map((s) => view(u, getSkill(s.id)!)), errors }, imported.length || !errors.length ? 200 : 400);
});

skillsRouter.get('/:id', (c) => {
  const u = c.get('user');
  const s = getSkill(c.req.param('id'));
  if (!s || !visibleTo(u, s)) return c.json({ error: 'Skill not found' }, 404);
  return c.json({ skill: view(u, s) });
});

/** Shared fields for create and update; returns an error message or the clean patch. */
function clean(b: any, u: User, owner: string | null, except?: string) {
  const out: any = {};
  if (b.slug !== undefined) {
    const slug = String(b.slug || '').trim().toLowerCase().replace(/^\//, '');
    if (!SLUG.test(slug)) return 'The short name uses 2 to 64 lower-case letters, digits and dashes, like “site-visit”.';
    if (slugTaken(slug, owner, except)) return `/${slug} is already used. Pick another short name.`;
    out.slug = slug;
  }
  if (b.name !== undefined) {
    out.name = bi(b.name, 60);
    if (!out.name?.en) return 'Give the skill a name.';
  }
  if (b.description !== undefined) out.description = bi(b.description, 240) || { en: '', ar: '' };
  if (b.instructions !== undefined) {
    out.instructions = String(b.instructions || '').trim();
    if (!out.instructions) return 'Write the instructions Sullam should follow.';
    if (out.instructions.length > LIMITS.instructions) return `Instructions are at most ${LIMITS.instructions.toLocaleString('en')} characters.`;
  }
  if (b.prompt !== undefined) out.prompt = b.prompt ? bi(b.prompt, 400) : null;
  if (b.example !== undefined) out.example = b.example ? String(b.example).slice(0, 120) : null;
  if (b.icon !== undefined) out.icon = ICON_NAME.test(String(b.icon || '')) ? String(b.icon) : 'wand-sparkles';
  if (b.desk_id !== undefined) out.desk_id = b.desk_id ? String(b.desk_id) : null;
  if (b.roles !== undefined) out.roles = Array.isArray(b.roles) && can(u, 'admin') ? b.roles.map(String).slice(0, 10) : [];
  if (b.enabled !== undefined) out.enabled = !!b.enabled;
  return out;
}

skillsRouter.post('/', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const shared = !!b.shared;
  if (shared && !can(u, 'admin')) return c.json({ error: 'Only an admin can share a skill with the organisation.' }, 403);
  if (!shared && personalCount(u.id) >= LIMITS.personal) return c.json({ error: `You can keep up to ${LIMITS.personal} personal skills. Delete one first.` }, 409);
  const owner = shared ? null : u.id;
  const p = clean({ name: '', instructions: '', slug: '', ...b }, u, owner);
  if (typeof p === 'string') return c.json({ error: p }, 400);
  const s = insertSkill({
    slug: p.slug,
    name: p.name,
    description: p.description || { en: '', ar: '' },
    instructions: p.instructions,
    prompt: p.prompt ?? null,
    example: p.example ?? null,
    icon: p.icon || 'wand-sparkles',
    desk_id: p.desk_id ?? null,
    source: shared ? 'org' : 'personal',
    owner,
    roles: shared ? p.roles || [] : [],
    enabled: true,
    created_by: u.id,
  });
  ledger({ actor: u.id, actorType: 'user', action: 'skill.created', subject: s.id, summary: `${u.name} added the ${shared ? 'organisation' : 'personal'} skill /${s.slug} (“${s.name.en}”).`, data: { slug: s.slug, source: s.source } });
  return c.json({ skill: view(u, s) });
});

skillsRouter.patch('/:id', async (c) => {
  const u = c.get('user');
  const s = getSkill(c.req.param('id'));
  if (!s || !visibleTo(u, s)) return c.json({ error: 'Skill not found' }, 404);
  if (!mayEdit(u, s)) return c.json({ error: 'Only its owner or an admin can change this skill.' }, 403);
  const b = await body(c);
  // Pack skills ship with the installation: they can be switched off here, and changed in the pack.
  if (s.source === 'pack' && Object.keys(b).some((k) => k !== 'enabled')) return c.json({ error: 'This skill comes with the installation. Switch it off, or duplicate it and change the copy.' }, 409);
  const p = clean(b, u, s.owner, s.id);
  if (typeof p === 'string') return c.json({ error: p }, 400);
  const n = updateSkill(s.id, p)!;
  const what = Object.keys(p).length === 1 && 'enabled' in p ? (p.enabled ? 'switched on' : 'switched off') : 'changed';
  ledger({ actor: u.id, actorType: 'user', action: 'skill.updated', subject: s.id, summary: `${u.name} ${what} the skill /${n.slug}.`, data: { fields: Object.keys(p) } });
  return c.json({ skill: view(u, n) });
});

skillsRouter.delete('/:id', (c) => {
  const u = c.get('user');
  const s = getSkill(c.req.param('id'));
  if (!s || !visibleTo(u, s)) return c.json({ error: 'Skill not found' }, 404);
  if (!mayEdit(u, s)) return c.json({ error: 'Only its owner or an admin can delete this skill.' }, 403);
  if (s.source === 'pack') return c.json({ error: 'This skill comes with the installation. Switch it off instead.' }, 409);
  deleteSkill(s.id);
  ledger({ actor: u.id, actorType: 'user', action: 'skill.deleted', subject: s.id, summary: `${u.name} deleted the skill /${s.slug}.`, data: { slug: s.slug, source: s.source } });
  return c.json({ ok: true });
});
