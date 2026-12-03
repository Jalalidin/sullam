// Folders on this computer the person shared with Sullam: the agent's list_folder, find_files,
// read_file, write_file and move_file tools, and their settings (Settings → Tools and access).
import type { Feature } from '../feature.ts';
import { foldersRouter } from './routes.ts';
import { registerFolderTools } from './tools.ts';
import './store.ts';

export const feature: Feature = {
  id: 'folders',
  register(api) {
    registerFolderTools();
    api.route('/folders', foldersRouter);
  },
};
