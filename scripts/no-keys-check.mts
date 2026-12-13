// No key or token is committed: every file git tracks is read for strings shaped like a real provider key,
// access token or private key, and one found fails the run (CONTRIBUTING.md: never commit keys and tokens).
// The shapes are the long, exact ones the providers issue, so a short stand-in such as "sk-test" in a check
// is not one. A fixture that must look real goes on the ALLOWED list below, with the file it lives in.
// The finder is tried first on keys made up here, so a rule that stopped matching fails too.
// Usage: node --import tsx scripts/no-keys-check.mts [file ...]   (with files: only those are read)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label: string, ok: boolean, extra?: any) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
};

/** What a real key looks like, by who issues it. Each is long and exact enough that prose does not match. */
const SHAPES: { name: string; re: RegExp }[] = [
  { name: 'an Anthropic key', re: /\bsk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{80,}/g },
  { name: 'an OpenAI key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}/g },
  { name: 'an OpenAI key', re: /\bsk-proj-[A-Za-z0-9_-]{60,}/g },
  { name: 'a Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'a GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'a GitHub token', re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { name: 'an AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'a Slack token', re: /\bxox[abeprs]-[0-9A-Za-z-]{24,}/g },
  { name: 'a Telegram bot token', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { name: 'a Hugging Face token', re: /\bhf_[A-Za-z0-9]{34,}\b/g },
  { name: 'a Groq key', re: /\bgsk_[A-Za-z0-9]{48,}\b/g },
  { name: 'an xAI key', re: /\bxai-[A-Za-z0-9]{60,}\b/g },
  { name: 'a Stripe live key', re: /\b[sr]k_live_[0-9A-Za-z]{24,}\b/g },
  // The header alone is not a key (checks write stub key files): it counts with a body of real length after it.
  { name: 'a private key', re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----(?:[A-Za-z0-9+\/=\s]|\\[nr]){100,}/g },
];

/**
 * Fixtures that are shaped like a key on purpose: the file, and the exact text allowed in it. Keep this
 * short, and prefer a stand-in that is not key-shaped (or one put together from parts, as below).
 */
const ALLOWED: { file: string; text: string }[] = [];

interface Found {
  name: string;
  at: number;
  text: string;
}
function keysIn(text: string, file = ''): Found[] {
  const found: Found[] = [];
  for (const { name, re } of SHAPES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) if (!ALLOWED.some((a) => a.file === file && a.text === m[0])) found.push({ name, at: m.index!, text: m[0] });
  }
  return found.sort((a, b) => a.at - b.at);
}

// 1. The finder itself. The samples are put together from parts, so this file holds no key-shaped string.
{
  const fill = (n: number, from = 'Ab3dEf9hJk') => from.repeat(Math.ceil(n / from.length)).slice(0, n);
  const samples: [string, string][] = [
    ['an Anthropic key', 'sk-ant-' + 'api03-' + fill(95)],
    ['an OpenAI key', 'sk-' + fill(20) + 'T3Blbk' + 'FJ' + fill(20)],
    ['an OpenAI key', 'sk-' + 'proj-' + fill(80)],
    ['a Google API key', 'AI' + 'za' + fill(35)],
    ['a GitHub token', 'gh' + 'p_' + fill(36)],
    ['a GitHub token', 'github' + '_pat_' + fill(82)],
    ['an AWS access key', 'AK' + 'IA' + fill(16, 'Q7RT2ZX9KLMN4PWD')],
    ['a Slack token', 'xox' + 'b-' + fill(12, '0123456789') + '-' + fill(24)],
    ['a Telegram bot token', '123456789' + ':AA' + fill(33)],
    ['a Hugging Face token', 'hf' + '_' + fill(34)],
    ['a Groq key', 'gsk' + '_' + fill(52)],
    ['an xAI key', 'xai' + '-' + fill(80)],
    ['a Stripe live key', 'sk' + '_live_' + fill(24)],
    ['a private key', '-----BEGIN ' + 'RSA PRIVATE KEY-----' + '\\n' + fill(64) + '\\n' + fill(64)],
  ];
  for (const [name, key] of samples) {
    const got = keysIn(`const k = '${key}';\n`);
    check(`${name} in a file is found`, got.length >= 1 && got[0].name === name && got[0].text === key, got);
  }
  const plain = [
    "const key = 'sk-test';",
    "headers: { 'x-api-key': 'sk-ant-test-key' }",
    'ANTHROPIC_API_KEY=sk-ant-...',
    'export OPENAI_API_KEY=sk-your-key-here',
    'a bot token looks like 123456:ABC-DEF',
    'the public key begins -----BEGIN PUBLIC KEY-----',
    "put('.ssh/id_rsa', '-----BEGIN OPENSSH " + "PRIVATE KEY-----\\nSTUB\\n-----END OPENSSH PRIVATE KEY-----')",
    'sha512-' + fill(86) + '==',
  ].join('\n');
  check('short stand-ins, placeholders and public keys are not taken for keys', keysIn(plain).length === 0, keysIn(plain));
  const line = keysIn(`one\ntwo ${'gh' + 'p_' + fill(36)}\n`)[0];
  check('a find says where it is', line?.at === 8, line);
}

// 2. Every tracked file (or the files named on the command line).
const named = process.argv.slice(2);
const TEXT_LIMIT = 2 * 1024 * 1024;
// The lock file holds only package names, versions and hashes, and the hashes are long random text.
const SKIP = new Set(['package-lock.json']);
let files: string[];
if (named.length) files = named;
else {
  try {
    files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch (e: any) {
    files = [];
    check('the tracked files can be listed (git ls-files)', false, String(e?.message || e).slice(0, 200));
  }
}
let read = 0;
const hits: string[] = [];
for (const rel of files) {
  if (SKIP.has(rel)) continue;
  const abs = path.resolve(ROOT, rel);
  let buf: Buffer;
  try {
    if (fs.statSync(abs).size > TEXT_LIMIT) continue;
    buf = fs.readFileSync(abs);
  } catch {
    continue; // listed but not on disk (deleted and not yet committed)
  }
  if (buf.subarray(0, 8000).includes(0)) continue; // not text
  read++;
  const text = buf.toString('utf8');
  for (const f of keysIn(text, rel)) {
    const lineNo = text.slice(0, f.at).split('\n').length;
    // Never print the whole find: the log of a failing run is kept and may be public.
    hits.push(`${rel}:${lineNo} looks like ${f.name} (${f.text.slice(0, 8)}…, ${f.text.length} characters)`);
  }
}
if (!named.length) check('there are tracked files to read', read > 100, read);
check(`no key, token or private key in ${read} ${named.length ? 'named' : 'tracked'} files`, hits.length === 0, hits.slice(0, 20));
for (const h of hits.slice(0, 60)) console.log(`  - ${h}`);
if (hits.length) console.log('  If one is real: take it out of the file, and revoke it where it was issued, because the history keeps it.\n  If it is a fixture: use a stand-in that is not key-shaped, or add it to ALLOWED in scripts/no-keys-check.mts.');

console.log(failures ? `\n${failures} failed` : '\nNo key is committed.');
process.exit(failures ? 1 : 0);
