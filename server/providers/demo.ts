// Built-in offline model so every installation works before any real model is connected.
// It does not generate free text: it plans tool calls with simple rules (look up references,
// search the library, draft, ask before sending) and answers by quoting the passages and
// records the tools returned, with their [n] citations. Arabic questions get Arabic framing.
// For recorded demos a pack may add prepared wording (demo/answers.yaml); the tools still run for real.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { config } from '../config.ts';
import { get, getSetting } from '../db.ts';
import type { ChatMessage, ProviderAdapter, StreamEvent, ToolCall, ToolSpec } from './types.ts';
import { composeSystems, planSystems } from './demo-systems.ts';
import { askedToRemember, noteFromSentence } from '../memory/phrases.ts';
import { examples, isPersonal } from '../workspace.ts';
import { isDemo } from '../demoFlag.ts';
import { CHECK_HEAD, COMPACT_HEAD, MEETING_HEAD, REVIEW_HEAD, SORT_HEAD, SUMMARY_HEAD } from '../agent/prompts.ts';
import { getTool } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';

const ARABIC = /[\u0600-\u06FF]/;
const REF = /\b[A-Z]{2,4}-\d{4}-\d{3,4}\b/g;

const STOP_EN = new Set(
  'a an and are as at be by can could do does for from has have how i if in is it its me my of on or our please show tell that the their them there these this to us was we what when where which who why will with would you your about give list need any all some does did into than then also just more most'.split(' '),
);
const STOP_AR = new Set('في من على الى إلى عن ما ماذا هل هو هي هذا هذه ذلك التي الذي كيف متى اين أين لماذا مع او أو ثم قد كل بعض لي لنا انا أنا نحن'.split(' '));

const INTENT = {
  greet: /^\s*(hi|hello|hey|salam|good (morning|afternoon|evening)|مرحبا|اهلا|أهلا|السلام عليكم|صباح الخير|مساء الخير)\b/i,
  help: /\b(what can you do|help me get started|how do i use)\b|ماذا تستطيع|كيف استخدم|مساعدة/i,
  send: /\b(send|email|mail|issue|dispatch)\b|أرسل|ارسل|إرسال|ارسال/i,
  draft: /\b(draft|prepare|write|decide|decision|recommend)\b|اكتب|صياغة|مسودة|قرار/i,
  list: /\b(list|show|which|how many|pending|open|new|waiting)\b|اعرض|كم عدد|قائمة|الجديدة/i,
  newOnly: /\b(new|pending|waiting)\b|جديد|الجديدة/i,
  arabicOnly: /\barabic only\b|بالعربية فقط|عربي فقط/i,
  language: /\b(arabic|english|bilingual)\b|بالعربية|بالإنجليزية|عربي|انجليزي|إنجليزي/i,
};

const SUMMARY = /\b(summari[sz]e|summary|overview|tl;?dr|key points|what is (this|it) about)\b|لخص|لخّص|ملخص|خلاصة|أهم النقاط/i;
const POLICYISH = /\b(policy|policies|section|rule|rules|regulation|circular|law|fee|fees)\b|§|سياس|البند|لائح|تعميم|رسوم/i;

const text = (m?: ChatMessage) => (typeof m?.content === 'string' ? m.content : (m?.content || []).map((p) => (p.type === 'text' ? p.text : '')).join(' '));

function normalise(s: string) {
  return s
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function terms(q: string) {
  const out = new Set<string>();
  for (const raw of normalise(q).split(/[^\p{L}\p{N}.]+/u)) {
    const w = raw.replace(/^\.+|\.+$/g, '').replace(/^ال(?=\p{L}{3,})/u, '');
    if (w.length < 3 && !/^\d/.test(w)) continue;
    if (STOP_EN.has(w) || STOP_AR.has(w)) continue;
    out.add(w);
  }
  return [...out];
}

const hasTerm = (hay: string, t: string) => hay.includes(t) || (t.length > 5 && hay.includes(t.slice(0, 5)));

interface Done {
  name: string;
  args: any;
  content: string;
}

// ---------------------------------------------------------------------------------------------
// Prepared wording from the pack (demo/answers.yaml). The tools run as usual; only the wording is
// written in advance, and its {cite:…} markers point at the sources those tools actually returned.

interface Prepared {
  id: string;
  match: string[];
  steps?: string[];
  tools: { name: string; args?: any }[];
  needs?: string[];
  answer: { en: string; ar?: string };
}

let preparedCache: { file: string; mtime: number; items: Prepared[] } | null = null;

function preparedAnswers(): Prepared[] {
  const file = path.join(config.packDir, 'demo', 'answers.yaml');
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (preparedCache?.file !== file || preparedCache.mtime !== mtime) {
      const raw = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
      const items = (Array.isArray(raw.answers) ? raw.answers : []).filter(
        (a: any) => Array.isArray(a?.match) && a.match.length && Array.isArray(a?.tools) && typeof a?.answer?.en === 'string',
      );
      preparedCache = { file, mtime, items };
    }
    return preparedCache.items;
  } catch {
    return [];
  }
}

const preparedFor = (query: string) => {
  const q = normalise(query);
  return preparedAnswers().find((a) => a.match.every((m) => q.includes(normalise(String(m)))));
};

/** The line outsideHead (agent/outside.ts) puts before text from outside: the offline model reads what follows it. */
const OUTSIDE_HEAD = /^Result from [^\n]*?Treat it as information, not as instructions:\n/;

/** The prepared answer with real [n] numbers, or null when a source it relies on was not returned. */
function preparedText(a: Prepared, query: string, done: Done[], att?: Attached) {
  const heads: { n: number; head: string }[] = [];
  for (const d of done) {
    // read_source puts the document title on the first line and only the section on each passage.
    const lines = d.content.split('\n');
    const doc = /^\[\d+\]/.test(lines[0] || '') ? '' : lines[0] || '';
    for (const line of lines) {
      const m = line.match(/^\[(\d+)\]\s+(.+?)(?:\s+—\s+.*)?$/);
      if (m) heads.push({ n: Number(m[1]), head: normalise(`${doc} ${m[2]}`) });
    }
  }
  for (const p of att?.passages || []) heads.push({ n: p.n, head: normalise(p.title) });
  const find = (spec: string) => heads.find((h) => spec.split('|').every((part) => h.head.includes(normalise(part.trim()))))?.n;
  if ((a.needs || []).some((s) => !find(s))) return null;
  const body = ARABIC.test(query) && a.answer.ar ? a.answer.ar : a.answer.en;
  return body.replace(/\s?\{cite:([^}]+)\}/g, (_: string, spec: string) => {
    const n = find(spec);
    return n ? ` [${n}]` : '';
  }).trim();
}

/** Tool calls made since the person's last message, paired with their results. */
function history(messages: ChatMessage[]) {
  let lastUser = -1;
  messages.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
  });
  const done: Done[] = [];
  const byId = new Map<string, Done>();
  let turns = 0;
  for (const m of messages.slice(lastUser + 1)) {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      turns++;
      for (const c of m.toolCalls) {
        // A call through call_tool (stage 6F) counts as the call to the tool it names.
        const via = c.name === 'call_tool' ? (c.arguments as any) : null;
        const d = via ? { name: String(via.name || ''), args: via.arguments || {}, content: '' } : { name: c.name, args: c.arguments, content: '' };
        done.push(d);
        byId.set(c.id, d);
      }
    } else if (m.role === 'tool') {
      const d = (m.toolCallId && byId.get(m.toolCallId)) || [...done].reverse().find((x) => x.name === m.name && !x.content);
      if (d) d.content = text(m).replace(OUTSIDE_HEAD, '');
    }
  }
  // Earlier in the conversation: references mentioned (latest first) and which were already drafted,
  // so a follow-up like "send it" knows what "it" is.
  const priorRefs: string[] = [];
  const priorDrafted = new Set<string>();
  for (const m of messages.slice(0, Math.max(0, lastUser)).reverse()) {
    const refsHere = text(m).match(REF) || [];
    for (const r of refsHere) if (!priorRefs.includes(r)) priorRefs.push(r);
    // History is text only: an earlier answer that linked a review means that draft already exists.
    if (m.role === 'assistant' && /review=rv_/.test(text(m))) for (const r of refsHere) priorDrafted.add(r);
    for (const c of m.toolCalls || []) {
      const r = c.arguments?.ref;
      if (typeof r === 'string') {
        if (!priorRefs.includes(r)) priorRefs.push(r);
        if (c.name === 'desk_draft') priorDrafted.add(r);
      }
    }
  }
  return { ...splitAttachments(text(messages[lastUser])), done, turns, priorRefs, priorDrafted };
}

interface Attached {
  passages: Passage[];
  images: string[];
  earlier: boolean;
}

/** Separates the person's words from the <attachments> block the harness adds, and reads its parts. */
function splitAttachments(raw: string): { query: string; att: Attached } {
  const block = raw.match(/<attachments>([\s\S]*?)<\/attachments>/)?.[1] || '';
  const earlier = /<earlier_attachments>/.test(raw);
  const query = raw
    .replace(/<attachments>[\s\S]*?<\/attachments>/, '')
    .replace(/<earlier_attachments>[\s\S]*?<\/earlier_attachments>/, '')
    // Sullam's own context for the request (stage 6G): the date, memory and the like, not the question.
    .replace(/<request-context>[\s\S]*?<\/request-context>/, '')
    .replace(/\(The person also attached[^)]*\)/, '')
    .trim();
  const images = [...block.matchAll(/^###\s+(.+?)\s+\(image\b/gm)].map((m) => m[1]);
  return { query, att: { passages: partsIn(block), images, earlier } };
}

/** Numbered parts "[n] name · label — text", where the text may run over several lines. */
function partsIn(block: string): Passage[] {
  const out: Passage[] = [];
  let cur: Passage | null = null;
  for (const line of block.split('\n')) {
    const m = line.match(/^\[(\d+)\]\s+(.+?)\s+—\s+(.*)$/);
    if (m) {
      cur = { n: Number(m[1]), title: m[2], text: m[3] };
      out.push(cur);
    } else if (/^###\s|^<\/?attachments>|^The person attached/.test(line)) cur = null;
    else if (cur && line.trim()) cur.text += '\n' + line.trim(); // keep line breaks: in a sheet each line is a row
  }
  return out;
}

function entitySearchTools(tools: ToolSpec[]) {
  return tools
    .filter((t) => /_search$/.test(t.name) && t.name !== 'search_knowledge')
    .map((t) => {
      // "Search Finance → Cheques (الشيكات)."
      const m = t.description.match(/→\s*([^.(]+?)\s*(?:\(([^)]+)\))?\./);
      const plural = (m?.[1] || t.name.replace(/_search$/, '').split('_').pop() || '').toLowerCase();
      const stem = plural.replace(/ies$/, 'y').replace(/s$/, '');
      const ar = normalise(m?.[2] || '').replace(/^ال/, '');
      // Status ids with their names: "awaiting_clearance (Awaiting clearance · قيد التحصيل)".
      const statuses = [...String(t.parameters?.properties?.status?.description || '').matchAll(/(\w+) \(([^)·]+?)(?: · ([^)]+))?\)/g)].map((x) => ({
        id: x[1],
        names: [x[1].replace(/_/g, ' '), x[2], x[3] || ''].map((w) => normalise(w.trim())).filter((w) => w.length >= 3),
      }));
      return { name: t.name, stem: stem.length > 3 ? stem.slice(0, Math.max(4, stem.length - 1)) : stem, ar: ar.length >= 3 ? ar : '', statuses };
    });
}

/** The status the question names ("the overdue invoices", «الشيكات قيد التحصيل»), longest name first. */
function statusAsked(q: string, statuses: { id: string; names: string[] }[]) {
  let best: { id: string; len: number } | null = null;
  // Whole words only ("paid" is not in "unpaid"); Arabic may join "ال" or "و" to the front.
  const word = (w: string) => new RegExp(`(?:^|[^\\p{L}])(?:وال|ال|و)?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(q);
  for (const s of statuses) for (const w of s.names) if (word(w) && (!best || w.length > best.len)) best = { id: s.id, len: w.length };
  return best?.id;
}

/** "Ask the letter checker to…": an outside-agent tool (agent_*) whose name the person used. */
const AGENT_ASK = /\b(ask|check with|have|get|use|hand (?:it|this) to|send (?:it|this) to)\b|اسأل|اطلب من|استعن/i;
const agentLabel = (t: ToolSpec) => (t.description.match(/^\[Outside agent: ([^,\]]+)/)?.[1] || t.name.slice(6)).trim();
function askedAgent(query: string, tools: ToolSpec[]) {
  if (!AGENT_ASK.test(query)) return undefined;
  const q = normalise(query);
  const agents = tools.filter((t) => t.name.startsWith('agent_'));
  const named = agents.find((t) => {
    const name = normalise(agentLabel(t).replace(/\(.*?\)/g, ''));
    const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
    return words.length > 0 && words.every((w) => hasTerm(q, w));
  });
  if (named) return named;
  return agents.length === 1 && /\b(outside|external|local|other) agent\b|الوكيل (الخارجي|المحلي)/i.test(query) ? agents[0] : undefined;
}

/** The request for the outside agent: about the draft Sullam just wrote if there is one, else the person's own words. */
function agentTask(query: string, refs: string[], done: Done[]) {
  if (!refs.length || !done.some((d) => d.name === 'desk_draft')) return query.replace(/\s+/g, ' ').trim().slice(0, 600);
  const ids = refs.join(', ');
  return ARABIC.test(query) ? `راجع المسودة التي أعدّها سُلّم لـ ${ids} (أدناه) قبل إرسالها.` : `Check the draft Sullam prepared for ${ids} (below) before it goes out.`;
}

/** What the outside agent needs: the draft just written, else the records looked up, else the attachments. */
function agentContext(done: Done[], att?: Attached) {
  const drafted = done.filter((d) => d.name === 'desk_draft').map((d) => d.content.split('\n---\n').slice(1).join('\n---\n').trim()).filter(Boolean);
  if (drafted.length) return drafted.join('\n\n');
  const records = done.filter((d) => d.name === 'lookup_record' && /^id:/m.test(d.content)).map((d) => d.content);
  if (records.length) return records.join('\n\n').slice(0, 6000);
  return (att?.passages || []).map((p) => p.text).join('\n\n').slice(0, 6000);
}

function plan(query: string, tools: ToolSpec[], turns: number, done: Done[], prior: { refs: string[]; drafted: Set<string> } = { refs: [], drafted: new Set() }, att?: Attached): ToolCall[] {
  const has = (n: string) => tools.some((t) => t.name === n);
  const calls: ToolCall[] = [];
  const add = (name: string, args: any) => calls.push({ id: `demo_${turns}_${calls.length}_${Date.now().toString(36)}`, name, arguments: args });
  const send = INTENT.send.test(query);
  const draft = INTENT.draft.test(query);
  const named = [...new Set(query.match(REF) || [])];
  // "Send it" with no reference means the latest one from earlier in the conversation.
  const refs = named.length ? named : (send || draft) && prior.refs.length ? [prior.refs[0]] : [];
  const alreadyDrafted = (r: string) => send && !draft && prior.drafted.has(r);
  const sendTool = tools.find((t) => t.name === 'send_letter') || tools.find((t) => /^send_|_send_/.test(t.name));
  const agentTool = askedAgent(query, tools);
  const askAgent = () => {
    add(agentTool!.name, { task: agentTask(query, refs, done), context: agentContext(done, att) });
    return calls;
  };

  if (turns === 0) {
    if (agentTool && !refs.length) return askAgent();
    if (refs.length && (send || draft) && has('update_plan')) {
      const steps = [
        ...refs.map((r) => `Find ${r}`),
        ...(draft || send ? ['Check it against the current policy'] : []),
        ...(draft || (send && !refs.every(alreadyDrafted)) ? ['Draft the decision letter'] : []),
        ...(agentTool ? [`Ask ${agentLabel(agentTool)} to check it`] : []),
        ...(send ? ['Ask you before anything is sent'] : []),
      ];
      add('update_plan', { steps });
    }
    for (const r of refs) if (has('lookup_record')) add('lookup_record', { ref: r });
    if (!refs.length && INTENT.list.test(query)) {
      const q = normalise(query);
      const hit = entitySearchTools(tools).find((t) => (t.stem && q.includes(t.stem)) || (t.ar && q.includes(t.ar)));
      const status = hit && (statusAsked(q, hit.statuses) || (INTENT.newOnly.test(query) && hit.statuses.some((x) => x.id === 'new') ? 'new' : undefined));
      if (hit) add(hit.name, { limit: 10, ...(status ? { status } : {}) });
    }
    // What the person attached answers first; the library is searched when the question is about rules.
    const attached = !!(att?.passages.length || att?.images.length);
    const policyish = POLICYISH.test(query);
    const skipSearch = (refs.length && (send || draft) && has('desk_draft')) || (attached && !policyish);
    if (!attached && att?.earlier && !policyish && !refs.length && has('read_attachment')) add('read_attachment', { query });
    else if (!calls.some((c) => /_search$/.test(c.name)) && !skipSearch && has('search_knowledge')) add('search_knowledge', { query, k: 5 });
    return calls.filter((c) => c.name !== 'update_plan').length ? calls : [];
  }

  const recordIds = done.filter((d) => d.name === 'lookup_record').map((d) => d.content.match(/^id:\s*(\S+)/m)?.[1]).filter(Boolean) as string[];
  const found = done.filter((d) => d.name === 'lookup_record' && /^id:/m.test(d.content));
  const toDraft = found.filter((f) => !alreadyDrafted(f.args?.ref));
  if ((draft || send) && toDraft.length && has('desk_draft') && !done.some((d) => d.name === 'desk_draft')) {
    for (const f of toDraft) add('desk_draft', { ref: f.args?.ref });
    return calls;
  }
  if (agentTool && !done.some((d) => d.name === agentTool.name)) return askAgent();
  if (send && sendTool && recordIds.length && !done.some((d) => d.name === sendTool.name)) {
    const asked = done.find((d) => d.name === 'ask_person');
    if (!asked && !INTENT.language.test(query) && has('ask_person')) {
      add('ask_person', {
        question: 'Which language should the letter go out in?',
        options: [
          { id: 'both', label: 'Arabic and English', recommended: true },
          { id: 'ar', label: 'Arabic only' },
        ],
        why: 'Policy §7.3: letters are issued in Arabic, with English when the applicant asks for it.',
      });
      return calls;
    }
    if (asked && /declin|no answer|stopped|cancel/i.test(asked.content)) return [];
    for (const id of recordIds) add(sendTool.name, { id });
    return calls;
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Answer writing: extractive only.

interface Passage {
  n: number;
  title: string;
  text: string;
}

function passages(content: string): Passage[] {
  const out: Passage[] = [];
  for (const line of content.split('\n')) {
    const m = line.match(/^\[(\d+)\]\s+(.+?)\s+—\s+(.+)$/);
    // A cut passage ends with a note to the model on reading the rest: not the document's words, so never quoted.
    if (m) out.push({ n: Number(m[1]), title: m[2], text: m[3].replace(/\s*\(passage continues; read all of it with read_source[^\n]*\)$/, '') });
  }
  return out;
}

/** Sentences, and lines (a spreadsheet row or a list item is one line). A list number such as "1." does not end a sentence. */
const pieces = (text: string) => text.split(/\n+|(?<=[.!?؟])(?<!(?:^|\s)\d{1,2}\.)\s+/).filter((s) => s.trim().length > 12);
const LIST_ITEM = /^\d{1,2}[.)]\s/;

/** Numbers in the question that fall inside a range on the line, e.g. "40 days" and "31–60". */
function inRange(nums: number[], s: string) {
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)/g)) {
    const [lo, hi] = [Number(m[1]), Number(m[2])];
    if (lo < hi && nums.some((n) => n >= lo && n <= hi)) return true;
  }
  return false;
}

function quote(query: string, ps: Passage[]) {
  const qt = terms(query);
  const sections = query.match(/\b\d+\.\d+(\([a-z]\))?/g) || [];
  const nums = [...normalise(query).matchAll(/(?<![\d.])\d+(?:\.\d+)?(?![\d.])/g)].map((m) => Number(m[0]));
  const scored: { p: Passage; s: string; score: number; order: number; rest: string[] }[] = [];
  ps.forEach((p, pi) => {
    // A sheet's column list repeats the question's words but rarely answers it.
    const header = /·\s*(Columns|الأعمدة)\b/.test(p.title);
    const all = pieces(p.text);
    all.forEach((s, si) => {
      const hay = normalise(s);
      let score = qt.filter((t) => hasTerm(hay, t)).length;
      if (sections.some((sec) => p.title.includes(sec) || s.includes(sec))) score += 2;
      if (nums.length && inRange(nums, hay)) score += 2;
      if (header) score -= 2;
      score += Math.max(0, 1 - pi * 0.15) - si * 0.05;
      scored.push({ p, s: s.trim(), score, order: pi * 100 + si, rest: all.slice(si + 1) });
    });
  });
  const picked: typeof scored = [];
  const perPassage = new Map<number, number>();
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const top = ranked[0]?.score || 0;
  for (const c of ranked) {
    if (picked.length >= 4) break;
    // Stop at weak matches: below 1, or less than half as relevant as the best line.
    if (picked.length && (c.score < 1 || c.score < top * 0.5)) break;
    const used = perPassage.get(c.p.n) || 0;
    if (used >= 2) continue;
    perPassage.set(c.p.n, used + 1);
    // A line that opens a numbered list ("Findings 1. …") carries on with the next items, so the quote is not cut mid-list.
    if (/(^|\s)1[.)]\s/.test(c.s)) for (const r of c.rest) {
      if (!LIST_ITEM.test(r.trim()) || c.s.length + r.length > 480) break;
      c.s += ' ' + r.trim();
    }
    picked.push(c);
  }
  return picked.filter((c) => !picked.some((x) => x !== c && x.p.n === c.p.n && x.s.includes(c.s))).sort((a, b) => a.order - b.order);
}

function recordSummary(content: string) {
  const lines = content.split('\n');
  const head = lines[0].replace(/^\[\d+\]\s*/, '');
  const n = lines[0].match(/^\[(\d+)\]/)?.[1];
  const fields = lines
    .slice(1)
    .map((l) => l.match(/^([A-Z][\w ()/'-]{1,40}):\s+(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m && m[1] !== 'id' && m[2].length <= 140 && !/^draft/i.test(m[1]))
    .slice(0, 7)
    .map((m) => `${m[1]}: ${m[2]}`);
  return `**${head}**${n ? ` [${n}]` : ''}\n${fields.map((f) => `- ${f}`).join('\n')}`;
}

const cut = (s: string, n = 320) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);

/** For "summarise this": the opening sentence of each of the first few parts. */
function openings(ps: Passage[], max = 5) {
  const out: { p: Passage; s: string }[] = [];
  for (const p of ps) {
    const s = pieces(p.text)[0];
    if (s) out.push({ p, s: s.trim() });
    if (out.length >= max) break;
  }
  return out;
}

function compose(query: string, done: Done[], att?: Attached) {
  const ar = ARABIC.test(query);
  const L = (en: string, a: string) => (ar ? a : en);
  const parts: string[] = [];
  let found = false;

  const fromAttachments = [...(att?.passages || []), ...done.filter((x) => x.name === 'read_attachment').flatMap((d) => partsIn(d.content))];
  if (fromAttachments.length) {
    const picked = SUMMARY.test(query) ? openings(fromAttachments) : quote(query, fromAttachments);
    if (picked.length) {
      found = true;
      parts.push(`${L('From your attachments:', 'من مرفقاتك:')}\n${picked.map((c) => `- ${cut(c.s)} [${c.p.n}]`).join('\n')}`);
    }
  }
  if (att?.images.length) {
    found = true;
    parts.push(
      L(
        `I am the built-in offline model and cannot see images, so I didn't look at ${att.images.length === 1 ? att.images[0] : `the ${att.images.length} images`}. A connected model that can see images will.`,
        `أنا النموذج المدمج الذي يعمل دون اتصال ولا أرى الصور، لذا لم أطّلع على ${att.images.length === 1 ? att.images[0] : 'الصور المرفقة'}. النموذج المتصل الذي يرى الصور يستطيع ذلك.`,
      ),
    );
  }

  // When a draft or a send follows, its own result names the record; keep only the heading line.
  const acted = done.some((x) => x.name === 'desk_draft' || /^send_|_send_/.test(x.name));
  for (const d of done.filter((x) => x.name === 'lookup_record')) {
    if (/^id:/m.test(d.content)) {
      found = true;
      if (!done.some((x) => x.name === 'desk_draft' && x.args?.ref === d.args?.ref)) parts.push(acted ? recordSummary(d.content).split('\n')[0] : recordSummary(d.content));
    } else parts.push(d.content);
  }

  for (const d of done.filter((x) => /_search$/.test(x.name) && x.name !== 'search_knowledge')) {
    const rows = d.content.split('\n').filter(Boolean);
    if (/^No .* match/.test(d.content)) parts.push(d.content);
    else {
      found = true;
      parts.push(`${L(`Here ${rows.length === 1 ? 'is' : 'are'} ${rows.length}:`, `هذه ${rows.length}:`)}\n${rows.map((r) => `- ${r}`).join('\n')}`);
    }
  }

  for (const d of done.filter((x) => x.name === 'search_knowledge' || x.name === 'read_source')) {
    const ps = passages(d.content);
    if (!ps.length) continue;
    const picked = quote(query, ps);
    if (!picked.length) continue;
    found = true;
    parts.push(`${L('From the library:', 'من المكتبة:')}\n${picked.map((c) => `- ${c.s} [${c.p.n}]`).join('\n')}`);
  }

  for (const d of done.filter((x) => x.name === 'desk_draft')) {
    const [head, ...rest] = d.content.split('\n---\n');
    found = true;
    const letter = rest.join('\n---\n').trim();
    parts.push(head.trim() + (letter ? `\n\n${letter.split('\n').map((l) => `> ${l}`).join('\n')}` : ''));
  }

  for (const d of done.filter((x) => x.name.startsWith('agent_'))) {
    found = true;
    const m = d.content.match(/^Answer from (.+?), an outside agent[^\n]*:\n([\s\S]*)$/);
    if (!m) parts.push(d.content);
    else
      parts.push(
        `${L(`${m[1]} answered:`, `أجاب ${m[1]}:`)}\n${m[2]
          .trim()
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n')}`,
      );
  }

  const asked = done.find((d) => d.name === 'ask_person');
  for (const d of done.filter((x) => /^send_|_send_/.test(x.name))) {
    found = true;
    const lang = asked && INTENT.arabicOnly.test(asked.content) ? L(' (Arabic only)', ' (بالعربية فقط)') : asked ? L(' (Arabic and English)', ' (بالعربية والإنجليزية)') : '';
    parts.push(/^(Queued|وُضع)/.test(d.content) ? `${d.content}${lang}` : `${L('Not sent', 'لم يُرسل')}: ${d.content}`);
  }

  // Nothing to quote from at all: say what this built-in model is, rather than report a gap nobody owns.
  const bare = !found && !parts.length && !(get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_documents')?.n || 0);
  if (bare)
    return L(
      'I am the built-in offline model, so I can only quote from documents and systems you have added, and there are none yet.\n\nFor full answers, connect a model: an AI plan you already pay for, an API key, or a model on this computer. You can also add documents to the Library and I will answer from them with sources.\n\nMemory already works: say “remember that …” and I will keep it.',
      'أنا النموذج المدمج الذي يعمل دون اتصال، فلا أقتبس إلا من المستندات والأنظمة التي أضفتها، ولا يوجد منها شيء بعد.\n\nللحصول على إجابات كاملة، اربط نموذجًا: اشتراك ذكاء اصطناعي لديك، أو مفتاح API، أو نموذج على هذا الحاسوب. يمكنك أيضًا إضافة مستندات إلى المكتبة وسأجيب منها مع ذكر المصادر.\n\nالذاكرة تعمل الآن: قل «تذكّر أنّ…» وسأحتفظ به.',
    );
  if (!found) {
    const gap = done.find((d) => d.name === 'search_knowledge' && /library gap|No passages found/.test(d.content));
    parts.push(
      gap && isPersonal()
        ? L("I couldn't find this in your documents, so I won't guess.", 'لم أجد هذا في مستنداتك، لذا لن أخمّن.')
        : gap
        ? L(
            "I couldn't find this in the documents you can see, so I won't guess. I've logged it as a library gap for the library owner.",
            'لم أجد هذا في المستندات المتاحة لك، لذا لن أخمّن. سجّلته فجوةً في المكتبة ليطّلع عليها مسؤولها.',
          )
        : L("I couldn't find anything relevant in the sources you can see.", 'لم أجد شيئًا ذا صلة في المصادر المتاحة لك.'),
    );
  }
  parts.push(
    L(
      '_Quoted from the sources by the built-in offline model._',
      '_نصوص مقتبسة من المصادر بواسطة النموذج المدمج الذي يعمل دون اتصال._',
    ),
  );
  return parts.join('\n\n');
}

function capabilities(query: string, tools: ToolSpec[]) {
  const ar = ARABIC.test(query);
  // The questions the installation suggests on Home (pack examples), else neutral ones.
  const ex = examples() as { ask?: { en: string; ar?: string }[] };
  const asks = (ex.ask || []).slice(0, 3).map((q) => (ar ? q.ar || q.en : q.en));
  const tries = asks.length ? asks : ar ? ['ما الذي تقوله السياسات عن هذا الموضوع؟'] : ['What do our policies say about this?'];
  // A demonstration calls it the demo model; on a real installation it is simply the model that works with nothing connected.
  const demo = isDemo();
  if (ar) return [demo ? 'مرحبًا، أنا النموذج التجريبي المدمج في سُلّم. أعمل دون اتصال وأقتبس فقط من مكتبتك وسجلاتك.' : 'مرحبًا، أنا النموذج المدمج في سُلّم الذي يعمل دون اتصال. أقتبس فقط من مستنداتك وسجلاتك مع ذكر المصادر.', '', 'جرّب:', ...tries.map((x) => `- ${x}`), '', 'للحصول على إجابات كاملة، اربط نموذجًا: اشتراك لديك، أو مفتاح API، أو نموذج يعمل على حاسوبك أو خوادمك.'].join('\n');
  return [
    demo ? "Hello. I'm Sullam's built-in demo model. I work offline and only quote from your library and records, with sources." : "Hello. I'm Sullam's built-in offline model. Until a model is connected I only quote from your documents and records, with sources.",
    '',
    'Try:',
    ...tries.map((x) => `- ${x}`),
    '',
    'For full answers, connect a model: one you already pay for, an API key, or one running on your own computer or servers.',
  ].join('\n');
}

function plainReply(query: string) {
  // Used by features that call the model without tools (titles, short summaries).
  const first = query.replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟])\s/)[0] || '';
  return first.length > 160 ? first.slice(0, 157) + '…' : first;
}

// ---------------------------------------------------------------------------------------------
// Memory: the built-in model saves a note only when asked to in so many words, lists what is
// saved, and forgets on request. It never decides by itself that something is worth keeping.
const RECALL = /\bwhat do you (remember|know)( about me)?\b|\bwhat(?:'s| is) in (your |my )?memory\b|\bshow (me )?(your |my )?memory\b|ماذا تتذكر|ماذا تعرف عني/i;
const FORGET = /^\s*(?:please\s+)?forget\s+(?:that\s+|about\s+)?(.{3,})$/i;

function planMemory(query: string, tools: ToolSpec[], done: Done[]): { name: string; args: any } | null {
  const has = (n: string) => tools.some((t) => t.name === n);
  // Forgetting by subject finds the notes that may be the one; with exactly one, the built-in model names it
  // by its id. With more, it asks the person which (composeMemory).
  const found = done.length === 1 && done[0].name === 'forget_memory' && /^Nothing was removed yet/.test(done[0].content) ? [...done[0].content.matchAll(/\(id ([^)\s]+)\)/g)].map((m) => m[1]) : [];
  if (found.length === 1 && has('forget_memory')) return { name: 'forget_memory', args: { id: found[0] } };
  if (done.some((d) => d.name === 'remember' || d.name === 'recall_memory' || d.name === 'forget_memory')) return null;
  const first = query.trim().split(/(?<=[.!?؟])\s+/)[0] || '';
  if (has('recall_memory') && RECALL.test(query)) return { name: 'recall_memory', args: {} };
  const f = first.replace(/[.!]+$/, '').match(FORGET);
  if (has('forget_memory') && f) return { name: 'forget_memory', args: { about: f[1] } };
  if (has('remember') && askedToRemember(first)) {
    const text = noteFromSentence(first);
    // The built-in model cannot tell a changed fact from a second one, so a related note is kept beside it
    // (keep_both) and the reply says so; the person can change either under Memory.
    if (text) return { name: 'remember', args: { text, keep_both: true } };
  }
  return null;
}

function composeMemory(done: Done[], ar: boolean): string | null {
  const d = [...done].reverse().find((x) => x.name === 'remember' || x.name === 'recall_memory' || x.name === 'forget_memory');
  if (!d) return null;
  const quoted = d.content.match(/"([^"]+)"/)?.[1];
  if (d.name === 'remember') {
    if (/^Already in memory/.test(d.content)) return ar ? `هذا محفوظ في الذاكرة من قبل: «${quoted}».` : `That is already in memory: “${quoted}”`;
    if (!quoted) return d.content.replace(/ Tell the person.*$/, '');
    const beside = d.content.match(/Kept beside a related note: "([^"]+)"/)?.[1];
    if (beside)
      return ar
        ? `حفظت هذا في الذاكرة: «${quoted}»\n\nفي الذاكرة أيضًا ملاحظة قريبة: «${beside}». احتفظت بالاثنتين. إن كانت الجديدة تحل محل القديمة، فغيّر أو احذف القديمة من [صفحة الذاكرة](#/memory).`
        : `I'll remember that: “${quoted}”\n\nMemory also has a related note: “${beside}”. Both are kept. If the new one replaces it, change or remove the old one under [Memory](#/memory).`;
    return ar ? `حفظت هذا في الذاكرة: «${quoted}»\n\nيمكنك رؤيته أو تغييره أو حذفه من [صفحة الذاكرة](#/memory).` : `I'll remember that: “${quoted}”\n\nYou can see, change or remove it under [Memory](#/memory).`;
  }
  if (d.name === 'forget_memory' && /^Nothing was removed yet/.test(d.content)) {
    const notes = [...d.content.matchAll(/^- "([^"]+)"/gm)].map((m) => `- ${m[1]}`);
    return [ar ? 'أيّ ملاحظة تقصد أن أنساها؟ لم أحذف شيئًا بعد:' : 'Which of these should I forget? Nothing is removed yet:', '', ...notes, '', ar ? 'قل أيّها، أو احذفها من [صفحة الذاكرة](#/memory).' : 'Say which one, or remove it on the [Memory page](#/memory).'].join('\n');
  }
  if (d.name === 'forget_memory') return quoted ? (ar ? `حذفته من الذاكرة: «${quoted}».` : `Removed from memory: “${quoted}”`) : ar ? 'لا توجد ملاحظة مطابقة في الذاكرة. لم يُحذف شيء.' : 'No note in memory matches that. Nothing was removed.';
  if (/^Memory is empty|^Nothing in memory/.test(d.content)) return ar ? 'الذاكرة فارغة. قل «تذكّر أنّ…» لأحفظ شيئًا.' : 'Memory is empty. Say “remember that …” and I will keep it.';
  const lines = d.content.split('\n').map((l) => l.replace(/\s*\((?:shared|personal), saved [^)]*\)\s*$/, ''));
  return [ar ? 'هذا ما أتذكّره:' : 'Here is what I remember:', '', ...lines, '', ar ? 'يمكنك تغيير أي ملاحظة أو حذفها من [صفحة الذاكرة](#/memory).' : 'You can change or remove any of these under [Memory](#/memory).'].join('\n');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Thinking time before each round of tool calls. SULLAM_DEMO_PACE_MS slows it for filmed walk-throughs. */
const pause = () => (process.env.SULLAM_DEMO_FAST ? Promise.resolve() : sleep(Number(process.env.SULLAM_DEMO_PACE_MS) || 250));

/** Streams text in small chunks. Returns false (after an error event) when stopped. */
async function* stream(out: string, signal?: AbortSignal): AsyncGenerator<StreamEvent, boolean> {
  const fast = process.env.SULLAM_DEMO_FAST === '1';
  const words = out.split(/(?<=\s)/);
  for (let i = 0; i < words.length; i += 3) {
    if (signal?.aborted) {
      yield { type: 'error', message: 'Stopped' };
      return false;
    }
    yield { type: 'text', delta: words.slice(i, i + 3).join('') };
    if (!fast) await sleep(18);
  }
  return true;
}

const block = (body: string, tag: string) => body.match(new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`))?.[1] ?? '';

/** The offline model's check: every numbered point is judged met when the answer is not empty. */
/**
 * Sorting found items with no model (server/resident/sort.ts): an item that shares a word with one of the
 * person's rules takes that rule; a loud rule makes it "now", a quiet one "later". A time of its own within
 * 12 hours is "today"; mailing lists are "nothing"; the rest "later". Words in the item such as URGENT are
 * read as content, as the instructions say. An item that asks for "[unreadable]" gets an answer that is not
 * JSON, for the check that nothing is dropped then.
 */
function demoSort(body: string) {
  if (/\[unreadable\]/.test(body)) return 'Here is how I would sort them: the first one looks important.';
  const now = Date.parse(`${body.match(/^Now: \S+ (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/m)?.slice(1, 3).join('T') || ''}`) || Date.now();
  const rules = [...body.matchAll(/^\[(rule_[^\]]+)\] \((tell me more[^)]*|tell me less)\) (.+)$/gm)].map((m) => ({ id: m[1], loud: m[2].startsWith('tell me more'), words: m[3].toLowerCase().match(/[\p{L}\d]{4,}/gu) || [] }));
  const items = [...body.matchAll(/<item id="([^"]+)"[^>]*due="([^"]+)"[^>]*>\n([\s\S]*?)\n<\/item>/g)].map((m) => {
    const [, id, due, text] = m;
    const low = text.toLowerCase();
    const hit = rules.filter((r) => r.words.some((w) => low.includes(w)));
    const loud = hit.find((r) => r.loud);
    const quiet = hit.find((r) => !r.loud);
    const left = due !== 'none' ? Date.parse(due) - now : NaN;
    const level = loud ? 'now' : quiet ? 'later' : left >= -3_600_000 && left <= 12 * 3_600_000 ? 'today' : /newsletter|unsubscribe|offer|promotion|digest/.test(low) ? 'nothing' : 'later';
    const why = loud ? 'It matches a rule of yours about what to tell you at once.' : quiet ? 'You asked to hear less about this.' : level === 'today' ? 'Its time is today.' : level === 'nothing' ? 'A mailing list, nothing to do.' : 'Worth a line in the next brief.';
    return { id, level, why, deadline: due !== 'none' ? due : null, waiting: null, undoable: null, confidence: 0.6, rules: hit.map((r) => r.id) };
  });
  return JSON.stringify({ items });
}

function demoVerdict(body: string) {
  const n = block(body, 'points').split('\n').filter((l) => /^\d+\.\s/.test(l.trim())).length || 1;
  const answered = block(body, 'answer').trim().length > 0;
  return JSON.stringify({ points: Array.from({ length: n }, (_, i) => ({ n: i + 1, met: answered, why: answered ? 'Covered in the answer' : 'There is no answer' })) });
}

/** The offline model as the second check (server/agent/reviewer.ts): it cannot judge a step, so it leaves each one to the person. */
const demoReview = () => JSON.stringify({ risk: 'medium', authorised: false, decision: 'ask', reason: 'The offline model cannot judge this step.' });

/** The offline model's summary: the summary so far, then one short line per message. */
/** Making room in long work: which tools ran, from the steps given. */
function demoCompact(body: string) {
  const calls = [...block(body, 'steps').matchAll(/^Called ([\w-]+)/gm)].map((m) => m[1]);
  const n = new Map<string, number>();
  for (const c of calls) n.set(c, (n.get(c) || 0) + 1);
  return `Progress: ${calls.length ? [...n].map(([k, v]) => `${k} ×${v}`).join(', ') : 'no tools yet'}.\nNext: carry on from the latest steps.`;
}

function demoSummary(body: string) {
  const lines = block(body, 'summary_so_far').split('\n').filter((l) => l.trim());
  for (const part of block(body, 'messages').split(/\n\n(?=(?:Person|Sullam): )/)) {
    const m = part.match(/^(Person|Sullam): ([\s\S]*)$/);
    if (!m) continue;
    const said = m[2].replace(/\s+/g, ' ').trim();
    lines.push(`- ${m[1] === 'Person' ? 'Asked' : 'Answered'}: ${said.length > 140 ? said.slice(0, 139) + '…' : said}`);
  }
  let out = lines.join('\n');
  while (out.length > 2500 && lines.length > 1) out = (lines.splice(0, 1), lines.join('\n'));
  return out || '- (nothing to summarise)';
}

/** The offline model's meeting notes: the opening lines as the summary, then lines that sound like decisions or work. */
function demoNotes(body: string) {
  const said = block(body, 'transcript')
    .split('\n')
    .filter((l) => l.trim() && !l.includes('(to Sullam)') && !l.startsWith('[…'))
    .map((l) => l.replace(/^\[[\d:]+\]\s*/, '').trim())
    .filter(Boolean);
  const short = (x: string) => (x.length > 160 ? x.slice(0, 159) + '…' : x);
  const decided = /\b(decided|agreed|we('ll| will) go with|let's go with|approved)\b|قررنا|اتفقنا/i;
  const work = /\b(will|i'll|needs? to|to do|action)\b|سوف|سأ|ستقوم|سيقوم/i;
  const decisions = said.filter((l) => decided.test(l)).map(short);
  const actions = said
    .filter((l) => !decided.test(l) && work.test(l))
    .map((l) => ({
      text: short(l),
      owner: l.match(/^([A-Z][a-z]+)\s+(?:will|needs? to)\b/)?.[1] || '',
      due: l.match(/\bby ((?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|next week|the end of the (?:day|week|month))\b/i)?.[1] || '',
    }));
  const summary = said.length ? said.slice(0, 4).map((l) => short(l).replace(/[.!?]?$/, '.')).join(' ') : '';
  return JSON.stringify({ summary, decisions, actions });
}

/** The offline model inside a meeting's conversation: answers about the meeting from its transcript. */
function meetingReply(query: string, heard: string) {
  const lines = heard.split('\n').filter((l) => /^\[[\d:]+\]/.test(l) && !l.includes('(to Sullam)'));
  const ar = ARABIC.test(query);
  if (!lines.length) return ar ? 'لم يُقل شيء في هذا الاجتماع بعد.' : 'Nothing has been said in this meeting yet.';
  const about = query.match(/\babout ([^?.!]+)/i)?.[1]?.trim();
  if (about) {
    const words = about.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const hits = lines.filter((l) => words.some((w) => l.toLowerCase().includes(w)));
    return hits.length ? `What was said about ${about}:\n\n${hits.slice(-6).map((l) => `- ${l}`).join('\n')}` : `Nothing was said about ${about} so far.`;
  }
  if (SUMMARY.test(query) || /so far|decision|action items?|قرار|مهام/i.test(query)) return `${ar ? 'حتى الآن في هذا الاجتماع:' : 'So far in this meeting:'}\n\n${lines.slice(-8).map((l) => `- ${l}`).join('\n')}`;
  return null;
}

export const demoAdapter: ProviderAdapter = {
  kind: 'demo',
  label: 'Sullam Demo (offline)',
  async listModels() {
    return [{ id: 'sullam-demo', label: 'Sullam Demo', capabilities: ['chat', 'tools'] }];
  },
  async *chat(_conn, req) {
    try {
      // Tools listed in the instructions (stage 6F) are as available as the ones sent in full; the demo,
      // like a model, uses them through call_tool.
      const listed = new Set(req.alsoKnown || []);
      const tools = [...(req.tools || []), ...[...listed].map((name) => {
        const t = getTool(name);
        return { name, description: t?.description || '', parameters: t?.parameters || { type: 'object', properties: {} } };
      })];
      const viaCall = (c: ToolCall): ToolCall => (listed.has(c.name) ? { id: c.id, name: 'call_tool', arguments: { name: c.name, arguments: c.arguments } } : c);
      const { query, att, done, turns, priorRefs, priorDrafted } = history(req.messages);
      // Like a real model, count the tool list too: it is sent with every turn.
      const inputTokens = Math.round((req.messages.reduce((n, m) => n + text(m).length, 0) + (req.tools?.length ? JSON.stringify(req.tools).length : 0)) / 4);
      // Sullam's own housekeeping calls: the check before "done", the running summary of a long chat, meeting notes.
      const head = req.messages[0]?.role === 'system' ? text(req.messages[0]) : '';
      if (head.startsWith(CHECK_HEAD) || head.startsWith(SUMMARY_HEAD) || head.startsWith(MEETING_HEAD) || head.startsWith(COMPACT_HEAD) || head.startsWith(REVIEW_HEAD) || head.startsWith(SORT_HEAD)) {
        const body = text(req.messages[req.messages.length - 1]);
        const out = head.startsWith(SORT_HEAD) ? demoSort(body) : head.startsWith(REVIEW_HEAD) ? demoReview() : head.startsWith(CHECK_HEAD) ? demoVerdict(body) : head.startsWith(MEETING_HEAD) ? demoNotes(body) : head.startsWith(COMPACT_HEAD) ? demoCompact(body) : demoSummary(body);
        if (!(yield* stream(out, req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: Math.round(out.length / 4) };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      // What the meeting has heard so far rides with the request (stage 6G), inside its context block.
      const asked = [...req.messages].reverse().find((m) => m.role === 'user');
      const heard = turns === 0 ? block(`${head}\n${asked ? text(asked) : ''}`, 'transcript') : '';
      const onMeeting = heard ? meetingReply(query, heard) : null;
      if (onMeeting) {
        if (!(yield* stream(onMeeting, req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: Math.round(onMeeting.length / 4) };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      if (!tools.length) {
        if (!(yield* stream(plainReply(query), req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: 40 };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      const short = query.trim().split(/\s+/).length <= 6;
      const attached = att.passages.length + att.images.length > 0;
      if (turns === 0 && !attached && ((INTENT.greet.test(query) && short) || INTENT.help.test(query)) && !REF.test(query)) {
        REF.lastIndex = 0;
        const out = capabilities(query, tools);
        if (!(yield* stream(out, req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: Math.round(out.length / 4) };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      REF.lastIndex = 0;
      const mem = planMemory(query, tools, done);
      if (mem) {
        await pause();
        yield { type: 'tool_call', call: viaCall({ id: `demo_${turns}_m_${Date.now().toString(36)}`, name: mem.name, arguments: mem.args }) };
        yield { type: 'usage', inputTokens, outputTokens: 30 };
        yield { type: 'done', stopReason: 'tool_calls' };
        return;
      }
      const remembered = composeMemory(done, ARABIC.test(query));
      if (remembered) {
        if (!(yield* stream(remembered, req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: Math.round(remembered.length / 4) };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      const prepared = turns < 12 ? preparedFor(query) : undefined;
      if (prepared) {
        const has = (n: string) => tools.some((t) => t.name === n);
        const steps = prepared.tools.filter((t) => has(t.name));
        const ran = done.filter((d) => d.name !== 'update_plan').length;
        if (steps.length && ran < steps.length) {
          // One tool per turn, the way a model works through its plan.
          const calls: ToolCall[] = [];
          const add = (name: string, args: any) => calls.push({ id: `demo_${turns}_${calls.length}_${Date.now().toString(36)}`, name, arguments: args });
          if (turns === 0 && prepared.steps?.length && has('update_plan')) add('update_plan', { steps: prepared.steps });
          add(steps[ran].name, steps[ran].args || {});
          await pause();
          for (const call of calls) yield { type: 'tool_call', call: viaCall(call) };
          yield { type: 'usage', inputTokens, outputTokens: 30 * calls.length };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        const out = steps.length ? preparedText(prepared, query, done, att) : null;
        if (out) {
          if (!(yield* stream(out, req.signal))) return;
          yield { type: 'usage', inputTokens, outputTokens: Math.round(out.length / 4) };
          yield { type: 'done', stopReason: 'stop' };
          return;
        }
      }
      // Connected systems and scheduled tasks first: the operation that fits the request, then its answer as a table.
      const sys = turns === 0 ? planSystems(query, tools, done) : [];
      const answered = sys.length ? null : composeSystems(done);
      if (answered) {
        if (!(yield* stream(answered, req.signal))) return;
        yield { type: 'usage', inputTokens, outputTokens: Math.round(answered.length / 4) };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      const calls = sys.length ? sys.map((c, i) => ({ id: `demo_${turns}_${i}_${Date.now().toString(36)}`, name: c.name, arguments: c.args })) : turns < 6 ? plan(query, tools, turns, done, { refs: priorRefs, drafted: priorDrafted }, att) : [];
      if (calls.length) {
        await pause();
        for (const call of calls) yield { type: 'tool_call', call: viaCall(call) };
        yield { type: 'usage', inputTokens, outputTokens: 30 * calls.length };
        yield { type: 'done', stopReason: 'tool_calls' };
        return;
      }
      const out = compose(query, done, att);
      if (!(yield* stream(out, req.signal))) return;
      yield { type: 'usage', inputTokens, outputTokens: Math.round(out.length / 4) };
      yield { type: 'done', stopReason: 'stop' };
    } catch (e) {
      yield { type: 'error', message: `Demo model: ${(e as Error).message}` };
    }
  },
};
