// Files Sullam makes in a conversation: Word, Excel, Markdown, CSV, JSON, web pages, drawings.
import type { Feature } from '../feature.ts';
import { registerCreateTools } from './tools.ts';

export const feature: Feature = {
  id: 'create',
  register() {
    registerCreateTools();
  },
};
