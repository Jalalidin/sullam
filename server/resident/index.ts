// The resident agent: standing goals, the router that turns every input into a ticket, workers that run
// one ticket each, the watchdog, watchers and reach on the phone. See server/resident/types.ts.
import type { Feature } from '../feature.ts';
import { isActive, listUsers } from '../auth.ts';
import { registerAttentionSource } from '../agent/attention.ts';
import { registerActorNamer } from '../modules/registry.ts';
import './store.ts';
import { defaultAgent, getAgent, journalBrief } from './agents.ts';
import { setAgentResolver, setChatAgentResolver } from '../agent/api.ts';
import { setJournalReader } from '../agent/prompt.ts';
import { chatAs, runSettled } from './agent-chat.ts';
import { onSettled } from './worker.ts';
import { registerResidentTools } from './tools.ts';
import { registerAgentTools } from './agent-tools.ts';
import { registerMissionTools } from './mission-tools.ts';
import { residentRouter } from './routes.ts';
import { attentionItems } from './status.ts';
import { pump } from './router.ts';
import { startWatchdog, stopWatchdog, sweep } from './watchdog.ts';
import { startWatchers, stopWatchers } from './watchers.ts';
import { stopSchedules, syncSchedules } from './schedule.ts';
import { startAllPollers, stopAllPollers } from './telegram.ts';
import { startNoticing, stopNoticing } from './notice.ts';
import { startReminding, stopReminding } from './remind.ts';
import { startLongWork, stopLongWork } from './long.ts';
import { startUpkeep, stopUpkeep } from './upkeep.ts';
import { setReachRule } from '../notify.ts';
import { awakeDeadline, judge, startReach, stopReach } from './reach.ts';
import { setLapseClock, startLapses, stopLapses } from '../agent/harness.ts';
import { getPrefs } from './prefs.ts';

// Every notification asks the one rule whether it reaches out now, later, or stays in the bell, and why.
setReachRule(judge);
// A request from work nobody watches waits the person's chosen hours, outside quiet hours.
setLapseClock({
  hours: (userId) => getPrefs(userId).lapseHours,
  until: (userId, from) => {
    const p = getPrefs(userId);
    return p.lapseHours ? awakeDeadline(p, from, p.lapseHours) : null;
  },
});

registerAttentionSource('resident', attentionItems);

export const feature: Feature = {
  id: 'resident',
  register(api) {
    api.route('/resident', residentRouter);
    registerResidentTools();
    registerAgentTools();
    registerMissionTools();
    // A run reads its agent's journal at its own class (agent/prompt.ts).
    setJournalReader((id, at, clearance) => (getAgent(id) ? journalBrief(id, at, clearance) : null));
    setAgentResolver((userId) => {
      const a = defaultAgent(userId);
      return { id: a.id, name: a.name, instructions: a.instructions, journal: journalBrief(a.id) };
    });
    // An agent's own conversation is worked on as that agent; its runs end up there too.
    setChatAgentResolver(chatAs);
    onSettled(runSettled);
  },
  start() {
    syncSchedules();
    startWatchdog();
    startWatchers();
    startNoticing();
  },
  ready() {
    // Work cut off when the app closed is picked up once; anything left in line starts.
    sweep();
    pump();
    // Only people who can still sign in: nobody who left is listened to.
    startAllPollers(listUsers().filter(isActive).map((u: any) => u.id));
    // After the pollers, so a reminder due while the app was closed can reach the phone.
    startReminding();
    // After the watchdog's first sweep, so parts cut off by a restart are started again before the next is judged.
    startLongWork();
    // Trimming, limits and concerns; its first pass waits a minute.
    startUpkeep();
    // What waited for quiet hours to end goes out when they do; requests nobody answered lapse.
    startReach();
    startLapses();
  },
  reset() {
    stopSchedules();
    stopWatchdog();
    stopWatchers();
    stopAllPollers();
    stopNoticing();
    stopReminding();
    stopLongWork();
    stopUpkeep();
    stopReach();
    stopLapses();
  },
};

registerActorNamer((by, lang) => (by === 'agent:watchdog' ? (lang === 'ar' ? 'مراقب سُلّم' : 'Sullam watchdog') : undefined));
