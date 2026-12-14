// Builds the app without listening on a port: registers features, migrates, seeds an empty
// database and mounts routes. index.ts serves it; tests call boot() and use app.fetch().
import { app, api } from './app.ts';
import { checkConfig, config, rootDir } from './config.ts';
import { setupNeeded, setupCodeRequired, showSetupCode, signInWays, isDemo } from './signin.ts';
import fs from 'node:fs';
import path from 'node:path';
import { migrate, getSetting, pendingMigrations, registerMigration } from './db.ts';
import { backupBeforeUpdate, noteRestore, feature as backup } from './backup.ts';
import { checkSecretKey } from './key-check.ts';
import { pruneSessions } from './auth.ts';
import { refreshExamples, setFeatures, seedAll } from './lifecycle.ts';
import type { Feature } from './feature.ts';

import { feature as models } from './providers/index.ts';
import { feature as admin } from './admin/index.ts';
import { feature as modules } from './modules/index.ts';
import { feature as knowledge } from './kb/index.ts';
import { feature as agent } from './agent/index.ts';
import { feature as attachments } from './attachments/index.ts';
import { feature as skills } from './skills/index.ts';
import { feature as memory } from './memory/index.ts';
import { feature as desks } from './desks/index.ts';
import { feature as routines } from './routines/index.ts';
import { feature as proactive } from './proactive/index.ts';
import { feature as integrations } from './integrations/index.ts';
import { feature as agents } from './agents/index.ts';
import { feature as accounts } from './accounts/index.ts';
import { feature as imports } from './imports/index.ts';
import { feature as reviews } from './reviews/index.ts';
import { feature as connectors } from './connectors/index.ts';
import { feature as documents } from './documents/index.ts';
import { feature as voice } from './voice/index.ts';
import { feature as meetings } from './meetings/index.ts';
import { feature as web } from './web/index.ts';
import { feature as folders } from './folders/index.ts';
import { feature as mac } from './mac/index.ts';
import { feature as mail } from './mail/index.ts';
import { feature as create } from './create/index.ts';
import { feature as code } from './code/index.ts';
import { feature as projects } from './projects/index.ts';
import { feature as resident } from './resident/index.ts';
import { feature as phone } from './phone/index.ts';
import { feature as push } from './push/index.ts';
import { feature as usage } from './usage/index.ts';
import { feature as browser } from './browser/index.ts';

// Lookups that run on every request or every ledger page. Registered last, after every feature's tables.
registerMigration(
  '090_lookup_indexes',
  `
CREATE INDEX IF NOT EXISTS api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS ledger_actor ON ledger(actor);
CREATE INDEX IF NOT EXISTS ledger_desk ON ledger(desk_id);
CREATE INDEX IF NOT EXISTS approvals_job ON approvals(job_id);
CREATE INDEX IF NOT EXISTS questions_job ON questions(job_id);
CREATE INDEX IF NOT EXISTS record_files_by ON record_files(by);
`,
);

// A conversation loads its jobs, a desk page loads its jobs, and the bell lists the newest notifications.
registerMigration(
  '094_agent_lookup_indexes',
  `
CREATE INDEX IF NOT EXISTS jobs_thread ON jobs(thread_id);
CREATE INDEX IF NOT EXISTS jobs_desk ON jobs(desk_id, created_at);
CREATE INDEX IF NOT EXISTS notifications_recent ON notifications(user_id, created_at);
`,
);

// Opening a record reads its ledger entries by subject; its approvals and questions are found by step; a record
// list is read newest first (issues 24 and 575). Without these each was a scan that grew with the installation.
registerMigration(
  '329_record_page_indexes',
  `
CREATE INDEX IF NOT EXISTS ledger_subject ON ledger(subject, job_id);
CREATE INDEX IF NOT EXISTS approvals_step ON approvals(step_id);
CREATE INDEX IF NOT EXISTS questions_step ON questions(step_id);
CREATE INDEX IF NOT EXISTS records_list_updated ON records(module, entity, updated_at, id);
CREATE INDEX IF NOT EXISTS records_list_created ON records(module, entity, created_at, id);
`,
);

// The activity record is narrowed by dates (issue 498): a range is read by the time of each entry.
registerMigration(
  '331_ledger_at_index',
  `
CREATE INDEX IF NOT EXISTS ledger_at ON ledger(at);
`,
);

// Order matters for seeding: models → admin → modules → knowledge → agent → desks → routines → proactive.
export const features: Feature[] = [backup, models, admin, modules, knowledge, agent, attachments, skills, memory, desks, routines, proactive, integrations, agents, accounts, imports, reviews, connectors, documents, voice, meetings, web, folders, mac, mail, create, code, projects, resident, phone, push, usage, browser];
setFeatures(features);

let booted: Promise<typeof app> | null = null;

// How long each step of boot() took, in milliseconds: the desktop app puts them in its start-up timeline
// (desktop/logs.mjs) when the server says it listens.
const times: Record<string, number> = {};
/** The boot steps' durations so far (register, migrate, seed, start, ready, mount), in milliseconds. */
export const bootTimes = () => ({ ...times });

export function boot(opts: { quiet?: boolean } = {}) {
  booted ||= (async () => {
    // A setting Sullam cannot read stops it here, before anything is opened or changed (server/config.ts).
    checkConfig(!opts.quiet);
    let last = performance.now();
    const lap = (step: string) => {
      const t = performance.now();
      times[step] = Math.round(t - last);
      last = t;
    };
    for (const f of features) f.register?.(api);
    lap('register');
    // The secrets key must open what this data folder keeps; a wrong one stops here, before anything changes.
    const secretKey = checkSecretKey();
    if (!opts.quiet) console.log(`[sullam] secrets key: ${secretKey.source}`);
    for (const w of secretKey.warnings) console.warn(`[sullam] secrets key: ${w}`);
    // An update that changes the database is preceded by a backup of it (stage 6D).
    backupBeforeUpdate(pendingMigrations());
    migrate();
    secretKey.record();
    noteRestore();
    lap('migrate');
    // A data folder keeps the pack it was created with, unless the installation names one.
    const stored = getSetting<{ id?: string; dir?: string } | null>('pack', null);
    if (stored?.dir && !config.packExplicit) {
      const dir = path.resolve(rootDir, stored.dir);
      if (fs.existsSync(path.join(dir, 'pack.yaml'))) config.packDir = dir;
    }
    if (!stored) {
      if (!opts.quiet) console.log('[sullam] new data folder, loading pack', config.packDir);
      await seedAll();
    } else refreshExamples();
    const tenant = getSetting<{ name?: string; name_ar?: string } | null>('tenant', null);
    if (tenant?.name && !process.env.SULLAM_TENANT_NAME) Object.assign(config.tenant, { name: tenant.name, name_ar: tenant.name_ar || tenant.name });
    if (!opts.quiet) {
      if (setupNeeded()) {
        if (setupCodeRequired()) showSetupCode();
        else console.log('[sullam] not set up yet: open the app to create the first administrator');
      }
      if (isDemo() && !signInWays().personas && config.auth.mode === 'auto')
        console.log('[sullam] demonstration pack on a server other computers can reach: choosing a sample person is off. Set SULLAM_AUTH_MODE=demo to allow it.');
    }
    lap('seed');
    for (const f of features) await f.start?.();
    lap('start');
    for (const f of features) await f.ready?.();
    lap('ready');
    pruneSessions();
    setInterval(pruneSessions, 6 * 3600_000).unref();
    app.route('/api', api);
    for (const f of features) f.mountRoot?.(app);
    lap('mount');
    return app;
  })();
  return booted;
}

export { app, api };
