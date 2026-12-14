// What a feature keeps taken away across a restore of an older backup, beside what backup-carry.ts keeps itself.
// Each reads the database the restore replaced (read-only) and says how many things it kept away. Nothing is imported
// here, so a feature registering changes no module's load order (and so no migration's).
import type { DatabaseSync } from 'node:sqlite';

export interface CarriedMore {
  /** Memory notes forgotten since the backup, forgotten again (memory/store.ts). */
  forgotten?: number;
}
export type Carry = (kept: DatabaseSync) => CarriedMore;
export const carries: Carry[] = [];
export const onRestoreCarry = (fn: Carry) => void carries.push(fn);
