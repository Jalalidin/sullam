// The ready check, with a scripted model: where one person runs Sullam for themself its browser is on
// without a visit to Settings; what is switched off is said to the model; and request_capability puts a card
// in the chat that switches it on with the person's yes (theirs alone, also at "Act and report"), after which
// the work carries on with the new tools.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/ready-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, as, chat, script, sent, instructionsOf, reviewer, reviews } = k;
const D = await import('../server/browser/driver.ts');
const { listTools } = await import('../server/agent/tools.ts');
const { getSetting, setSetting, all } = await import('../server/db.ts');
const { browserMode, setBrowserMode } = await import('../server/browser/tools.ts');
const { capabilitiesFor } = await import('../server/agent/ready.ts');
const { getUserById } = await import('../server/auth.ts');
const { config } = await import('../server/config.ts');

const ME = 'u_noura';
const ADMIN = 'u_aisha';
// A browser that exists but opens nothing: this check is about switching it on, not about pages.
D.setDriverForTests({
  kind: 'test',
  canShow: false,
  async open() {
    throw new Error('this check opens no page');
  },
  async forget() {},
  async stop() {},
} as any);
const offered = (n: string) => listTools().find((t) => t.name === n)?.available?.() !== false && listTools().some((t) => t.name === n);
let tagNo = 0;
const work = async (user: string, calls: { name: string; arguments: any }[], answer?: any) => {
  const tag = `r${++tagNo}`;
  script(tag, calls);
  const run = await chat(user, `Please look at the job site for me. [K:${tag}]`, answer);
  return { ...run, told: instructionsOf(sent[tag]) };
};
const ask = (id: string, why = 'To open the job site you named.') => ({ name: 'request_capability', arguments: { id, why } });
const NOTE = /Switched off here[^\n]*\bbrowser \(/;

// ---- 1. an organisation: off until an administrator says so ----------------------------------------
{
  check('in an organisation Sullam’s browser still starts switched off', browserMode() === 'off' && !offered('browser_open'));
  const mine = await work(ME, []);
  check('someone who cannot switch it on is not told to ask for it', !NOTE.test(mine.told) && !/request_capability/.test(JSON.stringify(sent[`r${tagNo}`].tools || [])), mine.told.slice(0, 200));
  const admin = await work(ADMIN, []);
  check('an administrator’s Sullam is told what is switched off and how to ask', NOTE.test(admin.told) && /call request_capability with its id; never say you lack it/.test(admin.told), admin.told.slice(-400));
}

// ---- 2. one person's own Sullam: on from the start --------------------------------------------------
setSetting('workspace', { ...(getSetting<any>('workspace', {}) || {}), kind: 'personal' });
{
  check('where one person runs Sullam for themself, its browser is on without a visit to Settings', browserMode() === 'act' && offered('browser_open') && offered('browser_click'));
  const me = getUserById(ME)!;
  check('…and nothing is left to ask for', capabilitiesFor(me).every((c) => c.on), capabilitiesFor(me));
  const w = await work(ME, []);
  check('so the model is not told about anything switched off', !NOTE.test(w.told));
}

// ---- 3. switched off, then asked for in the chat ----------------------------------------------------
{
  setBrowserMode('off');
  const no = await work(ME, [ask('browser')], () => ({ decision: 'reject' }));
  check('switched off again, the model is told, and asks with a card instead of saying it cannot', NOTE.test(no.told) && no.approvals.length === 1 && no.approvals[0].tool === 'request_capability', no.approvals);
  check('the card says what it switches on and what Sullam could then do', /^Switches on Sullam’s own browser: Sullam could then open sites/.test(no.approvals[0].reason) && /^Switch on Sullam’s own browser: To open the job site you named\./.test(no.approvals[0].preview), no.approvals[0]);
  check('a no leaves it off', browserMode() === 'off' && !offered('browser_open') && /rejected/.test(no.outs[0] || ''), no.outs);

  const yes = await work(ME, [ask('browser'), { name: 'browser_open', arguments: { url: 'https://jobs.example/' } }]);
  check('a yes switches it on', browserMode() === 'act' && offered('browser_open') && /Your browser is on now/.test(yes.outs[0] || ''), yes.outs);
  check('…and the same work goes on with the browser, which it did not have when it started', yes.outs.length === 2 && !/not one of the tools|is not one of the tools|Not allowed/.test(yes.outs[1]) && /this check opens no page/.test(yes.outs[1]), yes.outs[1]);
  const led = all<any>(`SELECT actor, data_json FROM ledger WHERE action = 'browser.mode' ORDER BY seq DESC LIMIT 1`)[0];
  check('the record says who switched it on, and that it was from a chat', led?.actor === ME && JSON.parse(led.data_json || '{}').from === 'chat', led);

  const again = await work(ME, []);
  check('once on, the tool to ask for it is no longer offered', !NOTE.test(again.told) && !(sent[`r${tagNo}`].tools || []).some((t: any) => t.name === 'request_capability'));
}

// ---- 4. always the person's own yes -----------------------------------------------------------------
{
  setBrowserMode('off');
  config.agentLoop.actCeiling = 'act';
  process.env.SULLAM_REVIEW_DEMO = '1';
  await as(ME, 'PUT', '/api/act/level', { level: 'act' });
  reviewer(() => ({ risk: 'low', authorised: true, decision: 'allow', reason: 'Fine.' }));
  const before = reviews.length;
  const act = await work(ME, [ask('browser')]);
  check('at "Act and report" the card still goes to the person, not to the second check', act.job.rung === 'act' && act.approvals.length === 1 && reviews.length === before && browserMode() === 'act', { rung: act.job.rung, approvals: act.approvals.length });
  const dup = await work(ME, [ask('browser')]);
  check('asking for what is already on is answered without a card', dup.approvals.length === 0 && /not one of the tools|already on/.test(dup.outs[0] || ''), dup.outs);
  setBrowserMode('off');
  const odd = await work(ME, [ask('everything')]);
  check('asking for something that does not exist is refused without a card', odd.approvals.length === 0 && /nothing called "everything"|"id" must be one of/.test(odd.outs[0] || ''), odd.outs);
  await as(ME, 'PUT', '/api/act/level', { level: 'draft' });
}

k.done('ready-check');
