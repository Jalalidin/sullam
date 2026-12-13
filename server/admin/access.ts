// Two rules about people, each in one place so a new route or a new way in cannot forget them.
//
// 1. Who may act on whom (refuseActOn): changing, signing out, removing or acting as a person asks that the
//    one doing it is cleared at least as high as that person. The rule itself is mayActOn (server/auth.ts).
//
// 2. Ending a person's access (endAccess): everything that lets them in, and everything that goes on acting
//    in their name, is ended here, whoever asks: an administrator who signs them out or removes them, and
//    later the identity provider. Two reaches:
//      signout  every way of being signed in: sessions (open pages and live streams with them), paired
//               phones and their notifications, the Telegram link.
//      leave    that, and what acts for them while they are away: API tokens, the workflows they published
//               (paused, their web addresses changed), Sullam's own work for them (goals switched off).
//    removePerson is "leave" for good: the password goes too and the row is marked removed, with the lowest
//    clearance and no roles. The single sign-on link stays on the row on purpose: that identity then finds
//    a removed person and is refused, instead of being let in again as someone new.
import { run } from '../db.ts';
import { DATA_CLASSES, type DataClass } from '../config.ts';
import { endSessions, mayActOn } from '../auth.ts';
import type { User } from '../policy.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { CLASS_INFO } from '../providers/catalog.ts';
import { revokePhonesOf } from '../phone/index.ts';
import { dropSubsOf } from '../push/store.ts';
import { forgetTelegram } from '../resident/telegram.ts';
import * as Goals from '../resident/store.ts';
import { syncSchedules } from '../resident/schedule.ts';
import { listRoutineRows, rotateHookToken, saveRoutine } from '../routines/store.ts';
import { refreshSchedules } from '../routines/engine.ts';

// ---- who may act on whom -----------------------------------------------------------------------

const classWord = (c: DataClass | string | null | undefined) => CLASS_INFO[c as DataClass]?.label || CLASS_INFO[DATA_CLASSES[DATA_CLASSES.length - 1]].label;

/**
 * Null when `actor` may act on `target` (see mayActOn); otherwise the refusal to send back, in English and
 * Arabic, saying who can do it instead. `target` is a person, or a data class.
 */
export function refuseActOn(actor: Pick<User, 'clearance'>, target: Pick<User, 'clearance' | 'name'> | DataClass): { error: string; error_ar: string } | null {
  if (mayActOn(actor, target)) return null;
  const need = classWord(typeof target === 'string' ? target : target.clearance);
  const mine = classWord(actor.clearance);
  if (typeof target === 'string')
    return {
      error: `This holds ${need.en} information, above your own clearance (${mine.en}). Ask an administrator cleared to ${need.en}.`,
      error_ar: `يتضمّن هذا معلومات بتصنيف «${need.ar}»، وهو أعلى من تصريحكم («${mine.ar}»). اطلبوا ذلك من مسؤول يحمل تصريح «${need.ar}».`,
    };
  return {
    error: `${target.name} is cleared to ${need.en}, above your own clearance (${mine.en}). Ask an administrator cleared to ${need.en}.`,
    error_ar: `تصريح ${target.name} («${need.ar}») أعلى من تصريحكم («${mine.ar}»). اطلبوا ذلك من مسؤول يحمل تصريح «${need.ar}».`,
  };
}

// ---- ending a person's access ---------------------------------------------------------------------

export type AccessReach = 'signout' | 'leave';

export interface AccessEnded {
  sessions: number;
  phones: number;
  notifications: number;
  telegram: boolean;
  tokens: number;
  /** Workflows that were live under this person's authority and are now paused. */
  workflows: { id: string; name: string }[];
  goals: number;
}

export interface EndAccess {
  reach: AccessReach;
  /** The person's own session to keep, when they sign themselves out everywhere else. */
  keepSession?: string | null;
}

/** Ends the access (see the top of this file) and says what was ended. The caller writes the record. */
export function endAccess(userId: string, o: EndAccess): AccessEnded {
  const ended: AccessEnded = { sessions: 0, phones: 0, notifications: 0, telegram: false, tokens: 0, workflows: [], goals: 0 };

  // Every way of being signed in.
  ended.phones = revokePhonesOf(userId);
  // A phone's notifications go with the phone; this is for a subscription that names no phone.
  ended.notifications = dropSubsOf(userId);
  ended.telegram = forgetTelegram(userId);
  ended.sessions = endSessions(userId, o.keepSession ?? null);
  if (o.reach === 'signout') return ended;

  // What acts for them while they are away.
  ended.tokens = Number(run('DELETE FROM api_tokens WHERE user_id = ?', userId).changes);

  // A live workflow acts under the authority of the person who published it. Paused, nothing starts it; its
  // web address gets a new secret, so a copy of the old one starts nothing either once someone publishes it again.
  for (const d of listRoutineRows()) {
    if (d.owner !== userId) continue;
    if (d.status === 'live') {
      saveRoutine(d.id, { status: 'paused' }, false);
      ended.workflows.push({ id: d.id, name: d.name?.en || d.id });
    }
    rotateHookToken(d.id);
  }
  if (ended.workflows.length) {
    refreshSchedules();
    for (const w of ended.workflows) publish('global', 'routines.changed', { id: w.id });
  }

  // Sullam's own work for them: nothing starts on its own, and no goal keeps a clock or a watch.
  Goals.setPaused(userId, true);
  for (const g of Goals.listGoals(userId)) {
    if (g.status !== 'on') continue;
    Goals.updateGoal(g.id, { status: 'off' });
    ended.goals++;
  }
  if (ended.goals) syncSchedules();

  return ended;
}

/** What was ended, as a short list for the record ("2 sessions, 1 phone, the Telegram link"). Empty when nothing was. */
export function endedWords(e: AccessEnded): string {
  const n = (count: number, one: string, many = `${one}s`) => (count ? `${count} ${count === 1 ? one : many}` : '');
  return [
    n(e.sessions, 'session'),
    n(e.phones, 'paired phone'),
    n(e.notifications, 'phone notification subscription'),
    e.telegram ? 'the Telegram link' : '',
    n(e.tokens, 'API token'),
    e.workflows.length ? `${n(e.workflows.length, 'live workflow')} paused (${e.workflows.map((w) => `“${w.name}”`).join(', ')})` : '',
    n(e.goals, 'goal') && `${n(e.goals, 'goal')} switched off`,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Removes a person who has left. Their past work stays in the record under their name; nothing lets them in
 * and nothing acts for them any more. Writes one line to the record listing what was ended.
 */
export function removePerson(target: Pick<User, 'id' | 'name'>, by: Pick<User, 'id' | 'name'>): AccessEnded {
  const ended = endAccess(target.id, { reach: 'leave' });
  run('DELETE FROM user_secrets WHERE user_id = ?', target.id);
  // The row stays so past work still shows a name. Its email is free again; it holds no role, no group and
  // the lowest clearance, so even a path that forgot to ask whether the person is still here gives them nothing.
  run("UPDATE users SET source = 'removed', email = NULL, roles_json = '[]', groups_json = '[]', clearance = ? WHERE id = ?", DATA_CLASSES[0], target.id);
  const what = endedWords(ended);
  record({
    actor: by.id,
    actorType: 'user',
    action: 'identity.user.removed',
    subject: target.id,
    summary: `${by.name} removed ${target.name}. They can no longer sign in.${what ? ` Ended: ${what}.` : ''}`,
    data: { ended: { ...ended, workflows: ended.workflows.map((w) => w.id) } },
  });
  publish(`user:${target.id}`, 'me.changed', { removed: true });
  return ended;
}
