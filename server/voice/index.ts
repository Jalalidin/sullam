// Voice: speaking to Sullam. Dictation types what the person says into the message box, through Grok's
// streaming transcription when an xAI key is connected (live-dictate.ts) or the speech model on this
// computer (dictate.ts); a call is a conversation out loud (server/voice/call.ts), on this computer
// with open-source speech models (server/voice/local) or through a realtime service. On the desktop app
// those models arrive by themselves after the start (local/autofetch.ts), so calls work out of the box.
import type { Feature } from '../feature.ts';
import { callRouter, resetCalls, startVoiceFetch } from './call.ts';
import { dictateRouter } from './dictate.ts';
import { liveDictateRouter, resetLiveDictation } from './live-dictate.ts';

export const feature: Feature = {
  id: 'voice',
  register(api) {
    api.route('/dictate/live', liveDictateRouter);
    api.route('/dictate', dictateRouter);
    api.route('/voice', callRouter);
  },
  ready() {
    startVoiceFetch();
  },
  reset() {
    resetCalls();
    resetLiveDictation();
  },
};
