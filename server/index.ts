// Sullam server entry. One process serves the web app, the API, live events and the MCP endpoint.
// First, before anything below opens the data folder: one Sullam per data folder (server/data-lock.ts, #467).
import './data-lock.ts';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { boot, bootTimes } from './boot.ts';
import { toApp } from './parent.ts';
import { ConfigError, config, publicUrlWarnings, rootDir, settingsLine } from './config.ts';
import { db, now } from './db.ts';
import { RESTART_CODE, onRestart } from './backup.ts';
import { onUncaughtException, onUnhandledRejection, stopIfDamagedDb } from './crash.ts';
import { KEY_MISMATCH_CODE, SecretKeyMismatch } from './key-check.ts';
import { killAllLocal, runningLocal } from './agents/acpClient.ts';
import { stopAllKept } from './mac/running.ts';
import { stopModelHelpers } from './kb/modelHost.ts';
import { stopEngine as stopRoutines } from './routines/engine.ts';
import { stopEngine as stopProactive } from './proactive/engine.ts';

async function main() {
  const app = await boot();
  const webDir = path.join(rootDir, 'dist', 'web');
  if (fs.existsSync(webDir)) {
    // File names under /assets carry a content hash, so browsers may keep them for a year.
    // The build writes .br and .gz copies next to each file; the smallest one the browser accepts is sent.
    app.use(
      '/*',
      serveStatic({
        root: path.relative(process.cwd(), webDir),
        precompressed: true,
        onFound: (p, c) => c.header('cache-control', p.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
      }),
    );
    const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
    app.get('*', (c) => c.html(indexHtml));
  } else {
    app.get('/', (c) => c.text('Sullam API is running. Build the web app with `npm run build`, or use `npm run dev`.'));
  }
  const server = serve({ fetch: app.fetch, port: config.server.port, hostname: config.server.host }, (info) => {
    console.log(`[sullam] ${config.tenant.name} · http://${config.server.host}:${info.port} · ${now()}`);
    console.log(`[sullam] ${settingsLine()}`);
    for (const w of publicUrlWarnings(config.server)) console.warn(`[sullam] warning: ${w}`);
    // Inside the desktop app: it opens the window on Sullam at this word, instead of asking until it answers.
    toApp({ t: 'listening', port: info.port, boot: bootTimes() });
  });

  // docker stop, systemd and Ctrl-C send a signal, and Node then exits without running 'exit'
  // handlers: local agents (their own process groups) would be left running. Stop in order instead.
  let closing = false;
  const shutdown = async (signal: string, code = 0) => {
    if (closing) return;
    closing = true;
    console.log(`[sullam] ${signal}: stopping`);
    server.close();
    (server as any).closeAllConnections?.(); // live-event streams never end on their own
    stopRoutines();
    stopProactive();
    stopModelHelpers();
    killAllLocal();
    stopAllKept(); // commands kept running (stage 17): their groups, and anything carrying their mark
    for (let i = 0; i < 20 && runningLocal() > 0; i++) await new Promise((r) => setTimeout(r, 100));
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      /* closing anyway */
    }
    db.close();
    process.exit(code); // 'exit' handlers SIGKILL anything still running
  };
  // One failed background task (a model call, a routine step, a file read) must not take the whole
  // server down for everyone. It is logged and the server keeps answering. Nothing can be served without
  // the port or a sound data file: those stop (server/crash.ts).
  process.on('unhandledRejection', onUnhandledRejection);
  process.on('uncaughtException', onUncaughtException);
  // Keep the write-ahead file small: fold it back into the data file every half hour and on stop.
  const tidy = setInterval(() => {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;');
    } catch {
      /* busy: the next round does it */
    }
  }, 30 * 60_000);
  tidy.unref();
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  // A restore from Settings (server/backup.ts): stop cleanly with the code that asks to be started again.
  onRestart(() => void shutdown('restore', RESTART_CODE));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  // A setting that cannot be read: the message names each one, and a stack trace would only bury it.
  if (e instanceof ConfigError) {
    process.stderr.write(`[sullam] ${e.message}\n`, () => process.exit(1));
    return;
  }
  if (e instanceof SecretKeyMismatch) {
    // A wrong secrets key is a setting to fix, not a crash: its message alone says which, and its own exit code
    // lets the desktop app say so in its window. The exit waits for the write, which on a pipe (the desktop
    // app's server.log) may finish later.
    process.stderr.write(`[sullam] ${e.message}\n`, () => process.exit(KEY_MISMATCH_CODE));
    return;
  }
  if (!stopIfDamagedDb(e, 'start')) console.error(e);
  process.exit(1);
});
