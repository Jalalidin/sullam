// A check that never ends, for runner-check.mts: it writes a few lines, starts a child of its own that also
// never ends (its process id goes to the file HANG_PID_FILE), and then waits forever on a timer.
//   HANG_IGNORE_TERM=1  both ignore the polite stop (SIGTERM), so only the forced one ends them
//   HANG_EXIT=N         ends at once with code N instead, leaving its child running
//   HANG_CHILD_PIPE=1   the child shares its output, so it holds the check's output open after the check ends
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const ignore = process.env.HANG_IGNORE_TERM === '1';
const keepAlive = `${ignore ? "process.on('SIGTERM', () => {});" : ''} setInterval(() => {}, 1000);`;
const child = spawn(process.execPath, ['-e', keepAlive], { stdio: process.env.HANG_CHILD_PIPE === '1' ? 'inherit' : 'ignore' });
fs.writeFileSync(process.env.HANG_PID_FILE, String(child.pid));
if (ignore) process.on('SIGTERM', () => console.log('asked to stop, staying'));
console.log('PASS  the first part ran');
console.log('waiting for an answer that never comes');
if (process.env.HANG_EXIT) process.exit(Number(process.env.HANG_EXIT));
setInterval(() => {}, 1000);
