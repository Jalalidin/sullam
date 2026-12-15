// The person's own apps on this Mac (stage 11): Calendar, Reminders and Contacts through the Mac helper
// (desktop/mac-helper), Notes through the Notes app. Settings → Connections → This Mac switches each on;
// macOS asks the person once. Only in the Mac app (or with stand-ins in checks).
import type { Feature } from '../feature.ts';
import { setBriefSource } from '../resident/remind.ts';
import { macFor } from './access.ts';
import { mac } from './helper.ts';
import { mailRunning, unreadCount } from '../mail/apple.ts';
import { macRouter } from './routes.ts';
import { registerMacTools } from './tools.ts';
import { commandRuns, registerCommandTool } from './command.ts';
import { macActOn } from './level.ts';
import { allKeptFolders, sweepLeftovers } from './running.ts';
import { registerOpenTool } from './open.ts';
import { registerScriptTool } from './script.ts';
import { registerScreenTools } from '../screen/tools.ts';

/** Today's events and the reminders due today or overdue, for the agenda and the morning brief. */
async function todayOnMac(userId: string, dayStart: string, dayEnd: string) {
  const out: { at?: string; text: string; kind: 'event' | 'reminder' | 'mail' }[] = [];
  const [ev, rem] = await Promise.all([
    macFor(userId, 'calendar') ? mac<{ events: { title: string; start: string; allDay: boolean }[] }>('calendar.events', { from: dayStart, to: dayEnd, limit: 30 }, 6000).catch(() => null) : null,
    macFor(userId, 'reminders') ? mac<{ reminders: { title: string; due?: string; dueHasTime?: boolean }[] }>('reminders.list', { show: 'due', dueBefore: dayEnd, limit: 30 }, 6000).catch(() => null) : null,
  ]);
  for (const e of ev?.events || []) out.push(e.allDay ? { text: `${e.title} (all day)`, kind: 'event' } : { at: new Date(e.start).toISOString(), text: e.title, kind: 'event' });
  for (const r of rem?.reminders || []) {
    const late = r.due && new Date(r.due).toISOString() < dayStart;
    out.push(r.due && r.dueHasTime && !late ? { at: new Date(r.due).toISOString(), text: r.title, kind: 'reminder' } : { text: late ? `Overdue: ${r.title}` : r.title, kind: 'reminder' });
  }
  // How many unread messages, never what they say; and only when Mail is already open.
  if (macFor(userId, 'mail')) {
    const n = (await mailRunning().catch(() => false)) ? await unreadCount().catch(() => 0) : 0;
    if (n) out.push({ text: n === 1 ? '1 unread message in your inbox' : `${n} unread messages in your inbox`, kind: 'mail' });
  }
  return out;
}

export const feature: Feature = {
  id: 'mac',
  register(api) {
    registerMacTools();
    registerCommandTool();
    registerOpenTool();
    registerScriptTool();
    registerScreenTools();
    setBriefSource(todayOnMac);
    api.route('/mac', macRouter);
  },
  // Commands an earlier run kept running (a crash, a quit that could not wait) are ended; old working folders go (stage 17).
  start() {
    if (!macActOn()) return;
    sweepLeftovers(commandRuns(), allKeptFolders);
    const daily = setInterval(() => sweepLeftovers(commandRuns(), allKeptFolders), 86_400_000);
    daily.unref();
  },
};
