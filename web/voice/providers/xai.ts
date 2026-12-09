// The Grok Voice call. One speech-to-speech model holds the conversation (the talker): the page streams
// it the microphone and plays what it says the moment it arrives. The service listens for turns itself,
// so the person can cut in by just speaking, and it hears and answers English, Chinese, Arabic and more.
// For anything that needs the person's files, records, apps or an action, the talker calls start_task,
// which runs the same agent job as a typed message (the doer); the result is told to the talker when the
// conversation has a pause. The page connects with a token that lasts minutes; the server gives the
// session (instructions, voice, tools) and the page sends it as the first message.
import { errorText } from '../../lib/errors.ts';
import { api } from '../../lib/api.ts';
import type { CallCtx, Engine } from '../call.ts';

const RANK = ['public', 'internal', 'confidential', 'secret'];
const CHUNK = 800; // 50 ms of 16 kHz sound per message
const OUT_RATE = 24_000;
/** Sound kept while the connection opens, so the first words are not lost. */
const EARLY_MAX = 16_000 * 4;

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length + (bin.length & 1));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const pcm16 = (f: Float32Array) => {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * 32767);
  return out;
};

interface Task {
  jobId: string;
  off(): void;
}

export function startXai(ctx: CallCtx): Engine {
  const { player, session } = ctx;
  let live = session.live!;
  let ws: WebSocket | null = null;
  let ready = false;
  let everReady = false;
  let stopped = false;
  let muted = false;
  let reconnecting = false;
  let setupTimer: number | null = null;
  /** The service's id for this conversation: a reconnection carries on from it. */
  let conversationId: string | null = null;
  let early: Float32Array[] = [];
  let earlyLen = 0;
  let pendingIn = new Float32Array(0);
  /** Loudest the microphone was before the connection opened: a person already talking is not greeted over. */
  let earlyPeak = 0;
  let greeted = false;

  // The turn in progress.
  /** A response is being made (between response.created and response.done). */
  let responding = false;
  /** A response was asked for and has not started yet. */
  let asked = false;
  let askedTimer: number | null = null;
  /** The next response is not written into the conversation (the greeting, "on it" after a hand-over). */
  let quietNext = false;
  let quiet = false;
  /** The person is talking (between speech_started and speech_stopped). */
  let speaking = false;
  /** The assistant item being played, for trimming it when the person cuts in. */
  let playingItem: string | null = null;
  /** The person pressed Interrupt or cut in: the rest of this response's sound is dropped. */
  let dropTurn = false;
  let said = '';
  let saidAudio = false;
  /** Words the person said whose transcription is complete, waiting to be written into the conversation. */
  let heardDone: string[] = [];
  let heardLive = '';
  let taskInTurn = false;
  /** Function calls of the response in progress, answered before the next response is asked for. */
  let calls: { call_id: string; name: string; arguments: string }[] = [];
  let writes: Promise<unknown> = Promise.resolve();
  const tasks = new Map<string, Task>();
  /** News for the talker ("[From Sullam] …") waiting for a pause in the conversation. */
  const queue: string[] = [];

  const send = (msg: unknown) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const line = (role: 'user' | 'assistant', text: string) => {
    const t = text.trim();
    if (!t) return;
    writes = writes
      .then(() => api<{ threadId?: string }>('voice/line', { body: { callId: session.callId, role, text: t } }))
      .then((r) => ctx.thread((r as any)?.threadId))
      .catch(() => {});
  };
  const status = () => {
    if (stopped) return;
    ctx.set({ status: player.busy ? 'speaking' : speaking ? 'listening' : responding || asked || tasks.size ? 'thinking' : 'listening', pending: responding || asked });
  };
  /** Ask the talker to speak. `instructions` changes this one response only. */
  const respond = (opts: { quiet?: boolean; instructions?: string } = {}) => {
    send({ type: 'response.create', ...(opts.instructions ? { response: { instructions: opts.instructions } } : {}) });
    quietNext = !!opts.quiet;
    asked = true;
    if (askedTimer) window.clearTimeout(askedTimer);
    // A request the service dropped must not hold back everything after it.
    askedTimer = window.setTimeout(() => {
      asked = false;
      status();
      void deliver();
    }, 10_000);
    status();
  };
  player.onIdle = () => {
    status();
    void deliver();
  };

  /** Give the talker any waiting news once nobody is talking and nothing is playing. */
  let delivering = false;
  async function deliver() {
    if (delivering || !queue.length || !ready || stopped) return;
    if (responding || asked || speaking || player.busy) return;
    delivering = true;
    try {
      await player.idle();
      // A short pause so the news does not land on the last word.
      await new Promise((r) => window.setTimeout(r, 250));
      if (stopped || responding || asked || speaking || player.busy || !queue.length) return;
      const text = queue.splice(0).join('\n');
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
      // The full answer is already in the conversation: what is said about it is not written again.
      respond({ quiet: true });
    } finally {
      delivering = false;
    }
  }
  const tell = (text: string) => {
    queue.push(`[From Sullam, not from the person] ${text}`);
    void deliver();
  };

  /** What was said in a finished turn goes into the conversation, so it can be read afterwards. */
  function endTurn() {
    // A task has its own messages in the conversation (the request and the full answer), so what was
    // said around it is not written twice. Plain talk is written as it was spoken.
    if (!taskInTurn) for (const h of heardDone) line('user', h);
    if (!taskInTurn && !quiet) line('assistant', said);
    heardDone = [];
    said = '';
    saidAudio = false;
    taskInTurn = false;
    quiet = false;
  }

  async function runTool(fc: { call_id: string; name: string; arguments: string }): Promise<unknown> {
    let args: any = {};
    try {
      args = JSON.parse(fc.arguments || '{}');
    } catch {
      /* no arguments */
    }
    let r: any;
    try {
      r = await api('voice/tool', { body: { callId: session.callId, name: fc.name, args } });
    } catch (e) {
      return { error: errorText(e) };
    }
    if (fc.name === 'start_task' && r?.jobId) {
      ctx.thread(r.threadId);
      ctx.set({ jobId: r.jobId, work: '', workAr: '', waiting: null });
      const t: Task = { jobId: r.jobId, off: () => {} };
      tasks.set(r.jobId, t);
      t.off = ctx.watch(t.jobId, {
        step: (row) => row?.status === 'running' && ctx.set({ work: row.title || '', workAr: row.title_ar || '' }),
        approval: (row) => {
          ctx.set({ waiting: 'approval' });
          tell(`The task has stopped for a decision that is waiting on the person's screen${row?.preview ? `: ${String(row.preview).slice(0, 200)}` : ''}. Tell them now, in one sentence, that it is on their screen.`);
        },
        question: (row) => {
          ctx.set({ waiting: 'question' });
          tell(`The task has a question for the person, shown on their screen: ${String(row?.question || '').slice(0, 300)} Ask them now and tell them to answer on screen.`);
        },
        decided: () => ctx.set({ waiting: null }),
        done: (brief) => void taskDone(t, brief),
      });
      status();
      return { status: 'started', note: 'The worker is on it. Its result will arrive as a message that starts with [From Sullam]. Keep talking with the person meanwhile.' };
    }
    return r?.result ?? { error: 'No result.' };
  }

  async function taskDone(t: Task, brief: any) {
    t.off();
    tasks.delete(t.jobId);
    let answer = '';
    let held = false;
    try {
      const full = await api<{ job: { final_text?: string; error?: string; data_class?: string } }>(`jobs/${t.jobId}`);
      // Work that reached a class above what this service may receive is not read out; it is on screen.
      held = !!live.ceiling && RANK.indexOf(full.job.data_class || 'internal') > RANK.indexOf(live.ceiling);
      answer = held ? '' : String(full.job.final_text || full.job.error || '');
    } catch {
      /* the status alone is told */
    }
    if (stopped) return;
    if (ctx.get().jobId === t.jobId) ctx.set({ jobId: null, work: '', workAr: '', waiting: null });
    const result = {
      status: String(brief?.status || 'done'),
      answer: answer.slice(0, 2400),
      note: held ? 'The answer is on the person’s screen. It holds material that may not be read out by this voice service: tell them to read it there, without guessing what it says.' : 'The full answer is on the person’s screen.',
    };
    tell(`Task result: ${JSON.stringify(result)} Tell them the outcome briefly, in the language you are speaking with them.`);
    status();
  }

  /** The response is over: answer its function calls, then let the talker carry on once its sound has played. */
  async function afterResponse(fcs: typeof calls, spoke: boolean) {
    if (!fcs.length) return;
    const outs = await Promise.all(fcs.map((fc) => runTool(fc)));
    if (stopped) return;
    fcs.forEach((fc, i) => send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: fc.call_id, output: JSON.stringify(outs[i]) } }));
    // "On it" was already said before handing over: the talker waits for the person instead of talking again.
    const handedOver = fcs.some((fc) => fc.name === 'start_task');
    if (spoke && fcs.every((fc) => fc.name === 'start_task')) return;
    await player.idle();
    if (stopped || speaking) return;
    respond({ quiet: handedOver });
  }

  /** The person started talking over the assistant: stop at once, and keep only what they heard. */
  function cutIn() {
    if (player.busy && playingItem) send({ type: 'conversation.item.truncate', item_id: playingItem, content_index: 0, audio_end_ms: player.played() });
    if (player.busy || responding) dropTurn = true;
    player.stop();
  }

  function onMessage(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m.type) {
      case 'conversation.created':
        if (m.conversation?.id) conversationId = String(m.conversation.id);
        return;
      case 'session.updated': {
        if (ready) return;
        ready = true;
        everReady = true;
        if (setupTimer) window.clearTimeout(setupTimer);
        // What the microphone heard while connecting goes first, then the live sound.
        for (const f of early) push(f);
        early = [];
        earlyLen = 0;
        if (!greeted) {
          greeted = true;
          // Picked up like a phone call, unless the person is already talking. The greeting is not kept.
          if (earlyPeak < 0.03)
            respond({
              quiet: true,
              instructions: `The call has just connected. Greet the person in one very short, casual line, like picking up the phone, in the language of your earlier conversation if there is one, otherwise ${ctx.lang === 'ar' ? 'Arabic' : 'English'}. At most one short question, such as "What can I do?".`,
            });
        }
        status();
        void deliver();
        return;
      }
      case 'input_audio_buffer.speech_started':
        speaking = true;
        heardLive = '';
        cutIn();
        ctx.set({ heard: '' });
        status();
        return;
      case 'input_audio_buffer.speech_stopped':
        speaking = false;
        ctx.set({ status: 'thinking' });
        return;
      case 'conversation.item.input_audio_transcription.updated':
        heardLive = String(m.transcript || '');
        ctx.set({ heard: heardLive.trim() });
        return;
      case 'conversation.item.input_audio_transcription.completed': {
        const t = String(m.transcript || heardLive).trim();
        heardLive = '';
        if (t) {
          heardDone.push(t);
          ctx.set({ heard: t });
        }
        return;
      }
      case 'response.created':
        responding = true;
        asked = false;
        if (askedTimer) window.clearTimeout(askedTimer);
        quiet = quietNext;
        quietNext = false;
        dropTurn = false;
        said = '';
        saidAudio = false;
        calls = [];
        player.mark();
        status();
        return;
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        if (dropTurn || !m.delta) return;
        playingItem = m.item_id ? String(m.item_id) : playingItem;
        const bytes = unb64(String(m.delta));
        player.pcm(new Int16Array(bytes.buffer, 0, bytes.length >> 1), OUT_RATE);
        saidAudio = true;
        ctx.set({ status: 'speaking' });
        return;
      }
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        if (dropTurn) return;
        said += String(m.delta || '');
        ctx.set({ said: said.trim() });
        return;
      case 'response.function_call_arguments.done':
        calls.push({ call_id: String(m.call_id || ''), name: String(m.name || ''), arguments: String(m.arguments || '{}') });
        return;
      case 'response.done': {
        responding = false;
        const fcs = calls;
        const spoke = saidAudio || !!said.trim();
        calls = [];
        // A hand-over writes its own request and answer into the conversation.
        if (fcs.some((fc) => fc.name === 'start_task')) taskInTurn = true;
        endTurn();
        void afterResponse(fcs, spoke).then(() => deliver());
        status();
        if (!fcs.length) void deliver();
        return;
      }
      case 'error': {
        const why = String(m.error?.message || m.message || 'The realtime voice reported a problem.');
        console.warn('[voice] realtime error:', why);
        if (!ready) return lost(why);
        // Most errors leave the session open; a response that was asked for may not come.
        if (asked && !responding) {
          asked = false;
          if (askedTimer) window.clearTimeout(askedTimer);
          status();
          void deliver();
        }
        return;
      }
    }
  }

  function push(f: Float32Array) {
    const all = new Float32Array(pendingIn.length + f.length);
    all.set(pendingIn);
    all.set(f, pendingIn.length);
    let at = 0;
    for (; at + CHUNK <= all.length; at += CHUNK) send({ type: 'input_audio_buffer.append', audio: b64(new Uint8Array(pcm16(all.subarray(at, at + CHUNK)).buffer)) });
    pendingIn = all.slice(at);
  }

  function open() {
    ready = false;
    const url = conversationId ? `${live.url}${live.url.includes('?') ? '&' : '?'}conversation_id=${encodeURIComponent(conversationId)}` : live.url;
    let sock: WebSocket;
    try {
      sock = new WebSocket(url, [`xai-client-secret.${live.token}`]);
    } catch (e) {
      lost(errorText(e));
      return;
    }
    ws = sock;
    setupTimer = window.setTimeout(() => !ready && sock === ws && lost('The realtime voice did not answer.'), 12_000);
    sock.onopen = () => sock.send(JSON.stringify({ type: 'session.update', session: live.session || {} }));
    sock.onmessage = (e) => sock === ws && typeof e.data === 'string' && onMessage(e.data);
    sock.onclose = (e) => sock === ws && !stopped && !reconnecting && lost(e.reason || 'The realtime voice closed the connection.');
    sock.onerror = () => {};
  }

  /** The connection is gone. Before it ever worked: the next voice the call may use, or say why. After: connect again and carry on. */
  function lost(why: string) {
    if (stopped) return;
    if (setupTimer) window.clearTimeout(setupTimer);
    if (!everReady) {
      shut();
      if (session.canFallBack) ctx.fallBack(why);
      else ctx.fail('failed', why);
      return;
    }
    void reconnect(why);
  }

  let tries = 0;
  async function reconnect(why = '') {
    if (reconnecting || stopped) return;
    reconnecting = true;
    tries += 1;
    ready = false;
    responding = false;
    asked = false;
    speaking = false;
    player.stop();
    ctx.set({ status: 'connecting' });
    try {
      if (tries > 3) throw new Error(why || 'The realtime voice keeps dropping.');
      // A moment's pause on a repeat, so a flaky network has time to come back.
      if (tries > 1) await new Promise((r) => window.setTimeout(r, 800 * tries));
      const s = await api<{ live: typeof live }>('voice/session', { body: { callId: session.callId } });
      if (stopped) return;
      const old = ws;
      live = s.live;
      open();
      try {
        old?.close();
      } catch {
        /* already closed */
      }
      window.setTimeout(() => (tries = 0), 60_000);
    } catch (e) {
      if (stopped) return;
      shut();
      if (session.canFallBack) ctx.fallBack(why || errorText(e));
      else ctx.fail('lost', why || errorText(e));
    } finally {
      reconnecting = false;
    }
  }

  function shut() {
    for (const t of tasks.values()) t.off();
    tasks.clear();
    const sock = ws;
    ws = null;
    try {
      sock?.close();
    } catch {
      /* already closed */
    }
    player.stop();
    player.onIdle = null;
  }

  ctx.set({ status: 'connecting' });
  open();

  return {
    samples(s) {
      // The meter moves even before the connection is ready.
      let sum = 0;
      for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
      const rms = Math.sqrt(sum / Math.max(1, s.length));
      ctx.level(Math.min(1, Math.sqrt(rms) * 2.4));
      if (muted) return;
      // With "cut in" off, the microphone is closed while the assistant speaks.
      if (!session.cutIn && player.busy) return;
      if (!ready) {
        // Kept until the connection opens (the last few seconds only).
        earlyPeak = Math.max(earlyPeak, rms);
        early.push(s.slice());
        earlyLen += s.length;
        while (earlyLen > EARLY_MAX && early.length > 1) earlyLen -= early.shift()!.length;
        return;
      }
      push(s);
    },
    mute(on) {
      muted = on;
      if (on) pendingIn = new Float32Array(0);
    },
    text(t) {
      // Typed instead of said: it stops what is being said, goes in as the person's words, and is answered out loud.
      cutIn();
      if (responding) send({ type: 'response.cancel' });
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } });
      line('user', t);
      ctx.set({ heard: t });
      respond();
    },
    interrupt() {
      cutIn();
      if (responding) send({ type: 'response.cancel' });
      status();
    },
    stop() {
      stopped = true;
      if (setupTimer) window.clearTimeout(setupTimer);
      if (askedTimer) window.clearTimeout(askedTimer);
      // What was said in the turn that was cut short is still kept.
      if (heardLive.trim()) heardDone.push(heardLive.trim());
      endTurn();
      shut();
      return writes;
    },
  };
}
