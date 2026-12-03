// The talker for a call on this computer: one Claude process kept open for the whole call, so each
// answer starts in well under a second (a new process per answer takes about two; measured in
// docs/RESEARCH_NOTES.md §14). It talks; anything that needs the person's files, records, apps or an
// action goes to the agent with start_task, exactly as the realtime engines do.
//
// The command-line tool cannot be given Sullam's own tools, so the talker writes them as a marker at
// the end of its turn, `[[start_task: …]]`, `[[check_task]]` or `[[stop_task]]`. Markers are taken out
// before anything is spoken.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.ts';
import { uid } from '../../db.ts';
import { cleanEnv } from '../../providers/cli.ts';

export const TALKER_MODEL = 'claude-haiku-5-5';
export type TalkerTool = 'start_task' | 'check_task' | 'stop_task';

export const MARKERS = [
  '## Your tools in this call',
  'Your tools are written, not called. Say your one short line first, then put the tool on a line of its own at the very end of your turn:',
  '- `[[start_task: the whole request in their own words, with every detail]]`',
  '- `[[check_task]]`',
  '- `[[stop_task]]`',
  'The app reads the marker and never speaks it. Use at most one per turn, and nothing after it. You have no web search of your own here: for anything on the web, use start_task.',
].join('\n');

export interface Reply {
  /** Words to be spoken, markers already taken out. */
  text(delta: string): void;
  tool(name: TalkerTool, arg: string): void;
  /** The turn is over. `ok` is false when the talker failed or was stopped. */
  end(full: string, ok: boolean, error?: string): void;
}

interface Turn {
  text: string;
  reply: Reply;
  /** The person cut in: the rest of this answer is not wanted. */
  dropped: boolean;
  /** Text not yet passed on, held while it might be the start of a marker. */
  held: string;
  full: string;
  firstAt: number | null;
  timer?: ReturnType<typeof setTimeout>;
}

const TOOL = /^\[\[\s*(start_task|check_task|stop_task)\s*(?::\s*([\s\S]*?))?\s*\]\]$/;

export class Talker {
  private child: ChildProcess | null = null;
  private dir: string;
  private buf = '';
  private queue: Turn[] = [];
  private current: Turn | null = null;
  dead = false;
  /** How long each answer took to start, in ms, for the call's numbers. */
  readonly firsts: number[] = [];

  constructor(
    private bin: string,
    system: string,
    private model = TALKER_MODEL,
  ) {
    this.dir = path.join(config.dataDir, 'tmp', `talker-${uid()}`);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(this.dir, 'system.txt'), system, { mode: 0o600 });
  }

  start() {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--tools', '', '--system-prompt-file', path.join(this.dir, 'system.txt'), '--model', this.model, '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];
    const c = spawn(this.bin, args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], cwd: this.dir, windowsHide: true });
    this.child = c;
    let err = '';
    c.stdout!.setEncoding('utf8');
    c.stdout!.on('data', (d: string) => this.onData(d));
    c.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    c.stdin!.on('error', () => {});
    c.on('error', (e) => this.die(e.message));
    c.on('close', (code) => this.die(code ? `The talker stopped (exit ${code})${err ? `: ${err.trim().split('\n').pop()?.slice(0, 160)}` : ''}.` : 'The talker stopped.'));
  }

  /** One turn: what the person said, or news from the app. Answers come one turn at a time, in order. */
  ask(text: string, reply: Reply) {
    if (this.dead) return queueMicrotask(() => reply.end('', false, 'The talker is not running.'));
    this.queue.push({ text, reply, dropped: false, held: '', full: '', firstAt: null });
    this.next();
  }

  /** The person cut in: whatever is left of the current answer is thrown away (it still finishes). */
  drop() {
    if (this.current) this.current.dropped = true;
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }

  private next() {
    if (this.current || !this.queue.length || !this.child) return;
    const t = this.queue.shift()!;
    this.current = t;
    const sentAt = performance.now();
    (t as any).sentAt = sentAt;
    // A turn that never starts is a talker that has stopped working: it is not trusted with the next one.
    t.timer = setTimeout(() => this.stop('The talker did not answer.'), 20_000);
    this.child.stdin!.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t.text }] } }) + '\n');
  }

  private onData(d: string) {
    this.buf += d;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      const t = this.current;
      if (!t) continue;
      if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta' && ev.event.delta?.type === 'text_delta') {
        if (t.firstAt === null) {
          clearTimeout(t.timer);
          t.firstAt = performance.now();
          this.firsts.push(Math.round(t.firstAt - (t as any).sentAt));
        }
        this.take(t, String(ev.event.delta.text || ''));
      } else if (ev.type === 'result') this.finish(!ev.is_error, ev.is_error ? String(ev.result || 'The talker could not answer.').slice(0, 300) : undefined);
    }
  }

  /** Passes words on as they come, holding back anything that may be a marker until it closes. */
  private take(t: Turn, delta: string) {
    t.held += delta;
    for (;;) {
      const open = t.held.indexOf('[[');
      if (open < 0) {
        // A lone "[" at the end may be the first half of "[[".
        const keep = t.held.endsWith('[') ? 1 : 0;
        this.say(t, t.held.slice(0, t.held.length - keep));
        t.held = t.held.slice(t.held.length - keep);
        return;
      }
      if (open > 0) this.say(t, t.held.slice(0, open));
      t.held = t.held.slice(open);
      const close = t.held.indexOf(']]');
      if (close < 0) return;
      const marker = t.held.slice(0, close + 2);
      t.held = t.held.slice(close + 2);
      const m = marker.match(TOOL);
      if (m && !t.dropped) t.reply.tool(m[1] as TalkerTool, (m[2] || '').trim());
    }
  }

  private say(t: Turn, text: string) {
    if (!text) return;
    t.full += text;
    if (!t.dropped) t.reply.text(text);
  }

  private finish(ok: boolean, error?: string) {
    const t = this.current;
    if (!t) return;
    clearTimeout(t.timer);
    // Whatever was held back and never became a marker is ordinary speech.
    if (t.held && !t.held.startsWith('[[')) this.say(t, t.held);
    t.held = '';
    this.current = null;
    t.reply.end(t.full, ok, error);
    this.next();
  }

  private die(why: string) {
    if (this.dead) return;
    this.dead = true;
    this.child = null;
    if (this.current) this.finish(false, why);
    for (const t of this.queue.splice(0)) t.reply.end('', false, why);
    fs.rm(this.dir, { recursive: true, force: true }, () => {});
  }

  stop(why = 'Stopped.') {
    const c = this.child;
    this.die(why);
    try {
      c?.stdin?.end();
      c?.kill();
    } catch {
      /* already gone */
    }
  }
}
