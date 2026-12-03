// Folders on this computer shared with Sullam: one place that opens the desktop app's folder picker and
// tells the server, used by Settings → Tools and access and by the plus menu.
import { api } from './api.ts';
import { desktop } from './desktop.ts';

export interface SharedFolder {
  id: string;
  name: string;
  path: string;
  canWrite: boolean;
  added: string;
}
export interface FoldersView {
  /** False on a server shared by a team: folders are a desktop app capability. */
  available: boolean;
  folders: SharedFolder[];
  added?: string;
}

/** The system folder picker exists: the desktop app, talking to the server on this computer. */
export const canPickFolder = !!desktop?.pickFolder && desktop.mode === 'local';

/**
 * Shares a folder: the one typed, or the one chosen in the system picker. Returns the new list and the
 * folder just added, or null when the person cancelled the picker.
 */
export async function shareFolder(words: { title: string; button: string }, typed?: string): Promise<{ view: FoldersView; folder: SharedFolder | undefined } | null> {
  const p = typed?.trim() || (canPickFolder ? await desktop!.pickFolder!(words) : null);
  if (!p) return null;
  const view = await api<FoldersView>('folders', { method: 'POST', body: { path: p } });
  return { view, folder: view.folders.find((f) => f.id === view.added) };
}

/** Shows a file or folder in Finder (desktop app only). */
export const reveal = (p: string) => desktop?.reveal?.(p);
export const canReveal = !!desktop?.reveal && desktop.mode === 'local';

/** Shows a file from a shared folder in Finder, given its place as Sullam shows it ("Documents/notes.md"). */
export async function revealShared(shown: string): Promise<boolean> {
  const r = await api<{ abs: string; exists: boolean }>('folders/locate', { method: 'POST', body: { path: shown } });
  if (!r.exists) return false;
  reveal(r.abs);
  return true;
}

/** The lines of a text; a newline at the very end does not start another line. */
export const linesOf = (s: string) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));

/** Line by line: what stays, what goes, what comes. Long texts fall back to "all replaced". */
export function lineDiff(a: string, b: string): { op: ' ' | '-' | '+'; text: string }[] {
  const x = linesOf(a);
  const y = linesOf(b);
  // Same start and end are kept as they are; only the middle is compared.
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const xs = x.slice(s, x.length - e);
  const ys = y.slice(s, y.length - e);
  const head = x.slice(0, s).map((text) => ({ op: ' ' as const, text }));
  const tail = x.slice(x.length - e).map((text) => ({ op: ' ' as const, text }));
  if (xs.length * ys.length > 4_000_000) return [...head, ...xs.map((text) => ({ op: '-' as const, text })), ...ys.map((text) => ({ op: '+' as const, text })), ...tail];
  const n = xs.length;
  const m = ys.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xs[i] === ys[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid: { op: ' ' | '-' | '+'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (xs[i] === ys[j]) (mid.push({ op: ' ', text: xs[i] }), i++, j++);
    else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ op: '-', text: xs[i++] });
    else mid.push({ op: '+', text: ys[j++] });
  }
  while (i < n) mid.push({ op: '-', text: xs[i++] });
  while (j < m) mid.push({ op: '+', text: ys[j++] });
  return [...head, ...mid, ...tail];
}
