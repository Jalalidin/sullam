// Integrations feature: Sullam as an MCP server (/mcp) and an A2A agent (/a2a, agent card),
// outside MCP servers as tool sources, and the egress check for outbound calls.
import type { Feature } from '../feature.ts';
import { integrationRoutes } from './routes.ts';
import { mcpRoutes } from './mcp.ts';
import { a2aRoutes, cardHandler } from './a2a.ts';
import { clearDeskCache } from './common.ts';
import { resetClient, signInReturned, startClient } from './mcpClient.ts';
import { CALLBACK_PATH } from './mcpAuth.ts';

export const feature: Feature = {
  id: 'integrations',
  register(api) {
    api.route('/integrations', integrationRoutes());
  },
  start() {
    startClient();
  },
  reset() {
    resetClient();
    clearDeskCache();
  },
  mountRoot(app) {
    app.route('/mcp', mcpRoutes());
    app.route('/a2a', a2aRoutes());
    app.get('/.well-known/agent-card.json', cardHandler);
    // The browser comes back here from a connector's sign-in page (no session: the state ties it to the attempt).
    app.get(CALLBACK_PATH, async (c) => {
      const r = await signInReturned(new URL(c.req.url).searchParams);
      return c.html(r.html, r.ok ? 200 : 400);
    });
  },
};
