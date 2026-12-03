// Skills: saved instructions a person calls with "/" in the composer (Claude's skills, ChatGPT's
// GPT instructions). Each has a short brief for the agent, an optional prompt template and who may
// see it. Pack skills come with the installation; admins add organisation skills; anyone can keep
// personal ones. Plain SQLite, like everything else.
import crypto from 'node:crypto';
import { registerMigration, all, get, run, uid, now, J, P } from '../db.ts';
import type { User } from '../policy.ts';

registerMigration(
  '083_skills',
  `
CREATE TABLE skills (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL, name_json TEXT NOT NULL, description_json TEXT,
  instructions TEXT, prompt_json TEXT, example TEXT, icon TEXT, desk_id TEXT,
  source TEXT NOT NULL, owner TEXT, roles_json TEXT, enabled INTEGER DEFAULT 1, uses INTEGER DEFAULT 0,
  created_by TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX skills_owner ON skills(owner);
`,
);

// Stage 4B: the open SKILL.md format's own fields, and a skill's other files (scripts/, references/, assets/).
registerMigration(
  '148_skill_files',
  `
ALTER TABLE skills ADD COLUMN license TEXT;
ALTER TABLE skills ADD COLUMN compatibility TEXT;
ALTER TABLE skills ADD COLUMN extra_json TEXT;
CREATE TABLE skill_files (skill_id TEXT NOT NULL, path TEXT NOT NULL, data BLOB NOT NULL, size INTEGER NOT NULL, sha TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (skill_id, path));
`,
);

export type Bi = { en: string; ar: string };
export type Source = 'pack' | 'org' | 'personal';

export interface Skill {
  id: string;
  slug: string;
  name: Bi;
  description: Bi;
  instructions: string;
  prompt: Bi | null; // template; {input} is what the person typed after the skill
  example: string | null;
  icon: string;
  desk_id: string | null;
  source: Source;
  owner: string | null; // personal skills only
  roles: string[]; // empty: everyone
  license: string | null; // SKILL.md fields kept for export (stage 4B)
  compatibility: string | null;
  extra: { metadata?: Record<string, string>; allowedTools?: string } | null;
  enabled: boolean;
  uses: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const row = (r: any): Skill => ({
  id: r.id,
  slug: r.slug,
  name: P(r.name_json, { en: r.slug, ar: r.slug }),
  description: P(r.description_json, { en: '', ar: '' }),
  instructions: r.instructions || '',
  prompt: P(r.prompt_json, null),
  example: r.example || null,
  icon: r.icon || 'wand-sparkles',
  desk_id: r.desk_id || null,
  source: r.source,
  owner: r.owner || null,
  roles: P(r.roles_json, []),
  license: r.license || null,
  compatibility: r.compatibility || null,
  extra: P(r.extra_json, null),
  enabled: !!r.enabled,
  uses: r.uses || 0,
  created_by: r.created_by || null,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

export const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const ICON_NAME = /^[a-z][a-z0-9-]{1,40}$/;
// Instructions up to about 5,000 tokens, as the SKILL.md format recommends. A skill chosen with "/" puts
// the first part in the instructions; one Sullam loads itself comes back whole as a tool result.
export const LIMITS = { instructions: 20000, perMessage: 3, personal: 40 };

export function getSkill(id: string) {
  const r = get('SELECT * FROM skills WHERE id = ?', id);
  return r ? row(r) : undefined;
}

export function listSkills() {
  return all('SELECT * FROM skills ORDER BY source, slug').map(row);
}

/** Organisation and pack skills this person's roles allow, plus their own. */
export function visibleTo(user: User, s: Skill) {
  if (s.source === 'personal') return s.owner === user.id;
  return !s.roles.length || user.roles.includes('admin') || s.roles.some((r) => user.roles.includes(r));
}

export function skillsFor(user: User, opts: { includeOff?: boolean } = {}) {
  return listSkills().filter((s) => visibleTo(user, s) && (opts.includeOff || s.enabled));
}

/** Slugs are unique among what one person can see: their own and every shared skill. */
export function slugTaken(slug: string, owner: string | null, except?: string) {
  return !!get("SELECT id FROM skills WHERE slug = ? AND (owner IS NULL OR owner = ? OR ? IS NULL) AND id != ?", slug, owner, owner, except || '');
}

type NewSkill = Omit<Skill, 'id' | 'uses' | 'created_at' | 'updated_at' | 'license' | 'compatibility' | 'extra'> & Partial<Pick<Skill, 'license' | 'compatibility' | 'extra'>> & { id?: string };
export function insertSkill(s: NewSkill) {
  const id = s.id || uid('sk_');
  const at = now();
  run(
    'INSERT INTO skills (id, slug, name_json, description_json, instructions, prompt_json, example, icon, desk_id, source, owner, roles_json, enabled, created_by, created_at, updated_at, license, compatibility, extra_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    s.slug,
    J(s.name),
    J(s.description),
    s.instructions,
    s.prompt ? J(s.prompt) : null,
    s.example,
    s.icon,
    s.desk_id,
    s.source,
    s.owner,
    J(s.roles),
    s.enabled ? 1 : 0,
    s.created_by,
    at,
    at,
    s.license || null,
    s.compatibility || null,
    s.extra && Object.keys(s.extra).length ? J(s.extra) : null,
  );
  return getSkill(id)!;
}

export function updateSkill(id: string, p: Partial<Pick<Skill, 'slug' | 'name' | 'description' | 'instructions' | 'prompt' | 'example' | 'icon' | 'desk_id' | 'roles' | 'enabled' | 'license' | 'compatibility' | 'extra'>>) {
  const cur = getSkill(id);
  if (!cur) return undefined;
  const n = { ...cur, ...p };
  run(
    'UPDATE skills SET slug = ?, name_json = ?, description_json = ?, instructions = ?, prompt_json = ?, example = ?, icon = ?, desk_id = ?, roles_json = ?, enabled = ?, license = ?, compatibility = ?, extra_json = ?, updated_at = ? WHERE id = ?',
    n.slug,
    J(n.name),
    J(n.description),
    n.instructions,
    n.prompt ? J(n.prompt) : null,
    n.example,
    n.icon,
    n.desk_id,
    J(n.roles),
    n.enabled ? 1 : 0,
    n.license || null,
    n.compatibility || null,
    n.extra && Object.keys(n.extra).length ? J(n.extra) : null,
    now(),
    id,
  );
  return getSkill(id)!;
}

export const deleteSkill = (id: string) => {
  run('DELETE FROM skills WHERE id = ?', id);
  run('DELETE FROM skill_files WHERE skill_id = ?', id);
};

// ---- a skill's other files (stage 4B) ------------------------------------------------------------
export interface SkillFileRow {
  path: string;
  size: number;
  sha: string;
}
export const listSkillFiles = (skillId: string) => all<SkillFileRow>('SELECT path, size, sha FROM skill_files WHERE skill_id = ? ORDER BY path', skillId);
export function getSkillFile(skillId: string, path: string) {
  const r = get<{ path: string; data: Uint8Array; size: number; sha: string }>('SELECT path, data, size, sha FROM skill_files WHERE skill_id = ? AND path = ?', skillId, path);
  return r ? { path: r.path, data: Buffer.from(r.data), size: r.size, sha: r.sha } : null;
}
/** Replaces a skill's files with these. */
export function setSkillFiles(skillId: string, files: { path: string; data: Buffer }[]) {
  run('DELETE FROM skill_files WHERE skill_id = ?', skillId);
  const at = now();
  for (const f of files) run('INSERT INTO skill_files (skill_id, path, data, size, sha, created_at) VALUES (?,?,?,?,?,?)', skillId, f.path, f.data, f.data.length, crypto.createHash('sha256').update(f.data).digest('hex'), at);
}
export const countUse = (ids: string[]) => ids.forEach((id) => run('UPDATE skills SET uses = uses + 1 WHERE id = ?', id));
export const personalCount = (owner: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM skills WHERE source = 'personal' AND owner = ?", owner)?.n || 0;

/** Fills a skill's template with what the person typed. Without a template the text is used as is. */
export function expandPrompt(s: Skill, input: string, lang: 'en' | 'ar') {
  const tpl = s.prompt ? (lang === 'ar' ? s.prompt.ar || s.prompt.en : s.prompt.en || s.prompt.ar) : '';
  if (!tpl) return input;
  if (!tpl.includes('{input}')) return input ? `${tpl}\n\n${input}` : tpl;
  return tpl.replace('{input}', input || s.example || '').replace(/\s+([?.؟])$/, '$1').trim();
}

/** A switched-on skill this person may use, by its short name (for the tools that read and run its files). */
export function usableSkill(user: User, slug: string) {
  const want = String(slug || '').trim().toLowerCase().replace(/^\//, '');
  return skillsFor(user).find((s) => s.slug === want) || null;
}
