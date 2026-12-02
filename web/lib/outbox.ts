// Messages written while the Mac could not be reached (round 15): kept on this phone or computer, per
// conversation (the composer's draft key), and sent in order as soon as the Mac answers again. They stay
// when the app is closed or the page reloads, which on an iPhone happens often. Three days at most; only
// plain words (files and skills need the Mac at once). The browser's storage can be missing or full: then
// a held message lives as long as the page, as before.
export interface Held {
  id: string;
  text: string;
  at: string;
}
const KEY = 'sullam.outbox';
const MAX_AGE = 3 * 86_400_000;

function readAll(): Record<string, Held[]> {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, Held[]>;
    const now = Date.now();
    for (const k of Object.keys(all)) {
      all[k] = (Array.isArray(all[k]) ? all[k] : []).filter((h) => h && typeof h.text === 'string' && now - Date.parse(h.at) < MAX_AGE);
      if (!all[k].length) delete all[k];
    }
    return all;
  } catch {
    return {};
  }
}
function writeAll(all: Record<string, Held[]>) {
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
  } catch {
    /* no storage: kept in the page only */
  }
}

export const outboxOf = (box: string): Held[] => readAll()[box] || [];
export function saveOutbox(box: string, list: Held[]) {
  const all = readAll();
  if (list.length) all[box] = list.slice(0, 20);
  else delete all[box];
  writeAll(all);
}
export const newHeld = (text: string): Held => ({ id: `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, at: new Date().toISOString() });
