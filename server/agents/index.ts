// Outside agents feature: other agents (local ACP programs, A2A agents, workflow webhooks, agent
// gateways) that Sullam's agent can hand a sub-task to, each as one policy-checked tool.
import type { Feature } from '../feature.ts';
import { agentRoutes } from './routes.ts';
import { resetAgents, startAgents } from './run.ts';
import { listAgents, saveAgent } from './store.ts';
import { config } from '../config.ts';

export const feature: Feature = {
  id: 'agents',
  register(api) {
    api.route('/agents', agentRoutes());
  },
  seed(pack) {
    // The demo shows one local agent ready to switch on; nothing leaves the server.
    const sample = config.agents.local.find((d) => d.id === 'letter-checker');
    if (!sample || !pack?.meta?.demo || listAgents().length) return;
    saveAgent({
      name: 'Letter checker',
      kind: 'acp',
      url: '',
      headers: {},
      config: { localId: sample.id, preset: 'sample' },
      enabled: true,
      residency: 'on-premises',
      maxClass: 'confidential',
      desks: [],
      roles: [],
      risk: 'draft',
      askFirst: false,
      timeoutS: 60,
      description: 'Checks a letter before it goes out: reference number, dates, both languages, length and a closing line. Runs on this server, offline.',
      createdBy: 'system',
    });
  },
  start() {
    startAgents();
  },
  reset() {
    resetAgents();
  },
};
