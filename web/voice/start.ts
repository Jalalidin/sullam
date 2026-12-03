// Starting a call, from any button that offers one (the phone icon in the top bar, the Talk pill in the
// message box, a "Talk to me" suggestion). talk() must run inside the tap: that is the only moment a
// phone lets a page start sound and keep its screen on (audio.ts). A tap while a call is already on
// brings it forward instead; only the red End button ends a call.
import { primeAudio } from './audio.ts';
import { call } from './call.ts';
import { bringCallForward } from './view.ts';

interface CallContext {
  threadId: string | null;
  aliasId: string | null;
  lang: 'en' | 'ar';
}
let context: CallContext = { threadId: null, aliasId: null, lang: 'en' };

/** The message box on screen says which conversation and model a call started now belongs to. */
export function setCallContext(c: Partial<CallContext>) {
  context = { ...context, ...c };
}

export function talk(over: Partial<CallContext> = {}) {
  if (call.get().status !== 'idle') return bringCallForward();
  const audio = primeAudio();
  bringCallForward();
  void call.start({ ...context, ...over, audio });
}
