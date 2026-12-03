// Attachments feature: files, links, pasted text and Library documents added to a chat message.
import type { Feature } from '../feature.ts';
import './store.ts';
import { router } from './routes.ts';
import { registerAttachmentTools } from './tools.ts';

export const feature: Feature = {
  id: 'attachments',
  register(api) {
    registerAttachmentTools();
    api.route('/attachments', router);
  },
};
