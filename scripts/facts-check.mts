// Checks on what Sullam knows about each model (server/providers/facts.ts): every cloud model the presets
// and the plan tools name is in the bundled snapshot (a stale snapshot fails here), names are matched
// however a vendor spells them, an administrator's facts win, a learned ceiling only lowers, prices
// make the right cost, and the facts agree with the old name rules for images and the small model.
// Usage: node --import tsx scripts/facts-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-facts-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
const { boot } = await import('../server/boot.ts');
await boot({ quiet: true });
const F = await import('../server/providers/facts.ts');
const { PROVIDERS, PRESETS } = await import('../server/providers/catalog.ts');
const { TOOL_DRIVERS } = await import('../server/providers/cli.ts');
const { saveConnection, saveAlias } = await import('../server/providers/store.ts');
const { route, seesImages, smallerOf, roomFor, THINKING_ROOM } = await import('../server/providers/router.ts');
const { recordUse, byAccount, costs, dayOf } = await import('../server/usage/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : ''}`);
}
const conn = (kind: string, extra: Record<string, any> = {}, residency = 'global-cloud') => ({ id: `t_${kind}_${residency}`, kind, residency, extra }) as any;

// 1. Every cloud model a preset or a plan tool names is known. Local servers' examples (qwen3:8b on Ollama)
// are sized by the server's own list or by an administrator, so they are left out here.
{
  const missing: string[] = [];
  for (const p of PROVIDERS) if (p.group === 'cloud' && p.residency !== 'on-box') for (const m of p.models) if (!F.factsFor(conn(p.kind), m).known) missing.push(`${p.kind}:${m}`);
  for (const p of PRESETS) if (p.residency === 'global-cloud' || p.residency === 'in-country-cloud') for (const m of p.models) if (!F.factsFor(conn(p.kind, p.extra), m).known) missing.push(`${p.id}:${m}`);
  check('every cloud model the presets name is in the snapshot', missing.length === 0, missing);
  const plans: string[] = [];
  for (const d of TOOL_DRIVERS) for (const m of d.models) if (m.id !== 'plan-default' && F.factsFor(conn('cli-plan', { tool: d.id }), m.id).source === 'default') plans.push(`${d.id}:${m.id}`);
  check('every model the plan tools offer has a size (known, or from its family)', plans.length === 0, plans);
  check('the snapshot says when it was made', /^\d{4}-\d{2}-\d{2}$/.test(F.snapshotDate()), F.snapshotDate());
}

// 2. One model, however it is spelled.
{
  const same = [
    ['global.anthropic.claude-sonnet-5-5', 'claude-sonnet-5-5'],
    ['anthropic/claude-sonnet-5-5', 'claude-sonnet-5-5'],
    ['claude-sonnet-4-5@20250929', 'claude-sonnet-4-5'],
    ['anthropic.claude-haiku-4-5-20251001-v1:0', 'claude-haiku-4-5-20251001'],
    ['models/gemini-3.8-flash', 'gemini-3.8-flash'],
    ['publishers/google/models/gemini-3.8-flash', 'gemini-3.8-flash'],
    ['gpt-oss:latest', 'gpt-oss'],
    ['openai.gpt-oss-120b-1:0', 'gpt-oss-120b'],
  ];
  const wrong = same.filter(([a, b]) => F.canon(a) !== b).map(([a, b]) => [a, F.canon(a), b]);
  check('vendor spellings come down to one name', wrong.length === 0, wrong);
  const bed = F.factsFor(conn('bedrock', { api: 'anthropic' }), 'global.anthropic.claude-sonnet-5-5');
  const api = F.factsFor(conn('anthropic'), 'claude-sonnet-5-5');
  check('Claude on Bedrock has the same size as Claude itself', bed.known && bed.contextWindow === api.contextWindow, { bed, api });
  const fam = F.factsFor(conn('gemini'), 'gemini-9.9-pro');
  check('a newer model of a known family gets its size, but no price, and stays unknown', fam.source === 'family' && !fam.known && fam.contextWindow > 100_000 && fam.price === null, fam);
  const odd = F.factsFor(conn('openai-compatible', {}, 'client-network'), 'my-own-model');
  check('a model nobody knows gets a cautious default, marked unknown', !odd.known && odd.source === 'default' && odd.contextWindow === 16_000, odd);
}

// 3. Where a fact comes from: admin, then a learned ceiling, then the provider's list, then the snapshot.
{
  const c = saveConnection({ kind: 'openai-compatible', name: 'Local vLLM', baseUrl: 'http://localhost:8000/v1', residency: 'client-network', maxClass: 'secret', enabled: true, extra: { api: 'chat' } } as any);
  F.noteListed(c.id, [{ id: 'qwen3-32b-local', contextWindow: 32_768 }]);
  const listed = F.factsFor(c, 'qwen3-32b-local');
  check("a local server's own list gives the size", listed.known && listed.contextWindow === 32_768 && listed.source === 'provider', listed);
  F.noteOverflow(c, 'qwen3-32b-local', 20_000);
  const learned = F.factsFor(c, 'qwen3-32b-local');
  check('"too long" lowers the size', learned.contextWindow === 18_000 && learned.source === 'learned', learned);
  F.noteOverflow(c, 'qwen3-32b-local', 30_000);
  check('and never raises it', F.factsFor(c, 'qwen3-32b-local').contextWindow === 18_000);
  F.setAdminFacts(c.id, 'qwen3-32b-local', { contextWindow: 65_536, maxOutput: 8_192, price: { in: 0.2, out: 0.6 } });
  const admin = F.factsFor(c, 'qwen3-32b-local');
  check("an administrator's facts win", admin.contextWindow === 65_536 && admin.maxOutput === 8_192 && admin.price?.out === 0.6 && admin.source === 'admin', admin);
  F.setAdminFacts(c.id, 'qwen3-32b-local', null);
  check('and clearing them goes back to what was learned', F.factsFor(c, 'qwen3-32b-local').contextWindow === 18_000);
}

// 4. How requests are paid for, and what they cost.
{
  const plan = F.factsFor(conn('cli-plan', { tool: 'claude' }), 'claude-sonnet-5-5');
  check('a plan is "part of your plan": no price', plan.billing === 'plan' && plan.price === null && plan.known, plan);
  const local = F.factsFor(conn('openai-compatible', {}, 'on-box'), 'gpt-oss-120b');
  check('a model on this computer has no charge per request', local.billing === 'none' && local.price === null, local);
  const f = { billing: 'metered' as const, price: { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 } };
  // 1,000 plain in at $2, 4,000 read from the cache at $0.10, 1,000 written to it at $2.50, 500 out at $10 (per million).
  check('cost counts the cached and written parts at their own prices', F.costMicro(f, { in: 6_000, cached: 4_000, cacheWrite: 1_000, out: 500 }) === 2_000 + 400 + 2_500 + 5_000);
  check('no price, no cost', F.costMicro({ billing: 'metered', price: null }, { in: 10, out: 10 }) === null && F.costMicro({ billing: 'plan', price: f.price }, { in: 10, out: 10 }) === null);
  recordUse({ userId: 'u_noura', source: 'you', what: 'chat' }, 'acct_x', 'model_x', { in: 100, out: 10, cost: 1234 });
  recordUse({ userId: 'u_noura', source: 'you', what: 'chat' }, 'acct_x', 'model_x', { in: 100, out: 10, cost: null, unpriced: true });
  const row = byAccount('u_noura', dayOf()).find((r) => r.account === 'acct_x');
  const sum = costs('u_noura');
  check('usage keeps the cost and counts the unpriced requests', row?.cost_micro === 1234 && row?.unpriced === 1 && sum.today >= 1234 && sum.unpricedToday >= 1, { row, sum });
}

// 4b. Claude whose thinking is sent back is append-only (stage 2D); a gateway only when it says it passes thinking.
{
  const api = F.factsFor({ ...conn('anthropic'), id: 't_ao_api' }, 'claude-sonnet-5-5');
  const gw = F.factsFor({ ...conn('anthropic-compatible'), id: 't_ao_gw' }, 'claude-sonnet-5-5');
  const gwOn = F.factsFor({ ...conn('anthropic-compatible', { keepThinking: true }), id: 't_ao_gw2' }, 'claude-sonnet-5-5');
  const bed = F.factsFor({ ...conn('bedrock', { api: 'anthropic' }), id: 't_ao_bed' }, 'anthropic.claude-sonnet-5-5');
  const plan = F.factsFor({ ...conn('cli-plan', { tool: 'claude' }), id: 't_ao_plan' }, 'claude-sonnet-5-5');
  check('Claude with its thinking sent back is append-only; a gateway that does not say so, and a plan, are not', api.appendOnly && !gw.appendOnly && gwOn.appendOnly && bed.appendOnly && !plan.appendOnly, { api: api.appendOnly, gw: gw.appendOnly, gwOn: gwOn.appendOnly, bed: bed.appendOnly, plan: plan.appendOnly });
  // Only where thinking is really asked for: Opus 4.8 and Sonnet 4.6 are (thinking {type: adaptive}); Opus 4.5 and Haiku 4.5 are not.
  const o48 = F.factsFor({ ...conn('anthropic'), id: 't_ao_48' }, 'claude-opus-4-8');
  const s46 = F.factsFor({ ...conn('bedrock', { api: 'anthropic' }), id: 't_ao_46' }, 'global.anthropic.claude-sonnet-4-6');
  const o45 = F.factsFor({ ...conn('anthropic'), id: 't_ao_45' }, 'claude-opus-4-5');
  const h45 = F.factsFor({ ...conn('anthropic'), id: 't_ao_h45' }, 'claude-haiku-4-5');
  check('a Claude model that is not asked to think is not append-only', o48.appendOnly && s46.appendOnly && !o45.appendOnly && !h45.appendOnly, { o48: o48.appendOnly, s46: s46.appendOnly, o45: o45.appendOnly, h45: h45.appendOnly });
}

// 5. The facts agree with the old name rules where both have an answer.
{
  const cases: [string, string, boolean][] = [
    ['anthropic', 'claude-sonnet-5-5', true],
    ['anthropic', 'claude-haiku-5-5', true],
    ['openai', 'gpt-6.1-sol', true],
    ['gemini', 'gemini-3.8-flash', true],
    ['xai', 'grok-4.7', true],
    // The old name rule said no; Mistral Large reads images now, and the catalogue knows it.
    ['openai-compatible', 'mistral-large-latest', true],
    ['openai-compatible', 'mistral-small-2402', false],
  ];
  const bad: any[] = [];
  for (const [kind, model, vision] of cases) {
    const c = saveConnection({ kind, name: `t ${kind}`, residency: 'global-cloud', maxClass: 'internal', enabled: true, baseUrl: kind === 'openai-compatible' ? 'https://api.mistral.ai/v1' : undefined } as any);
    const a = saveAlias({ name: `t ${model}`, purpose: 'agent', connectionId: c.id, model, maxClass: 'internal' } as any);
    const d = route({ aliasId: a.id, purpose: 'agent', dataClass: 'internal' });
    if (seesImages(d) !== vision) bad.push([kind, model, seesImages(d), F.factsFor(c, model)]);
  }
  check('which models see images, from their facts', bad.length === 0, bad);
  // No name says "small": the cheapest model of the account that costs under 40% of this one.
  const c = saveConnection({ kind: 'openai', name: 'OpenAI test', residency: 'global-cloud', maxClass: 'internal', enabled: true } as any);
  const big = saveAlias({ name: 'Big', purpose: 'agent', connectionId: c.id, model: 'gpt-6.1-sol', maxClass: 'internal' } as any);
  const fs6 = ['gpt-6-astra', 'gpt-6-luna', 'gpt-6.1-terra'].map((m) => [m, F.factsFor(c, m).price?.out]);
  const cheap = smallerOf(route({ aliasId: big.id, purpose: 'agent', dataClass: 'internal' }));
  check('without a "small" name, the cheaper model of the same account is not invented', cheap === null, { cheap, fs6 });
  const luna = saveAlias({ name: 'Everyday', purpose: 'chat', connectionId: c.id, model: 'gpt-6-luna', maxClass: 'internal' } as any);
  const pick = smallerOf(route({ aliasId: big.id, purpose: 'agent', dataClass: 'internal' }));
  const lunaPrice = F.factsFor(c, 'gpt-6-luna').price?.out ?? Infinity;
  const solPrice = F.factsFor(c, 'gpt-6.1-sol').price?.out ?? 0;
  check('with one, the cheaper model is found by its price', lunaPrice < solPrice * 0.4 ? pick?.id === luna.id : pick === null, { pick: pick?.model, lunaPrice, solPrice });
}

// 6. A short answer (the second check's verdict, the check before "done") on a model that thinks gets room for the
// thinking too: every vendor counts it in the output limit. A model that does not think keeps the limit asked for.
{
  const at = (kind: string, model: string, want: number) => roomFor({ connection: conn(kind), model } as any, want);
  check('a model that thinks gets room to think before a short answer', at('anthropic', 'claude-opus-5-5', 300) === THINKING_ROOM && at('openai', 'gpt-6.1-sol', 600) === THINKING_ROOM && at('gemini', 'gemini-3.8-flash', 300) === THINKING_ROOM, [at('anthropic', 'claude-opus-5-5', 300), at('openai', 'gpt-6.1-sol', 600), at('gemini', 'gemini-3.8-flash', 300)]);
  check('…never less than was asked for', at('anthropic', 'claude-opus-5-5', 20_000) === 20_000);
  check('a model that does not think, the offline one and one nobody knows keep the limit asked for', at('openai', 'gpt-4o-mini', 300) === 300 && at('demo', 'demo', 300) === 300 && at('openai-compatible', 'my-own-model', 600) === 600, [at('openai', 'gpt-4o-mini', 300), at('demo', 'demo', 300), at('openai-compatible', 'my-own-model', 600)]);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll model facts checks passed');
process.exit(failures ? 1 : 0);
