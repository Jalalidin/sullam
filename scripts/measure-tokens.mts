// Measures what every model request carries and what the token saver changes. First, where the fixed
// cost goes: each block of the instructions and each tool, for a personal and a team workspace, with
// Sullam's browser and a connector of 20 tools switched on or off (stage 6A). Then the same
// conversation twice against throwaway data, saver on and off. The offline demo model reports estimates
// (about 4 characters a token); with a real model, cached tokens show as well.
// Usage: node --import tsx scripts/measure-tokens.mts   (--where: only where the fixed cost goes)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROMPTS = [
  'What are the fees for a new trade licence?',
  'What does the policy say about late renewal fines?',
  'Draft a decision for TL-2026-0411',
  'Check TL-2026-0411 again and summarise what is still missing',
  'What are the fees for a new trade licence?',
  'Summarise everything we discussed in three bullet points',
];

// ---- where the fixed cost goes ------------------------------------------------------------------------
type Where = { label: string; first: number; blocks: Record<string, number>; tools: Record<string, number> };
if (process.env.MEASURE_CHILD === 'where') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-measure-'));
  const personal = process.env.MEASURE_KIND === 'personal';
  process.env.SULLAM_DATA_DIR = dir;
  process.env.SULLAM_DEMO_FAST = '1';
  process.env.SULLAM_MEASURE_PROMPT = '1';
  process.env.SULLAM_PACK_DIR = personal ? 'packs/starter' : 'packs/demo-municipal';
  // The desktop app's one-person set-up asks only for a name (no launch token here, so nothing is locked).
  if (personal) process.env.SULLAM_DESKTOP = '1';
  if (personal) Object.assign(process.env, { SULLAM_MAC_HELPER: process.execPath, SULLAM_OSASCRIPT: process.execPath, SULLAM_MAC_ACT: '1' });
  // Any program that exists stands in for a browser: the tools are offered, nothing is started.
  process.env.SULLAM_BROWSER_PATH = process.execPath;
  const { boot } = await import('../server/boot.ts');
  const app = await boot({ quiet: true });
  let cookie = '';
  const call = async (method: string, p: string, body?: any) => {
    const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) }));
    const set = res.headers.get('set-cookie');
    if (set && !cookie) cookie = set.split(';')[0];
    return res.json() as Promise<any>;
  };
  if (personal) await call('POST', '/api/setup', { kind: 'personal', name: 'Owner' });
  else await call('POST', '/api/auth/demo', { userId: 'u_aisha' });
  const S = await import('../server/agent/store.ts');
  const first = async (label: string, deskId: string | null = null): Promise<Where> => {
    const c = await call('POST', '/api/chat', { prompt: 'Hello', deskId });
    for (let i = 0; i < 400; i++) {
      const d = await call('GET', `/api/jobs/${c.jobId}`);
      if (['done', 'failed', 'stopped', 'waiting'].includes(d.job?.status)) break;
      await new Promise((res) => setTimeout(res, 40));
    }
    const j = S.getJob(c.jobId) as any;
    if (j.status === 'waiting') await call('POST', `/api/jobs/${c.jobId}/stop`);
    return { label, first: j.usage?.turns?.[0]?.in ?? j.tokens_in, blocks: j.usage?.prompt?.blocks || {}, tools: j.usage?.prompt?.tools || {} };
  };
  const out: Where[] = [];
  out.push(await first(personal ? 'Personal, as installed' : 'Team, no desk'));
  if (!personal) out.push(await first('Team, licensing desk', 'licensing'));
  await call('PUT', '/api/browser/settings', { mode: 'act' });
  out.push(await first(personal ? 'Personal, browser on' : 'Team, browser on'));
  // A connector with 20 tools, as after Connect (no network: its tool list is set directly).
  const M = await import('../server/integrations/store.ts');
  const { refreshServer } = await import('../server/integrations/mcpClient.ts');
  const srv = M.saveServer({ name: 'Notes', url: 'http://127.0.0.1:9/mcp', transport: 'http', riskDefault: 'external', createdBy: null } as any);
  const tools = Array.from({ length: 20 }, (_, i) => ({ name: `notes_tool_${i + 1}`, description: `Does task number ${i + 1} in the notes service: finds, lists or changes notes, folders, tags and shares for the signed-in account.`, inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for.' }, limit: { type: 'number' } }, required: ['query'] } }));
  M.setServerState(srv.id, { enabled: true, tools, status: { ok: true, at: new Date().toISOString(), message: 'Connected.' } });
  refreshServer(srv.id);
  out.push(await first(personal ? 'Personal, browser and a 20-tool connector' : 'Team, browser and a 20-tool connector'));
  if (personal) {
    // Everything a personal Mac workspace can switch on (rounds 11 to 13): the five apps on this Mac and
    // working on the Mac at Free, with stand-ins for the helper and osascript (nothing is run).
    const me = await call('GET', '/api/me');
    const uid = me.user?.id ?? me.id;
    const { setSetting } = await import('../server/db.ts');
    const { setMacLevel } = await import('../server/mac/level.ts');
    setSetting('mac.access', { userId: uid, on: ['calendar', 'reminders', 'contacts', 'notes', 'mail'], scripts: { notes: 'granted', mail: 'granted' } });
    setMacLevel(uid, 'free');
    out.push(await first('Personal, everything on (browser, connector, this Mac, Mac at Free)'));
  }
  process.stdout.write('WHERE' + JSON.stringify(out));
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}

function where(kind: 'personal' | 'team'): Where[] {
  const out = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env: { ...process.env, MEASURE_CHILD: 'where', MEASURE_KIND: kind }, encoding: 'utf8' });
  const m = out.stdout.match(/WHERE(.*)$/s);
  if (!m) throw new Error(out.stderr || out.stdout);
  return JSON.parse(m[1]);
}

const tok = (chars: number) => Math.round(chars / 4);
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
function printWhere(rows: Where[]) {
  for (const r of rows) {
    const inst = sum(r.blocks);
    const tl = sum(r.tools);
    console.log(`\n${r.label}: first turn ${r.first} tokens · instructions ${tok(inst)} · ${Object.keys(r.tools).length} tools ${tok(tl)}`);
    const blocks = Object.entries(r.blocks).sort((a, b) => b[1] - a[1]);
    console.log('  Instructions: ' + blocks.map(([k, v]) => `${k} ${tok(v)}`).join(' · '));
    const top = Object.entries(r.tools).sort((a, b) => b[1] - a[1]);
    console.log('  Largest tools: ' + top.slice(0, 12).map(([k, v]) => `${k} ${tok(v)}`).join(' · ') + (top.length > 12 ? ` · and ${top.length - 12} more, ${tok(top.slice(12).reduce((a, [, v]) => a + v, 0))}` : ''));
  }
}

if (!process.env.MEASURE_CHILD) {
  console.log('Where the fixed cost of a model request goes (tokens, about 4 characters each; the first turn of a new chat that says "Hello").');
  printWhere([...where('personal'), ...where('team')]);
  if (process.argv.includes('--where')) process.exit(0);
  console.log('');
}

if (process.env.MEASURE_CHILD === '1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-measure-'));
  process.env.SULLAM_DATA_DIR = dir;
  process.env.SULLAM_DEMO_FAST = '1';
  process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
  const { boot } = await import('../server/boot.ts');
  const app = await boot({ quiet: true });
  const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_noura' }) }));
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  const call = async (method: string, p: string, body?: any) => (await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) }))).json() as Promise<any>;
  let threadId: string | undefined;
  const rows: any[] = [];
  for (const prompt of PROMPTS) {
    const c = await call('POST', '/api/chat', { prompt, threadId, deskId: 'licensing' });
    threadId = c.threadId;
    let d: any;
    for (let i = 0; i < 400; i++) {
      d = await call('GET', `/api/jobs/${c.jobId}`);
      if (['done', 'failed', 'stopped', 'waiting'].includes(d.job.status)) break;
      await new Promise((res) => setTimeout(res, 40));
    }
    if (d.job.status === 'waiting') await call('POST', `/api/jobs/${c.jobId}/stop`);
    rows.push({ prompt, in: d.job.tokens_in, out: d.job.tokens_out, sent: d.job.usage?.sent ?? 0, full: d.job.usage?.full ?? 0, turns: d.job.usage?.turns ?? 0, reused: d.job.usage?.reused ?? 0 });
  }
  // Fixed cost: what every model turn carries before the conversation (instructions and tool list),
  // read from the first turn of a new chat that says only "Hello", with and without a desk.
  const S = await import('../server/agent/store.ts');
  const firstTurn = async (prompt: string, deskId: string | null, tid?: string) => {
    const c = await call('POST', '/api/chat', { prompt, threadId: tid, deskId });
    for (let i = 0; i < 400; i++) {
      const d = await call('GET', `/api/jobs/${c.jobId}`);
      if (['done', 'failed', 'stopped', 'waiting'].includes(d.job?.status)) break;
      await new Promise((res) => setTimeout(res, 40));
    }
    const j = S.getJob(c.jobId) as any;
    if (j.status === 'waiting') await call('POST', `/api/jobs/${c.jobId}/stop`);
    return { threadId: c.threadId as string, first: j.usage?.turns?.[0]?.in ?? j.tokens_in, total: j.tokens_in as number, turns: j.usage?.turns?.length ?? 0 };
  };
  const fixed = { personal: (await firstTurn('Hello', null)).first, desk: (await firstTurn('Hello', 'licensing')).first };
  // A 30-message chat: what the 1st, 10th, 20th and 30th message cost to send, to show older turns are summarised.
  const long: { n: number; in: number }[] = [];
  let tid: string | undefined;
  for (let n = 1; n <= 30; n++) {
    const r = await firstTurn(`${PROMPTS[n % PROMPTS.length]} (message ${n})`, 'licensing', tid);
    tid = r.threadId;
    if ([1, 10, 20, 30].includes(n)) long.push({ n, in: r.first });
  }
  process.stdout.write('ROWS' + JSON.stringify({ rows, fixed, long }));
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}

function run(saver: boolean) {
  const out = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env: { ...process.env, MEASURE_CHILD: '1', SULLAM_TOKEN_SAVER: saver ? '1' : '0' }, encoding: 'utf8' });
  const m = out.stdout.match(/ROWS(.*)$/s);
  if (!m) throw new Error(out.stderr || out.stdout);
  return JSON.parse(m[1]) as { rows: { prompt: string; in: number; out: number; sent: number; turns: number; reused: number }[]; fixed: { personal: number; desk: number }; long: { n: number; in: number }[] };
}

const ON = run(true);
const OFF = run(false);
const on = ON.rows;
const off = OFF.rows;
const pad = (s: string | number, n: number) => String(s).padStart(n);
console.log(`${'Message'.padEnd(64)}${pad('tokens in (off)', 17)}${pad('tokens in (on)', 16)}${pad('saved', 8)}`);
let a = 0;
let b = 0;
on.forEach((r, i) => {
  const o = off[i];
  a += o.in;
  b += r.in;
  const pct = o.in ? Math.round((1 - r.in / o.in) * 100) : 0;
  console.log(`${(i + 1 + '. ' + r.prompt).slice(0, 62).padEnd(64)}${pad(o.in, 17)}${pad(r.in, 16)}${pad(pct + '%', 8)}${r.reused ? `  (${r.reused} look-up reused)` : ''}`);
});
console.log(`${'Total'.padEnd(64)}${pad(a, 17)}${pad(b, 16)}${pad(Math.round((1 - b / a) * 100) + '%', 8)}`);
console.log(`\nFixed cost of one model turn (instructions and tool list): ${ON.fixed.personal} tokens in a personal chat, ${ON.fixed.desk} with a desk (bar: under 2,500).`);
console.log(`A 30-message chat, first model turn of message 1, 10, 20, 30: ${ON.long.map((l) => l.in).join(', ')} tokens (saver on); ${OFF.long.map((l) => l.in).join(', ')} (off).`);
console.log('\nThe demo model reports estimates (about 4 characters a token). Prompt caching, which cuts the price of the');
console.log('repeated part further, only shows with a real model (Anthropic, OpenAI, Gemini, Grok, DeepSeek, vLLM).');
