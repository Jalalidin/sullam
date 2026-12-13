// What a card's yes covers, said exactly (#57):
//   - the card is given the tool's own name, so "Also allow …" names the tool it will cover in this job;
//   - a send, or anything that reaches outside, is never offered that box, and ticking it on an earlier card
//     does not let a send to someone else go out unasked;
//   - the card names the Settings page the person sees: "Permissions" in a personal workspace, "Tools and
//     access" in a team, one name for each in both languages, never the other.
import fs from 'node:fs';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { registerTool } = await import('../server/agent/tools.ts');
const { check } = k;
const ME = 'u_noura';
const sent: string[] = [];
registerTool({
  name: 'cs_write',
  title: { en: 'File a test record', ar: 'حفظ سجل تجريبي' },
  description: 'Files a record (test).',
  parameters: { type: 'object', properties: { label: { type: 'string' } } },
  risk: 'write',
  source: 'core',
  preview: (a) => `File record ${a?.label}`,
  handler: async (a) => ({ content: `filed ${a?.label}` }),
});
registerTool({
  name: 'cs_send',
  title: { en: 'Send a test letter', ar: 'إرسال رسالة تجريبية' },
  description: 'Sends a letter (test).',
  parameters: { type: 'object', properties: { to: { type: 'string' } } },
  risk: 'external',
  source: 'core',
  preview: (a) => `Send a letter to ${a?.to}`,
  handler: async (a) => (sent.push(String(a?.to)), { content: `sent to ${a?.to}` }),
});

// 1. The card is given the tool's own name; only the record gets the box.
k.script('c1', [{ name: 'cs_write', arguments: { label: 'one' } }]);
let first: any = null;
await k.chat(ME, '[K:c1] File the record.', (_kind, item) => ((first ??= item), { decision: 'approve' }));
check('the card carries the tool’s own name, in both languages', first?.toolTitle?.en === 'File a test record' && first?.toolTitle?.ar === 'حفظ سجل تجريبي', first);
const listed = await k.as(ME, 'GET', '/api/approvals?status=approved');
check('…in the list of cards too', (listed.approvals || []).some((a: any) => a.tool === 'cs_write' && a.toolTitle?.en === 'File a test record'), (listed.approvals || []).map((a: any) => [a.tool, a.toolTitle]));

// 2. A send is never covered by "similar actions", even when the box was sent ticked.
k.script('c2', [
  { name: 'cs_send', arguments: { to: 'salem@falcon.example' } },
  { name: 'cs_send', arguments: { to: 'someone.else@falcon.example' } },
]);
const cards: any[] = [];
await k.chat(ME, '[K:c2] Send the two letters.', (_kind, item) => {
  cards.push(item);
  return cards.length === 1 ? { decision: 'approve', applySimilar: true } : { decision: 'reject' };
});
check('a send is not offered "Also allow similar actions"', cards[0]?.similar === false, cards[0]);
check('…and a yes sent with it ticked does not let the next send, to someone else, go out unasked', cards.length === 2 && cards[1]?.args?.to === 'someone.else@falcon.example' && JSON.stringify(sent) === JSON.stringify(['salem@falcon.example']), { cards: cards.length, sent });

// 3. The card's words.
const card = fs.readFileSync(new URL('../web/agent/parts.tsx', import.meta.url), 'utf8');
check('the box names the tool it covers, not "similar actions"', !/similar actions/i.test(card.replace(/\/\/.*$|\{\/\*[\s\S]*?\*\/\}/gm, '')) && /a\.toolTitle/.test(card), card.match(/.{0,60}similar actions.{0,60}/i)?.[0]);
check('the card names the Settings page from the workspace kind, never a fixed one', !/Settings → (Permissions|Tools and access)|الإعدادات ← (الأذونات|الأدوات والوصول|الأدوات والصلاحيات)/.test(card) && /toolsPage\(/.test(card), card.match(/.{0,40}Settings → .{0,30}/)?.[0]);

k.done('card-scope-check');
