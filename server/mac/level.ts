// How freely Sullam acts on this Mac (stage 13), one setting per person: off (no commands, no whole-Mac files),
// ask (every command and change asks), or free (reads, edits with an undo copy and commands in the box run
// without asking; deleting, sending, installing, system settings and anything outside the box still ask).
// Only in a personal desktop workspace; switched on at the Mac (server/phone/door.ts), off from anywhere.
// Free is a preset over the ladder (server/agent/always.ts), and once a conversation has read outside text
// it stops counting there (server/agent/toolrun.ts).
import { config } from '../config.ts';
import { getSetting, setSetting } from '../db.ts';
import { isPersonal } from '../workspace.ts';

export type MacLevel = 'off' | 'ask' | 'free';
const key = (userId: string) => `mac.level.${userId}`;

/** Where acting on the Mac can be offered at all: the Mac app, one person's workspace (or a check's stand-in). */
export const macActOn = () => process.env.SULLAM_MAC_ACT === '1' || (process.platform === 'darwin' && config.desktop && isPersonal());

export function macLevel(userId: string): MacLevel {
  if (!macActOn()) return 'off';
  const v = getSetting<string>(key(userId), 'off');
  return v === 'ask' || v === 'free' ? v : 'off';
}
export const setMacLevel = (userId: string, level: MacLevel) => setSetting(key(userId), level);
