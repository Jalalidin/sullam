// Settings → Connections → This Mac (stage 11), and Undo on the person's own apps.
//   GET  /api/mac            what macOS says about each app, which are switched on, and for whom
//   POST /api/mac/allow      { kind }: macOS asks the person (Mac only) and the app is switched on
//   PUT  /api/mac/access     { kind, on }: switch an app on (Mac only) or off (anywhere)
//   POST /api/mac/try        { kind }: counts only (calendars, lists, contacts, notes), no content
//   POST /api/mac/open       { pane }: System Settings → Privacy & Security → that pane (Mac only)
//   POST /api/mac/undo       { stepId }: put back what a finished step changed
//   POST /api/mac/folders/check  Desktop, Documents, Downloads and iCloud Drive: macOS asks for each (Mac only)
//   POST /api/mac/screen/allow   { kind: accessibility | screen }: macOS asks (Mac only); accessibility switches screen use on
//   PUT  /api/mac/screen         { on }: screen use on (Mac only) or off (anywhere, and ends what is in use)
//   POST /api/mac/screen/stop    stops the app in use now (anywhere)
import { keptFor, keptView, listKept, stopAllKept, stopKept } from './running.ts';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { getJob, getStep, updateStep } from '../agent/store.ts';
import { record } from '../ledger.ts';
import { isPersonal } from '../workspace.ts';
import { APP_NAME, KINDS, blockedText, forget, getAccess, helperKinds, kindOn, noteScript, setOn, statusAll } from './access.ts';
import { change, probeMail, type Change } from '../mail/apple.ts';
import { imapChange } from '../mail/imap.ts';
import { MacError, helperOn, mac, scriptOn, type MacKind } from './helper.ts';
import { probeNotes, removeNote, restoreNote } from './notes.ts';
import { macActOn, macLevel, setMacLevel, type MacLevel } from './level.ts';
import { GUARDED, guardedPath, guardedState, setGuardedState, type GuardedId, type GuardedState } from '../folders/access.ts';
import { scriptedApps } from './script.ts';
import { BROWSER_MODES, ownBrowserMode, screenAvailable, screenMacos, screenSwitch, setOwnBrowserMode, setScreenSwitch } from '../screen/access.ts';
import { activeSession, end as endScreen } from '../screen/session.ts';
import { forgetMacToday } from '../resident/remind.ts';

export const macRouter = new Hono<AppEnv>();
macRouter.use('*', requireUser);

const isKind = (k: unknown): k is MacKind => KINDS.includes(k as MacKind);
/** In a team workspace only an administrator connects the Mac's apps, and only for themself. */
const mayConnect = (u: { roles: string[] }) => isPersonal() || u.roles.includes('admin');

macRouter.get('/', async (c) => {
  const u = c.get('user');
  const a = getAccess();
  const macos = await statusAll();
  return c.json({
    available: helperOn() || scriptOn(),
    mine: a.userId === u.id,
    taken: !!a.userId && a.userId !== u.id && a.on.length > 0,
    canConnect: mayConnect(u),
    kinds: KINDS.map((kind) => ({ kind, available: kindOn(kind), on: a.userId === u.id && a.on.includes(kind), macos: macos[kind] })),
    // How freely Sullam acts on this Mac (stage 13): commands, the home folder and the folders macOS guards.
    act: macActOn() ? { level: macLevel(u.id), folders: guardedView(), apps: scriptedApps().map((a) => ({ app: a.app, state: a.state })), running: listKept(u.id).map(keptView) } : null,
    // Using apps on the screen (stage 14): the switch, what macOS says, and the app in use now.
    screen: screenAvailable() ? await screenView(u.id) : null,
  });
});

async function screenView(userId: string) {
  const m = await screenMacos(true);
  const s = activeSession();
  return { on: screenSwitch(userId), accessibility: m?.accessibility || 'off', recording: m?.screen || 'off', using: s && s.userId === userId ? s.app : null, browser: ownBrowserMode(userId) };
}

// The person's own Safari and Chrome (stage 16): look only, ask each step, or free on sites they allow.
// Raised at the Mac only (door.ts); back to look only from anywhere.
macRouter.put('/screen/browser', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!BROWSER_MODES.includes(b?.mode)) return c.json({ error: 'mode must be look, ask or free.' }, 400);
  if (!screenAvailable()) return c.json({ error: 'This works in the Sullam app on a Mac, for one person.' }, 400);
  const before = ownBrowserMode(u.id);
  setOwnBrowserMode(u.id, b.mode);
  // Back to look only: a browser in use now stops acting at once, since its reach is read at each step.
  const words = { look: 'let Sullam only look at pages in their own browser', ask: 'let Sullam act on pages in their own browser, asking at each step', free: 'let Sullam act on pages in their own browser, on sites they allow one by one' }[b.mode as 'look' | 'ask' | 'free'];
  if (before !== b.mode) record({ actor: u.id, actorType: 'user', action: 'mac.browser', subject: u.id, summary: `${u.name} ${words}`, data: { mode: b.mode, before } });
  return c.json({ ok: true, screen: await screenView(u.id) });
});

macRouter.post('/screen/allow', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (b?.kind !== 'accessibility' && b?.kind !== 'screen') return c.json({ error: 'Name accessibility or screen.' }, 400);
  if (!screenAvailable()) return c.json({ error: 'This works in the Sullam app on a Mac, for one person.' }, 400);
  try {
    await mac('screen.request', { kind: b.kind }, 15_000);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 409);
  }
  if (b.kind === 'accessibility' && !screenSwitch(u.id)) {
    setScreenSwitch(u.id, true);
    record({ actor: u.id, actorType: 'user', action: 'mac.screen', subject: u.id, summary: `${u.name} let Sullam use apps on this Mac’s screen, one app at a time with their OK`, data: { on: true } });
  }
  return c.json({ ok: true, screen: await screenView(u.id) });
});

macRouter.put('/screen', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (typeof b?.on !== 'boolean') return c.json({ error: 'Send { on }.' }, 400);
  if (!screenAvailable()) return c.json({ error: 'This works in the Sullam app on a Mac, for one person.' }, 400);
  setScreenSwitch(u.id, b.on);
  if (!b.on && activeSession()?.userId === u.id) endScreen('the person switched screen use off', true);
  record({ actor: u.id, actorType: 'user', action: 'mac.screen', subject: u.id, summary: b.on ? `${u.name} let Sullam use apps on this Mac’s screen, one app at a time with their OK` : `${u.name} stopped Sullam using apps on this Mac’s screen`, data: { on: b.on } });
  return c.json({ ok: true, screen: await screenView(u.id) });
});

macRouter.post('/screen/stop', async (c) => {
  const u = c.get('user');
  const s = activeSession();
  if (s && s.userId === u.id) endScreen('the person pressed Stop', true);
  return c.json({ ok: true });
});

const guardedView = () => {
  const st = guardedState();
  return GUARDED.map((g) => ({ id: g.id, en: g.en, ar: g.ar, state: st[g.id] }));
};

// macOS asks about each guarded folder the first time an app looks inside. Looking here, one at a time,
// while the person is at the Mac, means no task later stops on a question nobody sees. A folder that is
// not there has nothing to guard.
macRouter.post('/folders/check', async (c) => {
  const u = c.get('user');
  if (!macActOn()) return c.json({ error: 'This works in the Sullam app on a Mac, for one person.' }, 400);
  const out: Partial<Record<GuardedId, GuardedState>> = {};
  for (const g of GUARDED) {
    const p = guardedPath(g);
    const answer = await Promise.race([
      fs.promises.readdir(p).then(
        () => 'allowed' as const,
        (e: any) => (e?.code === 'ENOENT' ? ('allowed' as const) : e?.code === 'EPERM' || e?.code === 'EACCES' ? ('denied' as const) : ('unchecked' as const)),
      ),
      new Promise<'unchecked'>((r) => setTimeout(() => r('unchecked'), 120_000).unref()),
    ]);
    out[g.id] = answer;
    setGuardedState({ [g.id]: answer });
  }
  record({ actor: u.id, actorType: 'user', action: 'mac.folders', subject: u.id, summary: `${u.name} checked the folders macOS guards: ${GUARDED.map((g) => `${g.en} ${out[g.id]}`).join(', ')}`, data: out });
  return c.json({ ok: true, folders: guardedView() });
});

macRouter.put('/level', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!['off', 'ask', 'free'].includes(b?.level)) return c.json({ error: 'Choose off, ask or free.' }, 400);
  if (!macActOn()) return c.json({ error: 'This works in the Sullam app on a Mac, for one person.' }, 400);
  setMacLevel(u.id, b.level as MacLevel);
  // Off ends the commands kept running too (stage 17).
  if (b.level === 'off') stopAllKept(u.id, 'acting on this Mac was switched off');
  record({ actor: u.id, actorType: 'user', action: 'mac.level', subject: u.id, summary: `${u.name} set how freely Sullam acts on this Mac: ${b.level}`, data: { level: b.level } });
  return c.json({ ok: true, level: macLevel(u.id) });
});

// Commands kept running (stage 17): listed with Stop in Settings and the chat; Stop works from the phone too.
macRouter.get('/commands', (c) => {
  const u = c.get('user');
  const thread = c.req.query('thread');
  return c.json({ commands: listKept(u.id, thread === undefined ? undefined : thread || null).map(keptView) });
});
macRouter.post('/commands/:id/stop', (c) => {
  const u = c.get('user');
  const k = keptFor(u.id, c.req.param('id'));
  if (!k) return c.json({ error: 'There is no such command.' }, 404);
  stopKept(k, 'you stopped it');
  return c.json({ ok: true, command: keptView(k) });
});

/**
 * Switches one of the Mac's apps on for this person: macOS asks them at the Mac when it has not decided yet.
 * Used by Settings (below) and by the card in a chat (server/agent/ready.ts).
 */
export async function connectApp(u: { id: string; name: string; roles: string[] }, kind: MacKind): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 409; error: string; macos?: string }> {
  if (!mayConnect(u)) return { ok: false, status: 403, error: 'An administrator connects the apps on this Mac.' };
  if (!kindOn(kind)) return { ok: false, status: 400, error: 'This works in the Sullam app on a Mac.' };
  try {
    if (helperKinds.has(kind)) {
      // Asked only when macOS has not decided; an app already allowed is simply switched on.
      const now = (await statusAll(true))[kind];
      const s = now === 'granted' ? { [kind]: now } : await mac<Record<string, string>>('request', { kind }, 300_000);
      forget();
      if (s[kind] !== 'granted') return { ok: false, status: 409, macos: s[kind], error: blockedText(new MacError(s[kind] || 'denied', kind, ''), kind) };
    } else {
      await (kind === 'mail' ? probeMail() : probeNotes());
      noteScript(kind as 'notes' | 'mail', 'granted');
    }
  } catch (e) {
    if ((kind === 'notes' || kind === 'mail') && e instanceof MacError && e.code === 'denied') noteScript(kind as 'notes' | 'mail', 'denied');
    return { ok: false, status: 409, error: blockedText(e, kind) };
  }
  const r = setOn(u.id, kind, true);
  if (r.error) return { ok: false, status: 409, error: r.error };
  record({ actor: u.id, actorType: 'user', action: 'mac.connected', subject: kind, summary: `${u.name} let Sullam use ${APP_NAME[kind]} on this Mac`, data: { kind } });
  return { ok: true };
}

macRouter.post('/allow', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!isKind(b?.kind)) return c.json({ error: 'Name calendar, reminders, contacts, notes or mail.' }, 400);
  const r = await connectApp(u, b.kind as MacKind);
  if (r.ok) return c.json({ ok: true });
  return c.json(r.status === 409 ? { ok: false, ...(r.macos ? { macos: r.macos } : {}), error: r.error } : { error: r.error }, r.status);
});

macRouter.put('/access', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!isKind(b?.kind) || typeof b?.on !== 'boolean') return c.json({ error: 'Send { kind, on }.' }, 400);
  if (b.on && !mayConnect(u)) return c.json({ error: 'An administrator connects the apps on this Mac.' }, 403);
  const r = setOn(u.id, b.kind, b.on);
  if (r.error) return c.json({ error: r.error }, 409);
  // Home's Today card shows the change at once, not after its minute.
  forgetMacToday(u.id);
  record({ actor: u.id, actorType: 'user', action: b.on ? 'mac.connected' : 'mac.disconnected', subject: b.kind, summary: `${u.name} ${b.on ? 'let Sullam use' : 'stopped Sullam using'} ${APP_NAME[b.kind as MacKind]} on this Mac`, data: { kind: b.kind } });
  return c.json({ ok: true });
});

macRouter.post('/try', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (!isKind(b?.kind)) return c.json({ error: 'Name calendar, reminders, contacts, notes or mail.' }, 400);
  const kind = b.kind as MacKind;
  try {
    if (kind === 'calendar') {
      const r = await mac<{ calendars: { account: string }[] }>('calendar.list', {});
      return c.json({ ok: true, count: r.calendars.length, accounts: [...new Set(r.calendars.map((x) => x.account).filter(Boolean))].slice(0, 6) });
    }
    if (kind === 'reminders') {
      const r = await mac<{ lists: { account: string }[] }>('reminders.lists', {});
      return c.json({ ok: true, count: r.lists.length, accounts: [...new Set(r.lists.map((x) => x.account).filter(Boolean))].slice(0, 6) });
    }
    if (kind === 'contacts') {
      const r = await mac<{ total: number }>('contacts.find', { query: 'a', limit: 1 }).catch((e) => (e instanceof MacError && e.code === 'bad_request' ? { total: 0 } : Promise.reject(e)));
      return c.json({ ok: true, count: r.total, accounts: [] });
    }
    if (kind === 'mail') {
      const accounts = await probeMail();
      noteScript('mail', 'granted');
      return c.json({ ok: true, count: accounts.length, accounts: accounts.slice(0, 6) });
    }
    const n = await probeNotes();
    noteScript('notes', 'granted');
    return c.json({ ok: true, count: n, accounts: [] });
  } catch (e) {
    return c.json({ ok: false, error: blockedText(e, kind) }, 409);
  }
});

const PANES: Record<string, string> = {
  calendar: 'Privacy_Calendars',
  reminders: 'Privacy_Reminders',
  contacts: 'Privacy_Contacts',
  notes: 'Privacy_Automation',
  mail: 'Privacy_Automation',
  automation: 'Privacy_Automation',
  files: 'Privacy_FilesAndFolders',
  accessibility: 'Privacy_Accessibility',
  screen: 'Privacy_ScreenCapture',
};
macRouter.post('/open', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any;
  const pane = PANES[String(b?.pane || '')];
  if (!pane) return c.json({ error: 'No such page of System Settings.' }, 400);
  if (!scriptOn()) return c.json({ error: 'This works in the Sullam app on a Mac.' }, 400);
  const open = process.env.SULLAM_MAC_OPEN || '/usr/bin/open';
  await new Promise<void>((resolve) => execFile(open, [`x-apple.systempreferences:com.apple.preference.security?${pane}`], { timeout: 8000 }, () => resolve()));
  return c.json({ ok: true });
});

// ---- Undo --------------------------------------------------------------------------------------------
const UNDOABLE = new Set(['calendar_add', 'calendar_change', 'calendar_remove', 'reminder_add', 'reminder_change', 'reminder_remove', 'note_write', 'mail_change']);
macRouter.post('/undo', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  const step = getStep(String(b?.stepId || ''));
  const job = step ? getJob(step.job_id) : null;
  if (!step || !job || job.user_id !== u.id) return c.json({ error: 'No such change.' }, 404);
  if (step.status !== 'done' || !UNDOABLE.has(String(step.tool))) return c.json({ error: 'Only a finished change on this Mac can be put back.' }, 400);
  const res = step.result || {};
  const d = res.data || {};
  if (res.undone) return c.json({ error: 'This change was already put back.', undone: res.undone }, 409);
  let shown = '';
  try {
    switch (step.tool) {
      case 'calendar_add':
        await mac('calendar.remove', { id: d.event?.id });
        shown = `removed “${d.event?.title}” from your calendar`;
        break;
      case 'calendar_change': {
        const e = d.before;
        if (d.span === 'future') return c.json({ error: 'A change to later repeats is put back in Calendar itself.' }, 409);
        await mac('calendar.change', { id: d.event?.id || e.id, occ: d.event?.occ, set: { title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location ?? '', notes: e.notes ?? '', calendar: e.calendar } });
        shown = `put back “${e.title}” as it was`;
        break;
      }
      case 'calendar_remove': {
        const e = d.before;
        if (e.repeats) return c.json({ error: 'A repeating event that was removed is put back in Calendar itself.' }, 409);
        await mac('calendar.add', { title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, notes: e.notes, calendar: e.calendar });
        shown = `put “${e.title}” back in your calendar`;
        break;
      }
      case 'reminder_add':
        await mac('reminders.remove', { id: d.reminder?.id });
        shown = `removed the reminder “${d.reminder?.title}”`;
        break;
      case 'reminder_change': {
        const r = d.before;
        await mac('reminders.change', { id: r.id, set: { title: r.title, done: r.done, due: r.due ? (r.dueHasTime ? r.due : String(r.due).slice(0, 10)) : '', notes: r.notes ?? '', list: r.list } });
        shown = `put back the reminder “${r.title}”`;
        break;
      }
      case 'reminder_remove': {
        const r = d.before;
        await mac('reminders.add', { title: r.title, due: r.due ? (r.dueHasTime ? r.due : String(r.due).slice(0, 10)) : undefined, notes: r.notes, list: r.list, priority: r.priority });
        shown = `put the reminder “${r.title}” back`;
        break;
      }
      case 'mail_change': {
        const back: Record<string, Change> = { read: 'unread', unread: 'read', flag: 'unflag', unflag: 'flag' };
        if (!back[d.action]) return c.json({ error: 'Archived or moved messages are moved back in Mail itself.' }, 409);
        const mine = (d.refs as string[]).filter((r) => r.startsWith('i_'));
        const theirs = (d.refs as string[]).filter((r) => !r.startsWith('i_'));
        if (theirs.length) await change(theirs, back[d.action]);
        if (mine.length) await imapChange(u.id, mine, back[d.action] as 'read' | 'unread' | 'flag' | 'unflag');
        shown = `put back ${d.refs.length} message${d.refs.length === 1 ? '' : 's'}`;
        break;
      }
      case 'note_write':
        if (d.mode === 'create') {
          await removeNote(d.id);
          shown = `removed the note “${d.title}”`;
        } else {
          await restoreNote(d.id, d.before);
          shown = 'put the note back as it was';
        }
        break;
    }
  } catch (e) {
    const kind = String(step.tool).startsWith('calendar') ? 'calendar' : String(step.tool).startsWith('reminder') ? 'reminders' : String(step.tool).startsWith('mail') ? 'mail' : 'notes';
    return c.json({ error: e instanceof MacError ? blockedText(e, kind as MacKind) : (e as Error).message }, 409);
  }
  const undone = new Date().toISOString();
  updateStep(step.id, { result: { ...res, undone } });
  record({ actor: u.id, actorType: 'user', action: 'mac.undo', subject: step.id, summary: `${u.name} ${shown}`, data: { tool: step.tool, jobId: job.id } });
  return c.json({ ok: true, shown, undone });
});
