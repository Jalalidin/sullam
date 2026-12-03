// Running code for the agent (run_code) in a closed box on this computer, and its settings.
import type { Feature } from '../feature.ts';
import { codeRouter } from './routes.ts';
import { warm } from './sandbox.ts';
import { codePlace, registerCodeTools, sweepRuns } from './tools.ts';

export const feature: Feature = {
  id: 'code',
  register(api) {
    registerCodeTools();
    api.route('/code', codeRouter);
  },
  start() {
    if (!codePlace()) return;
    // Looked for in the background: the server does not wait for the interpreters to answer.
    void warm();
    setTimeout(() => sweepRuns(), 5_000).unref();
  },
};
