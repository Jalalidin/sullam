// Attachments feature: files, links, pasted text and Library documents added to a chat message.
import type { Feature } from '../feature.ts';
import './store.ts';
import { router } from './routes.ts';
import { sweepReadCopies } from './service.ts';
import { registerAttachmentTools } from './tools.ts';

/** Copies of files read from the person's folders, swept a minute after start and then once a day (round 15). */
function sweep() {
  try {
    const r = sweepReadCopies();
    if (r.removed) console.log(`[attachments] removed ${r.removed} copies of files read from your folders (${Math.round(r.bytes / 1024 / 1024)} MB); the originals open instead`);
  } catch (e) {
    console.warn('[attachments] sweep failed:', (e as Error).message);
  }
}

export const feature: Feature = {
  id: 'attachments',
  register(api) {
    registerAttachmentTools();
    api.route('/attachments', router);
  },
  start() {
    setTimeout(sweep, 60_000).unref();
    setInterval(sweep, 24 * 3_600_000).unref();
  },
};
