// Starts one check for the runner (run-checks.mts) and gives it a time limit. A check that hangs (an await that
// never settles while a server or a timer stays open) would otherwise keep its lane waiting until CI cancels
// the whole job, and nothing would say which check it was. When the limit runs out, the check and everything
// it started are stopped: first asked (SIGTERM), then made to (SIGKILL), and the run goes on with the check
// counted as failed. Kept apart from run-checks.mts so runner-check.mts can try it on a check that never ends.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';

export interface Ran {
  /** Exit code; null when the check was stopped by a signal (as on a timeout). */
  code: number | null;
  /** Everything it wrote, standard output and errors together, in order. */
  out: string;
  ms: number;
  /** It ran past its limit and was stopped. */
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Milliseconds before the check is stopped; 0 for no limit. */
  limitMs: number;
  /** Between asking it to stop and making it stop. */
  graceMs?: number;
}

const onWindows = process.platform === 'win32';

/** What a check reported: its PASS lines, its SKIP lines (each saying why), its FAIL lines. */
export interface Tally {
  pass: number;
  skips: string[];
  fails: string[];
}
export function tally(out: string): Tally {
  const lines = out.split('\n');
  return {
    pass: lines.filter((l) => /^PASS\b/.test(l)).length,
    skips: lines.filter((l) => /^SKIP\b/.test(l)).map((l) => l.slice(0, 400)),
    fails: lines.filter((l) => /^FAIL\b/.test(l)).map((l) => l.slice(0, 400)),
  };
}
/**
 * The number of checks a script was expected to report (scripts/check-counts.json) when it reported fewer and
 * printed no SKIP line saying why; undefined when all is well. More is fine. The same script on another clock
 * (resident-check@Dubai) has its script's number.
 */
export function shortOf(name: string, t: Tally, floors: Record<string, number>): number | undefined {
  const f = floors[name.split('@')[0]];
  return f !== undefined && !t.skips.length && t.pass + t.fails.length < f ? f : undefined;
}
/** The checks running now, so they can be stopped if the runner itself is stopped. */
const running = new Set<ChildProcess>();

/**
 * Stops a check and every process it started. Each check is started as the head of its own process group
 * (see runChild), so one signal to the group reaches its servers, stand-ins and their children too. On
 * Windows, taskkill /T does the same for the tree.
 */
export function stopTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (child.pid === undefined) return;
  try {
    if (onWindows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])], { stdio: 'ignore' });
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

/** Stops every check still running: for the runner's own exit, since a check in its own group no longer gets Ctrl-C. */
export function stopAll() {
  for (const child of running) stopTree(child, 'SIGKILL');
  running.clear();
}

export function runChild(args: string[], o: RunOptions): Promise<Ran> {
  const t0 = Date.now();
  const grace = o.graceMs ?? 5000;
  return new Promise((resolve) => {
    // detached puts the check in its own process group on macOS and Linux, so stopTree can reach all of it.
    // On Windows it would open a console window instead, and taskkill /T needs no group.
    const child = spawn(process.execPath, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: !onWindows });
    running.add(child);
    let out = '';
    // Read as UTF-8 across reads: a letter whose bytes land in two reads would otherwise become U+FFFD (#570).
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => (out += d));
    child.stderr!.on('data', (d: string) => (out += d));
    let timedOut = false;
    let ended = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const end = (code: number | null) => {
      if (ended) return;
      ended = true;
      for (const t of timers) clearTimeout(t);
      running.delete(child);
      resolve({ code, out, ms: Date.now() - t0, timedOut });
    };
    if (o.limitMs > 0)
      timers.push(
        setTimeout(() => {
          timedOut = true;
          stopTree(child, 'SIGTERM');
          timers.push(
            setTimeout(() => {
              stopTree(child, 'SIGKILL');
              // A process that left the group can still hold the output open, so close is not waited for long.
              timers.push(
                setTimeout(() => {
                  child.stdout!.destroy();
                  child.stderr!.destroy();
                  end(null);
                }, 2000),
              );
            }, grace),
          );
        }, o.limitMs),
      );
    child.on('error', (e) => {
      out += `\n${e.message}\n`;
      end(null);
    });
    // A check can end while something it started still holds its output open, and close waits for every
    // holder. So its group is stopped as soon as the check itself exits: the pipes then close, and close
    // reports the check's own exit code instead of a timeout.
    child.on('exit', () => {
      if (!onWindows) stopTree(child, 'SIGKILL');
    });
    child.on('close', (code) => {
      // Whatever the check started and left behind goes with it, so nothing outlives the run. On Windows the
      // tree can no longer be found once its head has ended, so there this is done only for a timeout.
      if (!onWindows || timedOut) stopTree(child, 'SIGKILL');
      end(code);
    });
  });
}
