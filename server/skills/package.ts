// Skills in the open Agent Skills format (stage 4B, agentskills.io/specification): a folder named after
// the skill with a SKILL.md (YAML front matter with name and description, then the instructions in
// Markdown) and, optionally, scripts/, references/ and assets/. Sullam's own fields travel as flat
// `sullam.*` keys under metadata, so a skill exported from Sullam imports back whole and other products
// simply ignore them. Imports are checked before anything is kept: at most 40 files and 2 MB, no links,
// no paths outside the folder, and nothing that looks like a password or key.
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import YAML from 'yaml';
import { zip as measuredZip, ZipLimitError } from '../kb/formats.ts';
import type { Bi, Skill } from './store.ts';

/** The format's own rule for a name: lower-case letters, digits and single dashes, at most 64. */
export const SPEC_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PACKAGE = { files: 40, bytes: 2 * 1024 * 1024, skills: 10, description: 1024, compatibility: 500 };
const TEXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|py|sh|bash|sql|r|rb|ini|toml|cfg|conf|tex|svg)$/i;
export const isTextPath = (p: string) => TEXT.test(p) || !/\.[a-z0-9]+$/i.test(p.split('/').pop() || '');

/** What a SKILL.md says, in the shape the skills store keeps. */
export interface ParsedSkill {
  slug: string;
  name: Bi;
  description: Bi;
  instructions: string;
  prompt: Bi | null;
  example: string | null;
  icon: string | null;
  desk_id: string | null;
  roles: string[];
  license: string | null;
  compatibility: string | null;
  /** Front matter Sullam does not use, kept so an export gives it back. */
  extra: { metadata?: Record<string, string>; allowedTools?: string };
}

export interface SkillFile {
  path: string; // relative to the skill's folder, e.g. references/forms.md
  data: Buffer;
}

const isArabic = (s: string) => /[؀-ۿ]/.test(s);
const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const human = (slug: string) => slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Reads a SKILL.md. folder, when given, is the name of the folder it came in (the format says they match). */
export function parseSkillMd(src: string, folder?: string): ParsedSkill | { error: string } {
  const text = src.replace(/^﻿/, '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { error: 'SKILL.md must start with front matter between --- lines.' };
  let front: any;
  try {
    front = YAML.parse(m[1]) || {};
  } catch (e) {
    return { error: `The front matter is not valid YAML: ${(e as Error).message.split('\n')[0]}` };
  }
  const slug = str(front.name).toLowerCase();
  if (!slug) return { error: 'The front matter has no name.' };
  if (slug.length > 64 || !SPEC_NAME.test(slug)) return { error: `“${slug.slice(0, 70)}” is not a valid skill name: lower-case letters, digits and single dashes, at most 64 characters.` };
  if (folder && folder !== slug) return { error: `The skill is named “${slug}” but its folder is “${folder}”; they must match.` };
  const desc = str(front.description);
  if (!desc) return { error: `“${slug}” has no description.` };
  if (desc.length > PACKAGE.description) return { error: `The description of “${slug}” is longer than ${PACKAGE.description} characters.` };
  const body = m[2].trim();
  if (!body) return { error: `“${slug}” has no instructions after the front matter.` };
  const meta: Record<string, string> = {};
  if (front.metadata && typeof front.metadata === 'object') for (const [k, v] of Object.entries(front.metadata)) meta[k] = str(v);
  const take = (k: string) => {
    const v = meta[k];
    delete meta[k];
    return v || '';
  };
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim().slice(0, 60) || '';
  const nameEn = take('sullam.name.en') || (heading && !isArabic(heading) ? heading : '') || human(slug);
  const nameAr = take('sullam.name.ar') || (heading && isArabic(heading) ? heading : '') || nameEn;
  const descEn = take('sullam.description.en') || (isArabic(desc) ? '' : desc);
  const descAr = take('sullam.description.ar') || (isArabic(desc) ? desc : '');
  const promptEn = take('sullam.prompt.en');
  const promptAr = take('sullam.prompt.ar');
  const roles = take('sullam.roles');
  const compatibility = str(front.compatibility);
  return {
    slug,
    name: { en: nameEn.slice(0, 60), ar: nameAr.slice(0, 60) },
    description: { en: (descEn || descAr).slice(0, 240), ar: (descAr || descEn).slice(0, 240) },
    instructions: body,
    prompt: promptEn || promptAr ? { en: promptEn || promptAr, ar: promptAr || promptEn } : null,
    example: take('sullam.example') || null,
    icon: take('sullam.icon') || null,
    desk_id: take('sullam.desk') || null,
    roles: roles ? roles.split(',').map((r) => r.trim()).filter(Boolean).slice(0, 10) : [],
    license: str(front.license).slice(0, 200) || null,
    compatibility: compatibility ? compatibility.slice(0, PACKAGE.compatibility) : null,
    extra: { ...(Object.keys(meta).length ? { metadata: meta } : {}), ...(str(front['allowed-tools']) ? { allowedTools: str(front['allowed-tools']) } : {}) },
  };
}

/** A skill as a SKILL.md: the format's fields, then Sullam's own under metadata. */
export function toSkillMd(s: Pick<Skill, 'slug' | 'name' | 'description' | 'instructions' | 'prompt' | 'example' | 'icon' | 'desk_id' | 'roles'> & { license?: string | null; compatibility?: string | null; extra?: ParsedSkill['extra'] | null }): string {
  const metadata: Record<string, string> = { ...(s.extra?.metadata || {}) };
  const put = (k: string, v?: string | null) => {
    if (v && v.trim()) metadata[k] = v.trim();
  };
  put('sullam.name.en', s.name.en);
  if (s.name.ar !== s.name.en) put('sullam.name.ar', s.name.ar);
  if (s.description.ar && s.description.ar !== s.description.en) put('sullam.description.ar', s.description.ar);
  put('sullam.prompt.en', s.prompt?.en);
  if (s.prompt?.ar && s.prompt.ar !== s.prompt.en) put('sullam.prompt.ar', s.prompt.ar);
  put('sullam.example', s.example);
  if (s.icon && s.icon !== 'wand-sparkles') put('sullam.icon', s.icon);
  put('sullam.desk', s.desk_id);
  if (s.roles.length) put('sullam.roles', s.roles.join(','));
  const front: Record<string, unknown> = {
    name: s.slug,
    description: (s.description.en || s.description.ar || s.name.en).slice(0, PACKAGE.description) || s.slug,
  };
  if (s.license) front.license = s.license;
  if (s.compatibility) front.compatibility = s.compatibility;
  if (Object.keys(metadata).length) front.metadata = metadata;
  if (s.extra?.allowedTools) front['allowed-tools'] = s.extra.allowedTools;
  return `---\n${YAML.stringify(front, { lineWidth: 0 }).trim()}\n---\n\n${s.instructions.trim()}\n`;
}

/** Things that never belong in a skill: keys, tokens, private keys, written-down passwords, card numbers. */
export function holdsSecret(text: string): boolean {
  return (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ||
    /\b(sk|pk|rk)[-_](live|test|proj|ant)?[-_]?[A-Za-z0-9]{20,}\b/.test(text) ||
    /\b(ghp|gho|ghs|github_pat|xox[abpr]|AKIA|AIza)[A-Za-z0-9_-]{12,}\b/.test(text) ||
    [...text.matchAll(/\b(?:pass(?:word)?|pwd|secret|api[_-]?key|token)\s*[:=]\s*["']?([^\s"'<>{}$]{6,})/gi)].some((m) => !/^(your|my|xxx|\*|example|placeholder|changeme|none|null|true|false|env|process|os\.|config)/i.test(m[1])) ||
    /\b(?:\d[ -]?){15,16}\b/.test(text)
  );
}

export interface ReadPackage {
  skills: { folder: string; md: string; files: SkillFile[] }[];
  errors: string[];
}

const LINK = 0o120000;
const safePath = (p: string) => !!p && !p.startsWith('/') && !/^[a-z]:/i.test(p) && !p.split('/').some((x) => x === '..' || x === '.') && !p.includes('\\') && !p.includes('\0');

/**
 * The skills in a zip: each folder with a SKILL.md, wherever it sits (a zip may hold one skill at its
 * root, or several folders). Refused whole when it breaks a limit; a single SKILL.md may be given as text.
 */
export async function readPackage(data: Buffer, fileName = ''): Promise<ReadPackage | { error: string }> {
  if (/\.md$/i.test(fileName) || (!fileName && data.subarray(0, 3).toString() === '---')) {
    const md = data.toString('utf8');
    if (data.length > PACKAGE.bytes) return { error: 'The file is larger than 2 MB.' };
    return { skills: [{ folder: '', md, files: [] }], errors: [] };
  }
  if (data.length > PACKAGE.bytes * 2) return { error: 'The zip is larger than 4 MB.' };
  let zip: JSZip;
  try {
    // What it really unpacks to is measured first, stopping at the most its skills may hold together
    // (kb/formats.ts), so no part is read into memory before the limits below can be checked.
    zip = await measuredZip(data, { max: PACKAGE.bytes * PACKAGE.skills, xmlMax: PACKAGE.bytes * PACKAGE.skills, tooBig: `The zip unpacks to more than ${(PACKAGE.bytes * PACKAGE.skills) / 1024 / 1024} MB.` });
  } catch (e) {
    return { error: e instanceof ZipLimitError ? e.message : 'This is neither a zip nor a SKILL.md file.' };
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(f.name));
  if (entries.length > PACKAGE.files * PACKAGE.skills) return { error: 'The zip holds too many files.' };
  for (const f of entries) {
    if (!safePath(f.name)) return { error: `The zip has a file outside its folder (${f.name.slice(0, 80)}).` };
    const mode = Number((f as any).unixPermissions || 0);
    if ((mode & 0o170000) === LINK) return { error: `The zip has a link (${f.name.slice(0, 80)}); links are not accepted.` };
  }
  const roots = entries.filter((f) => /(^|\/)SKILL\.md$/.test(f.name)).map((f) => f.name.replace(/SKILL\.md$/, ''));
  if (!roots.length) return { error: 'No SKILL.md was found in the zip.' };
  if (roots.length > PACKAGE.skills) return { error: `At most ${PACKAGE.skills} skills in one zip.` };
  const out: ReadPackage = { skills: [], errors: [] };
  for (const root of roots) {
    // A skill folder inside another is the inner one's own; the outer one does not take its files.
    const mine = entries.filter((f) => f.name.startsWith(root) && !roots.some((r) => r !== root && r.startsWith(root) && f.name.startsWith(r)));
    const folder = root.replace(/\/$/, '').split('/').pop() || '';
    if (mine.length > PACKAGE.files) {
      out.errors.push(`${folder || 'The skill'}: more than ${PACKAGE.files} files.`);
      continue;
    }
    let bytes = 0;
    const files: SkillFile[] = [];
    let md = '';
    for (const f of mine) {
      const buf = Buffer.from(await f.async('uint8array'));
      bytes += buf.length;
      const rel = f.name.slice(root.length);
      if (rel === 'SKILL.md') md = buf.toString('utf8');
      else files.push({ path: rel, data: buf });
    }
    if (bytes > PACKAGE.bytes) {
      out.errors.push(`${folder || 'The skill'}: larger than 2 MB.`);
      continue;
    }
    out.skills.push({ folder, md, files });
  }
  return out;
}

/** One or more skills as a zip, each in a folder named after it. */
export async function writePackage(skills: { md: string; slug: string; files: SkillFile[] }[]): Promise<Buffer> {
  const zip = new JSZip();
  for (const s of skills) {
    const dir = zip.folder(s.slug)!;
    dir.file('SKILL.md', s.md);
    for (const f of s.files) dir.file(f.path, f.data);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** A skill folder on disk (a pack's skills/<name>/): its SKILL.md and other files, within the same limits. */
export function readSkillFolder(dir: string): { folder: string; md: string; files: SkillFile[] } | { error: string } {
  const folder = path.basename(dir);
  const md = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(md)) return { error: `${folder}: no SKILL.md` };
  const files: SkillFile[] = [];
  let bytes = 0;
  const walk = (rel: string): string | null => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) return `${folder}: ${r} is a link; links are not accepted.`;
      if (e.isDirectory()) {
        const err = walk(r);
        if (err) return err;
      } else if (e.isFile() && r !== 'SKILL.md') {
        const data = fs.readFileSync(path.join(dir, r));
        bytes += data.length;
        files.push({ path: r, data });
        if (files.length > PACKAGE.files) return `${folder}: more than ${PACKAGE.files} files.`;
        if (bytes > PACKAGE.bytes) return `${folder}: larger than 2 MB.`;
      }
    }
    return null;
  };
  const err = walk('');
  if (err) return { error: err };
  return { folder, md: fs.readFileSync(md, 'utf8'), files };
}
