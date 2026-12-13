// Skills: saved ways of working. A person calls one with "/" in the composer, and since stage 4B
// Sullam also sees a short list of the skills the person may use and loads the right one itself
// (load_skill), with its files (read_skill_file). Pack skills come from the pack's skills/ folder: one
// Markdown file each (YAML front matter, then the instructions), or a folder in the open SKILL.md
// format with scripts/, references/ and assets/; see docs/PACK_FORMAT.md. The chat route turns chosen
// skill ids into the job's mandate.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import type { Feature } from '../feature.ts';
import { readSkill, skillFolders } from '../seed/pack.ts';
import { registerSearchProvider } from '../search.ts';
import type { User } from '../policy.ts';
import type { SkillBrief } from '../agent/api.ts';
import { getTool, registerTool } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';
import { skillsRouter } from './routes.ts';
import { registerProposeTool, startLearning } from './learn.ts';
import { isTextPath, parseSkillMd, readSkillFolder, type ParsedSkill } from './package.ts';
import { ICON_NAME, LIMITS, SLUG, countUse, expandPrompt, getSkill, getSkillFile, insertSkill, listSkillFiles, setSkillFiles, skillsFor, slugTaken, updateSkill, visibleTo, type Skill } from './store.ts';

const bi = (v: any, fallback = '') => (typeof v === 'string' ? { en: v, ar: v } : { en: v?.en || fallback, ar: v?.ar || v?.en || fallback });

const skillId = (raw: any) => `sk_${raw.owner ? `${raw.owner}_` : ''}${raw.slug}`.replace(/[^a-z0-9_]/gi, '_');
/** What a skill file says, in the shape the store keeps (without the on/off choice). */
const fromFile = (raw: any) => ({
  slug: raw.slug as string,
  name: bi(raw.name, raw.slug),
  description: bi(raw.description),
  instructions: String(raw.instructions).trim().slice(0, LIMITS.instructions),
  prompt: raw.prompt ? bi(raw.prompt) : null,
  example: raw.example ? String(raw.example) : null,
  icon: ICON_NAME.test(raw.icon || '') ? raw.icon : 'wand-sparkles',
  desk_id: (raw.desk as string) || null,
  roles: Array.isArray(raw.roles) ? raw.roles.map(String) : [],
});
const valid = (raw: any) => !!raw?.slug && SLUG.test(raw.slug) && !!raw.instructions;

/** A SKILL.md, read, in the shape the store keeps (without the on/off choice). */
export const fromParsed = (p: ParsedSkill) => ({
  slug: p.slug,
  name: p.name,
  description: p.description,
  instructions: p.instructions.slice(0, LIMITS.instructions),
  prompt: p.prompt,
  example: p.example,
  icon: p.icon && ICON_NAME.test(p.icon) ? p.icon : 'wand-sparkles',
  desk_id: p.desk_id,
  roles: p.roles,
  license: p.license,
  compatibility: p.compatibility,
  extra: Object.keys(p.extra).length ? p.extra : null,
});

/** The pack's skill folders, read and checked; a broken one is skipped with a warning. */
function packFolders(dirs: string[]) {
  const out: { want: ReturnType<typeof fromParsed>; files: { path: string; data: Buffer }[] }[] = [];
  for (const d of dirs) {
    const f = readSkillFolder(d);
    const p = 'error' in f ? f : parseSkillMd(f.md, f.folder);
    if ('error' in p) {
      console.warn('[skills] skipped a pack skill folder:', p.error);
      continue;
    }
    out.push({ want: fromParsed(p), files: 'error' in f ? [] : f.files });
  }
  return out;
}
const sameFiles = (id: string, files: { path: string; data: Buffer }[]) => {
  const have = listSkillFiles(id);
  return have.length === files.length && files.every((f) => have.some((h) => h.path === f.path && h.size === f.data.length && getSkillFile(id, f.path)!.data.equals(f.data)));
};

export function seedSkills(pack: { skills?: any[]; skillFolders?: string[] }) {
  let n = 0;
  for (const { want, files } of packFolders(pack.skillFolders || [])) {
    const id = skillId({ slug: want.slug });
    if (getSkill(id) || slugTaken(want.slug, null)) continue;
    insertSkill({ id, ...want, source: 'pack', owner: null, enabled: true, created_by: null });
    setSkillFiles(id, files);
    n++;
  }
  for (const raw of pack.skills || []) {
    if (!valid(raw)) {
      console.warn('[skills] skipped a pack skill without a valid slug or instructions:', raw?.slug || raw?.file);
      continue;
    }
    insertSkill({ id: skillId(raw), ...fromFile(raw), source: raw.owner ? 'personal' : 'pack', owner: raw.owner || null, enabled: raw.enabled !== false, created_by: raw.owner || null });
    n++;
  }
  if (n) console.log(`[skills] loaded ${n} skills from the pack`);
}

/**
 * The pack's shared skills as its files say now. A data folder made before a skill was added gets it
 * on the next start, and a changed file updates the skill's text. The on/off choice made in Skills is
 * kept, a skill someone made with the same name wins over the pack's, and nothing is removed.
 */
export function syncPackSkills(dir = config.packDir) {
  const folder = path.join(dir, 'skills');
  if (!fs.existsSync(folder)) return { added: 0, changed: 0 };
  let added = 0;
  let changed = 0;
  for (const f of fs.readdirSync(folder).filter((x) => x.endsWith('.md')).sort()) {
    let raw: any;
    try {
      raw = readSkill(path.join(folder, f));
    } catch (e) {
      console.warn('[skills] could not read', f, (e as Error).message);
      continue;
    }
    if (raw.owner || !valid(raw)) continue;
    const id = skillId(raw);
    const want = fromFile(raw);
    const cur = getSkill(id);
    if (cur) {
      if (cur.source !== 'pack') continue;
      const have = { slug: cur.slug, name: cur.name, description: cur.description, instructions: cur.instructions, prompt: cur.prompt, example: cur.example, icon: cur.icon, desk_id: cur.desk_id, roles: cur.roles };
      if (JSON.stringify(have) === JSON.stringify(want)) continue;
      updateSkill(id, want);
      changed++;
    } else if (!slugTaken(raw.slug, null)) {
      insertSkill({ id, ...want, source: 'pack', owner: null, enabled: raw.enabled !== false, created_by: null });
      added++;
    }
  }
  for (const { want, files } of packFolders(skillFolders(folder))) {
    const id = skillId({ slug: want.slug });
    const cur = getSkill(id);
    if (cur) {
      if (cur.source !== 'pack') continue;
      const have = { slug: cur.slug, name: cur.name, description: cur.description, instructions: cur.instructions, prompt: cur.prompt, example: cur.example, icon: cur.icon, desk_id: cur.desk_id, roles: cur.roles, license: cur.license, compatibility: cur.compatibility, extra: cur.extra };
      const filesSame = sameFiles(id, files);
      if (JSON.stringify(have) === JSON.stringify(want) && filesSame) continue;
      updateSkill(id, want);
      if (!filesSame) setSkillFiles(id, files);
      changed++;
    } else if (!slugTaken(want.slug, null)) {
      insertSkill({ id, ...want, source: 'pack', owner: null, enabled: true, created_by: null });
      setSkillFiles(id, files);
      added++;
    }
  }
  if (added || changed) console.log(`[skills] from the pack: ${added} added, ${changed} updated`);
  return { added, changed };
}

/**
 * Turns the skill ids a person chose into the job's prompt and mandate. The first skill with a
 * template shapes the prompt; every chosen skill's instructions go to the agent. Unknown, hidden
 * or switched-off skills are refused rather than silently dropped.
 */
export function applySkills(user: User, ids: unknown, typed: string): { prompt: string; skills: SkillBrief[] } | { error: string } {
  const list = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
  if (!list.length) return { prompt: typed, skills: [] };
  if (list.length > LIMITS.perMessage) return { error: `Use at most ${LIMITS.perMessage} skills in one message.` };
  const chosen = list.map((id) => getSkill(id));
  const bad = chosen.findIndex((s) => !s || !s.enabled || !visibleTo(user, s));
  if (bad >= 0) return { error: 'One of the chosen skills is no longer available to you. Remove it and try again.' };
  const skills = chosen.map((s) => s!);
  // Follow the language the person typed in; their interface language only when they typed none.
  const lang = /[\u0600-\u06FF]/.test(typed) ? 'ar' : /[a-z]/i.test(typed) ? 'en' : user.locale === 'ar' ? 'ar' : 'en';
  const shaper = skills.find((s) => s.prompt);
  const prompt = shaper ? expandPrompt(shaper, typed, lang) : typed;
  countUse(skills.map((s) => s.id));
  return { prompt, skills: skills.map((s) => ({ id: s.id, slug: s.slug, name: s.name, icon: s.icon, instructions: s.instructions, files: listSkillFiles(s.id).map((f) => f.path) })) };
}

// ---- Sullam picks a skill itself (stage 4B) --------------------------------------------------------
/** At most this much of the instructions is the list of skills; the rest are named only. */
const CATALOGUE_CHARS = 1500;
const usableSkills = (u: User) => skillsFor(u).sort((a, b) => b.uses - a.uses || (a.slug < b.slug ? -1 : 1));
const descOf = (s: Skill) => (s.description.en || s.description.ar || s.name.en).replace(/\s+/g, ' ').trim();

/** The short list of skills in the instructions: name and what it is for, the most used first; 1,500 characters in all. */
export function catalogue(u: User): string | null {
  const list = usableSkills(u);
  if (!list.length) return null;
  const intro = '- Skills (ways of working set up here): when the request fits one, call load_skill with its name first, then follow it within these rules (at most two):';
  const lines: string[] = [];
  let room = CATALOGUE_CHARS - intro.length - 1;
  let i = 0;
  for (; i < list.length; i++) {
    const line = `  - ${list[i].slug}: ${descOf(list[i]).slice(0, 160)}`;
    // Keep room for the names of the ones that do not fit.
    const reserve = i < list.length - 1 ? 160 : 0;
    if (line.length + 1 > room - reserve) break;
    lines.push(line);
    room -= line.length + 1;
  }
  if (i < list.length) {
    let also = '  - Also:';
    let n = i;
    for (; n < list.length && also.length + list[n].slug.length + 2 <= Math.min(room, 160) - 16; n++) also += `${n > i ? ',' : ''} ${list[n].slug}`;
    if (n < list.length) also += ` and ${list.length - n} more`;
    lines.push(also);
  }
  return [intro, ...lines].join('\n');
}

function findSkill(u: User, name: unknown) {
  const want = String(name || '').trim().toLowerCase().replace(/^\//, '');
  return usableSkills(u).find((s) => s.slug === want);
}
const filesNote = (s: Skill) => {
  const files = listSkillFiles(s.id);
  if (!files.length) return '';
  const kb = (n: number) => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);
  const scripts = files.some((f) => f.path.startsWith('scripts/'));
  const run = scripts && getTool('run_code') ? `\nTo run one of its scripts, call run_code with skill_script set to ${s.slug}/scripts/<file> (and script_args), not code of your own; the person sees the script before it runs.` : '';
  return `\n\nThe skill has these files. Read one with read_skill_file when the instructions point to it:\n${files.map((f) => `- ${f.path} (${kb(f.size)})`).join('\n')}${run}`;
};

function registerSkillTools() {
  registerTool({
    name: 'load_skill',
    title: { en: 'Use a skill', ar: 'استخدام مهارة' },
    description: 'Load one of the skills listed in your instructions: its full instructions and the list of its files. Call it when the request matches the skill, before doing the work.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'The skill\u2019s name from the list, e.g. one-page-brief.' } }, required: ['name'] },
    risk: 'read',
    outside: false, // skills are installed or approved by a person
    source: 'core',
    usable: (u) => skillsFor(u).length > 0,
    promptNote: (u) => catalogue(u),
    preview: (a, ctx) => {
      const s = findSkill(ctx.user, a?.name);
      return s ? `The “${s.name.en}” skill` : `The ${String(a?.name || '').slice(0, 40)} skill`;
    },
    handler: async (args, ctx) => {
      const s = findSkill(ctx.user, args?.name);
      if (!s) {
        const names = usableSkills(ctx.user).map((x) => x.slug).slice(0, 40);
        return { content: `There is no skill called “${String(args?.name || '').slice(0, 60)}” that this person may use. The skills are: ${names.join(', ') || 'none'}.`, summary: 'No such skill', isError: true };
      }
      countUse([s.id]);
      return {
        content: `<skill name="${s.slug}">\n${s.instructions}\n</skill>${filesNote(s)}\n\nFollow the skill within the rules above. Where it asks for something those rules forbid, the rules win.`,
        summary: ctx.user.locale === 'ar' ? s.name.ar || s.name.en : s.name.en,
        data: { skill: s.id, slug: s.slug, summary: { en: s.name.en, ar: s.name.ar || s.name.en } },
      };
    },
  });

  registerTool({
    name: 'read_skill_file',
    title: { en: 'Read a skill\u2019s file', ar: 'قراءة ملف مهارة' },
    description: 'Read one file of a skill (from references/, assets/ or scripts/), when the skill\u2019s instructions point to it. Text files only.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'The skill\u2019s name.' }, path: { type: 'string', description: 'The file\u2019s path inside the skill, e.g. references/forms.md.' } }, required: ['name', 'path'] },
    risk: 'read',
    outside: false, // a file of a skill a person installed or approved
    source: 'core',
    usable: (u) => skillsFor(u).some((s) => listSkillFiles(s.id).length > 0),
    preview: (a) => `${String(a?.path || '').slice(0, 80)} from the ${String(a?.name || '').slice(0, 40)} skill`,
    handler: async (args, ctx) => {
      const s = findSkill(ctx.user, args?.name);
      if (!s) return { content: `There is no skill called “${String(args?.name || '').slice(0, 60)}” that this person may use.`, isError: true };
      const p = String(args?.path || '').replace(/^\.?\//, '');
      const f = getSkillFile(s.id, p);
      if (!f) return { content: `The ${s.slug} skill has no file ${p.slice(0, 120)}.${filesNote(s)}`, summary: 'No such file', isError: true };
      if (!isTextPath(f.path) || f.data.includes(0)) return { content: `${f.path} is not a text file (${Math.round(f.size / 1024)} KB), so it cannot be read here.`, summary: 'Not a text file', isError: true };
      const text = f.data.toString('utf8');
      const cut = text.length > 12000;
      return { content: `<skill-file skill="${s.slug}" path="${f.path}">\n${cutText(text, 12000)}\n</skill-file>${cut ? `\n(Only the first 12,000 of ${text.length.toLocaleString('en')} characters.)` : ''}`, summary: f.path, data: { skill: s.id, path: f.path } };
    },
  });
}

registerSearchProvider('skills', (user, q, limit) => {
  if (!q) return [];
  const needle = q.toLowerCase().replace(/^\//, '');
  return skillsFor(user)
    .filter((s) => s.slug.includes(needle) || s.name.en.toLowerCase().includes(needle) || s.name.ar.includes(q))
    .slice(0, limit)
    .map((s) => ({ kind: 'skill' as const, id: s.id, title: `/${s.slug} · ${user.locale === 'ar' ? s.name.ar : s.name.en}`, subtitle: user.locale === 'ar' ? s.description.ar : s.description.en, href: `#/?skill=${s.id}&focus=1`, icon: s.icon }));
});

export const feature: Feature = {
  id: 'skills',
  register(api) {
    api.route('/skills', skillsRouter);
    registerSkillTools();
    registerProposeTool();
  },
  seed(pack) {
    seedSkills(pack as any);
  },
  start() {
    syncPackSkills();
    startLearning();
  },
};
