// Mail (stage 12): the tools, through the Mac's Mail app (apple.ts). Switched on with the other apps on
// this Mac, in Settings → Connections → This Mac; macOS asks once.
import type { Feature } from '../feature.ts';
import { mailRouter } from './routes.ts';
import { registerMailTools } from './tools.ts';

export const feature: Feature = {
  id: 'mail',
  register(api) {
    registerMailTools();
    api.route('/mail', mailRouter);
  },
};
