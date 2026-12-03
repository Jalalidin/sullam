#!/usr/bin/env node
// A stand-in for the Claude Code command-line tool, for scripts/speed-check.mts. It speaks the same
// stream-json lines, answers at once without any network, and writes what it was given to a log so the
// check can see which process got which message.
//   FAKE_CLAUDE_LOG   a file; one JSON line per process start and per message received
//   FAKE_CLAUDE_BOOT  milliseconds to wait before reading anything (a slow start), default 0
// What it answers depends on words in the message it got:
//   USE_TOOL   a tool call to probe_lookup, unless the message already holds a result
//   MAKE_UP    a tool call followed by a result it wrote itself (which Sullam must throw away)
//   THINK      some thinking first
//   SLOW       waits two seconds before answering
//   ask next   (questions to suggest) three lines, numbered, quoted and one repeated, to be cleaned
//   <person>   (a request to name the conversation) "Probe Question Title"
//   (pictures) image blocks in a message are counted in the log as pics
//   otherwise  "Answer N", N being how many messages this process has had
import fs from 'node:fs';

const args = process.argv.slice(2);
const log = (o) => process.env.FAKE_CLAUDE_LOG && fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ pid: process.pid, at: Date.now(), ...o }) + '\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (args[0] === 'auth') {
  out({ loggedIn: true, email: 'test@example.com', subscriptionType: 'pro' });
  process.exit(0);
}
if (args[0] === '--version') {
  process.stdout.write('9.9.9 (Claude Code)\n');
  process.exit(0);
}

const session = args.includes('--input-format');
const model = args[args.indexOf('--model') + 1];
const effort = args.includes('--effort') ? args[args.indexOf('--effort') + 1] : null;
const tools = args.includes('--tools') ? args[args.indexOf('--tools') + 1] : null;
const maxTurns = args.includes('--max-turns') ? args[args.indexOf('--max-turns') + 1] : null;
log({ ev: 'start', session, model, effort, tools, maxTurns });
let count = 0;

async function answer(full, pics = 0) {
  count++;
  log({ ev: 'msg', n: count, text: full, pics });
  // The app's instructions (which describe result blocks) are not part of what was asked.
  const text = full.replace(/<app-instructions>[\s\S]*?<\/app-instructions>/, '');
  if (/SLOW/.test(text)) await sleep(2000);
  const say = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
  if (/THINK/.test(text)) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Weighing it up.' } } });
  if (tools === 'WebSearch') {
    // A web search: the tool's own result (with the pages it found), then the JSON reply asked for.
    out({ type: 'user', message: { content: [{ type: 'tool_result', content: 'Web search results. Links: [{"title":"Probe page","url":"https://probe.example/a"}]' }] } });
    say(JSON.stringify({ summary: 'One page.', results: [{ title: 'Probe page', url: 'https://probe.example/a', snippet: 'What the probe page says.' }] }));
  } else if (/might they ask next/.test(text)) say('Follow-up questions:\n1. How long did it take?\n- "Who built it?"\nHow long did it take?\nWhat came before it?\nAnd a fourth?');
  else if (text.includes('<person>')) say('Probe Question Title');
  else if (/MAKE_UP/.test(text) && !/\[\[result/.test(text)) {
    say('Looking.[[action]]{"name":"probe_lookup","arguments":{"q":"x"}}[[/action]]');
    say('[[result name="probe_lookup"]]made up[[/result]] So the answer is made up.');
  } else if (/USE_TOOL/.test(text) && !/\[\[result/.test(text)) {
    say('Looking it up.');
    say('[[action]]{"name":"probe_lookup","arguments":{"q":"x"}}[[/action]]');
  } else {
    say('Answer ');
    say(String(count));
  }
  out({ type: 'result', is_error: false, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: count > 1 ? 80 : 0 } });
}

const boot = Number(process.env.FAKE_CLAUDE_BOOT || 0);
let buf = '';
let chain = sleep(boot);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  if (!session) return;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const text = (o.message?.content || []).map((c) => c.text || '').join('');
    const pics = (o.message?.content || []).filter((c) => c.type === 'image' && c.source?.type === 'base64' && c.source.data).length;
    chain = chain.then(() => answer(text, pics));
  }
});
process.stdin.on('end', () => {
  if (!session) chain = chain.then(() => answer(buf));
  chain.then(() => process.exit(0));
});
