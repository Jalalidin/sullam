// Running the Mac helper (desktop/mac-helper → desktop/bin/sullam-mac) and AppleScript for Notes (stage 11).
// One process per call: EventKit keeps the answer about access for a process's life, so a long-lived
// helper would not see a permission the person has just granted. Both run with a clean environment, and
// both can be stood in for in checks: SULLAM_MAC_HELPER and SULLAM_OSASCRIPT (a .mjs runs with this Node).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, rootDir } from '../config.ts';
import { cleanEnv } from '../providers/cli.ts';

export type MacKind = 'calendar' | 'reminders' | 'contacts' | 'notes' | 'mail';

export class MacError extends Error {
  constructor(
    /** not_determined | denied | restricted | write_only | not_found | read_only | timeout | app_not_running | bad_request | too_large | internal | unavailable */
    public code: string,
    public kind: string,
    message: string,
  ) {
    super(message);
  }
}

export const helperPath = () => process.env.SULLAM_MAC_HELPER || path.join(rootDir, 'desktop', 'bin', 'sullam-mac');
/** Calendar, Reminders and Contacts: in the Mac app with its helper built in, or where a stand-in is set. */
export const helperOn = () => !!process.env.SULLAM_MAC_HELPER || (process.platform === 'darwin' && config.desktop && fs.existsSync(helperPath()));
/** Notes (through AppleScript): in the Mac app, or where a stand-in is set. */
export const scriptOn = () => !!process.env.SULLAM_OSASCRIPT || (process.platform === 'darwin' && config.desktop);

/** The most an answer may hold, in characters. A longer one is stopped and reported as too large. */
const OUT_CAP = 2_000_000;
const TOO_LARGE = 'The answer from the Mac was too large to use. Ask for less at a time (fewer days, fewer items, or one note or message).';
/** The step's line for an answer that was too large (MacError 'too_large'), in both languages. */
export const TOO_LARGE_SUMMARY = { en: 'The answer from the Mac was too large', ar: 'كان ردّ الماك أكبر من أن يُستخدم' };

function runProgram(file: string, args: string[], input: string, timeoutMs: number): Promise<{ code: number | null; out: string; err: string; timedOut: boolean; tooLarge: boolean }> {
  const viaNode = file.endsWith('.mjs') || file.endsWith('.js');
  const child = spawn(viaNode ? process.execPath : file, viaNode ? [file, ...args] : args, { env: { ...cleanEnv(), ...(process.env.SULLAM_MAC_WORLD ? { SULLAM_MAC_WORLD: process.env.SULLAM_MAC_WORLD } : {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let tooLarge = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    // Decoded as one stream, not chunk by chunk: an Arabic letter is two bytes, and one split between two
    // reads of the pipe would otherwise come back as two replacement characters.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (tooLarge) return;
      if (out.length + d.length > OUT_CAP) {
        tooLarge = true;
        child.kill('SIGKILL');
      } else out += d;
    });
    child.stderr.on('data', (d: string) => (err.length < 20_000 ? (err += d) : null));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: err || e.message, timedOut, tooLarge });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, timedOut, tooLarge });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** One helper command: the answer's data, or a MacError with the helper's code. */
export async function mac<T = any>(cmd: string, req: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
  if (!helperOn()) throw new MacError('unavailable', '', 'This needs the Sullam app on a Mac.');
  const r = await runProgram(helperPath(), [cmd], JSON.stringify(req), timeoutMs);
  const kind = cmd.split('.')[0];
  if (r.tooLarge) throw new MacError('too_large', kind, TOO_LARGE);
  if (r.timedOut) throw new MacError('timeout', kind, 'The Mac did not answer in time. If macOS is asking something on the Mac’s screen, answer it there.');
  let j: any = null;
  try {
    j = JSON.parse(r.out.trim().split('\n').pop() || '');
  } catch {
    throw new MacError('internal', kind, `The Mac helper gave no answer${r.err ? `: ${r.err.trim().slice(0, 200)}` : '.'}`);
  }
  if (!j?.ok) throw new MacError(String(j?.code || 'internal'), String(j?.kind || kind), String(j?.message || 'The Mac helper failed.'));
  return j.data as T;
}

// ---- AppleScript (Notes, and from round 12 Mail) -------------------------------------------------------
const OSASCRIPT = () => process.env.SULLAM_OSASCRIPT || '/usr/bin/osascript';

/**
 * Runs one fixed script with the person's words as arguments (`on run argv`), never spliced into the
 * script's text. Each script starts with a marker line, `-- sullam:<name>`, that a stand-in reads.
 */
export async function osa(script: string, args: string[], kind: MacKind, timeoutMs = 25_000): Promise<string> {
  if (!scriptOn()) throw new MacError('unavailable', kind, 'This needs the Sullam app on a Mac.');
  const r = await runProgram(OSASCRIPT(), ['-', ...args.map((a) => String(a))], script, timeoutMs);
  if (r.tooLarge) throw new MacError('too_large', kind, TOO_LARGE);
  if (r.timedOut) throw new MacError('timeout', kind, 'The Mac did not answer in time. If macOS is asking something on the Mac’s screen, answer it there.');
  if (r.code !== 0) {
    const msg = r.err.trim();
    if (/-1743|not authori[sz]ed|not allowed to send/i.test(msg)) throw new MacError('denied', kind, 'macOS does not allow Sullam to use this app yet.');
    if (/-600|isn.t running|not running/i.test(msg)) throw new MacError('app_not_running', kind, 'The app is not open on the Mac.');
    if (/-1728|can.t get/i.test(msg)) throw new MacError('not_found', kind, 'That item was not found.');
    throw new MacError('internal', kind, msg.slice(0, 300) || 'The script failed.');
  }
  return r.out.replace(/\n$/, '');
}

/** Rows a script printed: one per line, fields split by a tab (scripts take tabs and line breaks out of values). */
export const rows = (text: string) => (text ? text.split('\n').filter(Boolean).map((l) => l.split('\t')) : []);
