// In-process event bus. The browser subscribes over Server-Sent Events; in the pilot this
// becomes Postgres LISTEN/NOTIFY or a Temporal signal without changing callers.
import { EventEmitter } from 'node:events';

export interface BusEvent {
  topic: string; // e.g. job:<id>, thread:<id>, user:<id>, global
  type: string;
  data: any;
  at: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(1000);

export function publish(topic: string, type: string, data: any = {}) {
  const ev: BusEvent = { topic, type, data, at: new Date().toISOString() };
  emitter.emit(topic, ev);
  if (topic !== 'global') emitter.emit('*', ev);
}

// Who may listen to which topic. global and the caller's own user:<id> are always allowed; features
// register guards for their own prefixes (job:, thread:, …). Anything without a guard is refused.
type TopicGuard = (user: { id: string }, rest: string) => boolean;
const guards = new Map<string, TopicGuard>();
export function registerTopicGuard(prefix: string, fn: TopicGuard) {
  guards.set(prefix, fn);
}
export function topicAllowed(user: { id: string }, topic: string) {
  if (topic === 'global' || topic === `user:${user.id}`) return true;
  if (topic.startsWith('user:') || topic === '*') return false;
  for (const [prefix, fn] of guards) if (topic === prefix || topic.startsWith(prefix)) return fn(user, topic.slice(prefix.length));
  return false;
}

// A guard answers once, when a stream opens. A view is asked again for every event, so what one listener is
// shown can stop, or lose its detail, when the thing changed after they began listening (work that rose
// above their clearance) or when one event of a shared topic is not for them (a line of the activity record).
// It returns the event to send (the same one, or a copy with less in it) or null to send nothing; a topic
// with no view, or a listener the view has nothing to say about (null), gets every event as it is.
type EventView = (ev: BusEvent) => BusEvent | null;
type TopicView = (user: { id: string }, rest: string) => EventView | null;
const views = new Map<string, TopicView>();
export function registerTopicView(prefix: string, fn: TopicView) {
  views.set(prefix, fn);
}
export function topicView(user: { id: string }, topic: string): EventView | null {
  for (const [prefix, fn] of views) if (topic === prefix || topic.startsWith(prefix)) return fn(user, topic.slice(prefix.length));
  return null;
}

export function subscribe(topics: string[], fn: (ev: BusEvent) => void): () => void {
  for (const t of topics) emitter.on(t, fn);
  return () => {
    for (const t of topics) emitter.off(t, fn);
  };
}
