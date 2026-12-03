// Meetings: Sullam listens in on a meeting held in the room or on this computer, keeps the
// transcript, answers questions about it while it runs, and writes the notes when it ends.
import type { Feature } from '../feature.ts';
import { meetingsRouter, resetWriting } from './routes.ts';
import './store.ts';

export const feature: Feature = {
  id: 'meetings',
  register(api) {
    api.route('/meetings', meetingsRouter);
  },
  start() {
    resetWriting();
  },
};
