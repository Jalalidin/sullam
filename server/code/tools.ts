// run_code: the agent runs a short Python or JavaScript program to work something out: totals and
// statistics over a spreadsheet, a chart, a cleaned-up table, a converted file. It runs in a closed box
// (sandbox.ts): its own folder for the task, no internet, nothing else on the computer readable, time and
// memory limits. Files it writes come back as files in the conversation (like create_file).
// It asks first; "Always allow" on the card stops the asking for this person.
import { outsideHead } from '../agent/outside.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { registerTool, type ToolContext } from '../agent/tools.ts';
import { cutText, tailText } from '../agent/text.ts';
import { config } from '../config.ts';
import { getSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { AttachError, addMade, fileOf, MAX_FILE } from '../attachments/service.ts';
import { attachToThread, threadAttachments } from '../attachments/store.ts';
import { FolderError, resolvePath } from '../folders/access.ts';
import { setup, runInBox, type Lang, type Runtime } from './sandbox.ts';
import { getSkillFile, listSkillFiles, usableSkill } from '../skills/store.ts';

/** Running code is a desktop capability (the box is this computer's); a server turns it on on purpose. */
export const codePlace = () => config.desktop || process.env.SULLAM_CODE === '1';
export const codeSwitchedOn = () => getSetting<boolean>('code.on', true) !== false;
export const runtimes = () => {
  const s = setup();
  return s?.box ? ([s.javascript, s.python].filter(Boolean) as Runtime[]) : [];
};
export const codeOn = () => codePlace() && codeSwitchedOn() && runtimes().length > 0;

export const LIMITS = { defaultS: 60, maxS: 300, memoryMb: Number(process.env.SULLAM_CODE_MEMORY_MB) || 768, maxFilesIn: 10, maxFilesOut: 10, maxCode: 100_000 };
const KEEP_DAYS = 7;
/** File kinds a run hands back to the conversation; anything else stays in its folder and is named to the model. */
const RETURNED = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.csv', '.tsv', '.xlsx', '.docx', '.pptx', '.json', '.md', '.txt', '.html', '.ics', '.xml', '.geojson']);

export const runsDir = () => path.join(config.dataDir, 'code-runs');
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'run';
const workFor = (ctx: ToolContext) => path.join(runsDir(), safeId(ctx.jobId || (ctx.threadId ? `chat-${ctx.threadId}` : `run-${crypto.randomUUID()}`)));

/** Work folders older than a week go; a task's folder is kept while it may still run code again. */
export function sweepRuns(days = KEEP_DAYS) {
  const dir = runsDir();
  const cut = Date.now() - days * 86_400_000;
  let n = 0;
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const p = path.join(dir, name);
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory() && st.mtimeMs < cut) {
        fs.rmSync(p, { recursive: true, force: true });
        n++;
      }
    } catch {
      /* in use or gone */
    }
  }
  return n;
}

// A few runs at once at most; the rest wait their turn.
let running = 0;
const queue: (() => void)[] = [];
const slot = async () => {
  if (running >= 2) await new Promise<void>((r) => queue.push(r));
  running++;
  return () => {
    running--;
    queue.shift()?.();
  };
};

const clip = (s: string, n: number) => (s.length > n ? `${cutText(s, Math.floor(n * 0.7))}\n… (${s.length - n} characters cut) …\n${tailText(s, Math.floor(n * 0.3))}` : s);
const fail = (content: string, en: string, ar: string) => ({ content, isError: true, summary: en, data: { summary: { en, ar } } });
const cleanName = (s: string) =>
  path
    .basename(String(s || '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 140) || 'file';

/** The files named in `files`: a file in this conversation (by name or id) or a file in a shared folder. */
function gatherInputs(names: unknown, ctx: ToolContext): { name: string; from: string }[] | string {
  if (names == null) return [];
  if (!Array.isArray(names)) return 'files must be a list of file names.';
  if (names.length > LIMITS.maxFilesIn) return `Give at most ${LIMITS.maxFilesIn} files.`;
  const here = ctx.threadId ? threadAttachments(ctx.threadId).filter((a) => a.kind === 'file' || a.kind === 'library') : [];
  const out: { name: string; from: string }[] = [];
  for (const raw of names.map(String)) {
    const want = raw.trim();
    const a = here.find((x) => x.id === want) || [...here].reverse().find((x) => x.name.toLowerCase() === want.toLowerCase());
    if (a && a.user_id === ctx.user.id) {
      const f = fileOf(a);
      if (!f || !fs.existsSync(f)) return `${a.name} is no longer stored; ask the person to attach it again.`;
      out.push({ name: cleanName(a.name), from: f });
      continue;
    }
    try {
      const r = resolvePath(ctx.user, want);
      const inChat = here.length ? ` (files here: ${here.map((x) => x.name).join(', ')})` : '';
      if (!r.stat) return `"${want}" is not a file in this conversation${inChat}, and ${r.shown} does not exist in the shared folder.`;
      if (!r.stat.isFile()) return `${r.shown} is a folder; name the files in it.`;
      if (r.stat.size > MAX_FILE) return `${r.shown} is larger than ${MAX_FILE / 1024 / 1024} MB.`;
      out.push({ name: cleanName(r.abs), from: r.abs });
    } catch (e) {
      if (e instanceof FolderError) return `"${want}" is not a file in this conversation${here.length ? ` (${here.map((x) => x.name).join(', ')})` : ''}, and not in a shared folder: ${e.message}`;
      throw e;
    }
  }
  return out;
}

const LANG_WORDS: Record<Lang, [string, string]> = { python: ['Python', 'بايثون'], javascript: ['JavaScript', 'جافاسكربت'] };

// ---- a skill's script (stage 4C) -------------------------------------------------------------------
/** What an approval fixes for a skill's script: which file, its fingerprint, and its text as the program shown. */
export interface SkillRun {
  skill: string; // the skill's short name
  id: string;
  path: string; // e.g. scripts/fill.py
  sha: string;
}
const SCRIPT_LANG: Record<string, Lang> = { '.py': 'python', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript' };
const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * run_code with skill_script: the script's text becomes the program the card shows, with its
 * fingerprint, before anything is asked or run. Only a switched-on skill this person may use, only a
 * file under its scripts/ folder, only Python or JavaScript.
 */
function fixSkillScript(args: any, ctx: ToolContext) {
  const ref = String(args?.skill_script || '').trim();
  if (!ref) return args;
  if (String(args?.code || '').trim()) throw new Error('Give either code or skill_script, not both.');
  const m = ref.replace(/^skill:/, '').match(/^\/?([a-z0-9-]+)\/(scripts\/[^\0]+)$/);
  if (!m || m[2].split('/').some((x) => x === '..' || x === '.' || !x)) throw new Error('skill_script is the skill\u2019s name and the script under its scripts/ folder, like pdf-forms/scripts/fill.py.');
  const skill = usableSkill(ctx.user, m[1]);
  if (!skill) throw new Error(`There is no skill called ${m[1]} that this person may use.`);
  const f = getSkillFile(skill.id, m[2]);
  if (!f) throw new Error(`The ${skill.slug} skill has no ${m[2]}. Its scripts: ${listSkillFiles(skill.id).filter((x) => x.path.startsWith('scripts/')).map((x) => x.path).join(', ') || 'none'}.`);
  const lang = SCRIPT_LANG[path.extname(f.path).toLowerCase()];
  if (!lang) throw new Error(`Only Python and JavaScript scripts run here; ${f.path} is neither.`);
  const text = f.data.toString('utf8');
  if (f.data.includes(0) || text.length > LIMITS.maxCode) throw new Error(`${f.path} is not a script that can run here.`);
  const argv = Array.isArray(args?.script_args) ? args.script_args.slice(0, 20).map((x: unknown) => String(x).slice(0, 500)) : [];
  const run: SkillRun = { skill: skill.slug, id: skill.id, path: f.path, sha: sha256(f.data) };
  return {
    ...args,
    language: lang,
    code: text,
    title: args?.title || `${skill.name.en}: ${path.basename(f.path)}`,
    script_args: argv,
    skill_run: run,
  };
}

export function registerCodeTools() {
  registerTool({
    name: 'run_code',
    title: { en: 'Run code', ar: 'تشغيل شيفرة' },
    description:
      'Run a short Python or JavaScript program on this computer to work something out exactly: sums, statistics and comparisons over a spreadsheet or CSV, a chart, a cleaned or reshaped table, a converted file. ' +
      'It runs in a closed box: no internet, it sees only its own work folder, and stops at the time limit. Files named in files are copied into that folder first, under their own names. ' +
      'Print what you need to read back. Write results to files in the current folder (e.g. chart.png, summary.csv, report.xlsx): they come back to the person as files under your answer. ' +
      'The folder is kept for this task, so a later run can read what an earlier one wrote. Prefer it to doing arithmetic in your head on more than a handful of numbers.',
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['python', 'javascript'], description: 'python when it is available, for data work and charts.' },
        code: { type: 'string', description: 'The whole program. Read input files by their names in the current folder.' },
        title: { type: 'string', description: 'A few words on what it works out, shown to the person, e.g. "Monthly totals and a chart".' },
        files: { type: 'array', items: { type: 'string' }, description: 'Files to copy in: names of files in this conversation, or paths in a shared folder.' },
        skill_script: { type: 'string', description: 'Instead of code: run a script that comes with a skill you loaded, as <skill name>/scripts/<file>. Its skill\u2019s files are beside it.' },
        script_args: { type: 'array', items: { type: 'string' }, description: 'With skill_script: the words passed to the script, e.g. file names.' },
        timeout_s: { type: 'number', description: `Seconds before it is stopped (default ${LIMITS.defaultS}, at most ${LIMITS.maxS}).` },
      },
      required: [],
    },
    risk: 'write',
    remember: true,
    source: 'core',
    available: codeOn,
    fix: fixSkillScript,
    promptNote: () => {
      const rs = runtimes();
      if (!rs.length) return null;
      const parts = rs.map((r) => (r.lang === 'python' ? `Python ${r.version}${r.packages.length ? ` with ${r.packages.join(', ')}` : ' (standard library only)'}` : `JavaScript (Node ${r.version.replace(/^v/, '')}, built-in modules only)`));
      return `run_code can use ${parts.join(' and ')}. No packages can be installed and there is no internet inside it.`;
    },
    preview: (a) => {
      const pair = LANG_WORDS[a?.language as Lang] || ['code', 'شيفرة'];
      const title = a?.title ? String(a.title).slice(0, 120) : '';
      return title ? { en: `Run ${pair[0]}: ${title}`, ar: `تشغيل ${pair[1]}: ${title}` } : { en: `Run ${pair[0]} code`, ar: `تشغيل شيفرة ${pair[1]}` };
    },
    handler: async (args, ctx) => {
      const lang = String(args.language || '').toLowerCase() as Lang;
      const rt = runtimes().find((r) => r.lang === lang);
      if (!rt) {
        const have = runtimes().map((r) => r.lang);
        return fail(`${lang || 'That language'} is not available here${have.length ? `; use ${have.join(' or ')}` : ''}.`, 'Language not available', 'اللغة غير متاحة');
      }
      const code = String(args.code ?? '');
      if (!code.trim()) return fail('Give the program in code.', 'No code given', 'لم تُعطَ شيفرة');
      if (code.length > LIMITS.maxCode) return fail(`The program is longer than ${LIMITS.maxCode} characters; split the work into smaller runs.`, 'Program too long', 'البرنامج طويل جدًا');
      const timeoutS = Math.min(LIMITS.maxS, Math.max(1, Number(args.timeout_s) || LIMITS.defaultS));
      const inputs = gatherInputs(args.files, ctx);
      if (typeof inputs === 'string') return fail(inputs, inputs.slice(0, 160), 'تعذّر نسخ الملفات');

      const work = workFor(ctx);
      fs.mkdirSync(work, { recursive: true });
      for (const f of inputs) fs.copyFileSync(f.from, path.join(work, f.name));
      let script = path.join(work, '.tmp', lang === 'python' ? 'main.py' : 'main.mjs');
      let argv: string[] = [];
      const skillRun = args.skill_run as SkillRun | undefined;
      if (skillRun) {
        // Exactly what was shown and approved, or nothing: the skill must still be there and the script unchanged.
        const skill = usableSkill(ctx.user, skillRun.skill);
        const f = skill && skill.id === skillRun.id ? getSkillFile(skill.id, skillRun.path) : null;
        if (!f || sha256(f.data) !== skillRun.sha || f.data.toString('utf8') !== code) return fail(`Not run: the ${skillRun.skill} skill\u2019s ${skillRun.path} changed or was removed after it was shown. Load the skill again and ask to run it again.`, 'The script changed', 'تغيّر البرنامج');
        // The skill's files sit beside the script, in a folder of the box the program can read.
        const home = path.join(work, '.skill', skill!.slug);
        fs.rmSync(home, { recursive: true, force: true });
        for (const x of listSkillFiles(skill!.id)) {
          const dest = path.join(home, x.path);
          if (!dest.startsWith(home + path.sep)) continue;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, getSkillFile(skill!.id, x.path)!.data);
        }
        script = path.join(home, skillRun.path);
        argv = Array.isArray(args.script_args) ? args.script_args.map(String) : [];
      } else {
        fs.mkdirSync(path.dirname(script), { recursive: true });
        fs.writeFileSync(script, lang === 'javascript' ? withRequire(code) : code);
      }
      const before = new Map(listFiles(work).map((f) => [f.rel, f.mtime]));

      const free = await slot();
      let out;
      try {
        out = await runInBox(rt, { work, script, timeoutMs: timeoutS * 1000, memoryMb: LIMITS.memoryMb, signal: ctx.signal, argv });
      } finally {
        free();
      }

      // What it wrote or changed comes back as files in the conversation.
      const changed = listFiles(work).filter((f) => before.get(f.rel) !== f.mtime);
      const back = changed.filter((f) => RETURNED.has(path.extname(f.rel).toLowerCase()) && f.size <= MAX_FILE && !f.rel.includes('/')).slice(0, LIMITS.maxFilesOut);
      const left = changed.filter((f) => !back.includes(f));
      const made: { id: string; name: string }[] = [];
      for (const f of back) {
        try {
          const buf = fs.readFileSync(path.join(work, f.rel));
          const a = await addMade(ctx.user, { name: f.rel, buf, text: '' }, ctx.jobId ?? null);
          if (ctx.threadId) attachToThread(a.id, ctx.threadId);
          made.push({ id: a.id, name: a.name });
        } catch (e) {
          if (!(e instanceof AttachError)) throw e;
          left.push(f);
        }
      }

      const secs = (out.ms / 1000).toFixed(1);
      const why: Record<string, [string, string]> = {
        time: [`Stopped at the time limit (${timeoutS} s).`, `أُوقف عند الحد الزمني (${timeoutS} ث).`],
        memory: [`Stopped: it used more than ${LIMITS.memoryMb} MB of memory.`, `أُوقف: تجاوز ${LIMITS.memoryMb} ميغابايت من الذاكرة.`],
        output: ['Stopped: it printed too much.', 'أُوقف: طبع مخرجات كثيرة جدًا.'],
        cancelled: ['Stopped by you.', 'أوقفته أنت.'],
      };
      const stop = out.stopped ? why[out.stopped] : null;
      const errs = sandboxNoise(out.stderr).trimEnd();
      const lines = [
        `Ran ${LANG_WORDS[lang][0]} ${rt.version} in ${secs} s${out.exitCode != null ? `, exit code ${out.exitCode}` : ''}.${stop ? ` ${stop[0]}` : ''}`,
        out.stdout.trim() ? `Output:\n${clip(out.stdout.trimEnd(), 12_000)}` : 'It printed nothing.',
        errs ? `Errors and warnings:\n${clip(errs, 6_000)}` : '',
        made.length ? `Files shown to the person under your answer: ${made.map((m) => `${m.name} (id ${m.id})`).join(', ')}.` : '',
        left.length ? `Also written, kept in the work folder only: ${left.slice(0, 20).map((f) => f.rel).join(', ')}.` : '',
      ].filter(Boolean);
      record({
        actor: 'sullam',
        actorType: 'agent',
        action: 'code.ran',
        subject: ctx.jobId || ctx.threadId || 'chat',
        summary: `Sullam ran ${LANG_WORDS[lang][0]} for ${ctx.user.name} (${secs} s${out.stopped ? `, stopped: ${out.stopped}` : out.exitCode ? `, exit ${out.exitCode}` : ''})`,
        data: { lang, sha256: crypto.createHash('sha256').update(code).digest('hex'), exitCode: out.exitCode, ms: out.ms, stopped: out.stopped, files: made.map((m) => m.name), jobId: ctx.jobId ?? null, ...(skillRun ? { skill: skillRun.skill, script: skillRun.path } : {}) },
      });
      const okEn = made.length ? `Ran ${LANG_WORDS[lang][0]} in ${secs} s · ${made.length === 1 ? made[0].name : `${made.length} files`}` : `Ran ${LANG_WORDS[lang][0]} in ${secs} s`;
      const okAr = made.length ? `شغّل ${LANG_WORDS[lang][1]} في ${secs} ث · ${made.length === 1 ? made[0].name : `${made.length} ملفات`}` : `شغّل ${LANG_WORDS[lang][1]} في ${secs} ث`;
      const bad = !out.ok;
      return {
        content: `${outsideHead('the code box')}\n${lines.join('\n\n')}`,
        isError: bad,
        summary: stop ? stop[0] : bad ? `Exit code ${out.exitCode}` : okEn,
        data: {
          summary: stop ? { en: stop[0], ar: stop[1] } : bad ? { en: `The program failed (exit code ${out.exitCode})`, ar: `فشل البرنامج (رمز الخروج ${out.exitCode})` } : { en: okEn, ar: okAr },
          code: { lang, ms: out.ms, exitCode: out.exitCode, stopped: out.stopped, stdout: out.stdout.slice(0, 4000), stderr: errs.slice(0, 2000) },
          attachmentIds: made.map((m) => m.id),
        },
      };
    },
  });
}

/**
 * JavaScript runs as a module (import and top-level await work), and require, __dirname and __filename
 * work too, as models write both. The line is put before the first line, so line numbers stay right.
 */
function withRequire(code: string) {
  // Declared by the program itself (const require = …, import { x as require }, function __dirname…): left alone.
  const has = (n: string) => new RegExp(`\\b(?:const|let|var|function|class)\\s+${n}\\b|\\bas\\s+${n}\\b|\\bimport\\s+${n}\\b`).test(code);
  const shim = [
    !has('require') && "import { createRequire as __sullamRequire } from 'node:module'; const require = __sullamRequire(import.meta.url);",
    !has('__filename') && "const __filename = new URL(import.meta.url).pathname;",
    !has('__dirname') && "const __dirname = process.cwd();",
  ].filter(Boolean);
  return shim.length ? `${shim.join(' ')} ${code}` : code;
}

/** The files in a work folder (not its scratch), with sizes and change times. */
function listFiles(work: string) {
  const out: { rel: string; size: number; mtime: number }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || out.length > 500) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === '__pycache__' || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        const st = fs.statSync(p);
        out.push({ rel: path.relative(work, p).split(path.sep).join('/'), size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk(work, 0);
  return out;
}

/** Lines the sandbox itself adds on some systems, which say nothing about the program. */
const sandboxNoise = (s: string) =>
  s
    .split('\n')
    // The macOS python3 launcher (/usr/bin/python3) tries to keep a cache outside the box and is refused.
    .filter((l) => !/^sandbox-exec: /.test(l) && !/^python3: error: couldn't create cache file '.*xcrun_db/.test(l))
    .join('\n');
