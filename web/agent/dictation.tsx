// Dictation: the microphone in the message box types what the person says, and the person can type
// and edit in the box the whole time.
//
// Two engines. With an xAI key, the sound streams to Grok's transcription through Sullam's server
// (server/voice/live-dictate.ts): words appear as they are heard and firm up within a second or two,
// in English, Chinese, Arabic and more, following switches between them. Otherwise the speech model on
// this computer types each stretch of speech at pauses (voice/segmenter.ts, POST /api/dictate).
//
// Editing while dictating: only the words still being worked out (underlined in the box) belong to
// dictation; words that have firmed up are ordinary text. What the person types is never overwritten.
// An edit inside the underlined words makes them the person's, and the next words go where the caret
// is. Done (or Enter) keeps everything. Cancel (or Escape) puts the box back as it was when the person
// has not typed meanwhile; otherwise it takes out only the words still underlined.
import { errorText } from '../lib/errors.ts';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { api, ApiError, onPhone } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { desktop, openPage } from '../lib/desktop.ts';
import { Icon, Spinner, toast } from '../ui/index.tsx';
import { MicError, micContext, openMic, type Mic } from '../voice/capture.ts';
import { askingText, micHelp } from '../voice/mic-help.ts';
import { Segmenter } from '../voice/segmenter.ts';
import { pcm16 } from '../voice/wav.ts';

const LANG_KEY = 'sullam.dictation.lang';
const HEARD_KEY = 'sullam.dictation.heard';
const IDLE_STOP_S = 45; // nobody has spoken for this long: let the microphone go
const MAX_S = 15 * 60;
const RATE = 16_000;
const PIECE = RATE * 2; // at most two seconds of sound in one request to the server
const EARLY = RATE * 10; // sound kept while the stream opens

const recall = () => {
  try {
    const l = localStorage.getItem(HEARD_KEY);
    return l && /^[a-z]{2,3}$/.test(l) ? l : null;
  } catch {
    return null;
  }
};

/** Languages a person can pin; "Auto" listens for any of them. Names are written in their own language. */
export const DICTATION_LANGS: [string, string][] = [
  ['ar', 'العربية'],
  ['en', 'English'],
  ['zh', '中文'],
  ['fr', 'Français'],
  ['ur', 'اردو'],
  ['hi', 'हिन्दी'],
  ['fa', 'فارسی'],
  ['es', 'Español'],
  ['de', 'Deutsch'],
  ['ru', 'Русский'],
  ['tr', 'Türkçe'],
  ['bn', 'বাংলা'],
  ['ta', 'தமிழ்'],
  ['ml', 'മലയാളം'],
  ['tl', 'Tagalog'],
];

// ---- words in the box ----------------------------------------------------------------------------------

const CJK = /[⺀-鿿가-힯豈-﫿＀-￯　-〿]/;
const TIGHT_BEFORE = /^[\s.,;:!?،؛؟)\]}…、。，！？：；）」』]/;
/** Joins two pieces of text as they are written: no space between Chinese characters or before punctuation. */
export function joinWords(a: string, b: string) {
  if (!a) return b;
  if (!b) return a;
  if (/\s$/.test(a) || TIGHT_BEFORE.test(b)) return a + b;
  if (CJK.test(a.slice(-1)) && CJK.test(b[0])) return a + b;
  return `${a} ${b}`;
}
const spaced = (t: string) => /\s/.test(t.trim()) || !CJK.test(t);
const countWords = (t: string) => (spaced(t) ? t.trim().split(/\s+/).filter(Boolean).length : [...t.trim()].length);
const dropWords = (t: string, n: number) => (spaced(t) ? t.trim().split(/\s+/).slice(n).join(' ') : [...t.trim()].slice(n).join(''));

interface Seg {
  key: string;
  text: string;
  final: boolean;
}

/** Where dictation's own words sit in the box: `lead` + `text` + `trail` from `at`. */
interface Live {
  at: number;
  lead: string;
  text: string;
  trail: string;
}
const liveLen = (l: Live) => l.lead.length + l.text.length + l.trail.length;

interface Utt {
  id: number;
  rev: number; // newest pass asked for
  done: number; // newest pass answered
  audio: Float32Array | null;
  text: string;
  ended: boolean;
}

type Engine = 'stream' | 'local';

interface Session {
  engine: Engine;
  mic: Mic | null;
  abort: AbortController;
  closing: boolean;
  level: number;
  raf: number;
  timer: number;
  started: number;
  lastVoice: number;
  // the box
  before: string;
  beforeCaret: number;
  seen: string; // the box as dictation last saw it
  edited: boolean; // the person typed or edited during this dictation
  segs: Seg[]; // the words still being worked out, oldest first
  given: Map<string, number>; // pieces the person took over by editing them: how many of their words are theirs
  live: Live | null;
  onInput: (() => void) | null;
  // the speech model on this computer
  seg: Segmenter | null;
  utts: Utt[];
  running: boolean;
  last: string | null; // language of the phrase before
  drained: (() => void) | null;
  // the stream
  id: string | null;
  out: Float32Array[];
  outLen: number;
  sending: boolean;
  pump: number;
  lastShip: number;
}

export interface Box {
  el(): HTMLTextAreaElement | null;
  /** Replace the box's text and select `caret`..`end` (a caret when `end` is left out). */
  apply(next: string, caret: number, end?: number): void;
  /** The conversation the box writes into, if any: one holding material above what Grok may hear is typed on this computer. */
  thread?(): string | null;
}

export type DictationState = 'idle' | 'starting' | 'listening' | 'finishing';

/** Settings → Reading files, in the main window also when asked from the quick-ask box. */
export const openReadingSettings = () => openPage('/settings/reading');

/** Why dictation cannot run here, in words, and whether Settings → Reading files is where it is fixed. */
export function unavailable(reason: string | undefined, t: (en: string, ar: string) => string): [string, boolean] {
  if (reason === 'off') return [t('Speech to text is switched off. Switch it on under Settings → Reading files.', 'تحويل الكلام إلى نص متوقف. شغّله من الإعدادات ← قراءة الملفات.'), true];
  if (reason === 'none') return [t('Dictation needs a speech model. Add an xAI (Grok) key under Settings → AI models, or a speech model under Settings → Reading files.', 'يحتاج الإملاء إلى نموذج للكلام. أضف مفتاح xAI (Grok) من الإعدادات ← نماذج الذكاء الاصطناعي، أو نموذج كلام من الإعدادات ← قراءة الملفات.'), true];
  return [t('The speech model could not start. Try again.', 'تعذّر تشغيل نموذج الكلام. حاول مجددًا.'), false];
}

export function useDictation(box: Box) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<DictationState>('idle');
  const [engine, setEngine] = useState<Engine | null>(null);
  const [level, setLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [heard, setHeard] = useState<string | null>(null);
  /** The words still being worked out, for the underline in the box. */
  const [marks, setMarks] = useState<{ at: number; len: number } | null>(null);
  const [pinned, setPinnedState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LANG_KEY) || null;
    } catch {
      return null;
    }
  });
  const pin = useRef(pinned);
  pin.current = pinned;
  const ses = useRef<Session | null>(null);
  const boxRef = useRef(box);
  boxRef.current = box;

  const setPinned = (l: string | null) => {
    setPinnedState(l);
    try {
      l ? localStorage.setItem(LANG_KEY, l) : localStorage.removeItem(LANG_KEY);
    } catch {
      /* private mode */
    }
  };

  const showMarks = (s: Session) => setMarks(s.live && s.live.text ? { at: s.live.at + s.live.lead.length, len: s.live.text.length } : null);

  /** Notices what the person changed in the box since dictation last looked, and keeps its own words in step. */
  const sync = (s: Session, el: HTMLTextAreaElement) => {
    const now = el.value;
    const old = s.seen;
    if (now === old) return;
    s.seen = now;
    s.edited = true;
    const max = Math.min(old.length, now.length);
    let p = 0;
    while (p < max && old[p] === now[p]) p++;
    let q = 0;
    while (q < max - p && old[old.length - 1 - q] === now[now.length - 1 - q]) q++;
    const oldEnd = old.length - q;
    const L = s.live;
    if (!L) return;
    const a = L.at;
    const b = L.at + liveLen(L);
    if (oldEnd <= a) L.at += now.length - old.length; // before dictation's words: they move along
    else if (p < b) {
      // Inside them: the words become the person's. Words heard later for the same piece are not typed twice.
      for (const g of s.segs) s.given.set(g.key, Math.max(s.given.get(g.key) || 0, countWords(g.text)));
      s.segs = [];
      s.live = null;
    }
    showMarks(s);
  };

  /** Writes the words still being worked out into the box, in their place, without touching anything else. */
  const render = (s: Session) => {
    const el = boxRef.current.el();
    if (!el) return;
    sync(s, el);
    const words = s.segs.reduce((a, x) => joinWords(a, x.text.trim()), '');
    const cur = el.value;
    if (!s.live) {
      if (!words) return;
      // New words go where the caret is.
      s.live = { at: Math.min(el.selectionEnd ?? cur.length, cur.length), lead: '', text: '', trail: '' };
    }
    const L = s.live;
    const oldLen = liveLen(L);
    const before = cur.slice(0, L.at);
    const after = cur.slice(L.at + oldLen);
    const lead = words && before && !/\s$/.test(before) && !TIGHT_BEFORE.test(words) && !(CJK.test(before.slice(-1)) && CJK.test(words[0])) ? ' ' : '';
    const trail = words && after && !TIGHT_BEFORE.test(after) && !(CJK.test(words.slice(-1)) && CJK.test(after[0])) ? ' ' : '';
    const next = lead + words + trail;
    if (next === L.lead + L.text + L.trail) return;
    // The caret follows the words when it was in or at them; anywhere else it stays where the person put it.
    const oldEnd = L.at + oldLen;
    const end = L.at + lead.length + words.length;
    const map = (pos: number) => (pos < L.at ? pos : pos <= oldEnd ? -1 : pos + next.length - oldLen);
    let c0 = map(el.selectionStart ?? cur.length);
    let c1 = map(el.selectionEnd ?? cur.length);
    if (c0 < 0 || c1 < 0) c0 = c1 = end;
    const value = before + next + after;
    if (words) Object.assign(L, { lead, text: words, trail });
    else s.live = null;
    boxRef.current.apply(value, c0, c1);
    s.seen = boxRef.current.el()?.value ?? value;
    showMarks(s);
  };

  /** Everything heard so far has firmed up: it becomes ordinary text, and the next words start afresh at the caret. */
  const commit = (s: Session) => {
    const el = boxRef.current.el();
    if (el) sync(s, el);
    s.live = null;
    s.segs = [];
    s.given.clear();
    showMarks(s);
  };

  /** One piece of words, new or revised. */
  const put = (s: Session, key: string, text: string, final: boolean) => {
    const n = s.given.get(key);
    if (n) text = dropWords(text, n);
    const i = s.segs.findIndex((x) => x.key === key);
    if (i >= 0) s.segs[i] = { key, text, final };
    else s.segs.push({ key, text, final });
  };

  const release = (s: Session) => {
    s.mic?.stop();
    s.mic = null;
    cancelAnimationFrame(s.raf);
    clearInterval(s.timer);
    clearInterval(s.pump);
  };
  const close = (s: Session) => {
    release(s);
    const el = boxRef.current.el();
    if (el && s.onInput) el.removeEventListener('input', s.onInput);
    s.onInput = null;
    if (ses.current === s) ses.current = null;
    desktop?.quick?.hold(false);
    setState('idle');
    setEngine(null);
    setLevel(0);
    setBusy(false);
    setMarks(null);
  };

  /** `settings`: true for Settings → Reading files, or a button of its own (the microphone's settings on the Mac). */
  const fail = (s: Session, message: string, settings: boolean | { label: string; onClick: () => void } | null = false) => {
    if (s.closing && ses.current !== s) return;
    s.abort.abort();
    if (s.id) void fetch(`/api/dictate/live/${s.id}/cancel`, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
    if (s.live) commit(s);
    close(s);
    toast(message, { tone: 'danger', action: settings === true ? { label: t('Open settings', 'فتح الإعدادات'), onClick: openReadingSettings } : settings || undefined });
  };
  const failMic = (s: Session, kind: MicError['kind']) => {
    const h = micHelp(kind, t);
    fail(s, h.text, h.action);
  };

  // ---- the speech model on this computer -------------------------------------------------------------

  /** Utterances that have ended and been worked out become firm; when all are, the words become ordinary text. */
  const settleUtts = (s: Session) => {
    for (const u of s.utts)
      if (u.ended && u.done >= u.rev) {
        const g = s.segs.find((x) => x.key === `u${u.id}`);
        if (g) g.final = true;
      }
    s.utts = s.utts.filter((u) => !(u.ended && u.done >= u.rev));
    if (!s.utts.length && s.segs.every((x) => x.final)) commit(s);
  };

  /** Sends the newest audio of the oldest unfinished utterance; one request at a time keeps the words in order. */
  const pumpLocal = async (s: Session) => {
    if (s.running) return;
    s.running = true;
    try {
      for (;;) {
        const u = s.utts.find((x) => x.audio && x.rev > x.done);
        if (!u) break;
        const sent = u.rev;
        const audio = u.audio!;
        setBusy(true);
        const q = new URLSearchParams();
        if (pin.current) q.set('lang', pin.current);
        else if (s.last) q.set('last', s.last);
        // The words go into this conversation: only a speech model allowed its class hears them.
        const thread = boxRef.current.thread?.();
        if (thread) q.set('thread', thread);
        const res = await fetch(`/api/dictate${q.size ? `?${q}` : ''}`, { method: 'POST', body: pcm16(audio), headers: { 'content-type': 'application/octet-stream' }, credentials: 'same-origin', signal: s.abort.signal });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(data?.error || 'Request failed', res.status, data);
        u.text = String(data.text || '');
        u.done = sent;
        if (data.language && u.text) {
          s.last = data.language;
          setHeard(data.language);
          try {
            localStorage.setItem(HEARD_KEY, data.language);
          } catch {
            /* private mode */
          }
        }
        put(s, `u${u.id}`, u.text, false);
        render(s);
        settleUtts(s);
      }
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') fail(s, e instanceof ApiError && e.status ? errorText(e) : t('Dictation lost its connection to Sullam. Your words so far are kept.', 'انقطع اتصال الإملاء بسُلّم. بقيت كلماتك حتى الآن.'));
      return;
    } finally {
      s.running = false;
      setBusy(false);
    }
    s.drained?.();
  };

  const startLocal = async (s: Session) => {
    s.engine = 'local';
    setEngine('local');
    s.seg = new Segmenter({
      level: (v) => (s.level = Math.max(v, s.level * 0.85)),
      pass: (id, rev, audio, interim) => {
        // A look at the words mid-speech never waits in line: it is skipped while another is being worked out.
        if (interim && s.running) return;
        let u = s.utts.find((x) => x.id === id);
        if (!u) s.utts.push((u = { id, rev: 0, done: 0, audio: null, text: '', ended: false }));
        u.rev = rev;
        u.audio = audio;
        void pumpLocal(s);
      },
      settle: (id) => {
        const u = s.utts.find((x) => x.id === id);
        if (u) u.ended = true;
        settleUtts(s);
        void pumpLocal(s);
      },
    });
    // Sound heard while the stream was being tried is not lost.
    for (const f of s.out) s.seg.push(f);
    s.out = [];
    s.outLen = 0;
    const thread = boxRef.current.thread?.();
    const r = await api<{ ok: boolean; reason?: string; error?: string }>(`dictate/ready${thread ? `?thread=${encodeURIComponent(thread)}` : ''}`, { method: 'POST', signal: s.abort.signal }).catch((e) => ({ ok: false, reason: 'failed', error: errorText(e) }));
    if (ses.current !== s || s.closing) return;
    if (!r.ok) {
      const [message, settings] = unavailable(r.reason, t);
      return fail(s, message, settings);
    }
    setState('listening');
  };

  // ---- the stream ----------------------------------------------------------------------------------

  const onWords = (s: Session, e: { text: string; final: boolean; end: boolean; start: number }) => {
    // A piece still being worked out is replaced by whatever comes next; a firm piece replaces firm
    // pieces from the same point on (a service that repeats a whole utterance is read the same way).
    let text = String(e.text || '').trim();
    // An empty firm piece (the end of an utterance, or noise) confirms nothing and replaces nothing.
    s.segs = s.segs.filter((x) => x.final && (!e.final || !text || Number(x.key) < e.start - 0.01));
    if (e.final && !text) {
      render(s);
      if (e.end) commit(s);
      return;
    }
    const firm = s.segs.reduce((a, x) => joinWords(a, x.text.trim()), '');
    if (!e.final && firm && text.startsWith(firm)) text = text.slice(firm.length).trim();
    put(s, e.start.toFixed(2), text, e.final);
    render(s);
    if (e.end) commit(s);
  };

  const onEvents = (s: Session, events: any[]) => {
    for (const e of events || []) {
      if (e?.t === 'words') onWords(s, e);
      else if (e?.t === 'done' && e.language) setHeard(e.language);
    }
  };

  /** Sends the sound gathered since the last request and takes the words that came back. */
  const ship = async (s: Session) => {
    if (s.sending || !s.id) return;
    // While nothing new was heard (the microphone always sends something), ask a few times a second anyway.
    if (!s.outLen && Date.now() - s.lastShip < 300) return;
    s.sending = true;
    s.lastShip = Date.now();
    let all = new Float32Array(s.outLen);
    let at = 0;
    for (const f of s.out) {
      all.set(f, at);
      at += f.length;
    }
    s.out = [];
    s.outLen = 0;
    if (all.length > PIECE / 2) {
      s.out = [all.slice(PIECE / 2)];
      s.outLen = s.out[0].length;
      all = all.subarray(0, PIECE / 2);
    }
    try {
      const res = await fetch(`/api/dictate/live/${s.id}`, { method: 'POST', body: pcm16(all), headers: { 'content-type': 'application/octet-stream' }, credentials: 'same-origin', signal: s.abort.signal });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(data?.error || 'Request failed', res.status, data);
      onEvents(s, data.events);
      if (data.closed && !s.closing) {
        const why = (data.events || []).find((e: any) => e?.t === 'error')?.message;
        fail(s, `${t('Voice typing stopped. Your words so far are kept.', 'توقّفت الكتابة بالصوت. بقيت كلماتك حتى الآن.')}${why ? ` (${why})` : ''}`);
      }
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError' && !s.closing) fail(s, t('Dictation lost its connection to Sullam. Your words so far are kept.', 'انقطع اتصال الإملاء بسُلّم. بقيت كلماتك حتى الآن.'));
    } finally {
      s.sending = false;
    }
  };

  /** Opens the stream. False when it could not, with why. */
  const openStream = async (s: Session): Promise<{ ok: true } | { ok: false; reason: string; error: string }> => {
    const q = new URLSearchParams();
    if (pin.current) q.set('lang', pin.current);
    const thread = boxRef.current.thread?.();
    if (thread) q.set('thread', thread);
    try {
      const res = await fetch(`/api/dictate/live${q.size ? `?${q}` : ''}`, { method: 'POST', credentials: 'same-origin', signal: s.abort.signal });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, reason: data?.reason || 'failed', error: data?.error ? errorText(new ApiError(data.error, res.status, data)) : '' };
      s.id = String(data.id);
      onEvents(s, data.events);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error)?.name === 'AbortError' ? 'aborted' : 'failed', error: errorText(e) };
    }
  };

  // ---- start, finish, cancel ------------------------------------------------------------------------

  /** `stream`: Grok can type it. `local`: the speech model on this computer can, and is the fallback. */
  const start = async (opts: { stream?: boolean; local?: boolean } = {}) => {
    if (ses.current) return;
    // Made now, inside the tap: a phone starts sound only then (the microphone opens a moment later).
    const ctx = micContext(onPhone());
    const el = boxRef.current.el();
    const s: Session = {
      engine: opts.stream ? 'stream' : 'local',
      mic: null,
      abort: new AbortController(),
      closing: false,
      level: 0,
      raf: 0,
      timer: 0,
      started: Date.now(),
      lastVoice: Date.now(),
      before: el?.value ?? '',
      beforeCaret: 0,
      seen: el?.value ?? '',
      edited: false,
      segs: [],
      given: new Map(),
      live: null,
      onInput: null,
      seg: null,
      utts: [],
      running: false,
      // A first guess at the language (what was spoken last time, else the app's own) saves a second on the first words.
      last: recall() || (lang === 'ar' ? 'ar' : 'en'),
      drained: null,
      id: null,
      out: [],
      outLen: 0,
      sending: false,
      pump: 0,
      lastShip: 0,
    };
    if (el) {
      // At the caret when the person is in the box (a selection is typed over); otherwise after what is there.
      const inBox = document.activeElement === el;
      const from = inBox ? (el.selectionStart ?? el.value.length) : el.value.length;
      const to = inBox ? (el.selectionEnd ?? from) : from;
      s.beforeCaret = from;
      if (to > from) boxRef.current.apply(el.value.slice(0, from) + el.value.slice(to), from);
      else el.setSelectionRange(from, from);
      s.seen = el.value;
      s.onInput = () => ses.current === s && sync(s, el);
      el.addEventListener('input', s.onInput);
    }
    ses.current = s;
    // The quick-ask box stays up while it listens, also when macOS asks about the microphone.
    desktop?.quick?.hold(true);
    setState('starting');
    setEngine(s.engine);
    setHeard(null);
    el?.focus({ preventScroll: true });

    // The stream opens (or the speech model loads) while the microphone opens; words spoken meanwhile are kept.
    const opened = s.engine === 'stream' ? openStream(s) : null;
    try {
      s.mic = await openMic((samples) => {
        if (ses.current !== s || s.closing) return;
        if (s.seg) return void s.seg.push(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        const rms = Math.sqrt(sum / Math.max(1, samples.length));
        s.level = Math.max(Math.min(1, Math.sqrt(rms) * 2.4), s.level * 0.85);
        if (rms > 0.02) s.lastVoice = Date.now();
        s.out.push(samples.slice());
        s.outLen += samples.length;
        // Before the stream is open only the last few seconds are kept.
        while (!s.id && s.outLen > EARLY && s.out.length > 1) s.outLen -= s.out.shift()!.length;
      }, {
        ctx,
        ownCtx: true,
        onAsking: () => ses.current === s && toast(askingText(t)),
        onSilent: () => ses.current === s && !s.closing && failMic(s, 'silent'),
      });
    } catch (e) {
      return failMic(s, e instanceof MicError ? e.kind : 'failed');
    }
    if (ses.current !== s) return void s.mic.stop();
    const tick = () => {
      setLevel(s.level);
      if (!s.seg) s.level *= 0.9;
      s.raf = requestAnimationFrame(tick);
    };
    tick();
    s.timer = window.setInterval(() => {
      const quietFor = s.seg ? s.seg.silentFor : (Date.now() - s.lastVoice) / 1000;
      if (quietFor >= IDLE_STOP_S || Date.now() - s.started > MAX_S * 1000) void finish();
    }, 1000);

    if (!opened) return void startLocal(s);
    const r = await opened;
    if (ses.current !== s || s.closing) return;
    if (r.ok) {
      s.pump = window.setInterval(() => void ship(s), 100);
      setState('listening');
      return;
    }
    if (r.reason === 'aborted') return;
    // Grok could not take it: the speech model on this computer types instead, and the bar says so.
    if (opts.local) {
      if (r.reason !== 'held') toast((onPhone() ? t("Grok voice typing did not connect, so your Mac types instead.", "لم تتصل الكتابة بالصوت عبر Grok، فيكتب الماك بدلًا منها.") : t('Grok voice typing did not connect, so this computer types instead.', 'لم تتصل الكتابة بالصوت عبر Grok، فيكتب هذا الحاسوب بدلًا منها.')));
      return void startLocal(s);
    }
    fail(s, r.reason === 'key' ? t('xAI refused the key. Check it under Settings → AI models.', 'رفضت xAI المفتاح. تحقّق منه من الإعدادات ← نماذج الذكاء الاصطناعي.') : `${t('Voice typing could not start.', 'تعذّر بدء الكتابة بالصوت.')} ${r.error}`.trim());
  };

  /** Stop listening and keep the words. Anything still being worked out is waited for. */
  const finish = async () => {
    const s = ses.current;
    if (!s || s.closing) return;
    s.closing = true;
    release(s);
    setState('finishing');
    setLevel(0);
    if (s.engine === 'stream' && s.id) {
      const until = Date.now() + 8_000;
      while (s.sending && Date.now() < until) await new Promise((r) => setTimeout(r, 30));
      // The last sound goes, then the service is told that was all, and its last words come back.
      while (s.outLen && Date.now() < until) {
        s.lastShip = 0;
        await ship(s);
      }
      const res = await fetch(`/api/dictate/live/${s.id}/done`, { method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(8_000) }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      if (data) onEvents(s, data.events);
    } else if (s.seg) {
      s.seg.flush();
      const pending = () => s.running || s.utts.some((u) => u.audio && u.rev > u.done);
      if (pending())
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 20_000);
          s.drained = () => {
            if (pending()) return;
            clearTimeout(timer);
            resolve();
          };
          void pumpLocal(s);
        });
    }
    if (ses.current === s) {
      commit(s);
      close(s);
    }
    boxRef.current.el()?.focus({ preventScroll: true });
  };

  /** Stop listening. The box goes back to how it was, or, when the person typed meanwhile, loses only the words still underlined. */
  const cancel = () => {
    const s = ses.current;
    if (!s) return;
    s.closing = true;
    s.abort.abort();
    if (s.id) void fetch(`/api/dictate/live/${s.id}/cancel`, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
    const el = boxRef.current.el();
    if (el) {
      sync(s, el);
      if (!s.edited) {
        if (el.value !== s.before) boxRef.current.apply(s.before, s.beforeCaret);
      } else if (s.live) {
        const L = s.live;
        boxRef.current.apply(el.value.slice(0, L.at) + el.value.slice(L.at + liveLen(L)), L.at);
      }
    }
    s.live = null;
    close(s);
    el?.focus({ preventScroll: true });
  };

  // Leaving the page lets the microphone go.
  useEffect(
    () => () => {
      const s = ses.current;
      if (!s) return;
      s.closing = true;
      s.abort.abort();
      if (s.id) void fetch(`/api/dictate/live/${s.id}/cancel`, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
      release(s);
      const el = boxRef.current.el();
      if (el && s.onInput) el.removeEventListener('input', s.onInput);
      ses.current = null;
      desktop?.quick?.hold(false);
    },
    [],
  );

  // Escape cancels wherever the focus is. A window that is put away keeps the words and lets the microphone go.
  useEffect(() => {
    if (state === 'idle') return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    const hidden = () => document.hidden && void finish();
    window.addEventListener('keydown', key, true);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('visibilitychange', hidden);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state === 'idle']);

  return { state, active: state !== 'idle', engine, level, busy, heard, marks, pinned, setPinned, start, finish, cancel };
}

export type Dictation = ReturnType<typeof useDictation>;

const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'textAlign'] as const;

/**
 * The underline under the words dictation is still working out. A transparent copy of the box's text is
 * laid over it, with only those words marked, so the box itself stays an ordinary text box to type in.
 */
export function DictationMarks({ d, el }: { d: Dictation; el: HTMLTextAreaElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!el || !d.active) return;
    const on = () => bump((n) => n + 1);
    el.addEventListener('scroll', on);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(on) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', on);
      ro?.disconnect();
    };
  }, [el, d.active]);
  useLayoutEffect(() => {
    if (ref.current && el) ref.current.scrollTop = el.scrollTop;
  });
  if (!el || !d.marks) return null;
  const cs = getComputedStyle(el);
  const style: CSSProperties = { top: el.offsetTop + el.clientTop, left: el.offsetLeft + el.clientLeft, width: el.clientWidth, height: el.clientHeight };
  for (const k of COPY) (style as any)[k] = cs[k];
  const v = el.value;
  const { at, len } = d.marks;
  if (at + len > v.length) return null;
  return (
    <div ref={ref} className="cm-dict-marks" aria-hidden dir={el.dir || 'auto'} style={style}>
      {v.slice(0, at)}
      <mark>{v.slice(at, at + len)}</mark>
      {v.slice(at + len)}
      {'\n'}
    </div>
  );
}

export function DictationBar({ d }: { d: Dictation }) {
  const { t } = useI18n();
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setBeat((n) => n + 1), 120);
    return () => clearInterval(timer);
  }, []);
  const label =
    d.state === 'starting'
      ? t('Getting ready…', 'جارٍ التجهيز…')
      : d.state === 'finishing'
        ? t('Finishing your last words…', 'جارٍ إنهاء آخر كلماتك…')
        : t('Listening. Type or edit any time.', 'أستمع. اكتب أو عدّل في أي وقت.');
  // Which service hears the words is always shown: with Grok, the sound leaves this computer.
  const via =
    d.engine === 'stream'
      ? ['Grok', t('Your voice goes to xAI (Grok) to be typed. Choose "On this computer" under Settings → General → Voice to keep it here.', 'يُرسَل صوتك إلى xAI (Grok) ليُكتب. اختر «على هذا الحاسوب» من الإعدادات ← عام ← الصوت لإبقائه هنا.')]
      : d.engine === 'local'
        ? [(onPhone() ? t("Your Mac", "الماك") : t('This computer', 'هذا الحاسوب')), (onPhone() ? t("Typed by the speech model on your Mac. Your voice goes there and nowhere else.", "يكتبه نموذج الكلام على الماك. يذهب صوتك إليه فقط.") : t('Typed by the speech model on this computer. Nothing leaves it.', 'يكتبه نموذج الكلام على هذا الحاسوب. لا يغادره شيء.'))]
        : null;
  return (
    <div className="cm-rec cm-dict" role="status" data-esc>
      <span className="cm-rec-dot" />
      <span className="cm-rec-wave" aria-hidden>
        {Array.from({ length: 24 }).map((_, i) => (
          <i key={i} style={{ transform: `scaleY(${0.16 + d.level * (0.45 + 0.55 * Math.abs(Math.sin(i * 1.7 + beat * 0.9)))})` }} />
        ))}
      </span>
      <span className="grow small muted ellipsis" aria-live="polite">
        {label}
      </span>
      {via && (
        <span className="cm-dict-via" title={via[1]}>
          <Icon name={d.engine === 'stream' ? 'cloud' : 'monitor'} size={13} />
          {via[0]}
        </span>
      )}
      {d.engine === 'local' && (
        <label className="cm-dict-lang" title={t('The language you are speaking', 'اللغة التي تتحدث بها')}>
          <Icon name="languages" size={14} />
          <select value={d.pinned || ''} onChange={(e) => d.setPinned(e.target.value || null)} aria-label={t('Dictation language', 'لغة الإملاء')}>
            <option value="">{d.heard ? `${t('Auto', 'تلقائي')} · ${d.heard.toUpperCase()}` : t('Auto', 'تلقائي')}</option>
            {DICTATION_LANGS.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="button" className="btn sm ghost" onClick={d.cancel}>
        {t('Cancel', 'إلغاء')}
        <kbd className="cm-dict-key">Esc</kbd>
      </button>
      <button type="button" className="btn sm primary" onClick={() => void d.finish()} disabled={d.state === 'finishing'}>
        {d.state === 'finishing' ? <Spinner /> : <Icon name="check" />}
        {t('Done', 'تم')}
      </button>
    </div>
  );
}
