// Wording gate for npm test. One person's own assistant speaks the person's language, not the builder's:
//   1. Each Settings page header it shows is one sentence of at most 20 words.
//   2. No word it shows names the machinery: installation, pack, ledger, approved, the data classes
//      Internal and Confidential, a file name, or a limit ("up to 40").
// Checked: the Settings headers for one person (shared.tsx), and every string a page picks for one person
// (`personal ? t('…')` or `solo ? t('…')`). Strings shared with a team are held to a count per file below,
// so new ones go into the one-person branch instead. Run: node --import tsx scripts/check-wording.mts
// (--counts prints the current counts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const errors: string[] = [];
let checks = 0;
const check = (ok: boolean, msg: string) => {
  checks++;
  if (!ok) errors.push(msg);
};

const BUILDER = [/\b(installation|packs?|ledger|approved)\b/i, /\b(Internal|Confidential)\b/, /\b[\w-]+\.(ya?ml|json|env)\b/, /\bup to \d+/i];
const builderWord = (s: string) => BUILDER.map((r) => s.match(r)?.[0]).find(Boolean);
const sentences = (s: string) => s.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const lineOf = (text: string, i: number) => text.slice(0, i).split('\n').length;

// 1. Settings headers for one person: solo.sub when there is one, else the section's own sub.
const shared = readFileSync(join(root, 'web/pages/admin/shared.tsx'), 'utf8');
for (const line of shared.split('\n')) {
  const id = line.match(/^ {2}\{ id: '([a-z]+)'/)?.[1];
  if (!id) continue;
  const [own, solo = ''] = line.split('solo:');
  const tier = solo.match(/tier: '(\w+)'/)?.[1];
  check(!!tier, `shared.tsx: section ${id} has no solo tier`);
  if (tier === 'team') continue;
  const sub = (solo.match(/sub: \{ en: '([^']*)'/) || own.match(/sub: \{ en: '([^']*)'/))?.[1] || '';
  check(sentences(sub) <= 1, `Settings header "${id}" for one person is more than one sentence: ${sub}`);
  check(words(sub) <= 20, `Settings header "${id}" for one person is ${words(sub)} words (at most 20): ${sub}`);
  const bad = builderWord(sub);
  check(!bad, `Settings header "${id}" for one person says "${bad}": ${sub}`);
}

// 2. Strings a page picks for one person.
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(join(root, 'web')).filter((f) => f.endsWith('.tsx'));
const PICKED = /\b(?:personal|solo)\s*\?\s*t\(\s*(['`])((?:\\.|(?!\1)[^\\])*)\1/gs;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(PICKED)) {
    const bad = builderWord(m[2]);
    check(!bad, `${relative(root, file)}:${lineOf(text, m.index!)}: one person reads "${bad}": ${m[2].slice(0, 90)}`);
  }
}

// 3. Strings shared with a team: no more than today in the pages one person uses.
const SHARED_MAX: Record<string, number> = {
  // Most are the team's branch of a `personal ? … : …` pick, or a word like "Approved" on an approval card.
  'web/agent/DraftLetter.tsx': 1,
  'web/agent/composer-menus.tsx': 1,
  'web/agent/parts.tsx': 4,
  'web/pages/admin/Branding.tsx': 4,
  'web/pages/admin/General.tsx': 1,
  'web/pages/admin/Identity.tsx': 1,
  'web/pages/admin/Integrations.tsx': 1,
  'web/pages/admin/Models.tsx': 2,
  'web/pages/admin/OutsideAgents.tsx': 9,
  'web/pages/admin/Overview.tsx': 9,
  'web/pages/admin/Parameters.tsx': 2,
  'web/pages/admin/People.tsx': 1,
  'web/pages/admin/Proactivity.tsx': 14,
  // The team's branch of "Hide details outside Sullam" (as Telegram's limit stands) and of the rule for chat apps:
  // they name the classes whose words stay back, as a team calls them.
  'web/pages/admin/Reach.tsx': 6,
  'web/pages/admin/Reading.tsx': 9,
  'web/pages/admin/Safety.tsx': 5,
  'web/pages/admin/SignInCards.tsx': 2,
  'web/pages/admin/Systems.tsx': 8,
  'web/pages/home/Briefing.tsx': 2,
  'web/pages/home/Chat.tsx': 2,
  'web/pages/home/Meeting.tsx': 1,
  'web/pages/library/DocPage.tsx': 2,
  'web/pages/routines/RoutineDetail.tsx': 1,
  'web/pages/routines/RoutinesList.tsx': 1,
  'web/pages/routines/Signoff.tsx': 1,
  'web/pages/skills/index.tsx': 2,
  'web/shell/Hero.tsx': 1,
  'web/shell/Presence.tsx': 5,
  // The team's branch of "delete for good": it says the record stays in the Ledger (moved here from Chat.tsx).
  'web/shell/chats.tsx': 1,
  'web/shell/Setup.tsx': 1,
  'web/shell/SignIn.tsx': 1,
};
const STRING = /\bt\(\s*(['`])((?:\\.|(?!\1)[^\\])*)\1/gs;
const counted = files.map((f) => relative(root, f)).filter((f) => /^web\/(pages\/(admin|home|skills|agent|routines|memory|library)|shell|agent)\//.test(f));
const counts: Record<string, number> = {};
for (const rel of counted) {
  const text = readFileSync(join(root, rel), 'utf8');
  const picked = new Set([...text.matchAll(PICKED)].map((m) => m.index! + m[0].indexOf('t(')));
  const n = [...text.matchAll(STRING)].filter((m) => !picked.has(m.index!) && builderWord(m[2])).length;
  if (n) counts[rel] = n;
}
if (process.argv.includes('--counts')) {
  console.log(JSON.stringify(counts, null, 2));
  process.exit(0);
}
for (const [rel, n] of Object.entries(counts)) check(n <= (SHARED_MAX[rel] ?? 0), `${rel}: ${n} shared strings name the machinery (at most ${SHARED_MAX[rel] ?? 0}); put the plain words in a \`personal ? t(…) : …\` branch`);
const lower = Object.entries(SHARED_MAX).filter(([rel, n]) => (counts[rel] || 0) < n);

// 4. No screen shows an Error's own words (stage 7A): failures go through web/lib/errors.ts (errorText,
//    toastError, LoadError), which keeps a written sentence and replaces anything technical.
const RAW = /\((?:e|err|error)\s+as\s+(?:Error|any)\)\??\.message|\b(?:e|err)\.message\b|toast\((?:e|err)\s*[,)]|String\((?:e|err)\)/;
for (const file of walk(join(root, 'web')).filter((f) => /\.tsx?$/.test(f))) {
  const rel = relative(root, file);
  if (rel === 'web/lib/errors.ts') continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => check(!RAW.test(line), `${rel}:${i + 1} shows an error's own message; use errorText or toastError (web/lib/errors.ts)`));
}

// 5. Every action the server writes to the activity record has a plain label (stage 8C, web/lib/ledger-labels.ts):
//    the machine name is shown only when a row is opened.
{
  const { actionLabel } = await import('../web/lib/ledger-labels.ts');
  const serverFiles = walk(join(root, 'server')).filter((f) => f.endsWith('.ts'));
  const names = new Set<string>();
  for (const f of serverFiles) for (const m of readFileSync(f, 'utf8').matchAll(/action: ["'`]([a-z_]+\.[a-z_.]+)["'`]/g)) names.add(m[1]);
  for (const n of names) check(actionLabel(n).en !== n, `the activity record has no plain label for "${n}"; add it to web/lib/ledger-labels.ts`);
}

if (errors.length) {
  console.error(`check-wording: ${errors.length} problem(s)\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-wording: all ${checks} checks passed${lower.length ? ` (lower SHARED_MAX for ${lower.map(([r]) => r).join(', ')})` : ''}`);
