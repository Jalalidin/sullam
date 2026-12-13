// A tool the organisation says "never" to is not offered at all (#791): it is left out of the tools the model
// is sent, of the "More tools" lines and of the instructions that point to it, and "What Sullam can do" shows
// the row as switched off by the organisation, with the rule's note. An "ask" rule, and a "never" rule for one
// site, leave the tool offered (the card and the site check handle them). Taking the rule away brings it back.
import fs from 'node:fs';
import { bootKit } from './kit.mts';

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const { config } = await import('../server/config.ts');
const { getTool } = await import('../server/agent/tools.ts');
config.agentLoop.toolTiers = 'full' as any;

const LETTER = ['licensing_send_letter', 'send_letter', 'send_reply'].find((n) => !!getTool(n)) || '';
const ASKED = ['send_reply', 'mail_send', 'send_email'].find((n) => n !== LETTER && !!getTool(n)) || '';
let n = 0;
async function told() {
  const tag = `ov${++n}`;
  k.script(tag, []);
  await k.chat(ME, `[K:${tag}] What can you do for me today?`);
  const req = k.sent[tag];
  return { tools: (req?.tools || []).map((t: any) => t.name as string), said: k.instructionsOf(req) };
}
const caps = (who = ME) => as(who, 'GET', '/api/capabilities');

const before = await told();
const capsBefore = await caps();
check('before any rule, the web and the letter tool are offered, and the web row is on', before.tools.includes('web_search') && /use web_search/.test(before.said) && !!LETTER && (before.tools.includes(LETTER) || before.said.includes(LETTER)) && capsBefore.can?.web === true, { web: before.tools.includes('web_search'), LETTER, ASKED, can: capsBefore.can });

const set = await as(ADMIN, 'PUT', '/api/tools/policy', {
  rules: [
    { tool: '@web', effect: 'deny', note: 'No web use in this office' },
    { tool: LETTER, effect: 'deny' },
    ...(ASKED ? [{ tool: ASKED, effect: 'ask' }] : []),
    { tool: 'read_page', effect: 'deny', site: 'news.example.com' },
  ],
});
check('the rules are saved', Array.isArray(set.rules) && set.rules.length >= 3, set);

const after = await told();
check('a "never" rule on the web leaves web_search and read_page out of the tools the model is sent', !after.tools.includes('web_search') && !after.tools.includes('read_page'), after.tools);
check('…and the instructions no longer tell it to use web_search', !/web_search/.test(after.said), after.said.match(/.{0,80}web_search.{0,80}/)?.[0]);
check('a "never" rule on one tool leaves it out of the tools and the "More tools" lines', !after.tools.includes(LETTER) && !after.said.includes(LETTER), { LETTER, inTools: after.tools.includes(LETTER) });
check('an "ask" rule leaves its tool offered (the card asks)', !ASKED || after.tools.includes(ASKED) || after.said.includes(ASKED), { ASKED });

const capsAfter = await caps();
check('"What Sullam can do" shows the web as off', capsAfter.can?.web === false, capsAfter.can);
check('…switched off by the organisation, with the rule’s note', capsAfter.orgOff?.web?.note === 'No web use in this office', capsAfter.orgOff);
const capsAdmin = await caps(ADMIN);
check('…for the administrator too', capsAdmin.can?.web === false && capsAdmin.orgOff?.web?.note === 'No web use in this office', { can: capsAdmin.can, orgOff: capsAdmin.orgOff });
check('a row nobody switched off is not marked so', capsAfter.orgOff?.memory === undefined && capsAfter.can?.memory === capsBefore.can?.memory, capsAfter.orgOff);

const panel = fs.readFileSync(new URL('../web/shell/Capabilities.tsx', import.meta.url), 'utf8');
check('the panel says "Switched off by your organisation", in English and Arabic, and offers no "Turn on" there', /Switched off by your organisation/.test(panel) && /أوقفته مؤسستك/.test(panel) && /orgOff/.test(panel));

await as(ADMIN, 'PUT', '/api/tools/policy', { rules: [] });
const back = await told();
check('taking the rules away offers the tools again', back.tools.includes('web_search') && (back.tools.includes(LETTER) || back.said.includes(LETTER)) && (await caps()).can?.web === true, { web: back.tools.includes('web_search') });

k.done('org-never-check');
