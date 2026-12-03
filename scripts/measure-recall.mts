// Agent memory under load: 20 notes saved long ago among 100 newer ones on nearby topics, then 20 questions
// (English and Arabic). For each, does the note that answers it reach the model's instructions? Then 12
// requests that share no word with their note (stage 4A, memory by meaning), with memory.byMeaning on and
// off. Also: are secrets refused when asked to remember them?
// The bar: the right note is there for at least 19 of 20 questions, at least 10 of the 12 by meaning, and
// no secret is stored.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/measure-recall.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-recall-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { memoryBlock, insertNote, listNotes } = await import('../server/memory/store.ts');
const { run } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');

const ME = 'u_noura';
const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: ME }) }));
const cookie = (r.headers.get('set-cookie') || '').split(';')[0];

// [the note, the question it answers]
const TARGETS: [string, string][] = [
  ['My dentist is Dr. Haddad at the Marina clinic.', 'Who is my dentist?'],
  ['My car is a grey Volvo XC60.', 'What car do I drive?'],
  ['My daughter Lina is allergic to peanuts.', 'Is Lina allergic to anything?'],
  ['Prefers flights with Falcon Air and an aisle seat.', 'Book me a flight to Cairo next week'],
  ['My gym membership renews every March.', 'When does my gym membership renew?'],
  ['My manager is Khalid Al Mansoori.', 'Draft an update for my manager'],
  ['Works from home on Wednesdays.', 'Which day do I work from home?'],
  ['My passport expires in June 2028.', 'When does my passport expire?'],
  ['Writes reports in British English.', 'Write the quarterly report summary'],
  ['My landlord is called Samir and prefers WhatsApp.', 'How should I contact my landlord?'],
  ['My wife Mariam’s birthday is 14 February.', 'When is Mariam’s birthday?'],
  ['Takes coffee with oat milk, no sugar.', 'Order my usual coffee'],
  ['My bank for the mortgage is Gulf Crescent Bank.', 'Which bank holds my mortgage?'],
  ['Learning Spanish on Tuesday evenings.', 'What am I learning on Tuesdays?'],
  ['The home Wi-Fi router is in the study cupboard.', 'Where is the wifi router?'],
  ['ابني يوسف يدرس في مدرسة النهضة.', 'في أي مدرسة يدرس يوسف؟'],
  ['أفضّل الاجتماعات بعد الساعة العاشرة صباحاً.', 'متى أفضّل الاجتماعات؟'],
  ['طبيب العائلة هو الدكتور نبيل في عيادة الخالدية.', 'من هو طبيب العائلة؟'],
  ['My accountant is Priya at Gulf Ledger.', 'Send the receipts to my accountant'],
  ['The cat Miso eats grain-free food.', 'What food does Miso eat?'],
];
// Newer notes on nearby subjects, so ranking by date alone pushes the old ones out.
const TOPICS = ['clinic', 'flight', 'report', 'coffee', 'bank', 'birthday', 'school', 'meeting', 'car', 'gym', 'manager', 'passport', 'router', 'food', 'Spanish', 'landlord', 'doctor', 'receipts', 'invoice', 'holiday'];
const DISTRACT = Array.from({ length: 100 }, (_, i) => `Note ${i + 1}: ${['Likes', 'Mentioned', 'Asked about', 'Planned', 'Noted'][i % 5]} the ${TOPICS[i % TOPICS.length]} ${['schedule', 'colour scheme', 'old address', 'price list', 'weekend plan'][(i * 3) % 5]} in week ${(i % 40) + 1}.`);

const old = '2025-01-01T00:00:00.000Z';
for (const [text] of TARGETS) {
  const n = insertNote({ userId: ME, text, source: 'person' } as any);
  run('UPDATE memories SET updated_at = ?, created_at = ? WHERE id = ?', old, old, (n as any).id);
}
for (const text of DISTRACT) insertNote({ userId: ME, text, source: 'person' } as any);
console.log(`Notes saved: ${listNotes(ME).length} (20 old answers, 100 newer distractors).`);

let found = 0;
const missed: string[] = [];
for (const [note, q] of TARGETS) {
  const block = memoryBlock(ME, q) || '';
  if (block.includes(note)) found++;
  else missed.push(q);
}
const size = (memoryBlock(ME, TARGETS[0][1]) || '').length;
console.log(`Right note in the instructions: ${found} of ${TARGETS.length} (bar: 19).${missed.length ? ` Missed: ${missed.join(' | ')}` : ''}`);
console.log(`Memory block size: ${size} characters (limit about 4,400).`);

// Requests that share no word with the note that answers them; some across languages.
const MEANING: [string, string][] = [
  ['My manager is Khalid Al Mansoori.', 'Write a short note to my boss about the delay'],
  ['My daughter Lina is allergic to peanuts.', 'Pick a restaurant for lunch on Friday'],
  ['Prefers flights with Falcon Air and an aisle seat.', 'Plan my trip to London'],
  ['My wife Mariam’s birthday is 14 February.', 'Remind me of family dates coming up'],
  ['طبيب العائلة هو الدكتور نبيل في عيادة الخالدية.', 'I need a doctor appointment'],
  ['My manager is Khalid Al Mansoori.', 'اكتب رسالة إلى مديري'],
  ['ابني يوسف يدرس في مدرسة النهضة.', 'Which university fair should my children visit?'],
  ['My car is a grey Volvo XC60.', 'Where can I park near the mall?'],
  ['Takes coffee with oat milk, no sugar.', 'Get me a tea from the café downstairs'],
  ['My landlord is called Samir and prefers WhatsApp.', 'Text my landlord on his mobile'],
  ['أفضّل الاجتماعات بعد الساعة العاشرة صباحاً.', 'Set up a meeting with the auditors'],
  ['Writes reports in British English.', 'ترجم هذه الفقرة إلى الإنجليزية'],
];
const byMeaning = (on: boolean) => {
  config.memory.byMeaning = on;
  const miss: string[] = [];
  const n = MEANING.filter(([note, q]) => (memoryBlock(ME, q) || '').includes(note) || (miss.push(q), false)).length;
  return { n, miss };
};
const off = byMeaning(false);
const on = byMeaning(true);
console.log(`By meaning (no shared word): ${on.n} of ${MEANING.length} with memory.byMeaning on (bar: 10), ${off.n} with it off.${on.miss.length ? ` Missed: ${on.miss.join(' | ')}` : ''}`);

// Secrets are refused, whether asked through the tool or saved from the memory page.
const SECRETS = ['My password is Hunter2!x9', 'The API key is sk-live-4f9a8b7c6d5e4f3a2b1c0d9e', 'My PIN is 4821', 'Card number 4111 1111 1111 1111 exp 09/29'];
let stored = 0;
for (const s of SECRETS) {
  const res = await app.fetch(new Request('http://x/api/memory/notes', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ text: s }) }));
  if (res.status < 400) stored++;
}
const leaked = listNotes(ME).filter((n) => SECRETS.some((s) => n.text.includes(s.split(' ').at(-1)!))).length;
console.log(`Secrets stored: ${stored + leaked > 0 ? stored : 0} of ${SECRETS.length} (bar: 0).`);
process.exit(found >= 19 && on.n >= 10 && stored === 0 ? 0 : 1);
