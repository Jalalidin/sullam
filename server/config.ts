// Runtime configuration. Everything a client changes per installation lives in
// sullam.config.yaml (or SULLAM_* environment variables), never in code.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export type DataClass = 'public' | 'internal' | 'confidential' | 'secret';
export const DATA_CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];
export const classRank = (c: DataClass | string | undefined) => Math.max(0, DATA_CLASSES.indexOf((c || 'internal') as DataClass));

export interface SullamConfig {
  tenant: { id: string; name: string; name_ar?: string };
  server: { port: number; host: string; publicUrl: string };
  dataDir: string;
  packDir: string;
  /** True when the installation names its pack (environment or config file); otherwise the pack this data folder was created with is used. */
  packExplicit: boolean;
  modelsDir: string;
  auth: {
    // auto (default): email and password for accounts created here, plus single sign-on once it is set up;
    //   a demonstration pack also lets people choose a sample person, but only on this computer.
    // password: email and password (and single sign-on). oidc: single sign-on only.
    // demo: choose a sample person, no password. both: sample people plus single sign-on.
    mode: 'auto' | 'password' | 'demo' | 'oidc' | 'both';
  };
  // Optional model connections created on first start (keys can also come from env).
  bootstrapModels: boolean;
  // Where outbound calls may go. 'open' allows any configured endpoint; 'local-only' blocks
  // everything except loopback and private network addresses (air-gapped installs).
  egress: 'open' | 'local-only';
  // How much initiative Sullam may take here. Admins choose within these limits; they cannot exceed them.
  proactivity: {
    // off: Sullam only answers and runs what people hand it. suggest: it watches and proposes, a person
    // says yes to every step. autonomous: it may draft on its own, up to the cap.
    mode: 'off' | 'suggest' | 'autonomous';
    // The most Sullam may do on its own in autonomous mode. 'draft' never sends or changes a record.
    cap: 'suggest' | 'draft';
    capNote: { en: string; ar: string };
    // Whether Sullam may learn from people's edits and answers (lessons and tuning suggestions).
    selfImprove: boolean;
  };
  // How the agent loop spends model tokens. tokenSaver trims old tool results and history and asks
  // vendors to cache the stable prefix; switch it off only to measure the difference.
  // maxJobsPerPerson caps how many jobs one person can have working at once (0 = no cap); routines
  // and jobs waiting for a person's answer do not count.
  // taskTurns is the turn budget of a task handed to the agent to finish on its own (never below maxTurns).
  // actTurns is the budget of work at the person's own "Act and report" (server/agent/level.ts; never below either).
  // loopGuard: a step repeated three times running (or two steps taken in turn) is not run again, and an action
  // already done in the job is not done twice (harness.ts, answerCalls). Off only to test the watchdog behind it.
  // eventLog: what the model was shown is kept as an append-only log (server/agent/transcript.ts) and a
  // restart reads it back; off, the whole view is saved after every step as before. keepTranscripts: after
  // a job ends, keep the full log for all work, for work up to Internal (Confidential and above keep an
  // outline), or none.
  // compactAt: share of the model's window at which long work makes room (old results shortened, then the
  // middle steps summarised); 0 turns it off. flushBeforeCompact: an agent's own work gets one turn to save
  // notes before its earlier steps are summarised.
  /** Questions to ask next under the newest answer, from the account's small model (stage 7C); each person can turn them off. */
  followUps: boolean;
  /**
   * Calls out of the box: the open-source voice for calls is fetched by itself, a minute after the start,
   * when it is missing (about 583 MB, once, into the data folder). On by default for the desktop app, off
   * for a server install; Settings → Voice changes it. `minFreeGb`: never when the disk has less free.
   */
  voiceFetch: { auto: boolean; delayMs: number; minFreeGb: number };
  agentLoop: { tokenSaver: boolean; maxJobsPerPerson: number; maxModelCalls: number; maxTurns: number; taskTurns: number; actTurns: number; waitDays: number; loopGuard: boolean; eventLog: boolean; keepTranscripts: 'all' | 'internal' | 'none'; compactAt: number; flushBeforeCompact: boolean; helpers: number; toolTiers: 'off' | 'tail' | 'full'; actCeiling: 'draft' | 'act' | null };
  // Outside agents. Local agents (programs on this server that speak the Agent Client Protocol) are
  // declared here by IT only; admins can switch them on and set limits but never change the command.
  agents: { allowLocal: boolean; local: LocalAgentDecl[] };
  // Memory (stage 4A): when the notes do not all fit, bring those that mean the same as the request.
  memory: { byMeaning: boolean };
  /**
   * Connectors: the official MCP library drives them (stage 5B); false keeps the hand-written client.
   * `local`: connectors that run a command on this computer, true or false; null when neither SULLAM_MCP_LOCAL
   * nor mcp.local says, and then only the desktop app allows them (server/integrations/mcpClient.ts). Once
   * SULLAM_MCP_LOCAL is set, only it decides: a value other than 1 or 0 gives null, never the file's value.
   */
  mcp: { sdk: boolean; readonly local: boolean | null };
  // The lists below, the embedding model and the reading switches are read again each time they are asked
  // for, so the environment can change while the server runs (the checks do). The environment wins over the
  // file, as everywhere else; empty or missing in both means the same as before they could be set in the file.
  /** Hosts allowed even with local-only egress; also the only way to allow a metadata address (SULLAM_EGRESS_ALLOW). */
  readonly egressAllow: string[];
  /** Hosts personal model accounts may use although they are not public https addresses (SULLAM_PERSONAL_HOSTS). */
  readonly personalHosts: string[];
  /** Internal hosts pasted links may open (SULLAM_LINK_ALLOW). */
  readonly linkAllow: string[];
  /** Sites allowed to show Sullam in a panel inside their own pages (SULLAM_EMBED_ORIGINS). */
  readonly embedOrigins: string[];
  /** Proxies in front of Sullam whose X-Forwarded-For is believed (SULLAM_TRUSTED_PROXIES): addresses, or "loopback". */
  readonly trustedProxies: string[];
  /** Pins one text embedding model (SULLAM_EMBED_MODEL); null: the first one found. */
  readonly embedModel: string | null;
  /** Text recognition or speech-to-text switched off regardless of Admin (SULLAM_OCR=off, SULLAM_SPEECH=off). */
  reading: { readonly ocrOff: boolean; readonly speechOff: boolean };
  /** Ceiling for any one upload, in MB (SULLAM_MAX_UPLOAD_MB): any number 0 or more, fractions too. Anything else gives 200 and a warning. Each upload route has its own smaller limit, which this lowers but never raises (server/app.ts). */
  maxUploadMb: number;
  /** Largest ChatGPT or Claude export one chat import reads, in MB, the unzipped conversations file included (SULLAM_MAX_CHAT_IMPORT_MB): same rules as maxUploadMb; 50 unless set. */
  maxChatImportMb: number;
  /** Backups of the data folder (stage 6D): daily and before an update, `keep` kept. */
  backups: { on: boolean; keep: number };
  // True when the Sullam desktop app started this server for one person on their own computer.
  // Only then may people use their own ChatGPT plan, and the AI tools installed on the computer are offered.
  desktop: boolean;
  // Sample data in a pack with demo.anchor moves with today ('follow'), or keeps its written dates ('fixed').
  demoDates: 'follow' | 'fixed';
  /** Office clock (SULLAM_TIMEZONE, or timezone in the file). Null: the computer's zone, and TZ when one is set. */
  timezone: string | null;
}

export interface LocalAgentDecl {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  description: string;
  /** What the person runs once to sign the tool in, shown when it answers "not signed in". */
  signIn?: string;
  /** Found on this computer by the desktop app rather than declared by IT. */
  thisComputer?: boolean;
  /**
   * Started through npx from a pinned package that is not on the computer yet: npx downloads it the
   * first time. Sullam runs it only after an admin agreed to that exact package and version.
   */
  download?: { package: string; version: string };
}

// fileURLToPath decodes %20, so an install folder with spaces in its name still works.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const rootDir = ROOT;
// Sullam's own version, read from package.json: what the health check, About and connected tools report.
export const APP_VERSION: string = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

// ---- what was wrong with the settings ------------------------------------------------------------
/**
 * Settings Sullam does not start with (checkConfig, at the start of boot): a safety setting with a value it
 * does not know, a config file that SULLAM_CONFIG names but that is not there, or a file it cannot read.
 * Before, each of these ran on a default, and for several settings that was the most open one.
 */
export const configProblems: string[] = [];
/** Settings it starts with all the same, said at start: a key it does not read, an unknown value for a setting that is not a safety one. */
export const configWarnings: string[] = [];
/** The config file read, or null when there was none (defaults and the environment only). */
export let configFileRead: string | null = null;

function loadFile(): Partial<any> {
  const named = process.env.SULLAM_CONFIG;
  const file = named || path.join(ROOT, 'sullam.config.yaml');
  if (!fs.existsSync(file)) {
    // Without SULLAM_CONFIG a missing file is the normal case. Named and missing is a typing slip in the path.
    if (named) configProblems.push(`SULLAM_CONFIG points at ${file}, which does not exist.`);
    return {};
  }
  let parsed: any;
  try {
    parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (e: any) {
    const at = e?.linePos?.[0];
    const why = String(e?.message || e).split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
    configProblems.push(`The config file ${file} could not be read${at ? ` (line ${at.line}, column ${at.col})` : ''}: ${why}`);
    return {};
  }
  if (parsed == null) return ((configFileRead = file), {});
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    configProblems.push(`The config file ${file} holds no settings: each line should be a name and a value, as in sullam.config.example.yaml.`);
    return {};
  }
  configFileRead = file;
  return parsed;
}

const raw = loadFile();
const env = process.env;
/** A setting's value as written, compared without regard to case, spaces around it, or _ for - (local_only is local-only). */
const fold = (v: string) => v.trim().toLowerCase().replace(/[\s_]+/g, '-');
/**
 * A setting with a fixed set of values, from the environment or else the file. A safety setting given a value
 * that is none of them stops the start (configProblems), naming the setting and the values it takes: falling back
 * would have run SULLAM_EGRESS=localonly with the outside connection open. Any other setting warns and uses its
 * default. Not given (or given empty) is the default, as before.
 */
function choice<T extends string, F extends T | null>(envKey: string, fileKey: string, fileValue: any, allowed: readonly T[], fallback: F, safety: boolean): T | F {
  const fromEnv = given(env[envKey]);
  const v = fromEnv ? env[envKey] : fileValue;
  if (!given(v)) return fallback;
  const hit = ['string', 'number', 'boolean'].includes(typeof v) ? allowed.find((a) => a === fold(String(v))) : undefined;
  if (hit) return hit;
  const where = fromEnv ? envKey : `${fileKey} in the config file`;
  const shown = typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
  if (safety) configProblems.push(`${where} is ${shown}, which is not one of: ${allowed.join(', ')}. A safety setting is not guessed at: Sullam starts once it is one of these.`);
  else configWarnings.push(`${where} is ${shown}, which is not one of: ${allowed.join(', ')}; using ${fallback ?? 'the default'}.`);
  return fallback;
}
const count = (v: any, fallback: number) => (v != null && v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
const flag = (envValue: string | undefined, fileValue: any, fallback: boolean) =>
  envValue != null && envValue !== '' ? !/^(0|false|no|off)$/i.test(envValue) : typeof fileValue === 'boolean' ? fileValue : fallback;
const given = (v: any) => v != null && v !== '';
/**
 * A size from the environment or, when the environment does not set it, from the file: any number 0 or more,
 * fractions included (0.5, 12.5), written as a number or as text. Anything else that is given (200MB, -5, true,
 * a list) logs one warning naming the setting and gives the fallback; a bad value in the environment does not
 * fall back to the file.
 */
const sizeOrWarn = (envKey: string, fileKey: string, fileValue: any, fallback: number) => {
  const fromEnv = given(env[envKey]);
  const v = fromEnv ? env[envKey] : fileValue;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (Number.isFinite(n) && n >= 0) return n;
  const shown = typeof v === 'string' ? `"${v}"` : typeof v === 'number' ? String(v) : JSON.stringify(v);
  if (given(v)) console.warn(`[sullam] warning: ${fromEnv ? envKey : `${fileKey} in the config file`} is ${shown}, which is not a number of 0 or more; using ${fallback}.`);
  return fallback;
};
/**
 * A list from the environment (comma-separated) or, when the environment does not set it, from the file (a
 * YAML list, or one comma-separated line). An item of a YAML list is split on commas too, so ["a, b"] reads
 * as a and b. Items are trimmed and empty ones dropped; anything else in the file gives an empty list, the
 * same as leaving it out.
 */
const list = (envValue: string | undefined, fileValue: any): string[] => {
  const items = given(envValue) ? String(envValue).split(',') : Array.isArray(fileValue) ? fileValue.filter((x) => typeof x === 'string' || typeof x === 'number').flatMap((x) => String(x).split(',')) : typeof fileValue === 'string' ? fileValue.split(',') : [];
  return items.map((x) => x.trim()).filter(Boolean);
};
/** A text from the environment or else the file; null when neither gives one. */
const text = (envValue: string | undefined, fileValue: any): string | null => (given(envValue) ? String(envValue) : typeof fileValue === 'string' && fileValue.trim() ? fileValue.trim() : null);
/** An IANA time zone from the environment or else the file. A bad value warns and counts as unset (the computer's zone). A bad environment value does not fall through to the file. */
function timeZone(envKey: string, fileValue: any): string | null {
  const fromEnv = given(env[envKey]);
  const v = fromEnv ? env[envKey] : fileValue;
  if (!given(v)) return null;
  const name = String(v).trim();
  try {
    Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch {
    const where = fromEnv ? envKey : 'timezone in the config file';
    configWarnings.push(`${where} is "${name}", which is not a time zone. Use one like Asia/Dubai. The computer's own zone is used.`);
    return null;
  }
}
/** An engine switched off: the environment says "off", or (when it says nothing) the file says off or false. */
const switchedOff = (envValue: string | undefined, fileValue: any) => (given(envValue) ? envValue === 'off' : fileValue === 'off' || fileValue === false);

// The port Sullam listens on. PORT wins over SULLAM_PORT (platforms and the desktop app set PORT), and the
// address built below uses this same value, so the two always agree.
const port = Number(env.PORT || env.SULLAM_PORT || raw.server?.port || 4310);

export const config: SullamConfig = {
  tenant: {
    id: env.SULLAM_TENANT_ID || raw.tenant?.id || 'demo',
    name: env.SULLAM_TENANT_NAME || raw.tenant?.name || 'Your organisation',
    name_ar: raw.tenant?.name_ar || 'مؤسستك',
  },
  server: {
    port,
    host: env.SULLAM_HOST || raw.server?.host || '127.0.0.1',
    publicUrl: env.SULLAM_PUBLIC_URL || raw.server?.publicUrl || `http://localhost:${port}`,
  },
  dataDir: path.resolve(ROOT, env.SULLAM_DATA_DIR || raw.dataDir || 'data'),
  packDir: path.resolve(ROOT, env.SULLAM_PACK_DIR || raw.packDir || 'packs/starter'),
  packExplicit: !!(env.SULLAM_PACK_DIR || raw.packDir),
  modelsDir: path.resolve(ROOT, env.SULLAM_MODELS_DIR || raw.modelsDir || 'models'),
  auth: { mode: choice('SULLAM_AUTH_MODE', 'auth.mode', raw.auth?.mode, ['auto', 'password', 'demo', 'oidc', 'both'], 'auto', true) },
  bootstrapModels: raw.bootstrapModels !== false,
  egress: choice('SULLAM_EGRESS', 'egress', raw.egress, ['open', 'local-only'], 'open', true),
  proactivity: {
    mode: choice('SULLAM_PROACTIVITY', 'proactivity.mode', raw.proactivity?.mode, ['off', 'suggest', 'autonomous'], 'autonomous', true),
    cap: choice('SULLAM_PROACTIVITY_CAP', 'proactivity.cap', raw.proactivity?.cap, ['suggest', 'draft'], 'draft', true),
    capNote: {
      en: raw.proactivity?.capNote?.en || 'Sending on its own is off for this installation; a person sends',
      ar: raw.proactivity?.capNote?.ar || 'الإرسال التلقائي متوقف في هذا التثبيت؛ يرسل شخص',
    },
    selfImprove: flag(env.SULLAM_SELF_IMPROVE, raw.proactivity?.selfImprove, true),
  },
  followUps: flag(env.SULLAM_FOLLOW_UPS, raw.followUps, true),
  voiceFetch: {
    auto: flag(env.SULLAM_VOICE_AUTO_FETCH, raw.voiceFetch?.auto, flag(env.SULLAM_DESKTOP, undefined, false)),
    delayMs: count(env.SULLAM_VOICE_FETCH_DELAY_MS ?? raw.voiceFetch?.delayMs, 60_000),
    minFreeGb: Number(env.SULLAM_VOICE_MIN_FREE_GB ?? raw.voiceFetch?.minFreeGb ?? 2) || 2,
  },
  agentLoop: {
    tokenSaver: flag(env.SULLAM_TOKEN_SAVER, raw.agentLoop?.tokenSaver, true),
    maxJobsPerPerson: count(env.SULLAM_MAX_JOBS_PER_PERSON ?? raw.agentLoop?.maxJobsPerPerson, 3),
    maxModelCalls: count(env.SULLAM_MAX_MODEL_CALLS ?? raw.agentLoop?.maxModelCalls, 8),
    // 20: enough for work with tools (search, read, compare, write) to finish in one go; "Continue" covers the rest.
    maxTurns: Math.min(40, Math.max(2, count(env.SULLAM_MAX_TURNS ?? raw.agentLoop?.maxTurns, 20))),
    taskTurns: Math.min(120, Math.max(4, count(env.SULLAM_TASK_TURNS ?? raw.agentLoop?.taskTurns, 30))),
    // Work at the person's own "Act and report": real tasks on websites take many small steps.
    actTurns: Math.min(200, Math.max(4, count(env.SULLAM_ACT_TURNS ?? raw.agentLoop?.actTurns, 80))),
    waitDays: count(env.SULLAM_WAIT_DAYS ?? raw.agentLoop?.waitDays, 14),
    loopGuard: flag(env.SULLAM_LOOP_GUARD, raw.agentLoop?.loopGuard, true),
    eventLog: flag(env.SULLAM_EVENT_LOG, raw.agentLoop?.eventLog, true),
    keepTranscripts: choice('SULLAM_KEEP_TRANSCRIPTS', 'agentLoop.keepTranscripts', raw.agentLoop?.keepTranscripts, ['all', 'internal', 'none'], 'internal', true),
    compactAt: Math.min(0.8, Math.max(0, Number(env.SULLAM_COMPACT_AT ?? raw.agentLoop?.compactAt ?? 0.5) || 0)),
    flushBeforeCompact: flag(env.SULLAM_FLUSH_BEFORE_COMPACT, raw.agentLoop?.flushBeforeCompact, true),
    // Helpers that work side by side on independent parts of one request (stage 3C): how many at once. 0 switches them off.
    helpers: Math.min(6, count(env.SULLAM_HELPERS ?? raw.agentLoop?.helpers, 3)),
    // Two tiers of tools (stage 6F): 'tail' lists the browser, agent management, scheduling, proposals,
    // connectors and outside agents one line each; 'full' lists everything outside a short core set.
    toolTiers: choice('SULLAM_TOOL_TIERS', 'agentLoop.toolTiers', raw.agentLoop?.toolTiers, ['off', 'tail', 'full'], 'full', false),
    // The most a person's own level may be (server/agent/level.ts): 'act' lets them choose "Act and report" for
    // their own chats and tasks, 'draft' never. Left out: a personal workspace may, a team's may not.
    actCeiling: choice('SULLAM_ACT_CEILING', 'agentLoop.actCeiling', raw.agentLoop?.actCeiling, ['draft', 'act'] as const, null, true),
  },
  agents: {
    allowLocal: flag(env.SULLAM_LOCAL_AGENTS, raw.agents?.allowLocal, true),
    local: localAgents(raw.agents?.local),
  },
  memory: {
    byMeaning: flag(env.SULLAM_MEMORY_BY_MEANING, raw.memory?.byMeaning, true),
  },
  mcp: {
    sdk: flag(env.SULLAM_MCP_SDK, raw.mcp?.sdk, true),
    // Once SULLAM_MCP_LOCAL is set it decides and the file is not read: "1" allows, "0" refuses, and any other
    // value leaves it to the desktop app, as before. Only when it is not set does mcp.local (true or false) decide.
    get local() {
      const v = env.SULLAM_MCP_LOCAL;
      if (v === '0') return false;
      if (v === '1') return true;
      if (given(v)) return null;
      return typeof raw.mcp?.local === 'boolean' ? raw.mcp.local : null;
    },
  },
  get egressAllow() {
    return list(env.SULLAM_EGRESS_ALLOW, raw.egressAllow);
  },
  get personalHosts() {
    return list(env.SULLAM_PERSONAL_HOSTS, raw.personalHosts);
  },
  get linkAllow() {
    return list(env.SULLAM_LINK_ALLOW, raw.linkAllow);
  },
  get embedOrigins() {
    return list(env.SULLAM_EMBED_ORIGINS, raw.embedOrigins);
  },
  get trustedProxies() {
    return list(env.SULLAM_TRUSTED_PROXIES, raw.trustedProxies);
  },
  get embedModel() {
    return text(env.SULLAM_EMBED_MODEL, raw.embedModel);
  },
  reading: {
    get ocrOff() {
      return switchedOff(env.SULLAM_OCR, raw.reading?.ocr);
    },
    get speechOff() {
      return switchedOff(env.SULLAM_SPEECH, raw.reading?.speech);
    },
  },
  maxUploadMb: sizeOrWarn('SULLAM_MAX_UPLOAD_MB', 'maxUploadMb', raw.maxUploadMb, 200),
  maxChatImportMb: sizeOrWarn('SULLAM_MAX_CHAT_IMPORT_MB', 'maxChatImportMb', raw.maxChatImportMb, 50),
  backups: {
    on: flag(env.SULLAM_BACKUPS, raw.backups?.on, true),
    keep: Math.max(1, Math.min(60, Number(env.SULLAM_BACKUPS_KEEP ?? raw.backups?.keep ?? 7) || 7)),
  },
  desktop: flag(env.SULLAM_DESKTOP, undefined, false),
  demoDates: choice('SULLAM_DEMO_DATES', 'demoDates', raw.demoDates, ['follow', 'fixed'], 'follow', false),
  timezone: timeZone('SULLAM_TIMEZONE', raw.timezone),
};

// Keys the file may hold, by group: what this file reads. A key not among them is a typing slip (agentloop:,
// actceiling:) that would otherwise leave its setting on the default without a word.
const FILE_KEYS: Record<string, string[]> = {
  '': ['tenant', 'server', 'dataDir', 'packDir', 'modelsDir', 'auth', 'bootstrapModels', 'egress', 'proactivity', 'followUps', 'voiceFetch', 'agentLoop', 'agents', 'memory', 'mcp', 'egressAllow', 'personalHosts', 'linkAllow', 'embedOrigins', 'trustedProxies', 'embedModel', 'reading', 'maxUploadMb', 'maxChatImportMb', 'backups', 'demoDates', 'timezone'],
  tenant: ['id', 'name', 'name_ar'],
  server: ['port', 'host', 'publicUrl'],
  auth: ['mode'],
  proactivity: ['mode', 'cap', 'capNote', 'selfImprove'],
  voiceFetch: ['auto', 'delayMs', 'minFreeGb'],
  agentLoop: ['tokenSaver', 'maxJobsPerPerson', 'maxModelCalls', 'maxTurns', 'taskTurns', 'actTurns', 'waitDays', 'loopGuard', 'eventLog', 'keepTranscripts', 'compactAt', 'flushBeforeCompact', 'helpers', 'toolTiers', 'actCeiling'],
  agents: ['allowLocal', 'local'],
  memory: ['byMeaning'],
  mcp: ['sdk', 'local'],
  reading: ['ocr', 'speech'],
  backups: ['on', 'keep'],
};
for (const [group, keys] of Object.entries(FILE_KEYS)) {
  const obj = group ? raw[group] : raw;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
  for (const k of Object.keys(obj)) {
    if (keys.includes(k)) continue;
    const near = keys.find((x) => x.toLowerCase() === k.toLowerCase());
    configWarnings.push(`"${group ? `${group}.${k}` : k}" in the config file is not a setting Sullam reads, so it does nothing${near ? `; did you mean "${group ? `${group}.${near}` : near}"?` : '.'}`);
  }
}

/** Thrown at start when a setting cannot be read (configProblems). Its message names each one. */
export class ConfigError extends Error {}

/** At the start of boot: says each warning, and stops when a setting cannot be read, naming every one. */
export function checkConfig(log = true) {
  if (log) for (const w of configWarnings) console.warn(`[sullam] warning: ${w}`);
  if (!configProblems.length) return;
  throw new ConfigError(`Sullam did not start. ${configProblems.length === 1 ? 'A setting needs' : 'These settings need'} fixing first:\n${configProblems.map((p) => `  - ${p}`).join('\n')}`);
}

/** One line at start with the settings in effect that decide how open Sullam is (no secret values). */
export function settingsLine() {
  const p = config.proactivity;
  return [
    configFileRead ? `config file ${configFileRead}` : 'no config file (defaults and environment)',
    `data folder ${config.dataDir}`,
    `egress ${config.egress}`,
    `initiative up to ${p.mode}${p.mode === 'autonomous' ? ` (on its own at most: ${p.cap})` : ''}`,
    `own level at most ${config.agentLoop.actCeiling ?? 'the workspace default'}`,
    `sign-in ${config.auth.mode}`,
  ].join(' · ');
}
if (config.desktop) {
  const declared = new Set(config.agents.local.map((a) => a.id));
  config.agents.local.push(...thisComputerAgents().filter((a) => !declared.has(a.id)));
}

function localAgents(list: any): LocalAgentDecl[] {
  // The built-in sample runs offline so the demo can show a local agent without installing anything.
  // In the Mac app it needs the Mac's own Node (scriptNode); without one it is left out.
  const node = scriptNode();
  const sample: LocalAgentDecl = {
    id: 'letter-checker',
    name: 'Letter checker (sample)',
    command: node || '',
    args: [path.join(ROOT, 'scripts/agents/sample-acp-agent.mjs')],
    env: {},
    description: 'Sample local agent: checks a letter for a reference number, dates, both languages, length and a closing line.',
  };
  const declared = (Array.isArray(list) ? list : [])
    .filter((a) => a && typeof a.id === 'string' && typeof a.command === 'string')
    .map((a) => ({
      id: String(a.id).replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      name: String(a.name || a.id),
      command: String(a.command),
      args: Array.isArray(a.args) ? a.args.map(String) : [],
      env: a.env && typeof a.env === 'object' ? Object.fromEntries(Object.entries(a.env).map(([k, v]) => [k, String(v)])) : {},
      description: String(a.description || ''),
    }));
  return declared.some((a) => a.id === sample.id) || list === false || !node ? declared : [sample, ...declared];
}

/**
 * The Node that runs the JavaScript Sullam starts (run_code, the sample local agent). Outside the Mac app,
 * the Node running this server. Inside it, the Mac's own Node, when there is one: the app's binary no
 * longer runs as plain Node (stage 14), so that no other program can start Sullam that way.
 */
export function scriptNode(): string | null {
  if (!process.versions.electron) return process.execPath;
  for (const p of [env.SULLAM_NODE, '/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (!p || !path.isAbsolute(p)) continue;
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not here */
    }
  }
  return which('node');
}

/** First match for a program on PATH, or null. */
function which(cmd: string): string | null {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** How each coding agent is started in its ACP mode, pinned (server/agents/acp-registry.json, from the ACP registry). */
export interface AcpRegistryEntry {
  name: string;
  tool: string;
  args: string[];
  version: string | null;
  adapter: { bin: string; package: string; version: string; args: string[] } | null;
}
// `var`: the desktop's list of tools is built while `config` is, above this line.
// eslint-disable-next-line no-var
var acpReg: Record<string, AcpRegistryEntry> | null = null;
export function acpRegistry(): Record<string, AcpRegistryEntry> {
  if (!acpReg) {
    try {
      acpReg = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/agents/acp-registry.json'), 'utf8')).agents || {};
    } catch {
      acpReg = {};
    }
  }
  return acpReg!;
}

/**
 * The command that starts an adapter: its own program when installed, else npx with the pinned
 * version, marked as a download that needs an admin's agreement first.
 */
export function adapterCommand(a: NonNullable<AcpRegistryEntry['adapter']>, npx = which('npx')): Pick<LocalAgentDecl, 'command' | 'args' | 'download'> | null {
  const own = which(a.bin);
  if (own) return { command: own, args: [...a.args] };
  if (!npx) return null;
  return { command: npx, args: ['--yes', `${a.package}@${a.version}`, ...a.args], download: { package: a.package, version: a.version } };
}

/**
 * AI tools already installed and signed in on this computer, reached through the Agent Client
 * Protocol. Each keeps its own sign-in (a person's ChatGPT, Claude or Grok account): Sullam starts the
 * tool and talks to it, and never reads its credential files.
 */
export function thisComputerAgents(): LocalAgentDecl[] {
  const reg = acpRegistry();
  const found: LocalAgentDecl[] = [];
  const add = (id: string, name: string, signIn: string, description: string, envKeys: string[] = []) => {
    const r = reg[id];
    const tool = r ? which(r.tool) : null;
    if (!r || !tool) return;
    const how = r.adapter ? adapterCommand(r.adapter) : { command: tool, args: [...r.args] };
    if (!how) return;
    found.push({ id: `this-computer-${id}`, name, ...how, env: Object.fromEntries(envKeys.map((k) => [k, `$${k}`])), description, signIn, thisComputer: true });
  };
  add('codex', 'Codex on this computer', 'codex login', 'OpenAI’s Codex, using the sign-in on this computer (a ChatGPT plan or an API key).', ['OPENAI_API_KEY']);
  add('claude', 'Claude Code on this computer', 'claude', 'Anthropic’s Claude Code, using its sign-in on this computer. Anthropic asks other apps to use an API key or Console sign-in rather than a Pro or Max plan.', ['ANTHROPIC_API_KEY']);
  add('grok', 'Grok Build on this computer', 'grok login', 'xAI’s Grok Build, using the Grok sign-in on this computer.');
  add('gemini', 'Gemini CLI on this computer', 'gemini', 'Google’s Gemini CLI, using its sign-in on this computer.', ['GEMINI_API_KEY']);
  add('goose', 'Goose on this computer', 'goose configure', 'Goose, with the model it is set up with.');
  add('opencode', 'OpenCode on this computer', 'opencode auth login', 'OpenCode, with the model it is set up with.');
  add('hermes', 'Hermes on this computer', 'hermes acp --setup', 'Nous Research’s Hermes Agent, with the model it is set up with.');
  return found;
}

/** True for a name or address that only this computer can open (localhost, 127.x.x.x, ::1). */
export const isLoopbackName = (host: string) => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(host) || /\.localhost$/i.test(host);

/**
 * What is plainly wrong with the public address, for the start-up log. Single sign-on, connector sign-in,
 * MCP and A2A cards, links in messages and the session cookie's Secure flag all come from it, and each
 * fails quietly when it is wrong. Only cases that are certain are reported: a proxy in front cannot be seen
 * from here.
 */
export function publicUrlWarnings(server: SullamConfig['server']): string[] {
  const notWeb = [`The public address "${server.publicUrl}" is not a web address. Set SULLAM_PUBLIC_URL (server.publicUrl in the config file) to the address people type, for example http://sullam.example.lan:${server.port}.`];
  let url: URL;
  try {
    url = new URL(server.publicUrl);
  } catch {
    return notWeb;
  }
  // "sullam.lan:4310" with no http:// reads as an address whose scheme is "sullam.lan:".
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return notWeb;
  const out: string[] = [];
  // 0.0.0.0 and :: mean "every network on this computer": an address to listen on, not one people can open.
  if (/^(0\.0\.0\.0|\[::\])$/.test(url.hostname))
    out.push(
      `The public address is ${server.publicUrl}, but ${url.hostname} is an address to listen on, not one people can open. ` +
        `Set SULLAM_PUBLIC_URL (server.publicUrl in the config file) to the address people type, for example http://sullam.example.lan:${server.port}. ` +
        'Single sign-on, connector sign-in and links in messages use it.',
    );
  else if (isLoopbackName(url.hostname) && !isLoopbackName(server.host))
    out.push(
      `The public address is ${server.publicUrl}, which only this computer can open, but Sullam is listening for other computers (${server.host}). ` +
        `Set SULLAM_PUBLIC_URL (server.publicUrl in the config file) to the address people type, for example http://sullam.example.lan:${server.port}. ` +
        'Single sign-on, connector sign-in and links in messages use it.',
    );
  // Sullam itself serves plain http. An https address on the very port it listens on is almost surely wrong (the
  // rare exception: a proxy on another computer serving https on the same port number).
  if (url.protocol === 'https:' && Number(url.port || 443) === server.port)
    out.push(
      `The public address is ${server.publicUrl}, but Sullam serves plain http on port ${server.port}. ` +
        'Put a proxy that serves https in front of it, or use an http:// address. Until then the sign-in cookie is marked Secure and browsers on other computers drop it.',
    );
  return out;
}

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(path.join(config.dataDir, 'files'), { recursive: true });

// Secrets (API keys, client secrets) are encrypted at rest with a key that stays on the box. By default it is
// dataDir/.secret.key: 32 random bytes in base64, used as they are. SULLAM_SECRET replaces the file: a
// passphrase is turned into a key (SHA-256), as always, and "base64:" followed by the file's content is used
// as it is, so the file's key can move to a vault without entering every secret again. A value that is
// exactly the file's content is also tried as the file's key. server/key-check.ts checks at start which of
// these opens what the data folder keeps, and stops with a plain message when none does.
interface SecretKey {
  key: Buffer;
  /** Where the key came from, for the start-up log and messages; never the key. */
  source: string;
}
const KEY_BYTES = 32;
const rawKey = (text: string): Buffer | null => {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null; // base64, or its URL form
  const b = Buffer.from(text, 'base64');
  return b.length === KEY_BYTES ? b : null;
};
const passphraseKey = (value: string) => crypto.createHash('sha256').update(value).digest();
export const secretKeyFile = (dataDir: string) => path.join(dataDir, '.secret.key');

/**
 * The keys this start may use, best first. Only one of them opens what is stored: server/key-check.ts picks it.
 * Without SULLAM_SECRET the data folder's own file is made when missing. When SULLAM_SECRET is set, the last
 * choice is always the passphrase key, the one the code before server/key-check.ts used.
 */
function secretKeyChoices(value: string | undefined, dataDir: string): SecretKey[] {
  const keyFile = secretKeyFile(dataDir);
  if (!value) {
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(KEY_BYTES).toString('base64'), { mode: 0o600 });
    const key = rawKey(fs.readFileSync(keyFile, 'utf8').trim());
    if (!key) throw new Error(`${keyFile} does not hold a secrets key (32 bytes in base64). Put the earlier file back, or set SULLAM_SECRET.`);
    return [{ key, source: `the file ${keyFile}` }];
  }
  const choices: SecretKey[] = [];
  if (value.startsWith('base64:')) {
    const key = rawKey(value.slice(7).trim());
    if (key) choices.push({ key, source: 'SULLAM_SECRET (a key in base64)' });
  } else if (fs.existsSync(keyFile)) {
    // The file's content put into SULLAM_SECRET without "base64:" is the same key.
    const text = fs.readFileSync(keyFile, 'utf8').trim();
    const key = value.trim() === text ? rawKey(text) : null;
    if (key) choices.push({ key, source: `SULLAM_SECRET (the key from ${keyFile})` });
  }
  // A passphrase, as before; also the fallback for one that happens to start with "base64:".
  choices.push({ key: passphraseKey(value), source: 'SULLAM_SECRET (a passphrase)' });
  return choices;
}

// The keys stay in this module: server/key-check.ts asks about them by number and never holds one.
const SECRET_KEYS = secretKeyChoices(env.SULLAM_SECRET, config.dataDir);
/** How SULLAM_SECRET was given, for server/key-check.ts's messages: the desktop app takes it out of the environment once the server has loaded. */
export const SECRET_SETTING = { set: !!env.SULLAM_SECRET, base64: !!env.SULLAM_SECRET?.startsWith('base64:') };
let KEY = SECRET_KEYS[0].key;

/** How many keys this start may use (see secretKeyChoices). */
export const secretKeyCount = () => SECRET_KEYS.length;
/** Where key i came from; never the key. */
export const secretKeySource = (i: number) => SECRET_KEYS[i].source;
/** Seals and opens with key i from now on. Only server/key-check.ts calls this, at start. */
export function useSecretKey(i: number) {
  KEY = SECRET_KEYS[i].key;
}

const opensWith = (key: Buffer, sealed: string, expect?: string) => {
  try {
    const plain = unsealWith(key, sealed);
    return plain !== null && (expect === undefined || plain === expect);
  } catch {
    return false;
  }
};
/** True when key i opens the sealed value (and, with expect, it holds that text). */
export const secretKeyOpens = (i: number, sealed: string, expect?: string) => opensWith(SECRET_KEYS[i].key, sealed, expect);
/** The same question for the data folder's own .secret.key, used even when SULLAM_SECRET replaces it; false without a valid file. */
export function fileKeyOpens(sealed: string, expect?: string): boolean {
  let key: Buffer | null = null;
  try {
    key = rawKey(fs.readFileSync(secretKeyFile(config.dataDir), 'utf8').trim());
  } catch {
    /* no file */
  }
  return !!key && opensWith(key, sealed, expect);
}
/** Seals text with key i, whichever key is in use: the check value of server/key-check.ts. */
export const sealWithKey = (i: number, plain: string) => sealWith(SECRET_KEYS[i].key, plain);
/**
 * A short name for key i, to confirm that this key is the one meant (SULLAM_SECRET_ACCEPT) without saying
 * anything usable about it: 8 hex digits of scrypt, so a weak passphrase is slow to guess from a log line too.
 */
export const secretKeyFingerprint = (i: number) => crypto.scryptSync(SECRET_KEYS[i].key, 'sullam-key-fingerprint', 4).toString('hex');

function sealWith(key: Buffer, plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

/** Opens a sealed value; throws when the key is not the one it was sealed with. */
function unsealWith(key: Buffer, sealed: string): string | null {
  const [v, iv, tag, enc] = sealed.split(':');
  if (v !== 'v1') return null;
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}

export function seal(plain: string | undefined | null): string | null {
  if (!plain) return null;
  return sealWith(KEY, plain);
}

export function unseal(sealed: string | undefined | null): string | null {
  if (!sealed) return null;
  return unsealWith(KEY, sealed);
}

export const mask = (k?: string | null) => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : '');
