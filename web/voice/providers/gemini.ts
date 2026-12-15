// The realtime call. A speech model holds the conversation (the talker): the page sends it the
// microphone and plays what it says. For anything that needs the person's documents, systems or an
// action, the talker calls start_task, which runs the same agent job as a typed message (the doer),
// and the result is told to the talker when it arrives. The page connects with a token that lasts
// minutes and has the instructions and the three tools locked in by the server.
import { errorText } from '../../lib/errors.ts';
import { api } from '../../lib/api.ts';
import type { CallCtx, Engine } from '../call.ts';

const RANK = ['public', 'internal', 'confidential', 'secret'];

const CHUNK = 800; // 50 ms of 16 kHz sound per message
const OUT_RATE = 24_000;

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

interface Task {
  /** The talker's own id for its start_task call; the result is the answer to it. */
  callId: string;
  jobId: string;
  /** The talker dropped the call (the person cut in): the result goes in as plain text instead. */
  cancelled: boolean;
  off(): void;
}

export function startLive(ctx: CallCtx): Engine {
  const { player, session } = ctx;
  let live = session.live!;
  let ws: WebSocket | null = null;
  let ready = false;
  let everReady = false;
  let stopped = false;
  let muted = false;
  let handle: string | null = null;
  let reconnecting = false;
  let setupTimer: number | null = null;
  let pendingIn = new Float32Array(0);
  let streamOpen = false;
  /** The person pressed Interrupt: the rest of this turn's sound is dropped. */
  let dropTurn = false;

  // What was said in the turn in progress, kept for the conversation.
  let heard = '';
  let said = '';
  let taskInTurn = false;
  let resultInTurn = false;
  let writes: Promise<unknown> = Promise.resolve();
  const tasks = new Map<string, Task>();

  const send = (msg: unknown) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const tell = (text: string) => send({ realtimeInput: { text } });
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
    // Something was said and nothing has been answered yet: a reply is on its way.
    ctx.set({ status: player.busy ? 'speaking' : tasks.size ? 'thinking' : 'listening', pending: !player.busy && !!heard.trim() && !said.trim() });
  };
  player.onIdle = status;

  function endTurn() {
    // A task has its own messages in the conversation (the request and the full answer), so what was
    // said around it is not written twice. Plain talk is written as it was spoken.
    if (!taskInTurn) line('user', heard);
    if (!taskInTurn && !resultInTurn) line('assistant', said);
    heard = '';
    said = '';
    // The bar goes back to "Just talk"; what Sullam said stays until it speaks again.
    ctx.set({ heard: '' });
    taskInTurn = false;
    resultInTurn = false;
    dropTurn = false;
  }

  async function tool(fc: { id: string; name: string; args?: any }) {
    let r: any;
    try {
      r = await api('voice/tool', { body: { callId: session.callId, name: fc.name, args: fc.args || {} } });
    } catch (e) {
      r = { result: { error: errorText(e) } };
    }
    if (stopped) return;
    if (fc.name === 'start_task' && r?.jobId) {
      taskInTurn = true;
      ctx.thread(r.threadId);
      ctx.set({ jobId: r.jobId, work: '', workAr: '', waiting: null });
      const t: Task = { callId: fc.id, jobId: r.jobId, cancelled: false, off: () => {} };
      tasks.set(fc.id, t);
      t.off = ctx.watch(t.jobId, {
        step: (row) => row?.status === 'running' && ctx.set({ work: row.title || '', workAr: row.title_ar || '' }),
        approval: (row) => {
          ctx.set({ waiting: 'approval' });
          tell(`[From Sullam, not from the person] The task has stopped for a decision that is waiting on the person's screen${row?.preview ? `: ${String(row.preview).slice(0, 200)}` : ''}. Tell them now that it is on their screen.`);
        },
        question: (row) => {
          ctx.set({ waiting: 'question' });
          tell(`[From Sullam, not from the person] The task has a question for the person, shown on their screen: ${String(row?.question || '').slice(0, 300)} Ask them now and tell them to answer on screen.`);
        },
        decided: () => ctx.set({ waiting: null }),
        done: (brief) => void taskDone(t, brief),
      });
      status();
      return; // the answer to this call is the task's result, sent when it is ready
    }
    send({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: { result: r?.result ?? { error: 'No result.' } } }] } });
  }

  async function taskDone(t: Task, brief: any) {
    t.off();
    tasks.delete(t.callId);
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
    const result = { status: String(brief?.status || 'done'), answer: answer.slice(0, 2400), note: held ? 'The answer is on the person’s screen. It holds material that may not be read out by this voice service: tell them to read it there, without guessing what it says.' : 'The full answer is on the person’s screen.' };
    resultInTurn = true;
    if (t.cancelled) tell(`[From Sullam, not from the person] Task update: ${JSON.stringify(result)}`);
    else send({ toolResponse: { functionResponses: [{ id: t.callId, name: 'start_task', response: { result, scheduling: 'WHEN_IDLE' } }] } });
    status();
  }

  function onMessage(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.setupComplete) {
      ready = true;
      everReady = true;
      if (setupTimer) window.clearTimeout(setupTimer);
      status();
      return;
    }
    const sc = m.serverContent;
    if (sc) {
      if (sc.inputTranscription?.text) {
        heard += sc.inputTranscription.text;
        ctx.set({ heard: heard.trim() });
        status();
      }
      if (sc.outputTranscription?.text) {
        said += sc.outputTranscription.text;
        ctx.set({ said: said.trim() });
      }
      for (const p of sc.modelTurn?.parts || []) {
        const d = p?.inlineData?.data;
        if (!d || dropTurn) continue;
        const bytes = unb64(d);
        player.pcm(new Int16Array(bytes.buffer, 0, bytes.length >> 1), OUT_RATE);
        ctx.set({ status: 'speaking' });
      }
      if (sc.interrupted) {
        player.stop();
        status();
      }
      if (sc.turnComplete || sc.interrupted) endTurn();
    }
    for (const fc of m.toolCall?.functionCalls || []) void tool(fc);
    for (const id of m.toolCallCancellation?.ids || []) {
      const t = tasks.get(String(id));
      if (t) t.cancelled = true;
    }
    const up = m.sessionResumptionUpdate;
    if (up?.resumable && up.newHandle) handle = String(up.newHandle);
    if (m.goAway) void reconnect();
  }

  function open() {
    ready = false;
    const sock = new WebSocket(`${live.url}?access_token=${encodeURIComponent(live.token)}`);
    sock.binaryType = 'arraybuffer';
    ws = sock;
    setupTimer = window.setTimeout(() => !ready && sock === ws && lost('The realtime voice did not answer.'), 12_000);
    sock.onopen = () => sock.send(JSON.stringify({ setup: { model: `models/${live.model}` } }));
    sock.onmessage = (e) => sock === ws && onMessage(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data as ArrayBuffer));
    sock.onclose = (e) => sock === ws && !stopped && !reconnecting && lost(e.reason || 'The realtime voice closed the connection.');
    sock.onerror = () => {};
  }

  /** The connection is gone. Before the first answer: the next voice the call may use. After: connect again. */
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
    try {
      const s = await api<{ live: typeof live }>('voice/session', { body: { callId: session.callId, resume: handle } });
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
      if (session.canFallBack && tries <= 2) ctx.fallBack(why || errorText(e));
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
      ctx.level(Math.min(1, Math.sqrt(Math.sqrt(sum / Math.max(1, s.length))) * 2.4));
      // With "cut in" off, the microphone is closed while the assistant speaks.
      const closed = muted || !ready || (!session.cutIn && player.busy);
      if (closed) {
        pendingIn = new Float32Array(0);
        if (streamOpen) {
          streamOpen = false;
          send({ realtimeInput: { audioStreamEnd: true } });
        }
        return;
      }
      const all = new Float32Array(pendingIn.length + s.length);
      all.set(pendingIn);
      all.set(s, pendingIn.length);
      let at = 0;
      for (; at + CHUNK <= all.length; at += CHUNK) {
        const pcm = new Int16Array(CHUNK);
        for (let i = 0; i < CHUNK; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, all[at + i])) * 32767);
        send({ realtimeInput: { audio: { data: b64(new Uint8Array(pcm.buffer)), mimeType: 'audio/pcm;rate=16000' } } });
        streamOpen = true;
      }
      pendingIn = all.slice(at);
    },
    mute(on) {
      muted = on;
    },
    text(t) {
      // Typed instead of said: stop speaking, and send it as the person's words; the answer is spoken.
      player.stop();
      line('user', t);
      ctx.set({ heard: t });
      tell(t);
      status();
    },
    interrupt() {
      dropTurn = true;
      player.stop();
      status();
    },
    stop() {
      stopped = true;
      if (setupTimer) window.clearTimeout(setupTimer);
      // What was said in the turn that was cut short is still kept.
      endTurn();
      shut();
      return writes;
    },
  };
}
