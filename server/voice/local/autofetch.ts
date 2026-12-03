// Calls out of the box: the open-source voice arrives by itself. Where it may be fetched without anyone
// pressing Download (the desktop app by default, config.voiceFetch.auto; Settings → Voice turns it on or
// off), the models are downloaded in the background a minute after Sullam starts, once, into the data
// folder, so an update of the app keeps them. Until they are here a call uses the basic voice on this
// computer (call.ts engineFor). Never with less than config.voiceFetch.minFreeGb free on the disk; a
// failed attempt is tried again twice, half an hour apart, and a person pressing Stop holds it until the
// next start.
import fs from 'node:fs';
import { config } from '../../config.ts';
import { downloadState, downloadVoiceModels, voiceModelDirs } from './models.ts';

const RETRY_MS = 30 * 60_000;
const TRIES = 3;

let timer: NodeJS.Timeout | null = null;
let tries = 0;
let held = false;

/** Free space where the models would go; Infinity when the system cannot say. */
export function freeBytes(dir = config.dataDir): number {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Infinity;
  }
}
export const roomForVoice = () => freeBytes() >= config.voiceFetch.minFreeGb * 1024 ** 3;

export interface AutoFetch {
  /** Whether the settings allow it now (calls on, the switch on, not a realtime-only engine). */
  allowed(): boolean;
  /** The models arrived (true) or this attempt failed (false). */
  done(ok: boolean): void;
}
let hooks: AutoFetch | null = null;

/** Starts the clock at Sullam's start, or again when the switch is turned on (soon, then sooner). */
export function scheduleVoiceFetch(h: AutoFetch, delayMs = config.voiceFetch.delayMs) {
  hooks = h;
  if (timer) clearTimeout(timer);
  timer = null;
  if (held || voiceModelDirs() || downloadState().running || !h.allowed()) return;
  timer = setTimeout(() => void attempt(), delayMs);
  timer.unref();
}

async function attempt() {
  timer = null;
  const h = hooks;
  if (!h || held || voiceModelDirs() || downloadState().running || !h.allowed()) return;
  if (!roomForVoice()) return console.warn(`[voice] not fetching the voice for calls: less than ${config.voiceFetch.minFreeGb} GB free`);
  tries += 1;
  try {
    await downloadVoiceModels({ auto: true });
    h.done(true);
  } catch (e) {
    console.warn('[voice] fetching the voice for calls failed:', (e as Error).message);
    h.done(false);
    if (!held && tries < TRIES) {
      timer = setTimeout(() => void attempt(), RETRY_MS);
      timer.unref();
    }
  }
}

/** Waiting to start, or downloading by itself: a call can say the natural voice is on its way. */
export const voiceFetchComing = () => !voiceModelDirs() && ((!!timer && !held) || (downloadState().running && downloadState().auto));

/** A person pressed Stop, or turned the switch off: nothing more by itself until the next start. */
export function holdVoiceFetch() {
  held = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
/** The switch turned on again, or a person pressed Download: the hold is lifted. */
export function releaseVoiceFetch() {
  held = false;
  tries = 0;
}
export function stopVoiceFetchClock() {
  if (timer) clearTimeout(timer);
  timer = null;
}
