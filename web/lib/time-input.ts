// A datetime-local input shows and gives back this browser's wall-clock time, with no zone and no seconds.
// These turn a stored moment into the input's value and the value back into one exact moment, so a server
// on another clock reads the time the person picked.
const pad = (n: number) => String(n).padStart(2, '0');

/** A moment as the value of a datetime-local input ("YYYY-MM-DDTHH:MM"), in this browser's time. */
export const localInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * The input's value as one exact moment. When `was` is the moment the input started from and the value is
 * unchanged, `was` itself goes back, so saving without touching the time keeps its seconds. An empty or
 * unreadable value goes back as it is, for the server to refuse in words.
 */
export const instant = (v: string, was?: string | null) => {
  if (was && v === localInput(was)) return was;
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : v;
};
