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
//    disablePerson is "leave" until someone switches them on again (#414): roles, clearance, password and the
//    single sign-on link all stay, and nothing lets them in meanwhile (isActive in server/auth.ts).
import { now, run } from '../db.ts';
import { DATA_CLASSES, type DataClass } from '../config.ts';
import { endSessions, getUserById, mayActOn } from '../auth.ts';
import type { User } from '../policy.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { CLASS_INFO } from '../providers/catalog.ts';
import { revokePhonesOf } from '../phone/index.ts';
import { forgetSignInsBy } from '../integrations/mcpAuth.ts';
import { dropSubsOf } from '../push/store.ts';
import { forgetTelegram } from '../resident/telegram.ts';
import * as Goals from '../resident/store.ts';
import { syncSchedules } from '../resident/schedule.ts';
import { deskMap, listRoutineRows, rotateHookToken, saveRoutine } from '../routines/store.ts';
import { needsPublisher, refreshSchedules, settleRunsOf } from '../routines/engine.ts';
import { live } from '../agent/runtime.ts';
import { halt } from '../agent/decisions.ts';
import { notify } from '../notify.ts';

// ---- who may act on whom -----------------------------------------------------------------------

const classWord = (c: DataClass | string | null | undefined) => CLASS_INFO[c as DataClass]?.label || CLASS_INFO[DATA_CLASSES[DATA_CLASSES.length - 1]].label;

/**
 * Null when `actor` may act on `target` (see mayActOn); otherwise the refusal to send back, in English and
 * Arabic, saying who can do it instead. `target` is a person, or a data class.
 */
export function refuseActOn(actor: Pick<User, 'clearance'>, target: Pick<User, 'clearance' | 'name' | 'name_ar'> | DataClass): { error: string; error_ar: string } | null {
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
    error_ar: `تصريح ${target.name_ar || target.name} («${need.ar}») أعلى من تصريحكم («${mine.ar}»). اطلبوا ذلك من مسؤول يحمل تصريح «${need.ar}».`,
  };
}

/**
 * refuseActOn for a route: when `actor` may not act on `target`, also writes one line in the record saying who
 * tried what on whom, so a refused try is seen as well as a done one. `tried` reads after "tried to".
 */
export function refuseAndRecord(actor: Pick<User, 'id' | 'name' | 'clearance'>, target: Pick<User, 'id' | 'clearance' | 'name' | 'name_ar'>, tried: string) {
  const no = refuseActOn(actor, target);
  if (no)
    record({
      actor: actor.id,
      actorType: 'user',
      action: 'identity.refused',
      subject: target.id,
      summary: `${actor.name} tried to ${tried} ${target.name}, who is cleared above them (${target.clearance}, theirs is ${actor.clearance}). Nothing was changed.`,
      data: { tried, clearance: { actor: actor.clearance, target: target.clearance } },
    });
  return no;
}

// ---- ending a person's access ---------------------------------------------------------------------

export type AccessReach = 'signout' | 'leave';

export interface AccessEnded {
  sessions: number;
  phones: number;
  notifications: number;
  telegram: boolean;
  tokens: number;
  /** Connectors they had signed Sullam in to, whose sign-in is now cleared. */
  connectors: number;
  /** Workflows that were live under this person's authority and are now paused. */
  workflows: { id: string; name: string }[];
  /** Their own runs that were waiting (a timer, a sign-off) and are now stopped. */
  runs: number;
  /** Sign-offs in other people's runs that waited for them and were passed on. */
  signoffs: number;
  /** Work Sullam was doing for them (a chat, a task) that is now stopped, with whatever of it waited for approval. */
  jobs: number;
  goals: number;
}

export interface EndAccess {
  reach: AccessReach;
  /** The person's own session to keep, when they sign themselves out everywhere else. */
  keepSession?: string | null;
}

/** Ends the access (see the top of this file) and says what was ended. The caller writes the record. */
export function endAccess(userId: string, o: EndAccess): AccessEnded {
  const ended: AccessEnded = { sessions: 0, phones: 0, notifications: 0, telegram: false, tokens: 0, connectors: 0, workflows: [], runs: 0, signoffs: 0, jobs: 0, goals: 0 };

  // Every way of being signed in.
  ended.phones = revokePhonesOf(userId);
  // A phone's notifications go with the phone; this is for a subscription that names no phone.
  ended.notifications = dropSubsOf(userId);
  ended.telegram = forgetTelegram(userId);
  ended.sessions = endSessions(userId, o.keepSession ?? null);
  if (o.reach === 'signout') return ended;

  // What acts for them while they are away.
  ended.tokens = Number(run('DELETE FROM api_tokens WHERE user_id = ?', userId).changes);
  // Connectors they signed Sullam in to: nobody's calls go on with their outside account.
  ended.connectors = forgetSignInsBy(userId).length;

  ended.workflows = pauseWorkflowsOf(userId);
  // Nothing goes on in their name, and nothing waits for their answer. The person is marked as gone before
  // this is called (removePerson, disablePerson), so their runs know they may not act.
  const runs = settleRunsOf(userId);
  ended.runs = runs.stopped;
  ended.signoffs = runs.passedOn;
  // Work running for them stops. A step of it waiting for approval is closed with it, so no yes given later runs it
  // with the access they had; each stop is in the activity record.
  for (const rt of [...live.values()]) {
    if (rt.job.user_id !== userId || rt.dead || ['done', 'failed', 'stopped'].includes(rt.job.status)) continue;
    halt(rt, 'Sullam, as their access ended');
    ended.jobs++;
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

/**
 * A live workflow acts under the authority of the person who published it. Pauses every live one of theirs
 * (nothing starts it) and gives each of their workflows a new web address secret, so a copy of the old one
 * starts nothing once someone publishes it again. The desk's owner is told, so they can take it over.
 * With `published`, only workflows that needed the right to publish (see needsPublisher).
 */
export function pauseWorkflowsOf(userId: string, o: { published?: boolean } = {}): { id: string; name: string }[] {
  const paused: { id: string; name: string; desk: string | null }[] = [];
  for (const d of listRoutineRows()) {
    if (d.owner !== userId) continue;
    // Losing only the right to publish leaves a person's own tasks (ask Sullam, tell me) running.
    if (o.published && !needsPublisher(d)) continue;
    if (d.status === 'live') {
      saveRoutine(d.id, { status: 'paused' }, false);
      paused.push({ id: d.id, name: d.name?.en || d.id, desk: d.desk_id });
    }
    rotateHookToken(d.id);
  }
  if (!paused.length) return [];
  refreshSchedules();
  for (const w of paused) publish('global', 'routines.changed', { id: w.id });
  const who = getUserById(userId);
  for (const w of paused) {
    const tell = deskMap()[w.desk || '']?.owner;
    if (!tell || tell === userId) continue;
    const ar = getUserById(tell)?.locale === 'ar';
    notify(tell, {
      kind: 'info',
      title: ar ? `أُوقف سير العمل مؤقتًا: ${w.name}` : `Workflow paused: ${w.name}`,
      body: ar ? `كان يعمل بصلاحيات ${who?.name_ar || who?.name || ''}، ولم يعد ذلك ممكنًا. انشروه من جديد ليعمل بصلاحياتكم.` : `It acted under ${who?.name || 'its owner'}'s authority, which has ended. Publish it again to have it act under yours.`,
      href: `#/routines/${w.id}`,
      attention: true,
      data: { routineId: w.id },
    });
  }
  return paused.map(({ id, name }) => ({ id, name }));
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
    n(e.connectors, 'connector sign-in'),
    e.workflows.length ? `${n(e.workflows.length, 'live workflow')} paused (${e.workflows.map((w) => `“${w.name}”`).join(', ')})` : '',
    n(e.runs, 'waiting run') && `${n(e.runs, 'waiting run')} stopped`,
    n(e.signoffs, 'sign-off') && `${n(e.signoffs, 'sign-off')} passed on`,
    n(e.jobs, 'piece of running work', 'pieces of running work') && `${n(e.jobs, 'piece of running work', 'pieces of running work')} stopped`,
    n(e.goals, 'goal') && `${n(e.goals, 'goal')} switched off`,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The row of a person who has left. It stays so past work still shows a name. Its email is free again; it holds
 * no role, no group, no password and the lowest clearance, so even a path that forgot to ask whether the person
 * is still here gives them nothing. Also used when a restore brings back someone removed since (backup-carry.ts).
 */
export function markRemoved(userId: string) {
  run("UPDATE users SET source = 'removed', email = NULL, roles_json = '[]', groups_json = '[]', clearance = ? WHERE id = ?", DATA_CLASSES[0], userId);
  run('DELETE FROM user_secrets WHERE user_id = ?', userId);
}

/**
 * Removes a person who has left. Their past work stays in the record under their name; nothing lets them in
 * and nothing acts for them any more. Writes one line to the record listing what was ended.
 */
export function removePerson(target: Pick<User, 'id' | 'name'>, by: Pick<User, 'id' | 'name'>): AccessEnded {
  // Marked first, so everything endAccess stops already sees a person who has gone.
  markRemoved(target.id);
  const ended = endAccess(target.id, { reach: 'leave' });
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

/** Who switched someone off or on: a person, or someone at the server's command line (server/admin/cli.ts). */
export type ActedBy = { id: string; name: string; system?: boolean };
const actor = (by: ActedBy) => ({ actor: by.system ? 'system' : by.id, actorType: (by.system ? 'system' : 'user') as 'system' | 'user' });

/**
 * Switches a person off (#414): a leaver whose account the identity provider keeps, someone away, a mistake to
 * look into. Everything "leave" ends is ended now; the row keeps its roles, clearance, password and single sign-on
 * link, so switching them on again needs nothing re-entered. Writes one line to the record.
 */
export function disablePerson(target: Pick<User, 'id' | 'name'>, by: ActedBy): AccessEnded {
  run('UPDATE users SET disabled_at = ?, disabled_by = ? WHERE id = ?', now(), by.system ? 'system' : by.id, target.id);
  const ended = endAccess(target.id, { reach: 'leave' });
  const what = endedWords(ended);
  record({
    ...actor(by),
    action: 'identity.user.disabled',
    subject: target.id,
    summary: `${by.name} switched ${target.name} off. They cannot sign in, and no token, phone or workflow of theirs acts.${what ? ` Ended: ${what}.` : ''}`,
    data: { ended: { ...ended, workflows: ended.workflows.map((w) => w.id) } },
  });
  publish(`user:${target.id}`, 'me.changed', { disabled: true });
  return ended;
}

/** Switches a person on again. What was ended stays ended: they sign in afresh, and turn their workflows and goals back on. */
export function enablePerson(target: Pick<User, 'id' | 'name'>, by: ActedBy) {
  run('UPDATE users SET disabled_at = NULL, disabled_by = NULL WHERE id = ?', target.id);
  record({
    ...actor(by),
    action: 'identity.user.enabled',
    subject: target.id,
    summary: `${by.name} switched ${target.name} on again. They can sign in; workflows and goals that were paused stay paused until turned back on.`,
  });
}
