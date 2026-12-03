// The model's view rebuilt from a job's event log: a pure fold with no database, shared by the server
// (server/agent/transcript.ts) and scripts/replay.mts.
import type { ChatMessage } from '../providers/types.ts';

export type EventKind = 'start' | 'msg' | 'mask' | 'compact' | 'rewind' | 'end';
export interface JobEvent {
  seq: number;
  kind: EventKind;
  turn: number | null;
  data: any;
  at: string;
}

/** The events that count: a rewind drops what came after its point and before it. */
export function settled(events: JobEvent[], upTo = Infinity): JobEvent[] {
  const out: JobEvent[] = [];
  for (const e of events) {
    if (e.seq > upTo) break;
    if (e.kind === 'rewind') {
      while (out.length && out[out.length - 1].seq > e.data.to) out.pop();
      continue;
    }
    out.push(e);
  }
  return out;
}

/** What the model was shown, rebuilt from the events (up to `upTo`, when given). */
export function viewOf(events: JobEvent[], upTo?: number): { messages: ChatMessage[]; userAt: number } {
  let messages: ChatMessage[] = [];
  let userAt = -1;
  for (const e of settled(events, upTo)) {
    if (e.kind === 'start') {
      messages = (e.data.messages as ChatMessage[]).map((m) => ({ ...m }));
      userAt = e.data.userAt;
    } else if (e.kind === 'msg') messages.push({ ...e.data });
    else if (e.kind === 'mask') {
      for (const it of e.data.items as { at: number; stub: string }[]) if (messages[it.at]) messages[it.at] = { ...messages[it.at], content: it.stub };
    } else if (e.kind === 'compact') {
      // Making room: messages[from, to) gave way to the replacement (a summary, and what is kept after it).
      messages.splice(e.data.from, e.data.to - e.data.from, ...(e.data.replacement as ChatMessage[]).map((m) => ({ ...m })));
      userAt = e.data.userAt;
    }
  }
  return { messages, userAt };
}

