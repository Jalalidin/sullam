// S8: how soon the agent's own brain says its first word when spoken to. The owner's Sullam reaches
// its model through the Claude command-line tool (server/providers/cli.ts), which today starts a new
// process for every answer. Compared: that, and one process kept open for the whole call.
// Uses the owner's signed-in plan: 3 one-shot answers per model and 4 turns in one session.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { median, report } from './common.mjs';

const SYSTEM = 'You are Sullam, talking out loud with the person who owns you. Answer in one short spoken sentence, no lists, no markdown.';
const PROMPTS = ["What's a good time for a team meeting on a Thursday?", 'Should I bring an umbrella if it might rain later?', 'Give me one tip for a calmer morning.', "What's a polite way to decline an invitation?"];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-brain-'));
const sys = path.join(dir, 'system.txt');
fs.writeFileSync(sys, SYSTEM, { mode: 0o600 });
const BASE = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--tools', '', '--system-prompt-file', sys, '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];

/** Lines of stream-json; resolves when `want` says the answer has started. */
function firstWords(child, t0) {
  return new Promise((resolve) => {
    let buf = '';
    let spawned = null;
    const onData = (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.type === 'system' && spawned === null) spawned = performance.now() - t0;
        const delta = ev.type === 'stream_event' && ev.event?.type === 'content_block_delta' && ev.event.delta?.type === 'text_delta';
        if (delta) {
          child.stdout.off('data', onData);
          resolve({ first: Math.round(performance.now() - t0), ready: spawned === null ? null : Math.round(spawned) });
          return;
        }
        if (ev.type === 'result') {
          child.stdout.off('data', onData);
          resolve({ first: null, ready: spawned === null ? null : Math.round(spawned), error: ev.is_error ? String(ev.result || '').slice(0, 120) : undefined });
          return;
        }
      }
    };
    child.stdout.on('data', onData);
  });
}

async function oneShot(model, prompt) {
  const t0 = performance.now();
  const child = spawn('claude', [...BASE, '--model', model], { stdio: ['pipe', 'pipe', 'ignore'], cwd: dir });
  child.stdout.setEncoding('utf8');
  child.stdin.end(prompt);
  const r = await firstWords(child, t0);
  await new Promise((res) => child.on('close', res));
  return r;
}

for (const model of ['claude-haiku-5-5', 'claude-sonnet-5-5']) {
  const firsts = [];
  for (const p of PROMPTS.slice(0, 3)) {
    const r = await oneShot(model, p);
    if (r.error) console.log('   ', model, r.error);
    if (r.first !== null) firsts.push(r.first);
  }
  const m = median(firsts);
  report('S8', `${model}, a new process per answer: first word (ms)`, m, m <= 2000, { runs: firsts.length, all: firsts });
}

// One process for the whole call: messages go in as stream-json, one per turn.
{
  const model = 'claude-haiku-5-5';
  const t0 = performance.now();
  const child = spawn('claude', [...BASE, '--input-format', 'stream-json', '--model', model], { stdio: ['pipe', 'pipe', 'ignore'], cwd: dir });
  child.stdout.setEncoding('utf8');
  const firsts = [];
  let startup = null;
  for (const [i, p] of PROMPTS.entries()) {
    const t = performance.now();
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: p }] } }) + '\n');
    const r = await firstWords(child, t);
    if (i === 0) startup = Math.round(performance.now() - t0);
    if (r.first !== null && i > 0) firsts.push(r.first);
    // Wait for this turn's end before the next one.
    await new Promise((res) => {
      let b = '';
      const on = (d) => {
        b += d;
        if (b.includes('"type":"result"')) {
          child.stdout.off('data', on);
          res();
        }
      };
      child.stdout.on('data', on);
    });
  }
  child.stdin.end();
  child.kill();
  const m = median(firsts);
  report('S8', `${model}, one process kept open for the call: first word, turns 2-4 (ms)`, m, m <= 2000, { firstTurnIncludingStartup: startup, all: firsts });
}
fs.rmSync(dir, { recursive: true, force: true });
