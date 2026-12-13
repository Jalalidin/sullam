// Skills in the open Agent Skills format (stage 4B): SKILL.md read and written with Sullam's own fields
// under metadata, a zip of skill folders imported (checked, kept switched off) and exported back whole, a
// pack's skill folders loaded with their files, and the short list of skills the model sees.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/skills-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-skills-'));
process.env.SULLAM_DATA_DIR = path.join(tmp, 'data');
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const P = await import('../server/skills/package.ts');
const K = await import('../server/skills/store.ts');
const { catalogue, syncPackSkills } = await import('../server/skills/index.ts');
const { all, run, setSetting } = await import('../server/db.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: await login(user) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.arrayBuffer() } as { status: number; data: any };
}
async function upload(user: string, name: string, data: Buffer | string, shared = false) {
  const form = new FormData();
  form.append('file', new Blob([typeof data === 'string' ? data : new Uint8Array(data)]), name);
  if (shared) form.append('shared', '1');
  const res = await app.fetch(new Request('http://x/api/skills/import', { method: 'POST', headers: { cookie: await login(user) }, body: form }));
  return { status: res.status, data: (await res.json()) as any };
}
const zipOf = async (files: Record<string, string | Buffer>, opts: { link?: string } = {}) => {
  const z = new JSZip();
  for (const [p, d] of Object.entries(files)) z.file(p, d);
  if (opts.link) z.file(opts.link, '/etc/passwd', { unixPermissions: 0o120777 });
  return z.generateAsync({ type: 'nodebuffer', platform: 'UNIX' });
};
const NOURA = 'u_noura';
const ADMIN = 'u_aisha';

// 1. Reading and writing SKILL.md.
const md = `---
name: pdf-forms
description: Fills PDF forms and checks every field. Use when a request mentions a PDF form.
license: Apache-2.0
metadata:
  author: example-org
  sullam.name.ar: نماذج PDF
allowed-tools: Read Bash(python:*)
---
# PDF forms

Read references/fields.md first.
`;
const p1 = P.parseSkillMd(md, 'pdf-forms');
check('a SKILL.md is read: name, description, the heading as its name, Arabic from metadata', !('error' in p1) && p1.slug === 'pdf-forms' && p1.name.en === 'PDF forms' && p1.name.ar === 'نماذج PDF' && /Fills PDF forms/.test(p1.description.en) && p1.license === 'Apache-2.0', p1);
check('fields Sullam does not use are kept for the way back', !('error' in p1) && p1.extra.metadata?.author === 'example-org' && p1.extra.allowedTools === 'Read Bash(python:*)' && !('sullam.name.ar' in (p1.extra.metadata || {})));
const back = P.parseSkillMd(P.toSkillMd({ ...(p1 as any), roles: [] }), 'pdf-forms') as any;
check('written back and read again, it is the same skill', back.slug === 'pdf-forms' && back.name.ar === 'نماذج PDF' && back.extra.metadata.author === 'example-org' && back.extra.allowedTools === 'Read Bash(python:*)' && back.instructions === (p1 as any).instructions, back);
const bad = [
  P.parseSkillMd(md.replace('name: pdf-forms', 'name: PDF-Forms'), 'PDF-Forms'),
  P.parseSkillMd(md.replace('name: pdf-forms', 'name: pdf--forms'), 'pdf--forms'),
  P.parseSkillMd(md, 'other-folder'),
  P.parseSkillMd(md.replace(/description: .*\n/, ''), 'pdf-forms'),
  P.parseSkillMd('No front matter here', 'x'),
  P.parseSkillMd('---\nname: [unclosed\n---\nx', 'x'),
];
check('names the format refuses, a folder that does not match, no description, no front matter, bad YAML', bad.every((b) => 'error' in b), bad.map((b) => ('error' in b ? b.error : 'ok')));
const sullam = P.toSkillMd({ slug: 'weekly-note', name: { en: 'Weekly note', ar: 'ملاحظة أسبوعية' }, description: { en: 'Writes the weekly note.', ar: 'يكتب الملاحظة الأسبوعية.' }, instructions: 'Write it.', prompt: { en: 'Write my weekly note for {input}', ar: 'اكتب ملاحظتي الأسبوعية عن {input}' }, example: 'this week', icon: 'notebook-pen', desk_id: null, roles: ['staff'] });
const sp = P.parseSkillMd(sullam, 'weekly-note') as any;
check("Sullam's own fields travel as sullam.* metadata and come back", /sullam\.prompt\.en: Write my weekly note/.test(sullam) && sp.prompt.ar === 'اكتب ملاحظتي الأسبوعية عن {input}' && sp.icon === 'notebook-pen' && sp.roles[0] === 'staff' && sp.description.ar === 'يكتب الملاحظة الأسبوعية.' && sp.example === 'this week', sullam);
check('keys, tokens and written-down passwords are spotted; placeholders and policy words are not', P.holdsSecret('token: ghp_abcdefghijklmnopqrstuvwxyz123456') && P.holdsSecret('API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwx') && P.holdsSecret('password: Hunter2!x9') && P.holdsSecret('-----BEGIN RSA PRIVATE KEY-----') && !P.holdsSecret('api_key: YOUR_API_KEY') && !P.holdsSecret('Remind people of the password policy: change it every 90 days.') && !P.holdsSecret('token = process.env.TOKEN'));

// 2. Importing a zip: checked, kept switched off, files kept.
const good = await zipOf({
  'pdf-forms/SKILL.md': md,
  'pdf-forms/references/fields.md': 'FIELDS-REF the fields in order',
  'pdf-forms/scripts/fill.py': 'print("fill")\n',
  'pdf-forms/assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]),
  'meeting-notes/SKILL.md': '---\nname: meeting-notes\ndescription: Turns a transcript into minutes. Use for meeting transcripts.\n---\nWrite minutes: decisions, actions, owners.\n',
  'Bad-Name/SKILL.md': '---\nname: Bad-Name\ndescription: x\n---\nbody\n',
  '__MACOSX/pdf-forms/._SKILL.md': 'junk',
});
const imp = await upload(NOURA, 'skills.zip', good);
const got = (slug: string) => imp.data.imported?.find((s: any) => s.slug === slug);
check('a zip of skill folders imports each valid one, as the person’s own and switched off', imp.status === 200 && !!got('pdf-forms') && !!got('meeting-notes') && imp.data.imported.every((s: any) => !s.enabled && s.source === 'personal' && s.mine), imp.data);
check('the broken one is listed with the reason, and the rest still came in', imp.data.errors.length === 1 && /Bad-Name|not a valid skill name/.test(imp.data.errors[0]), imp.data.errors);
check("a skill's files are kept with it (and the Mac's zip leftovers are not)", JSON.stringify(got('pdf-forms')?.files.map((f: any) => f.path)) === JSON.stringify(['assets/logo.png', 'references/fields.md', 'scripts/fill.py']), got('pdf-forms')?.files);
check('imports are in the Ledger', all<any>("SELECT * FROM ledger WHERE action = 'skill.imported'").length === 2);
const again = await upload(NOURA, 'skills.zip', good);
check('importing the same again is refused by name, not duplicated', again.status === 400 && again.data.errors.some((e: string) => /\/pdf-forms is already used/.test(e)));
const single = await upload(NOURA, 'SKILL.md', '---\nname: one-file\ndescription: A skill from a single SKILL.md.\n---\nDo the thing well.\n');
check('a single SKILL.md imports too', single.status === 200 && single.data.imported[0]?.slug === 'one-file');
const refusals = {
  outside: await upload(NOURA, 'a.zip', await zipOf({ 'x/SKILL.md': '---\nname: x1\ndescription: d\n---\nb\n', '../evil.sh': 'rm -rf /' })),
  link: await upload(NOURA, 'b.zip', await zipOf({ 'linky/SKILL.md': '---\nname: linky\ndescription: d\n---\nb\n' }, { link: 'linky/references/passwd' })),
  many: await upload(NOURA, 'c.zip', await zipOf(Object.fromEntries([['many/SKILL.md', '---\nname: many\ndescription: d\n---\nb\n'], ...Array.from({ length: 41 }, (_, i) => [`many/references/r${i}.md`, 'x'])]))),
  big: await upload(NOURA, 'd.zip', await zipOf({ 'big/SKILL.md': '---\nname: big\ndescription: d\n---\nb\n', 'big/assets/blob.bin': Buffer.alloc(2.2 * 1024 * 1024, 7) })),
  secret: await upload(NOURA, 'e.zip', await zipOf({ 'keyed/SKILL.md': '---\nname: keyed\ndescription: d\n---\nUse the key in references.\n', 'keyed/references/setup.md': 'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123' })),
  none: await upload(NOURA, 'f.zip', await zipOf({ 'readme.txt': 'no skill here' })),
  junk: await upload(NOURA, 'g.zip', Buffer.from('not a zip at all')),
};
check('refused: a path outside the folder, a link, more than 40 files, more than 2 MB, a key in a file, no SKILL.md, not a zip', Object.values(refusals).every((r) => r.status === 400), Object.fromEntries(Object.entries(refusals).map(([k, r]) => [k, r.data.error || r.data.errors])));
check('nothing of a refused zip was kept', !K.listSkills().some((s) => ['x1', 'linky', 'many', 'big', 'keyed'].includes(s.slug)));

// A zip that unpacks to far more than its skills may hold is refused while it is unpacked: quickly, and without
// the server holding what it unpacks to, whether its headers say how big it is or claim it is small.
{
  const { buildZip } = await import('./fixtures.mts');
  for (const lie of [false, true]) {
    const bomb = await buildZip([{ name: 'bomb/SKILL.md', body: ['---\nname: bomb\ndescription: d\n---\nb\n'] }, { name: 'bomb/assets/blob.bin', body: [[Buffer.alloc(1024 * 1024), 256]], lie }]);
    const before = process.memoryUsage().rss;
    let peak = before;
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    const started = performance.now();
    const r = await upload(NOURA, 'bomb.zip', bomb);
    const ms = Math.round(performance.now() - started);
    clearInterval(watch);
    const grewMb = Math.round((Math.max(peak, process.memoryUsage().rss) - before) / 1024 / 1024);
    check(
      `a ${Math.round(bomb.length / 1024)} KB zip that unpacks to 256 MB (${lie ? 'its headers claim 1 KB' : 'its headers say so'}) is refused within 1 s, and memory grows by under 50 MB`,
      r.status === 400 && /unpacks to more than 20 MB/.test(r.data.error) && ms < 1000 && grewMb < 50 && !K.listSkills().some((s) => s.slug === 'bomb'),
      { status: r.status, error: r.data.error, ms, grewMb },
    );
  }
}
check('only an admin can import for the organisation', (await upload(NOURA, 'h.zip', await zipOf({ 'org-one/SKILL.md': '---\nname: org-one\ndescription: d\n---\nbody text\n' }), true)).status === 403);
const orgImp = await upload(ADMIN, 'h.zip', await zipOf({ 'org-one/SKILL.md': '---\nname: org-one\ndescription: For everyone.\n---\nbody text\n' }), true);
check('an admin imports for the organisation, still switched off', orgImp.status === 200 && orgImp.data.imported[0]?.source === 'org' && !orgImp.data.imported[0]?.enabled);

// 3. Exporting: a zip with the folder, SKILL.md and the files, that imports back elsewhere.
const pdf = got('pdf-forms');
const ex = await as(NOURA, 'GET', `/api/skills/${pdf.id}/export`);
const z = await JSZip.loadAsync(Buffer.from(ex.data));
const names = Object.keys(z.files).filter((n) => !z.files[n].dir).sort();
const exMd = await z.file('pdf-forms/SKILL.md')!.async('string');
const reread = P.parseSkillMd(exMd, 'pdf-forms') as any;
check('export gives the folder with SKILL.md and every file', ex.status === 200 && JSON.stringify(names) === JSON.stringify(['pdf-forms/SKILL.md', 'pdf-forms/assets/logo.png', 'pdf-forms/references/fields.md', 'pdf-forms/scripts/fill.py']), names);
check('the exported SKILL.md keeps the original fields and adds Sullam’s', reread.slug === 'pdf-forms' && reread.license === 'Apache-2.0' && reread.extra.metadata.author === 'example-org' && reread.extra.allowedTools === 'Read Bash(python:*)' && /sullam\.name\.en: PDF forms/.test(exMd), exMd);
check('the files come back byte for byte', (await z.file('pdf-forms/assets/logo.png')!.async('nodebuffer')).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1])));
check('another person cannot export someone’s own skill', (await as('u_khalid', 'GET', `/api/skills/${pdf.id}/export`)).status === 404);
const pack = (await as(NOURA, 'GET', '/api/skills')).data.skills.find((s: any) => s.source === 'pack');
const exPack = await as(NOURA, 'GET', `/api/skills/${pack.id}/export`);
const packMd = await (await JSZip.loadAsync(Buffer.from(exPack.data))).file(`${pack.slug}/SKILL.md`)!.async('string');
const packBack = P.parseSkillMd(packMd, pack.slug) as any;
check('a skill that came with the installation exports to the format and reads back the same', packBack.name.ar === pack.name.ar && packBack.description.en === pack.description.en && JSON.stringify(packBack.prompt) === JSON.stringify(pack.prompt), packMd.slice(0, 600));
check('exports are in the Ledger', all<any>("SELECT * FROM ledger WHERE action = 'skill.exported'").length === 2);

// 4. A pack's skill folders: loaded with their files, kept up to date, a broken one skipped.
const packDir = path.join(tmp, 'pack');
fs.mkdirSync(path.join(packDir, 'skills', 'site-checklist', 'references'), { recursive: true });
fs.writeFileSync(path.join(packDir, 'skills', 'site-checklist', 'SKILL.md'), '---\nname: site-checklist\ndescription: Lists what to check on a site visit.\nmetadata:\n  sullam.name.ar: قائمة الزيارة\n---\nCheck the list in references/list.md.\n');
fs.writeFileSync(path.join(packDir, 'skills', 'site-checklist', 'references', 'list.md'), 'LIST-V1');
fs.mkdirSync(path.join(packDir, 'skills', 'broken-one'), { recursive: true });
fs.writeFileSync(path.join(packDir, 'skills', 'broken-one', 'SKILL.md'), '---\nname: not-the-folder\ndescription: d\n---\nb\n');
const s1 = syncPackSkills(packDir);
const site = K.listSkills().find((s) => s.slug === 'site-checklist');
check("a pack's skill folder is loaded with its files; a broken one is skipped", s1.added === 1 && !!site && site.source === 'pack' && site.name.ar === 'قائمة الزيارة' && K.getSkillFile(site.id, 'references/list.md')?.data.toString() === 'LIST-V1' && !K.listSkills().some((s) => s.slug === 'not-the-folder'), s1);
fs.writeFileSync(path.join(packDir, 'skills', 'site-checklist', 'references', 'list.md'), 'LIST-V2');
const s2 = syncPackSkills(packDir);
const s3 = syncPackSkills(packDir);
check('a changed file in the pack updates the skill on the next start, and nothing changes after', s2.changed === 1 && s3.changed === 0 && K.getSkillFile(site!.id, 'references/list.md')?.data.toString() === 'LIST-V2', { s2, s3 });
const lint = (await import('node:child_process')).spawnSync(process.execPath, ['--import', 'tsx', 'scripts/lint-pack.mts', packDir], { encoding: 'utf8' });
check('the pack check knows skill folders and names the broken one', /broken-one\/SKILL\.md: .*folder/.test(lint.stdout + lint.stderr) && !/site-checklist\/references/.test(lint.stdout + lint.stderr), (lint.stdout + lint.stderr).split('\n').filter((l) => /skills\//.test(l)).slice(0, 5));

// 5. The short list in the instructions: switched-on skills the person may use, the most used first, capped.
const me = { id: NOURA, name: 'Noura', roles: ['staff'], locale: 'en' } as any;
const cat0 = catalogue(me) || '';
check('the list shows switched-on skills only, as name: what it is for', /- brief: /.test(cat0) && !/pdf-forms/.test(cat0) && !/org-one/.test(cat0), cat0);
for (let i = 0; i < 30; i++) K.insertSkill({ slug: `extra-skill-${i}`, name: { en: `Extra ${i}`, ar: '' }, description: { en: `An extra skill number ${i} with a description long enough to take room in the list of skills.`, ar: '' }, instructions: 'x', prompt: null, example: null, icon: 'wand-sparkles', desk_id: null, source: 'personal', owner: NOURA, roles: [], enabled: true, created_by: NOURA });
const cat = catalogue(me) || '';
const lines = cat.split('\n').filter((l) => /^ {2}- [a-z0-9-]+: /.test(l));
check('with many skills the list stays within 1,500 characters, and the rest are named', cat.length <= 1500 && /- Also: .*extra-skill-.* and \d+ more$/m.test(cat) && lines.length < 37, { len: cat.length, lines: lines.length, tail: cat.slice(-200) });
run('UPDATE skills SET uses = 99 WHERE slug = ?', 'extra-skill-29');
check('the most used come first', /^ {2}- extra-skill-29: /m.test((catalogue(me) || '').split('\n').slice(1, 2).join('\n')), (catalogue(me) || '').split('\n').slice(0, 3));

// 6. What Sullam proposes (stage 4D): a new skill, a change to one of the person's own, setting one aside;
// nothing changes until the person says yes; after work, reviewed at a measured pace; overnight, the tidy.
{
  const L = await import('../server/skills/learn.ts');
  const A = await import('../server/agent/store.ts');
  const { getTool } = await import('../server/agent/tools.ts');
  const { saveInitiative } = await import('../server/initiative.ts');
  const { onJobSettled } = await import('../server/agent/harness.ts');
  const M = await import('../server/memory/store.ts');
  const SARA = 'u_sara';
  const sara = { id: SARA, name: 'Sara', roles: ['staff'], locale: 'en' } as any;
  const steps = 'Open the permit queue.\nSort by the oldest application first.\nFlag any within two days of the service deadline.\nEnd with a count of flagged ones.';

  const p1 = L.propose(sara, { slug: 'Permit Queue Check', title: 'Permit queue check', description: 'Checks the permit queue each morning.', instructions: steps, reason: 'You ask for this every morning.' }, 'tool', { jobId: 'job_x', threadId: null, title: 'Morning queue' }) as any;
  check('a proposal is kept for the person, its name made a short name, nothing made yet', p1.kind === 'new' && p1.slug === 'permit-queue-check' && p1.status === 'pending' && !K.listSkills().some((x) => x.slug === 'permit-queue-check'), p1);
  const bads = [
    L.propose(sara, { slug: 'x-secret', instructions: steps + '\nUse token: ghp_abcdefghijklmnopqrstuvwxyz123456', reason: 'r' }, 'tool', null),
    L.propose(sara, { slug: 'too-short', instructions: 'Do it.', reason: 'r' }, 'tool', null),
    L.propose(sara, { slug: 'brief', instructions: steps, reason: 'r' }, 'tool', null),
    L.propose(sara, { slug: 'no-reason', instructions: steps, reason: '' }, 'tool', null),
  ];
  check('refused: a secret, instructions too thin, a name already a shared skill, no reason', bads.every((b) => 'error' in b), bads);
  const again = L.propose(sara, { slug: 'permit-queue-check', title: 'Permit queue check', instructions: steps + '\nSay which officer has the most.', reason: 'Better.' }, 'tool', null) as any;
  check('a new proposal for a name already waiting replaces the waiting one', L.listProposals(SARA).filter((x) => x.slug === 'permit-queue-check').length === 1 && L.listProposals(SARA)[0].id === again.id);

  // Through the page: the list, yes and no; only the person's own.
  const list = await as(SARA, 'GET', '/api/skills/proposals');
  check('the person sees what waits for them; nobody else does', list.data.proposals.length === 1 && (await as(NOURA, 'GET', '/api/skills/proposals')).data.proposals.length === 0);
  check('another person cannot accept it', (await as(NOURA, 'POST', `/api/skills/proposals/${again.id}/accept`, {})).status === 404);
  const yes = await as(SARA, 'POST', `/api/skills/proposals/${again.id}/accept`, {});
  const made = K.listSkills().find((x) => x.slug === 'permit-queue-check');
  check('yes makes the skill: the person’s own, switched on, as proposed', yes.status === 200 && !!made && made.owner === SARA && made.enabled && /most\.$/.test(made.instructions), yes.data);
  const ch = L.propose(sara, { slug: 'permit-queue-check', instructions: steps + '\nGroup the flagged ones by officer.', reason: 'You asked for the officers twice.' }, 'work', { jobId: 'job_y', title: 'Queue again' }) as any;
  check("a proposal for one of the person's own skills is a change, with the text before it", ch.kind === 'change' && ch.before?.instructions === made!.instructions);
  K.updateSkill(made!.id, { instructions: made!.instructions + '\nEdited by hand.' });
  const stale = await as(SARA, 'POST', `/api/skills/proposals/${ch.id}/accept`, {});
  check('a change to a skill the person edited since is not made', stale.status === 409 && !K.getSkill(made!.id)!.instructions.includes('Group the flagged'), stale.data);
  await as(SARA, 'POST', `/api/skills/proposals/${ch.id}/decline`, {});
  const ch2 = L.propose(sara, { slug: 'permit-queue-check', instructions: K.getSkill(made!.id)!.instructions + '\nGroup the flagged ones by officer.', reason: 'Officers.' }, 'work', null) as any;
  const ok2 = await as(SARA, 'POST', `/api/skills/proposals/${ch2.id}/accept`, {});
  check('a change made against the skill as it is now is made', ok2.status === 200 && /Group the flagged ones by officer\.$/.test(K.getSkill(made!.id)!.instructions));
  const ret = L.propose(sara, { slug: 'permit-queue-check', reason: 'Not used.', retire: true }, 'tidy', null) as any;
  await as(SARA, 'POST', `/api/skills/proposals/${ret.id}/accept`, {});
  check('setting a skill aside switches it off and keeps it', K.getSkill(made!.id)!.enabled === false);
  K.updateSkill(made!.id, { enabled: true });
  check('yes and no are in the Ledger', ['skill.proposed', 'skill.proposal.accepted', 'skill.proposal.declined'].every((a) => all<any>('SELECT 1 FROM ledger WHERE action = ?', a).length > 0));
  for (let i = 0; i < 12; i++) L.propose(sara, { slug: `cap-${i}`, instructions: steps, reason: 'r' }, 'tool', null);
  check('at most ten wait at once', L.listProposals(SARA).length === 10);
  for (const p of L.listProposals(SARA)) L.decline(sara, p.id);

  // The tool: only while Sullam may improve itself; after outside content the proposal says so.
  const tool = getTool('propose_skill')!;
  const th = A.createThread(SARA, 'A page');
  const wj = A.insertJob({ user_id: SARA, thread_id: th.id, title: 'Read a page', prompt: 'Read a page', origin: 'chat', rung: 'draft', status: 'done' } as any);
  A.insertStep({ jobId: wj.id, kind: 'tool', tool: 'read_page', title: 'Read a page', status: 'done' } as any);
  const viaTool = await tool.handler({ name: 'site-notes', instructions: steps, reason: 'You asked to keep this.' }, { user: sara, jobId: wj.id, threadId: th.id } as any);
  check('the tool proposes, and says it waits for the person; after a page was read it is marked', !viaTool.isError && /waits for the person/.test(viaTool.content) && L.listProposals(SARA).some((p) => p.slug === 'site-notes' && p.outside), viaTool.content);
  saveInitiative({ selfImprove: false });
  check('with self-improvement off, the tool is not offered', !(await import('../server/agent/tools.ts')).listTools().some((t) => t.name === 'propose_skill'));
  saveInitiative({ selfImprove: true });

  // After work: a reviewer reads an outline; long work one time in three, a correction at once.
  const asked: string[] = [];
  let reply = '{"type":"none"}';
  L.setLearnReviewer(async (_u, _j, prompt) => (asked.push(prompt), reply));
  const workJob = (o: { tools?: number; steer?: string; cls?: string; user?: string } = {}) => {
    const j = A.insertJob({ user_id: o.user || SARA, title: 'Renewal summary', prompt: 'Summarise the renewals due this week', origin: 'chat', rung: 'draft' } as any);
    run("UPDATE jobs SET status = 'done', final_text = ?, data_class = ? WHERE id = ?", 'Three renewals are due.', o.cls || 'internal', j.id);
    for (let i = 0; i < (o.tools ?? 5); i++) A.insertStep({ jobId: j.id, kind: 'tool', tool: 'search_knowledge', title: `Searched the library (${i})`, status: 'done' } as any);
    if (o.steer) A.insertStep({ jobId: j.id, kind: 'note', verb: 'steer', title: `You added: ${o.steer}`, status: 'done' } as any);
    return A.getJob(j.id)!;
  };
  const r1 = [await L.reviewWork(workJob()), await L.reviewWork(workJob()), await L.reviewWork(workJob())];
  check('long work is reviewed one time in three', JSON.stringify(r1) === JSON.stringify(['skipped', 'skipped', 'none']) && asked.length === 1, r1);
  check('the reviewer reads an outline: request, steps and answer, not the documents', /Request: Summarise the renewals/.test(asked[0]) && /Searched the library \(4\)/.test(asked[0]) && /Three renewals are due/.test(asked[0]));
  check('short work without a correction is not reviewed', (await L.reviewWork(workJob({ tools: 1 }))) === 'skipped');
  reply = JSON.stringify({ type: 'skill', name: 'renewal-summary', title: 'Renewal summary', description: 'Summarises renewals due this week.', instructions: 'List each renewal with its due date.\nGroup by officer.\nEnd with what needs a decision today.', reason: 'You asked for this twice and corrected the grouping.' });
  const r2 = await L.reviewWork(workJob({ tools: 1, steer: 'group them by officer please' }));
  const fromWork = L.listProposals(SARA).find((p) => p.slug === 'renewal-summary');
  check('a correction is reviewed at once, and may bring a skill proposal naming the work', r2 === 'skill' && !!fromWork && fromWork.origin === 'work' && fromWork.source?.title === 'Renewal summary' && /group them by officer/.test(asked.at(-1)!), { r2, asked: asked.at(-1)?.slice(-300) });
  reply = JSON.stringify({ type: 'note', text: 'Wants renewals grouped by officer.', reason: 'Said so twice.' });
  const r3 = await L.reviewWork(workJob({ tools: 0, steer: 'by officer again' }));
  const pend = M.listPending(SARA).find((n) => /grouped by officer/.test(n.text));
  check('or a note, which waits under Memory → To review as Sullam’s', r3 === 'note' && !!pend && pend.proposed_by === 'after-work' && !M.listNotes(SARA).some((n) => /grouped by officer/.test(n.text)), r3);
  const memPage = await as(SARA, 'GET', '/api/memory');
  check('the Memory page says Sullam learned it from work', memPage.data.pending.some((n: any) => /grouped by officer/.test(n.text) && n.proposedBy === 'after-work'));
  check('confidential work is not reviewed', (await L.reviewWork(workJob({ steer: 'x', cls: 'confidential' }))) === 'skipped');
  saveInitiative({ selfImprove: false });
  check('nor anything while self-improvement is off', (await L.reviewWork(workJob({ steer: 'x' }))) === 'skipped');
  saveInitiative({ selfImprove: true });
  reply = '{"type":"none"}';
  const fourth = await L.reviewWork(workJob({ steer: 'y' }));
  check('at most four reviews a day per person', fourth === 'none' && (await L.reviewWork(workJob({ steer: 'y2' }))) === 'skipped', { fourth, asked: asked.length });
  // A declined skill is not proposed again soon.
  L.decline(sara, fromWork!.id);
  setSetting('skills.learn.u_noura', { day: '', reviews: 0, since: 0 });
  const noura = { id: NOURA, name: 'Noura', roles: ['staff'], locale: 'en' } as any;
  reply = JSON.stringify({ type: 'skill', name: 'renewal-summary', title: 'Renewal summary', description: 'd', instructions: 'List each renewal with its due date.\nGroup by officer.\nEnd with decisions.', reason: 'r' });
  const nJob = workJob({ steer: 'z', user: NOURA });
  check('a proposal is checked like any: a name already used by someone else’s skill is fine for this person', (await L.reviewWork(nJob)) === 'skill' && L.listProposals(NOURA).some((p) => p.slug === 'renewal-summary'));
  L.decline(noura, L.listProposals(NOURA).find((p) => p.slug === 'renewal-summary')!.id);
  setSetting('skills.learn.u_noura', { day: '', reviews: 0, since: 0 });
  check('one the person declined is not proposed again for a month', (await L.reviewWork(workJob({ steer: 'z2', user: NOURA }))) === 'refused');

  // The engine tells the learner when work ends done, and when an answer gets a thumbs down later.
  const settled: string[] = [];
  onJobSettled((j, why, note) => settled.push(`${why}:${j.id}:${note || ''}`));
  const chat = await as(NOURA, 'POST', '/api/chat', { prompt: 'What are the fees for a new trade licence?' });
  for (let i = 0; i < 400 && !settled.some((x) => x.includes(chat.data.jobId)); i++) await new Promise((r) => setTimeout(r, 25));
  check('finished work is passed to the learner', settled.some((x) => x.startsWith(`finished:${chat.data.jobId}`)), settled);
  const th2 = await as(NOURA, 'GET', `/api/threads/${chat.data.threadId}`);
  const ans = [...th2.data.messages].reverse().find((m: any) => m.role === 'assistant');
  setSetting('skills.learn.u_noura', { day: '', reviews: 0, since: 0 });
  reply = '{"type":"none"}';
  const before = asked.length;
  await as(NOURA, 'POST', `/api/messages/${ans.id}/rate`, { rating: 'down', note: 'Always give the fee in dirhams first' });
  for (let i = 0; i < 200 && asked.length === before; i++) await new Promise((r) => setTimeout(r, 25));
  check('a thumbs down later is a correction the reviewer reads', settled.some((x) => x.startsWith(`rated-down:${chat.data.jobId}:Always give`)) && /thumbs down: Always give the fee in dirhams first/.test(asked.at(-1) || ''), asked.at(-1)?.slice(-200));
  // A draft the person edited before approving (round 19): the reviewer reads what Sullam wrote and what they sent.
  setSetting('skills.learn.u_noura', { day: '', reviews: 0, since: 0 });
  const eJob = workJob({ tools: 1, user: NOURA });
  const eAp = A.insertApproval({ job_id: eJob.id, step_id: null, tool: 'mail_send', args: { to: 'sam@example.com' }, preview: 'Send an email to sam@example.com', risk: 'external', reason: 'r', assignee: `user:${NOURA}`, desk_id: null, draft: { to: 'sam@example.com', subject: 'Renewals', body: 'Dear Sam, please find the renewals.', editable: ['subject', 'body'] } } as any);
  A.decideApprovalRow(eAp.id, 'approved', NOURA, null, false, { body: 'Hi Sam, the renewals are below.' });
  const nAsked = asked.length;
  await L.reviewWork(eJob);
  check('an edited draft is a correction the reviewer reads, with what Sullam wrote and what was sent', asked.length === nAsked + 1 && /edited the text before approving: Send an email to sam@example\.com\. Sullam wrote the text as “Dear Sam, please find the renewals\.”; they sent “Hi Sam, the renewals are below\.”/.test(asked.at(-1) || ''), asked.at(-1)?.slice(-400));
  L.setLearnReviewer(null);

  // Overnight: a skill nobody used in two months, or one that repeats another, is proposed to step aside.
  const mk = (slug: string, instructions: string, uses: number, at: string) => {
    const k = K.insertSkill({ slug, name: { en: slug, ar: slug }, description: { en: 'Writes the weekly status note for the team.', ar: '' }, instructions, prompt: null, example: null, icon: 'wand-sparkles', desk_id: null, source: 'personal', owner: SARA, roles: [], enabled: true, created_by: SARA });
    run('UPDATE skills SET uses = ?, created_at = ?, updated_at = ? WHERE id = ?', uses, at, at, k.id);
    return k;
  };
  const long = new Date(Date.now() - 90 * 86400_000).toISOString();
  mk('weekly-status', 'Write the weekly status note: done, next, blocked. Keep it to ten lines.', 9, long);
  mk('weekly-status-2', 'Write the weekly status note: done, next, blocked. Keep it to ten lines please.', 1, new Date().toISOString());
  const unused = mk('old-unused', 'Translate the board pack summary into Arabic, keeping the figures as they are.', 0, long);
  run("UPDATE skills SET description_json = ? WHERE id = ?", JSON.stringify({ en: 'Translates the board pack.', ar: '' }), unused.id);
  const n = L.tidySkills(sara);
  const tidy = L.listProposals(SARA).filter((p) => p.origin === 'tidy');
  check('overnight, the less used of two alike skills, and one never used in two months, are proposed to step aside', n === 2 && tidy.some((p) => p.slug === 'weekly-status-2' && /weekly-status/.test(p.reason)) && tidy.some((p) => p.slug === 'old-unused') && !tidy.some((p) => p.slug === 'weekly-status'), tidy.map((p) => [p.slug, p.reason]));
  check('and not again while they wait', L.tidySkills(sara) === 0);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll skills checks passed');
process.exit(failures ? 1 : 0);
