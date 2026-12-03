// A call on this computer with the open-source voice (server/voice/local). Everything that decides
// anything runs on the Mac: hearing, knowing when the person has finished, the talker, the voice. The
// page only sends its microphone, a tenth of a second at a time, plays the sound that comes back and
// shows what the server says to show.
import type { CallCtx, CallState, Engine } from '../call.ts';

/** A tenth of a second at 16 kHz. */
const PIECE = 1600;
/** Pieces waiting while the network is slow; older ones are dropped rather than heard late. */
const MAX_BACKLOG = 30;

export function startStream(ctx: CallCtx): Engine {
  const { player, session } = ctx;
  const id = encodeURIComponent(session.callId);
  let stopped = false;
  let muted = false;

  // ---- the microphone, out --------------------------------------------------------------------------------
  let piece = new Int16Array(PIECE);
  let filled = 0;
  const backlog: Int16Array[] = [];
  let inFlight = 0;
  const pump = () => {
    while (!stopped && inFlight < 2 && backlog.length) {
      const body = backlog.shift()!;
      inFlight += 1;
      fetch(`/api/voice/stream/audio?callId=${id}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: body.buffer as ArrayBuffer })
        .then((r) => {
          if (r.status === 404 && !stopped) ctx.fail('lost', 'The call ended on your Mac.');
        })
        .catch(() => {})
        .finally(() => {
          inFlight -= 1;
          pump();
        });
    }
  };
  const samples = (s: Float32Array) => {
    if (stopped || muted) return;
    for (let i = 0; i < s.length; i++) {
      const v = Math.max(-1, Math.min(1, s[i]));
      piece[filled++] = v < 0 ? v * 32768 : v * 32767;
      if (filled === PIECE) {
        backlog.push(piece);
        if (backlog.length > MAX_BACKLOG) backlog.shift();
        piece = new Int16Array(PIECE);
        filled = 0;
      }
    }
    pump();
  };

  const control = (body: Record<string, unknown>) =>
    fetch('/api/voice/stream/control', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ callId: session.callId, ...body }) }).catch(() => {});

  // ---- what to show, and the voice, in ------------------------------------------------------------------
  let marked = false;
  const es = new EventSource(`/api/voice/stream/events?callId=${id}`, { withCredentials: true });
  es.addEventListener('state', (e) => {
    const p = JSON.parse((e as MessageEvent).data || '{}');
    const patch: Partial<CallState> = {};
    // "Hearing" is the presence's own business (it listens to the microphone itself); the call shows listening.
    if (p.status) patch.status = p.status === 'hearing' ? 'listening' : p.status;
    for (const k of ['heard', 'said', 'work', 'workAr', 'waiting', 'jobId', 'note', 'pending'] as const) if (k in p) (patch as any)[k] = p[k];
    if (p.threadId && p.threadId !== ctx.get().threadId) ctx.thread(p.threadId);
    ctx.set(patch);
  });
  es.addEventListener('audio', (e) => {
    if (stopped) return;
    const { pcm, rate } = JSON.parse((e as MessageEvent).data);
    const bin = atob(pcm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (!marked) {
      player.mark();
      marked = true;
    }
    player.pcm(new Int16Array(bytes.buffer, 0, bytes.length >> 1), rate);
  });
  // The person cut in: stop at once, and say how much of the answer they heard.
  es.addEventListener('hush', () => {
    const ms = player.played();
    player.stop();
    marked = false;
    void control({ type: 'played', ms });
  });
  es.addEventListener('duck', (e) => player.duck(!!JSON.parse((e as MessageEvent).data || '{}').on));
  es.addEventListener('end', (e) => {
    const m = JSON.parse((e as MessageEvent).data || '{}');
    ctx.fail('failed', m.message || 'The voice on your Mac stopped.');
  });
  // The connection comes back by itself after a drop; a call the Mac has ended does not.
  es.onerror = () => {
    if (!stopped && es.readyState === EventSource.CLOSED) ctx.fail('lost', 'The connection to your Mac was lost.');
  };
  player.onIdle = () => {
    marked = false;
    if (!stopped) void control({ type: 'quiet' });
  };

  return {
    samples,
    mute(on) {
      muted = on;
      if (on) {
        backlog.length = 0;
        filled = 0;
      }
      void control({ type: 'mute', on });
    },
    interrupt() {
      const ms = player.played();
      player.stop();
      marked = false;
      void control({ type: 'interrupt', ms });
    },
    text(t) {
      player.stop();
      marked = false;
      void control({ type: 'text', text: t });
    },
    stop() {
      stopped = true;
      es.close();
      player.onIdle = null;
      player.stop();
    },
  };
}
