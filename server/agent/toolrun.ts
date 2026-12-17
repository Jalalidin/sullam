// Which tools a piece of work is given, and running one call through policy, approvals and the step log.
// Split out of harness.ts (stage 6E), unchanged; harness.ts re-exports it.
import { markOutside, outsideOf, outsideSources, outsideStamp } from './outside.ts';
import { ask } from '../providers/router.ts';
import type { ToolCall, ToolSpec } from '../providers/types.ts';
import { listTools, getTool, type ToolDef, type ToolContext, type Citation, type ToolResult, type Place } from './tools.ts';
import { decide, can, emergencyOn, stopAllows, CLASS_NAMES, type Rung } from '../policy.ts';
import { highestClass } from './clearance.ts';
import { classRank, config, type DataClass } from '../config.ts';
import { publish } from '../events.ts';
import { noticeApproval } from './decisions.ts';
import { record as ledger } from '../ledger.ts';
import { stripHidden } from '../invisible.ts';
import { getUserById, stillFor } from '../auth.ts';
import * as S from './store.ts';
import { changedWords, withEdits, type Draft, type DraftEdits } from '../drafts.ts';
import { allowedInPlaceOnly, asksFirst, isAlwaysAllowed, orgNever, orgRule } from './always.ts';
import { carriedWords, freshAddressIn, knownAddress, noteAddresses, shownTo } from './addresses.ts';
import { PERSON_ONLY, reachesOutside, refusedText, rungNow, similarCovers, underCheck } from './rules.ts';
import { countSent, missionOf, parkFor, parkedText, sentToday, siteAllowed, stepKind, termsLines } from './missions.ts';
import { allowedBefore, checkTripped, secondCheck } from './reviewer.ts';
import { argsObject, argsProblem } from './validate.ts';
import { findInOtherText, findInPersonText, foundWords, sensitiveSettings, type Found } from '../sensitive.ts';
// What goes out (round 19): its own words and kinds, apart from the data-class finder above.
import { foundWords as outWords, offLimitsHit, offLimitsOf, outgoingText, sensitive, type Found as OutFound } from './outbound.ts';
import { HELPER_NEVER, lapseClock, unattended, askedNow, StopError, DeadError, type Runtime, alive, waitFor, setJob, addStep, editStep, advancePlan } from './runtime.ts';

// ---- tools ------------------------------------------------------------------------------------------
/** A person's memory, their other conversations, their agents' work and their skills stay out of work an outside agent handed over. */
/** The person's own memory and earlier conversations: not offered to work whose answer reaches other people (#834). */
export const OWN_MEMORY_TOOLS = new Set(['remember', 'recall_memory', 'forget_memory', 'search_chats', 'read_chat', 'search_agent_work', 'agent_journal']);
export const MEMORY_TOOLS = new Set(['save_progress', 'remember', 'recall_memory', 'forget_memory', 'search_chats', 'read_chat', 'search_agent_work', 'agent_journal', 'my_agenda', 'set_reminder', 'list_agents', 'create_agent', 'hand_to_agent', 'change_agent', 'load_skill', 'read_skill_file', 'propose_skill']);
/** Ways of working, not actions: offered even when the work names which tools it may use (stage 4B). */
export const SKILL_TOOLS = new Set(['load_skill', 'read_skill_file']);
/** Offered whatever tools the work names (its mandate): planning, asking, saving progress, skills. */
/**
 * The desktop app's Chat tab: a plain conversation with the model. It reads only what Sullam itself holds
 * (the Library, records, memory, earlier chats) and the web; nothing on this Mac (files, apps, the
 * calendar, commands, the screen, Sullam's browser) and nothing that changes anything.
 */
const CHAT_TOOLS = new Set(['web_search', 'read_page', 'search_knowledge', 'read_source', 'search_images', 'recall_memory', 'search_chats', 'read_chat', 'lookup_record', 'read_attachment', 'read_skill_file']);
export function chatMandate(): { rung: Rung; chatOnly: true; tools: string[] } {
  const names = listTools((t) => t.risk === 'read' && (CHAT_TOOLS.has(t.name) || t.source === 'knowledge' || t.source === 'module')).map((t) => t.name);
  // update_plan is always allowed; it also keeps the list from being empty, which would mean every tool.
  return { rung: 'watch', chatOnly: true, tools: [...new Set([...names, 'update_plan'])] };
}
export const mandateFree = (name: string) => name === 'update_plan' || name === 'ask_person' || name === 'save_progress' || SKILL_TOOLS.has(name);
export function verbFor(t: Pick<ToolDef, 'name' | 'risk'>) {
  if (t.name === 'update_plan') return 'plan';
  if (SKILL_TOOLS.has(t.name) || t.name === 'propose_skill') return 'skill';
  if (t.name === 'ask_person') return 'ask';
  if (t.name === 'remember' || t.name === 'forget_memory' || t.name === 'recall_memory') return 'remember';
  // Sullam's own browser (stages 5C and 5D): reading a page, and acting on one.
  if (t.name.startsWith('browser_')) return t.risk === 'read' ? 'browse' : 'act';
  if (t.risk === 'external') return 'send';
  if (t.risk === 'write') return 'change';
  if (t.risk === 'draft') return 'draft';
  if (/search|find|list/.test(t.name)) return 'search';
  return 'read';
}

// ---- Chat mode (round 18) --------------------------------------------------------------------------------
// A conversation in Chat answers, looks things up and does small things in the person's own apps. Anything
// that changes something is left out unless it is one of those small things, and so is work by nature
// (files and folders, commands, the screen, browsers, other agents, plans and helpers). A tool added later
// that changes something stays out of Chat until it is named here.

/** What a chat may change: adding to or changing the calendar and reminders, and writing a note. Each still shows its card. */
const CHAT_SMALL = new Set(['calendar_add', 'calendar_change', 'reminder_add', 'reminder_change', 'note_write']);
/**
 * What a chat may save or start inside Sullam itself (risk 'own', server/policy.ts): a memory note, a
 * reminder from Sullam, a file it made, the agent's own journal, a way of working it suggests. Named one by
 * one: a new tool of that kind stays out of Chat until it is added here.
 */
const CHAT_OWN = new Set(['remember', 'forget_memory', 'set_reminder', 'create_file', 'agent_journal', 'propose_skill']);
/** Reading tools that belong to work. */
const WORK_ONLY = new Set(['update_plan', 'save_progress', 'ask_helpers', 'hand_to_agent', 'list_folder', 'find_files', 'read_file', 'command_check', 'command_stop', 'desk_draft']);
/** Offered only in Chat: the button that continues the conversation in Work. */
export const OFFER_WORK = 'offer_work';

/** Whether a tool is offered in a conversation in Chat mode. */
export function chatTool(t: ToolDef): boolean {
  if (t.source === 'agent' || t.source === 'desk' || t.source === 'routine') return false;
  if (t.name.startsWith('browser_') || t.name.startsWith('screen_') || WORK_ONLY.has(t.name)) return false;
  return t.risk === 'read' || t.risk === 'draft' || CHAT_SMALL.has(t.name) || (t.risk === 'own' && CHAT_OWN.has(t.name));
}

export function toolsFor(rt: Runtime): ToolDef[] {
  const allow = rt.job.mandate?.tools as string[] | undefined;
  const byName = (a: ToolDef, b: ToolDef) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // A helper has exactly the reading tools it was given, nothing added (stage 3C).
  if (rt.job.origin === 'helper') return listTools((t) => !!allow?.includes(t.name) && t.risk === 'read' && t.source !== 'personal' && !HELPER_NEVER.has(t.name)).sort(byName);
  const attached = rt.attachments.length + rt.earlier.length > 0;
  // A desk's job keeps every module's search and read tools but only its own module's create and update
  // tools (each carries the full record schema, a few thousand characters on every turn).
  const own = config.agentLoop.tokenSaver ? rt.desk?.module : null;
  const offDesk = (t: ToolDef) => !!own && t.source === 'module' && !!t.moduleId && t.moduleId !== own && t.risk !== 'read';
  // Work that an outside agent handed to Sullam is not passed on to other outside agents (no loops).
  const relayed = rt.job.origin === 'a2a' || rt.job.origin === 'mcp';
  // Sorted so the tool list (the start of every request) is identical from turn to turn and cacheable.
  const usable = (t: ToolDef) => {
    try {
      return !t.usable || t.usable(rt.user);
    } catch {
      return true;
    }
  };
  const long = !!rt.job.mandate?.long;
  const spoken = !!rt.job.mandate?.spoken;
  // Using apps on the screen (stage 14): only in a chat the person started in the Sullam window on the Mac,
  // never in unattended work, from the phone, or in a confidential conversation.
  const screen = rt.job.origin === 'chat' && !!rt.job.mandate?.atMac && classRank((rt.job.data_class || 'internal') as DataClass) < classRank('confidential');
  const chat = rt.job.origin === 'chat' && !!rt.job.mandate?.chat;
  // Work whose answer reaches other people neither reads nor changes the person's own memory or conversations
  // (#834); and no workflow run forgets a note, since nobody is in the conversation to ask for it.
  const forOthers = !!rt.job.mandate?.forOthers;
  const ownMemory = (t: ToolDef) => (forOthers && OWN_MEMORY_TOOLS.has(t.name)) || (rt.job.origin === 'routine' && t.name === 'forget_memory');
  // What the organisation says "never" to, everywhere, is not offered at all (#791).
  return listTools((t) => !orgNever(t.name) && !ownMemory(t) && (t.name !== OFFER_WORK || chat) && (!chat || chatTool(t)) && (t.name !== 'read_attachment' || attached) && (!t.name.startsWith('screen_') || screen) && (t.name !== 'ask_helpers' || !spoken) && (t.name !== 'save_progress' || long) && (t.name !== 'start_mission' || (!long && rt.job.origin === 'chat' && !rt.job.parent_job_id)) && usable(t) && !offDesk(t) && !(relayed && (t.source === 'agent' || t.source === 'personal' || MEMORY_TOOLS.has(t.name))) && (!allow?.length || allow.includes(t.name) || mandateFree(t.name))).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

// ---- two tiers of tools (stage 6F) -------------------------------------------------------------------
// A short core set is sent as real tool definitions; the rest are listed one line each in the instructions
// and used through two small tools, call_tool and tool_help. The tools sent stay the same for the whole
// piece of work (Manus's rule: never change the tool list mid-task), connectors and the browser stop
// adding a definition each to every request, and a call through call_tool is unwrapped before it runs
// (harness.ts answerCalls), so policy, approvals, the step log and the guards see the real tool.

export const CALL_TOOL = 'call_tool';
export const TOOL_HELP = 'tool_help';
export const META_TOOLS = new Set([CALL_TOOL, TOOL_HELP]);

/** Sent in full in 'full' mode: what nearly every request needs. */
// Round 15: recall_memory, read_chat, move_file and save_file are used now and then and moved to the list.
const CORE = new Set(['update_plan', 'ask_person', 'offer_work', 'web_search', 'read_page', 'search_knowledge', 'read_source', 'remember', 'search_chats', 'create_file', 'load_skill', 'read_attachment', 'save_progress', 'list_folder', 'find_files', 'read_file', 'write_file', 'lookup_record', 'desk_draft']);
/** Listed only in 'tail' mode: rarely used, or many of them (each connector brings its own). */
const AGENT_TOOLS = new Set(['create_agent', 'change_agent', 'hand_to_agent', 'list_agents', 'agent_journal', 'search_agent_work']);
const inTail = (t: ToolDef) => t.name.startsWith('browser_') || AGENT_TOOLS.has(t.name) || t.name === 'schedule_task' || t.name === 'propose_skill' || t.source === 'mcp' || t.source === 'agent' || t.source === 'personal';
const inCore = (rt: Runtime, t: ToolDef) => (CORE.has(t.name) && !t.listed?.(rt.user)) || (t.source === 'module' && t.risk === 'read' && !!rt.desk?.module && t.moduleId === rt.desk.module);

/** The tools sent in full and those listed one line each. Helpers and work that names its tools get all in full. */
export function toolTiers(rt: Runtime): { direct: ToolDef[]; deferred: ToolDef[] } {
  const all = toolsFor(rt);
  const mode = config.agentLoop.toolTiers;
  if (mode === 'off' || rt.job.origin === 'helper' || (rt.job.mandate?.tools as string[] | undefined)?.length) return { direct: all, deferred: [] };
  const defer = (t: ToolDef) => (mode === 'full' ? !inCore(rt, t) : inTail(t));
  const deferred = all.filter(defer);
  // Two meta tools for one or two listed ones save nothing.
  if (deferred.length < 3) return { direct: all, deferred: [] };
  return { direct: all.filter((t) => !defer(t)), deferred };
}

const META_SPECS: ToolSpec[] = [
  {
    name: CALL_TOOL,
    description: 'Runs a tool listed under "More tools" in your instructions, with the same rules and approvals as any tool. If unsure of its arguments, call tool_help first.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The tool’s name, exactly as listed.' },
        arguments: { type: 'object', description: 'The tool’s arguments, as named fields.' },
      },
      required: ['name'],
    },
  },
  {
    name: TOOL_HELP,
    description: 'Shows the full description and the arguments of up to five tools listed under "More tools".',
    parameters: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, maxItems: 5, description: 'Tool names, as listed.' } }, required: ['names'] },
  },
];

/** What the model is sent as tools: the direct ones in full, and the two meta tools when anything is listed. */
export function tierSpecs(rt: Runtime): { specs: ToolSpec[]; deferred: ToolDef[]; offered: ToolDef[] } {
  const { direct, deferred } = toolTiers(rt);
  const specs = [...direct.map(toSpec), ...(deferred.length ? META_SPECS : [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { specs, deferred, offered: [...direct, ...deferred] };
}

/** One line per listed tool for the instructions: name(required arguments): what it does. */
export function catalogueLines(deferred: ToolDef[]): string[] {
  if (!deferred.length) return [];
  // The first sentence, without asides in brackets or the browser's name (the tool's name says it), cut
  // at a word near 60 characters: enough to choose a tool; tool_help gives the rest.
  const purpose = (d: string) => {
    const one = d.replace(/\s+/g, ' ').trim().replace(/^\[[^\]]*\]\s*/, '');
    const cut = one.search(/(?<=[.!?])\s/);
    const first = (cut > 20 ? one.slice(0, cut) : one)
      .replace(/\s\([^)]*\)/g, '')
      .replace(/ (open )?in Sullam’s browser/g, '')
      .replace(/[.:]$/, '');
    if (first.length <= 60) return first;
    const at = first.lastIndexOf(' ', 58);
    return first.slice(0, at > 36 ? at : 58).replace(/[,;:]$/, '').trimEnd() + '…';
  };
  const form = (t: ToolDef) => `${t.name}${Array.isArray(t.parameters?.required) && t.parameters.required.length ? `(${t.parameters.required.join(', ')})` : ''}`;
  // Families of tools are one line each (round 15): their names say what each does, and tool_help gives
  // the rest. The person's own apps on this Mac (stage 11), Sullam's browser, the person's agents, and each
  // connector with more than three tools (a connector brings up to 40, a line each was most of the list).
  const server = (t: ToolDef) => /^\[[^:\]]+: ([^\]]+)\]/.exec(t.description)?.[1] || t.moduleId || 'a connector';
  const byServer = new Map<string, ToolDef[]>();
  for (const t of deferred) if (t.source === 'mcp') byServer.set(t.moduleId || '', [...(byServer.get(t.moduleId || '') || []), t]);
  const COMMANDS = ['run_command', 'command_check', 'command_stop'];
  const grouped = (t: ToolDef) => t.source === 'personal' || t.name.startsWith('browser_') || AGENT_TOOLS.has(t.name) || COMMANDS.includes(t.name) || (t.source === 'mcp' && (byServer.get(t.moduleId || '')?.length || 0) > 3);
  const family = (label: string, tools: ToolDef[], show = form) => (tools.length ? [`  - ${label}: ${tools.map(show).join(', ')}`] : []);
  const browser = deferred.filter((t) => t.name.startsWith('browser_'));
  const order = ['browser_open', 'browser_read', 'browser_click', 'browser_type', 'browser_select', 'browser_press', 'browser_wait', 'browser_back', 'browser_look', 'browser_screenshot'];
  browser.sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99));
  return [
    '- More tools (use one with call_tool; tool_help shows its full form):',
    ...deferred.filter((t) => !grouped(t)).map((t) => `  - ${form(t)}: ${purpose(t.description)}`),
    ...family('Commands on this Mac, in a closed box (keep: true leaves a server running, listed for the person)', COMMANDS.map((n) => deferred.find((t) => t.name === n)).filter((t): t is ToolDef => !!t)),
    ...family('Sullam’s own browser, for pages that need clicks or typing (open a page, then act on its numbered items)', browser),
    ...family("The person's agents (each owns a standing job)", deferred.filter((t) => AGENT_TOOLS.has(t.name))),
    ...[...byServer.values()].filter((ts) => ts.length > 3).flatMap((ts) => family(`${server(ts[0])}, a connector`, ts)),
    ...family("The person's calendar, reminders, contacts, notes and mail on this Mac", deferred.filter((t) => t.source === 'personal'), (t) => t.name),
  ];
}

/** tool_help's answer: each named tool's full description and its arguments. */
export function toolHelp(rt: Runtime, names: unknown): { content: string; isError?: boolean } {
  const want = (Array.isArray(names) ? names : [names]).map(String).filter(Boolean).slice(0, 5);
  if (!want.length) return { content: 'Give the names of up to five tools from the list.', isError: true };
  rt.offered ??= new Set(toolsFor(rt).map((x) => x.name));
  const parts = want.map((n) => {
    const t = getTool(n);
    if (!t || !rt.offered!.has(n)) return `${n}: not one of the tools for this work.`;
    return `${t.name}: ${t.description}\nArguments (JSON Schema): ${JSON.stringify(t.parameters || { type: 'object', properties: {} })}`;
  });
  return { content: parts.join('\n\n') };
}

const unfitText = (t: ToolDef, why: string) => `The arguments for ${t.name} do not fit its form: ${why}. Nothing was run. Its form (JSON Schema): ${JSON.stringify(t.parameters)}`;

/**
 * A call through call_tool, as the call to the tool it names (same id), or the reason it cannot run: no
 * name, or arguments that do not fit the tool's form (answered with the form, so the model can correct it).
 * A tool offered directly (named in `offered`) gets the same check of its form, before its fix, preview,
 * policy and approval, so no card is made for a half-written step. Arguments that were not whole JSON (most
 * often a call cut off at the model's output limit, which vendors still report as a tool call) never run.
 */
export function unwrapCall(c: ToolCall, offered?: ReadonlySet<string>): { call: ToolCall; problem?: string } {
  if (c.arguments?._invalid_json != null)
    return { call: c, problem: `The arguments for ${c.name} were not complete JSON, so nothing was run. This happens when a reply is cut off at the length limit. Make the call again, with shorter arguments if you can.` };
  if (c.name !== CALL_TOOL) {
    const t = getTool(c.name);
    // A tool that is not known or not offered is left to runTool, which refuses it on a step of its own.
    if (!t || META_TOOLS.has(c.name) || !offered?.has(c.name)) return { call: c };
    // Leniently: only what the tool itself would refuse (its handler reads "3" as 3, and takes empty text).
    const why = argsProblem(t.parameters, c.arguments ?? {}, { lenient: true });
    return why ? { call: c, problem: unfitText(t, why) } : { call: c };
  }
  const a: any = argsObject(c.arguments);
  const name = typeof a?.name === 'string' ? a.name.trim() : '';
  if (!name) return { call: c, problem: 'call_tool needs the name of a tool from the "More tools" list.' };
  const args = argsObject(a.arguments ?? {});
  const t = getTool(name);
  const call: ToolCall = { ...c, name, arguments: (args && typeof args === 'object' ? args : {}) as Record<string, unknown> };
  if (!t || META_TOOLS.has(name)) return { call };
  const why = argsProblem(t.parameters, args);
  return why ? { call, problem: unfitText(t, why) } : { call };
}

export const toSpec = (t: ToolDef): ToolSpec => ({ name: t.name, description: t.description, parameters: t.parameters || { type: 'object', properties: {} } });

/** Why a conversation's class went up: a whole clause in each language ("Your message contains a passport number"). */
export interface ClassWhy {
  en: string;
  ar: string;
  /** For the record: what was found (detector kinds, or a mail mark), never the words or numbers themselves. */
  found?: string[];
  /** Where: 'message', 'earlier', 'attachments', or the tool's name. */
  where?: string;
}

const CLASS_AR: Record<string, string> = { public: 'عامة', internal: 'داخلية', confidential: 'سرية', secret: 'سرية للغاية' };

export function touch(rt: Runtime, c: DataClass, why?: ClassWhy) {
  if (!c || classRank(c) <= classRank(rt.dataClass)) return;
  const from = rt.dataClass;
  rt.dataClass = c;
  if (why) rt.raisedBy = why;
  setJob(rt, { data_class: c });
  const after = { en: 'From here on, only models approved for this level are used.', ar: 'من الآن لا تُستخدم إلا النماذج المعتمدة لهذا المستوى.' };
  const st = addStep(rt, {
    kind: 'class',
    verb: 'class',
    title: `Now handling ${c} information`,
    titleAr: `يتعامل الآن مع معلومات ${CLASS_AR[c] || c}`,
    detail: why ? `${why.en}. ${after.en}` : after.en,
    status: 'done',
  });
  if (!why) return;
  editStep(rt, st.id, { result: { summary: { en: `${why.en}. ${after.en}`, ar: `${why.ar}. ${after.ar}` }, data: { found: why.found ?? [], where: why.where ?? null } } });
  // What raised it is in the record, by kind and place only: the number itself is never written down.
  ledger({
    actor: rt.job.user_id,
    actorType: 'agent',
    action: 'job.class_raised',
    subject: rt.job.id,
    deskId: rt.job.desk_id,
    jobId: rt.job.id,
    summary: `Sullam for ${rt.user.name}: ${from} → ${c} information. ${why.en}.`,
    data: { from, to: c, found: why.found ?? [], where: why.where ?? null },
  });
}

/** Where the text was, as the start of a sentence: "Your message contains …". */
const PLACE: Record<string, { en: string; ar: string }> = {
  message: { en: 'Your message contains', ar: 'رسالتك تحتوي على' },
  request: { en: 'The request contains', ar: 'الطلب يحتوي على' },
  attachments: { en: 'What you attached contains', ar: 'ما أرفقته يحتوي على' },
  earlier: { en: 'Earlier in this conversation there is', ar: 'ورد في هذه المحادثة سابقًا' },
};

/**
 * Looks for personal data (server/sensitive.ts) in text that is about to reach a model, and raises the
 * conversation's class when there is some, before the next model is picked. `where` is a PLACE key, or
 * a tool: what it brought back. Returns what was found (kinds only).
 */
export function raiseFor(rt: Runtime, text: string | null | undefined, where: string, tool?: Pick<ToolDef, 'name' | 'title'>): Found[] {
  if (!text) return [];
  const s = sensitiveSettings();
  if (classRank(rt.dataClass) >= classRank(s.raiseTo)) return [];
  const found = where === 'message' || where === 'attachments' ? findInPersonText(text, s) : findInOtherText(text, s);
  if (!found.length) return [];
  const place = tool
    ? { en: `What “${tool.title.en}” brought back contains`, ar: `ما أعادته «${tool.title.ar || tool.title.en}» يحتوي على` }
    : PLACE[where] || PLACE.request;
  touch(rt, s.raiseTo, { en: `${place.en} ${foundWords(found, 'en')}`, ar: `${place.ar} ${foundWords(found, 'ar')}`, found: found.map((f) => f.kind), where: tool?.name || where });
  return found;
}

/** The refusal when Sullam raised the class itself and no model is approved for it: what was found, that nothing went out, what an admin can do. */
export function noModelFor(why: { en: string; ar: string }, c: DataClass) {
  return {
    en: `${why.en}, so this work can only go on with a model approved for ${c} information, and none is set up. It was not sent to any model. An administrator can add an on-box or in-country model under Settings → Models.`,
    ar: `${why.ar}، لذا لا يمكن متابعة هذا العمل إلا بنموذج معتمد للمعلومات ال${CLASS_AR[c] || c}، ولا يتوفر نموذج كهذا. لم يُرسل إلى أي نموذج. يمكن للمسؤول إضافة نموذج يعمل على الجهاز أو داخل الدولة من الإعدادات ← النماذج.`,
  };
}

export function makeCtx(rt: Runtime, stepCites: number[]): ToolContext {
  return {
    user: rt.user,
    deskId: rt.job.desk_id,
    jobId: rt.job.id,
    threadId: rt.job.thread_id,
    signal: rt.abort.signal,
    touchClass: (c, why) => touch(rt, c, why),
    cite: (c: Citation) => {
      const n = S.addCitation(rt.job.id, c);
      if (!stepCites.includes(n)) stepCites.push(n);
      return n;
    },
  };
}

export function approverFor(rt: Runtime, t: ToolDef) {
  if (t.risk === 'external' && rt.desk?.approver) return rt.desk.approver;
  return `user:${rt.job.user_id}`;
}

export function personName(principal: string) {
  if (principal.startsWith('user:')) return getUserById(principal.slice(5))?.name || principal;
  if (principal.startsWith('role:')) return principal.slice(5).replace(/_/g, ' ');
  return principal;
}

const oneLine = (s: unknown, n = 140) => {
  const x = String(s ?? '').replace(/\s+/g, ' ').trim();
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};
/**
 * What started this work, for the card's "Why now" (round 19): the person's request, the goal and what its
 * watch found (the worker puts that in the job's mandate as `started`), or a schedule.
 */
export function whyNow(job: Pick<S.JobRow, 'origin' | 'prompt' | 'title' | 'mandate'>): Pick<S.ApprovalWhy, 'now' | 'items'> {
  const m = job.mandate || {};
  if (m.started?.why) {
    const goal = oneLine(m.goal || job.title, 80);
    return { now: { en: `Your goal “${goal}”: ${oneLine(m.started.why, 120)}`, ar: `هدفك «${goal}»: ${oneLine(m.started.why, 120)}` }, items: (Array.isArray(m.started.items) ? m.started.items : []).slice(0, 3).map((x: unknown) => oneLine(x)) };
  }
  if (job.origin === 'chat' && job.prompt) return { now: { en: `You asked: “${oneLine(job.prompt)}”`, ar: `طلبت: «${oneLine(job.prompt)}»` } };
  if (job.origin === 'routine') return { now: { en: `A scheduled task: ${oneLine(job.title, 100)}`, ar: `مهمة مجدولة: ${oneLine(job.title, 100)}` } };
  return job.title ? { now: { en: `Work: ${oneLine(job.title, 100)}`, ar: `العمل: ${oneLine(job.title, 100)}` } } : {};
}

/** What a card carries besides its sentence (round 19): whether the step can be undone, and what held it for the person. */
export interface AskExtra {
  undo?: S.Undo | null;
  found?: OutFound[];
  offLimits?: string | null;
  /** The card's sentence in Arabic, when the tool wrote one. The English stays in preview. */
  previewAr?: string | null;
}

export async function requestApproval(rt: Runtime, stepId: string, t: Pick<ToolDef, 'name' | 'risk'>, args: any, preview: string, reason: string, assignee: string, draft: Draft | null = null, reasonAr: string | null = null, extra: AskExtra = {}) {
  alive(rt);
  // After a restart the request may already be waiting on this step: it is picked up, not asked twice.
  const held = S.listApprovals("status = 'pending' AND step_id = ?", stepId)[0];
  // Why now, and what the work read before it: on every card, whoever is asked (round 19).
  const why: S.ApprovalWhy = {
    ...whyNow(rt.job),
    read: outsideSources(rt.job.thread_id, rt.job.id).slice(0, 6),
    ...(extra.found?.length ? { found: { en: outWords(extra.found), ar: outWords(extra.found, 'ar') } } : {}),
    ...(extra.offLimits ? { offLimits: extra.offLimits } : {}),
  };
  // The card is marked with the class of what it asks about: the work's, raised to that of the record a letter was
  // written from (Draft.dataClass).
  const dataClass = highestClass([rt.dataClass, draft?.dataClass]);
  const ap = held || S.insertApproval({ job_id: rt.job.id, step_id: stepId, tool: t.name, args, preview, preview_ar: extra.previewAr ?? null, risk: t.risk, reason, reason_ar: reasonAr, assignee, desk_id: rt.job.desk_id, draft, why, undo: extra.undo ?? null, data_class: dataClass });
  const who = ap.assignee === `user:${rt.job.user_id}` ? 'you' : personName(ap.assignee);
  editStep(rt, stepId, { status: 'waiting', detail: `Waiting for ${who} to approve` });
  setJob(rt, { status: 'waiting' });
  if (!held) {
    // The record links the request, its answer and what ran (round 19): tool.executed names this id.
    ledger({ actor: rt.job.user_id, actorType: 'agent', action: 'approval.requested', subject: ap.id, deskId: rt.job.desk_id, jobId: rt.job.id, summary: `Sullam asked ${assignee === `user:${rt.job.user_id}` ? rt.user.name : personName(assignee)} to approve: ${preview}`, data: { tool: t.name, risk: t.risk, step: stepId, ...(ap.undo ? { undo: ap.undo } : {}), ...(why.found ? { found: why.found.en } : {}), ...(why.read?.length ? { read: why.read } : {}) } });
    publish(`job:${rt.job.id}`, 'approval.requested', ap);
    if (rt.job.thread_id) publish(`thread:${rt.job.thread_id}`, 'approval.requested', ap);
    // The conversation is the requester's; another approver opens the job, which they may see.
    const href = rt.job.thread_id && assignee === `user:${rt.job.user_id}` ? `#/chat/${rt.job.thread_id}` : `#/activity?job=${rt.job.id}`;
    // Work nobody is watching does not wait for ever: past the person's waiting time the request counts as not done.
    const until = unattended(rt) && assignee === `user:${rt.job.user_id}` && lapseClock ? lapseClock.until(rt.job.user_id, new Date()) : null;
    if (until) S.setLapse('approvals', ap.id, until.toISOString());
    // Whoever is below the work's class is told only that a step waits (decisions.ts).
    noticeApproval(ap, { kind: 'approval', title: `Approve: ${preview}`, body: reason, href, attention: true, asked: askedNow(rt), data: { approvalId: ap.id, jobId: rt.job.id, ...(until ? { lapsesAt: until.toISOString() } : {}) } });
  }
  const res = await waitFor<{ status: 'approved' | 'rejected' | 'expired' | 'taken'; by: string; note?: string; applySimilar?: boolean; edits?: DraftEdits; lapsed?: number }>(rt, ap.id);
  setJob(rt, { status: 'running' });
  // When the card was shown, read again: what the yes was given to (recheck, round 19).
  return { ...res, approvalId: ap.id, shownAt: S.getApproval(ap.id)?.created_at || ap.created_at };
}

export type Ran = ToolResult & { cites?: number[] };

/**
 * "Similar actions" approved in a piece of work, each with how much outside text the work had read by then
 * (outside.ts: outsideStamp). Once more has been read, the approval no longer covers the next such step: a
 * page or a connector's answer read afterwards could be what asks for it. Kept in memory with the work; after
 * a restart an approval from before counts only while the work has read no outside text at all.
 */
const similarAt = new WeakMap<Runtime, Map<string, string>>();
const sourcesText = (from: string[]) => from.slice(0, 3).join(', ');

/**
 * One tool call, through policy. `callId` ties the step to the model's call, so a restart can tell
 * whether it ran. `reuse` is that step when the call is being picked up again after a restart.
 */
export async function runTool(rt: Runtime, call: ToolCall, callId: string | null = null, reuse?: S.StepRow): Promise<Ran> {
  const t = getTool(call.name);
  let args = call.arguments || {};
  // Set when the person chose to do this step themselves (stage 9A).
  let takenBy = '';
  if (!t) {
    addStep(rt, { kind: 'error', verb: 'error', title: `Asked for an unknown tool: ${call.name}`, status: 'error', tool: call.name, args, callId });
    return { content: `There is no tool called ${call.name}. Use one of the tools provided.`, isError: true };
  }
  // Only a tool offered for this work runs: a name the model knows from elsewhere (a tool this person,
  // this desk, an outside agent's request or a helper is not given) is refused like an unknown one.
  rt.offered ??= new Set(toolsFor(rt).map((x) => x.name));
  if (!rt.offered.has(t.name)) {
    addStep(rt, { kind: 'tool', verb: verbFor(t), title: t.title.en, titleAr: t.title.ar || null, tool: t.name, args, callId, status: 'denied', detail: 'Not offered for this work' });
    return { content: `Not allowed: ${call.name} is not one of the tools for this work. Use one of the tools provided.`, isError: true };
  }
  const allow = rt.job.mandate?.tools as string[] | undefined;
  const cites: number[] = [];
  const ctx = makeCtx(rt, cites);
  (ctx as any).stepId = '';
  // What the approval fixes (ToolDef.fix): made once; a call picked up after a restart keeps what was shown.
  if (t.fix) {
    if (reuse?.args && typeof reuse.args === 'object') args = reuse.args;
    else
      try {
        args = t.fix(args, ctx) ?? args;
      } catch (e) {
        const why = (e as Error).message || 'This call cannot be made.';
        addStep(rt, { kind: 'tool', verb: verbFor(t), title: t.title.en, titleAr: t.title.ar || null, tool: t.name, args, callId, status: 'error', detail: why });
        return { content: `Not run: ${why}`, isError: true };
      }
  }
  let preview = '';
  let previewAr: string | null = null;
  try {
    const raw = t.preview?.(args, ctx) || '';
    if (typeof raw === 'object') {
      preview = raw.en || '';
      previewAr = raw.ar || null;
    } else preview = raw;
  } catch {
    /* preview is cosmetic */
  }
  const kind: S.StepKind = t.name === 'update_plan' ? 'plan' : t.name === 'ask_person' ? 'question' : 'tool';
  const opening = rt.opening?.callId === call.id ? rt.opening : null;
  const st = reuse || addStep(rt, { kind, verb: verbFor(t), title: opening?.en || preview || t.title.en, titleAr: opening?.ar || t.title.ar || null, tool: t.name, args, callId });
  if (reuse && reuse.status !== 'waiting') editStep(rt, st.id, { status: 'running' });
  (ctx as any).stepId = st.id;

  const helper = rt.job.origin === 'helper';
  if (allow?.length && !allow.includes(t.name) && !(mandateFree(t.name) && !helper) && (kind === 'tool' || helper)) {
    editStep(rt, st.id, { status: 'denied', detail: 'Not in the tools allowed for this job' });
    return { content: `Not allowed: ${t.name} is outside this job's mandate.`, isError: true };
  }
  const guard = t.guard?.(args, ctx);
  if (guard) {
    editStep(rt, st.id, { status: 'denied', detail: guard });
    return { content: `Not allowed: ${guard}`, isError: true };
  }
  // The place the call touches (a folder, a site), for "Always allow" there and the organisation's rules.
  let place: Place | null = null;
  try {
    place = t.resource?.(args, ctx) ?? null;
  } catch {
    place = null;
  }
  // A mission acts only on the sites its terms name (server/agent/missions.ts); reading stays open.
  const mission = missionOf(rt.job);
  // A page with no site of its own (a blank page, a file) is not one of them either.
  // A step inside a frame from another site acts on that site too.
  const offSite = !mission
    ? ''
    : !siteAllowed(mission.terms, String(args?.site || ''))
    ? String(args?.site || 'a page with no site')
    : args?.frameSite && !siteAllowed(mission.terms, String(args.frameSite))
    ? String(args.frameSite)
    : '';
  if (mission && t.name.startsWith('browser_') && t.risk !== 'read' && offSite) {
    const why = `This mission acts only on ${mission.terms.sites.join(', ')}, and ${offSite} is not one of them.`;
    editStep(rt, st.id, { status: 'denied', detail: why });
    return { content: `Not allowed: ${why} Do not try it another way; note it in save_progress if it matters.`, isError: true };
  }
  // The organisation's rules come first: never, or always ask, whatever anyone allowed for themselves.
  const org = orgRule(t.name, place);
  if (org?.effect === 'deny') {
    const why = `Your organisation does not allow this${place ? ` ${place.label.en}` : ''}${org.note ? `: ${org.note}` : ''}.`;
    editStep(rt, st.id, { status: 'denied', detail: why });
    return { content: `Not allowed: ${why}`, isError: true };
  }
  // What the party a call reaches is cleared for (ToolDef.ceiling: an outside MCP server, a live connected
  // system). Work more sensitive than that stays in Sullam: refused before anything is sent, and the Ledger
  // says so. Above Internal and within it, the person is asked every time; nothing they allowed before covers it.
  const ceil = t.ceiling?.(args, rt.user) || null;
  const here = ceil ? highestClass([rt.dataClass, rt.job.thread_id ? S.threadClass(rt.job.thread_id) : null]) : 'internal';
  if (ceil && classRank(here) > classRank(ceil.max)) {
    const c = CLASS_NAMES[here];
    const m = CLASS_NAMES[ceil.max];
    const why = {
      en: `This conversation holds ${c.en} material, and ${ceil.to.en} is cleared only for ${m.en} or lower, so nothing was sent to it.`,
      ar: `تحتوي هذه المحادثة على مواد «${c.ar}»، و${ceil.to.ar} مسموح له بمواد «${m.ar}» أو أقل فقط، لذا لم يُرسل إليه شيء.`,
    };
    editStep(rt, st.id, { status: 'denied', detail: why.en, result: { summary: why, data: { class: here, ceiling: ceil.max } } });
    ledger({ actor: rt.job.user_id, actorType: 'agent', action: 'tool.class_refused', subject: t.name, jobId: rt.job.id, summary: `Sullam for ${rt.user.name} did not use ${t.title.en}: ${why.en}`, data: { tool: t.name, class: here, ceiling: ceil.max } });
    return { content: `Not allowed: ${why.en} Do not try it another way. Tell the person: they can start a new chat without that material, or ${ceil.change || `an administrator can clear ${ceil.to.en} for ${c.en} material`}.`, isError: true };
  }
  const classAsk =
    ceil && classRank(here) > classRank('internal')
      ? {
          en: `This conversation is ${CLASS_NAMES[here].en}. ${ceil.to.en} is cleared for ${CLASS_NAMES[ceil.max].en}, so Sullam asks every time.`,
          ar: `هذه المحادثة «${CLASS_NAMES[here].ar}». ${ceil.to.ar} مسموح له بمواد «${CLASS_NAMES[ceil.max].ar}»، لذا يسألك سُلّم في كل مرة.`,
        }
      : null;
  const mine = approverFor(rt, t) === `user:${rt.job.user_id}`;
  // The level this step is judged at, and whether the second check stands in for the person (rules.ts).
  // After three refusals running, this work is back at Draft: the person is asked, nothing runs unlooked-at.
  const rung = underCheck(rt) && checkTripped(rt.job.id) ? 'draft' : rungNow(rt);
  const checked = rung === 'act' && underCheck(rt) && mine && !helper;
  ctx.acting = checked;
  // Who gives the OK a step needs: the person, or at "Act and report" the second check.
  let via: 'person' | 'check' = 'person';
  // A person who chose "Ask every time" for searching the web is asked, though reading needs no approval,
  // unless they allowed this site always.
  // (A helper's web use was approved once, on the call that asked for the helpers.)
  const webAsk = t.risk === 'read' && mine && !helper && asksFirst(rt.job.user_id, t.name) && !isAlwaysAllowed(rt.job.user_id, t.name, place);
  const webAskWhy = { en: 'You asked Sullam to ask before it uses the web.', ar: 'طلبت من سُلّم أن يستأذنك قبل أن يستخدم الويب.' };
  let d = webAsk ? { decision: 'approve' as const, reason: webAskWhy.en } : decide({ risk: t.risk, rung, alwaysApprove: t.alwaysApprove, duringStop: stopAllows(t) });
  // A tool that decides per call whether to ask (ToolDef.asks): never against a refusal above.
  // Its reason in both languages is kept only while nothing below replaces it (checked against d.reason).
  let own: { en: string; ar: string } | null = webAsk ? webAskWhy : null;
  if (t.asks && d.decision !== 'deny') {
    const why = t.asks(args, ctx);
    if (why && typeof why === 'object') own = why;
    d = why ? { decision: 'approve' as const, reason: typeof why === 'string' ? why : why.en } : { decision: 'allow' as const, reason: 'Allowed by your own settings.' };
  }
  if (checked && t.risk !== 'read' && d.decision !== 'deny') {
    // A tool's own rule asks the person, unless the tool says the second check may decide.
    if (t.asks) via = d.decision === 'approve' && t.check?.(args, ctx) ? 'check' : 'person';
    // What policy sends to a person every time goes to the second check, except what stays theirs at every level.
    else if (d.decision === 'approve' && t.alwaysApprove && !PERSON_ONLY.has(t.name)) via = 'check';
    // What reaches outside is looked at before it runs, though the level allows it.
    if (d.decision === 'allow' && reachesOutside(t)) {
      own = { en: 'This reaches outside, so the second check looks at it first.', ar: 'يصل هذا إلى الخارج، لذا تنظر المراجعة الثانية إليه أولًا.' };
      d = { decision: 'approve' as const, reason: own.en };
      via = 'check';
    }
  }
  // An address Sullam built itself, in a conversation that read outside text, waits for the person (stage 13):
  // it could carry what was read to someone else. A site they allowed always still opens. The same goes for a
  // value a live connected system was not sent or shown before (ToolDef.sends): it reaches that system.
  if ((t.address || t.sends) && d.decision === 'allow') {
    const url = t.address?.(args) || null;
    const sends = url ? null : t.sends?.(args) || null;
    const fresh = url ? (knownAddress(rt.job.thread_id, rt.job.id, url) ? null : url) : sends?.values.find((v) => !shownTo(rt.job.thread_id, rt.job.id, sends.tools, v));
    const from = fresh ? outsideSources(rt.job.thread_id, rt.job.id) : [];
    if (fresh && from.length && !(mine && rt.job.origin !== 'routine' && isAlwaysAllowed(rt.job.user_id, t.name, place))) {
      const read = from.slice(0, 3).join(', ');
      const v = String(fresh).slice(0, 80);
      own = sends
        ? {
            en: `This sends “${v}” to ${sends.to.en}, which was neither sent it nor showed it before here, and this conversation read outside text (${read}).`,
            ar: `يرسل هذا «${v}» إلى ${sends.to.ar}، ولم يُرسَل إليه ولم يظهر منه هنا من قبل، وقد قرأت هذه المحادثة نصًا من الخارج (${read}).`,
          }
        : {
            en: `This address came from neither you nor a search or page Sullam read, and this conversation read outside text (${read}).`,
            ar: `لم يأتِ هذا العنوان منك ولا من بحث أو صفحة قرأها سُلّم، وقد قرأت هذه المحادثة نصًا من الخارج (${read}).`,
          };
      d = { decision: 'approve' as const, reason: own.en };
      if (checked) via = 'check';
    }
  }
  // Search words are the same (ToolDef.words): after outside text, words that came from what Sullam read here and
  // from neither the person nor the web, or an address from nowhere, wait for the person. The card's preview shows
  // the words as they would be sent; the reason names the ones carried.
  if (t.words && d.decision === 'allow') {
    const words = t.words(args) || '';
    const address = words ? freshAddressIn(rt.job.thread_id, rt.job.id, words) : null;
    const carried = words && !address ? carriedWords(rt.job.thread_id, rt.job.id, words) : [];
    const from = address || carried.length ? outsideSources(rt.job.thread_id, rt.job.id) : [];
    if (from.length) {
      const read = from.slice(0, 3).join(', ');
      const which = carried.slice(0, 6).join(' ');
      own = address
        ? {
            en: `These search words hold an address that came from neither you nor a search or page Sullam read, and this conversation read outside text (${read}).`,
            ar: `تحمل كلمات البحث هذه عنوانًا لم يأتِ منك ولا من بحث أو صفحة قرأها سُلّم، وقد قرأت هذه المحادثة نصًا من الخارج (${read}).`,
          }
        : {
            en: `These search words carry “${which}” from what Sullam read here, not from you or the web, and this conversation read outside text (${read}).`,
            ar: `تحمل كلمات البحث هذه «${which}» مما قرأه سُلّم هنا، لا منك ولا من الويب، وقد قرأت هذه المحادثة نصًا من الخارج (${read}).`,
          };
      d = { decision: 'approve' as const, reason: own.en };
      if (checked) via = 'check';
    }
  }
  // Sensitive work going to a party cleared for it: the person says yes each time (the class rule above).
  // A reason the step already had (an address from nowhere, the tool's own) stays on the card after it.
  if (classAsk && d.decision !== 'deny') {
    const had = d.decision === 'approve' && own && own.en === d.reason ? own : null;
    own = had ? { en: `${classAsk.en} ${had.en}`, ar: `${classAsk.ar} ${had.ar}` } : classAsk;
    d = { decision: 'approve' as const, reason: own.en };
    via = 'person';
  }
  // A mission's terms say which kinds of outside step the second check may allow, and how many sends a day.
  // Only the browser's acting tools set riskyKind themselves (their fix drops whatever the call said).
  const outKind = mission ? stepKind(args, reachesOutside(t), !!t.fix && t.name.startsWith('browser_')) : null;
  if (mission && checked && via === 'check' && d.decision === 'approve' && outKind) {
    if (!mission.terms.may.includes(outKind)) {
      own = { en: 'This mission’s terms leave this kind of step to you.', ar: 'شروط هذه المهمة تترك هذا النوع من الخطوات لك.' };
      d = { decision: 'approve' as const, reason: own.en };
      via = 'person';
    } else if (outKind === 'send' && mission.terms.perDay && sentToday(mission) >= mission.terms.perDay) {
      const why = `Today’s limit for this mission (${mission.terms.perDay}) is reached.`;
      editStep(rt, st.id, { status: 'denied', detail: why });
      return { content: `Not done: ${why} Send nothing more today. Prepare the rest, list it in save_progress under next, and stop sending until tomorrow.`, isError: true };
    }
  }
  const orgAsks = org?.effect === 'ask';
  // The card says it is the organisation that asks, so a person who allowed this always knows why.
  if (orgAsks && d.decision !== 'deny') {
    const note = org!.note ? `: ${org!.note}` : '';
    own = { en: `Your organisation asks for approval before this${note}.`, ar: org!.note ? `تطلب جهتكم الموافقة قبل هذا: ${org!.note}.` : 'تطلب جهتكم الموافقة قبل هذا.' };
    d = { decision: 'approve' as const, reason: own.en };
    via = 'person';
  }
  // A helper never asks anyone: what would need approval is left to the work that asked for it.
  if (helper && d.decision === 'approve') d = { decision: 'deny' as const, reason: 'A helper only reads; this needs approval, so it is left to the main work.' };
  if (d.decision === 'deny') {
    editStep(rt, st.id, { status: 'denied', detail: d.reason });
    return { content: `Not allowed: ${d.reason}`, isError: true };
  }
  // What goes out is looked at (round 19, outbound.ts). A card number, a bank account, an ID number, a password
  // or a key in a step that reaches outside, or a step that touches what the person said is off limits, is
  // theirs to see: never the second check, a standing permission or "similar actions". In a mission it is set aside.
  let draftNow: Draft | null = null;
  try {
    draftNow = (await t.draft?.(args, ctx)) || null;
  } catch {
    draftNow = null;
  }
  const outText = outgoingText(args, draftNow);
  const found = reachesOutside(t) && !helper ? sensitive(outText) : [];
  const limits = mine && !helper ? offLimitsOf(rt.job.user_id) : [];
  const offHit = limits.length ? offLimitsHit(limits, `${preview}\n${place ? `${place.label.en} ${place.value}` : ''}\n${outText}`) : null;
  // A tool's own rule for a step that is always the person's (ToolDef.holds): a file other programs run by themselves.
  let heldHere: { en: string; ar: string } | null = null;
  try {
    heldHere = !helper && t.holds ? t.holds(args, ctx) : null;
  } catch {
    heldHere = null;
  }
  const heldForPerson = found.length > 0 || !!offHit || !!heldHere;
  if (heldForPerson) {
    const en = found.length ? `This would send ${outWords(found)} outside, so it is yours to look at first.` : offHit ? `This touches something you said is off limits: “${offHit}”.` : heldHere!.en;
    const arText = found.length ? `سيُرسل هذا ${outWords(found, 'ar')} إلى الخارج، لذا تراه أنت أولًا.` : offHit ? `يمسّ هذا شيئًا قلت إنه خارج الحدود: «${offHit}».` : heldHere!.ar;
    d = { decision: 'approve' as const, reason: en };
    own = { en, ar: arText };
    via = 'person';
  }
  // Outside text in this conversation (a page, a message, a connector, a request from an outside agent): no
  // standing permission counts here for a step that needs an OK, neither "Always allow" nor "similar actions"
  // approved before the text was read, and the card says why (stage 13).
  const outsideFrom = d.decision === 'approve' && !helper ? outsideSources(rt.job.thread_id, rt.job.id) : [];
  const tainted = outsideFrom.length > 0;
  let edits: DraftEdits = {};
  // What answered for this step, for the record (round 19): the request's id, the second check's, or a standing yes.
  let basis: { approvalId?: string; review?: string; allowedBy?: 'always' | 'similar' } = {};
  let shownAt: string | null = null;
  if (d.decision === 'approve') {
    // A letter or message is shown in full on the card, and what the person approves is what is sent.
    const draft: Draft | null = draftNow;
    // Approved before a restart: the person is not asked twice for the same action.
    const earlier = reuse ? S.listApprovals("status = 'approved' AND step_id = ?", st.id)[0] : undefined;
    // "Always allow" counts only where the person who chose it is the one who would be asked, and never
    // against an organisation rule that asks every time.
    // A workflow's run is never covered by its owner's standing permissions: the owner did not ask for this step.
    const allowedAlways = !orgAsks && !classAsk && rt.job.origin !== 'routine' && (!!t.remember || !!place) && mine && isAlwaysAllowed(rt.job.user_id, t.name, place);
    // Outside text stops every standing permission: the person's own "Always allow", a row "Free" on this Mac
    // turns on, and one for a place. The one exception is a tool that claims it (ToolDef.afterOutside), and
    // then only where the permission is for the very place this call touches.
    const strict = tainted && !(t.afterOutside === 'place' && allowedInPlaceOnly(rt.job.user_id, t.name, place));
    const always = allowedAlways && !strict && !heldForPerson;
    // Why the person is asked although they allowed it, in both languages: the card's own line.
    let voided: { en: string; ar: string } | null = null;
    if (allowedAlways && strict && !heldForPerson)
      voided = {
        en: `This conversation read outside text (${sourcesText(outsideFrom)}), so Sullam asks before this even though you allowed it always.`,
        ar: `قرأت هذه المحادثة نصًا من الخارج (${sourcesText(outsideFrom)})، لذا يسألك سُلّم قبل هذا مع أنك سمحت به دائمًا.`,
      };
    // "Similar actions" covers a step only while neither the work nor its conversation has taken in outside text since it was approved.
    const stamp = outsideStamp(rt.job.id, rt.job.thread_id);
    // Nor ever a send or anything else that reaches outside (similarCovers), nor a step held for the person (round 19),
    // nor a step whose conversation is above what the place is cleared for.
    const similarOn = rt.autoApprove.has(t.name) && similarCovers(t) && !orgAsks && !heldForPerson && !classAsk;
    const since = similarAt.get(rt)?.get(t.name);
    const similar = similarOn && (since === undefined ? !tainted : since === stamp);
    if (similarOn && !similar) {
      rt.autoApprove.delete(t.name);
      voided = {
        en: `This conversation read outside text (${sourcesText(outsideFrom)}) after you approved similar actions, so Sullam asks again.`,
        ar: `قرأت هذه المحادثة نصًا من الخارج (${sourcesText(outsideFrom)}) بعد موافقتك على الإجراءات المماثلة، لذا يسألك سُلّم مجددًا.`,
      };
    }
    // Asked after outside text with no permission set aside: the card still says what was read, so the person
    // weighs the step knowing where the request may have come from.
    if (!voided && tainted && !(own && own.en === d.reason && !classAsk) && !/read outside text/.test(d.reason))
      voided = {
        en: `This conversation read outside text (${sourcesText(outsideFrom)}), so this step waits for your OK. ${d.reason}`,
        ar: `قرأت هذه المحادثة نصًا من الخارج (${sourcesText(outsideFrom)})، لذا تنتظر هذه الخطوة موافقتك.${classAsk && own ? ` ${own.ar}` : ''}`,
      };
    if (voided) d = { ...d, reason: voided.en };
    // A tool that decides per call (ToolDef.asks) is asked each time: "similar actions" does not cover a second agent.
    // Asked of the person unless something below already answers it.
    let ask = true;
    let reason = d.reason;
    if (similar) {
      editStep(rt, st.id, { detail: 'Approved earlier for similar actions in this job' });
      basis = { allowedBy: 'similar' };
      ask = false;
    } else if (always) {
      editStep(rt, st.id, { detail: place && !isAlwaysAllowed(rt.job.user_id, t.name) ? `Allowed always ${place.label.en}` : 'Allowed always' });
      basis = { allowedBy: 'always' };
      ask = false;
    } else if (earlier) {
      edits = earlier.edited || {};
      editStep(rt, st.id, { status: 'running', detail: `Approved by ${getUserById(earlier.decided_by || '')?.name || 'you'} before the restart` });
      ctx.personApproved = true;
      ctx.approvedBy = earlier.decided_by || null;
      basis = { approvalId: earlier.id };
      shownAt = earlier.created_at;
      ask = false;
    } else if (via === 'check' && reuse && allowedBefore(st.id)) {
      editStep(rt, st.id, { status: 'running', detail: 'Allowed by the second check before the restart' });
      ctx.reviewed = true;
      ask = false;
    } else if (via === 'check') {
      // "Act and report": the second check decides in the person's place (server/agent/reviewer.ts).
      editStep(rt, st.id, { status: 'running', detail: 'The second check is looking at this step' });
      const v = await secondCheck(rt, { stepId: st.id, tool: t, args, preview: preview || t.title.en, why: d.reason, place, draft, from: outsideFrom, ...(limits.length ? { offLimits: limits } : {}), ...(mission ? { terms: termsLines(mission.terms) } : {}) });
      if (v.decision === 'deny') {
        editStep(rt, st.id, { status: 'denied', detail: `Refused by the second check${v.reason ? `: ${v.reason}` : ''}`, result: { summary: null, data: { review: v.id } } });
        return { content: refusedText(v.reason), isError: true };
      }
      if (v.decision === 'allow') {
        editStep(rt, st.id, { status: 'running', detail: v.overruled ? 'Allowed by you after the second check refused it' : `Allowed by the second check${v.reason ? `: ${v.reason}` : ''}` });
        ctx.reviewed = true;
        basis = { review: v.id };
        ask = false;
        if (mission && outKind === 'send') countSent(mission);
      } else {
        const extra = v.reason ? `: ${v.reason}` : '.';
        own = { en: `The second check leaves this to you${extra}`, ar: v.reason ? `تترك المراجعة الثانية هذا لك: ${v.reason}` : 'تترك المراجعة الثانية هذا لك.' };
        reason = own.en;
      }
    }
    // A mission at "Act and report" does not wait for the person: the step is written down for them and the
    // work goes on (server/agent/missions.ts).
    // A step only the person may do (paying): no OK lets Sullam do it (round 19).
    const theirs = t.personDoes?.(args) || null;
    if (ask && mission && checked) {
      const site = typeof args?.site === 'string' ? args.site : place?.kind === 'site' ? place.value : null;
      parkFor(mission, { what: preview || t.title.en, why: reason, site, jobId: rt.job.id });
      editStep(rt, st.id, { status: 'denied', detail: `Left for you: ${reason}` });
      return { content: parkedText(reason), isError: true };
    }
    if (theirs && ask && !t.takeOver?.can(rt.job.id)) {
      // No window to hand it over in: the step is refused, with where the person can do it themselves.
      const where = typeof args?.site === 'string' && args.site ? args.site : place?.kind === 'site' ? place.value : 'the website';
      editStep(rt, st.id, { status: 'denied', detail: `Left for you: ${theirs}` });
      return { content: `Not done: ${theirs} Sullam cannot show its window here. Tell the person to open ${where} and do this step themselves; carry on with the rest.`, isError: true };
    }
    if (theirs && !ask) {
      // Nothing above may answer for it (an earlier yes, a standing permission): it is the person's.
      editStep(rt, st.id, { status: 'denied', detail: `Left for you: ${theirs}` });
      return { content: `Not done: ${theirs} Ask them to do it themselves.`, isError: true };
    }
    if (ask) {
      const undo = (() => {
        try {
          return t.undo?.(args) ?? (reachesOutside(t) ? 'no' : null);
        } catch {
          return null;
        }
      })();
      const res = await requestApproval(rt, st.id, t, args, preview || t.title.en, theirs ? `${reason} ${theirs}` : reason, approverFor(rt, t), draft, own && own.en === reason ? own.ar : voided && voided.en === reason ? voided.ar : null, { undo, found, offLimits: offHit, previewAr });
      const by = getUserById(res.by)?.name || res.by;
      if (res.lapsed) {
        editStep(rt, st.id, { status: 'denied', detail: `Nobody answered within ${res.lapsed} hours` });
        return { content: lapsedText(res.lapsed), isError: true };
      }
      if (res.status === 'taken' && t.takeOver) {
        takenBy = by;
        editStep(rt, st.id, { status: 'running', detail: `${by} is doing this step themselves` });
      } else if (theirs) {
        // Approve is refused for such a step; anything else is not done.
        editStep(rt, st.id, { status: 'denied', detail: `Left for you: ${theirs}` });
        return { content: `Not done: ${theirs} ${res.status === 'rejected' ? `${by} declined it.` : 'Ask them to do it themselves.'}`, isError: true };
      } else if (res.status === 'approved' && emergencyOn()) {
        // The stop went on between the yes and this step: it holds the step like any other.
        editStep(rt, st.id, { status: 'denied', detail: 'Emergency stop is on. Only reading what Sullam holds is allowed.' });
        return { content: 'Not done: the emergency stop went on before this step could run. Do not try it again; tell the person what was not done.', isError: true };
      } else if (res.status !== 'approved') {
        editStep(rt, st.id, { status: 'denied', detail: `Rejected by ${by}${res.note ? `: ${res.note}` : ''}` });
        return { content: `${by} rejected this action${res.note ? ` with the note: "${res.note}"` : ''}. Do not try it again; tell the person what was not done.`, isError: true };
      } else if (!stillFor(undefined, rt.user)) {
        // The person this work is for left, or had their roles or clearance changed, while the step waited: it is
        // not done with the rights they had when the work began.
        editStep(rt, st.id, { status: 'denied', detail: 'Not done: the access of the person this work is for changed while it waited.' });
        return { content: 'Not done: the access of the person this work is for changed while this step waited for approval. Do not try it again; tell them to start the work again if it is still needed.', isError: true };
      }
      if (res.applySimilar && similarCovers(t)) {
        rt.autoApprove.add(t.name);
        // Tied to what the work has read by now; a later reading from outside ends it.
        similarAt.set(rt, (similarAt.get(rt) || new Map()).set(t.name, outsideStamp(rt.job.id, rt.job.thread_id)));
      }
      edits = res.edits || {};
      const changed = Object.keys(edits);
      editStep(rt, st.id, { status: 'running', detail: changed.length ? `Approved by ${by} · edited ${changedWords(changed)}` : `Approved by ${by}` });
      ctx.personApproved = res.status === 'approved';
      ctx.approvedBy = res.status === 'approved' ? res.by : null;
      basis = { approvalId: res.approvalId };
      shownAt = res.shownAt;
    }
    if (draft) ctx.approved = { draft: withEdits(draft, edits), edited: Object.keys(edits).length > 0 };
    // Looked at again before it runs (round 19): a card shown more than ten minutes ago may describe what has
    // changed since (a newer message in the thread a reply answers). Then the step is not done, and the person
    // is told why.
    if (ctx.personApproved && t.recheck && shownAt && Date.now() - Date.parse(shownAt) > RECHECK_AFTER_MS) {
      let moved: string | null = null;
      try {
        moved = await t.recheck(args, ctx, shownAt);
      } catch {
        moved = null;
      }
      if (moved) {
        editStep(rt, st.id, { status: 'denied', detail: `Not done: the situation changed. ${moved}` });
        ledger({ actor: rt.job.user_id, actorType: 'agent', action: 'tool.rechecked', subject: t.name, deskId: rt.job.desk_id, jobId: rt.job.id, summary: `Not done, the situation changed since the OK: ${preview || t.title.en} (${moved})`, data: { tool: t.name, ...basis } });
        return { content: `Not done: the situation changed since the person approved this. ${moved} Do not do it now; tell the person what changed and offer to prepare it again.`, isError: true };
      }
    }
  }

  let res: ToolResult;
  try {
    res = takenBy && t.takeOver ? await t.takeOver.run(args, ctx) : await t.handler(args, ctx);
  } catch (e) {
    if (e instanceof StopError || e instanceof DeadError) throw e;
    res = { content: `The tool failed: ${(e as Error).message}`, summary: (e as Error).message, isError: true };
  }
  // Something was switched on: the tools for this work are worked out again (here, and before the next model turn).
  if (res.retool && !res.isError) rt.offered = undefined;
  // Text from outside (a page, a file someone sent, a connector's answer) reaches the model without the characters
  // nobody sees: tag characters can carry a message a person never reads, and direction overrides reorder what is
  // shown. The marks Arabic, Persian and the Indic scripts need stay (server/invisible.ts). The step says how many went.
  const from = outsideOf(t, args, res);
  let hidden = 0;
  if (from && typeof res.content === 'string') {
    const clean = stripHidden(res.content);
    if (clean.removed) {
      hidden = clean.removed;
      res = { ...res, content: clean.text };
    }
  }
  const prior = S.getStep(st.id);
  const keepDetail = takenBy ? `${takenBy} did this step themselves · ` : prior?.detail && /^(Approved|Allowed)/.test(prior.detail) ? `${prior.detail} · ` : '';
  const said = res.data?.summary && typeof res.data.summary === 'object' ? res.data.summary : null;
  const hiddenEn = hidden ? `${hidden} ${hidden === 1 ? 'character' : 'characters'} nobody sees taken out` : '';
  const hiddenAr = hidden ? `حُذفت أحرف لا تُرى (${hidden})` : '';
  editStep(rt, st.id, {
    status: res.isError ? 'error' : 'done',
    detail: [`${keepDetail}${res.summary || ''}`.trim(), hiddenEn].filter(Boolean).join(' · ') || null,
    result: {
      summary: hidden ? { en: [said?.en || res.summary || '', hiddenEn].filter(Boolean).join(' · '), ar: [said?.ar || res.summary || '', hiddenAr].filter(Boolean).join(' · ') } : (res.data?.summary ?? null),
      data: res.data ?? null,
      ...(hidden ? { hidden } : {}),
    },
    citations: cites,
  });
  if (hidden)
    ledger({
      actor: rt.job.user_id,
      actorType: 'agent',
      action: 'text.hidden_removed',
      subject: t.name,
      deskId: rt.job.desk_id,
      jobId: rt.job.id,
      summary: `${hidden} ${hidden === 1 ? 'character' : 'characters'} nobody sees taken out of what ${from} returned, before the model read it`,
      data: { tool: t.name, from, removed: hidden },
    });
  // Personal data in what came back (an ID number in an email, an IBAN in a connector's answer) raises the
  // conversation's class before the next model turn reads it (issue 73).
  if (res.content) raiseFor(rt, res.content, 'tool', t);
  // A step the person did themselves is in the record as their decision, not as Sullam's action.
  // What only saves or starts something inside Sullam (risk 'own') keeps its own record where it has one.
  if (!res.isError && t.risk !== 'read' && t.risk !== 'own' && !takenBy) {
    ledger({
      actor: rt.job.user_id,
      actorType: 'agent',
      action: 'tool.executed',
      subject: t.name,
      deskId: rt.job.desk_id,
      jobId: rt.job.id,
      summary: `Sullam for ${rt.user.name}: ${preview || t.title.en}${res.summary ? ` (${res.summary})` : ''}`,
      data: { tool: t.name, risk: t.risk, args, ...basis, ...(Object.keys(edits).length ? { editedByPerson: Object.keys(edits) } : {}), ...(ctx.reviewed ? { secondCheck: true } : {}) },
    });
  }
  // Text from outside (the web, a connector, the person's apps) is remembered for this conversation.
  if (from) markOutside(rt.job, from);
  // Addresses a tool showed (search results, links on a page) may be opened later without asking.
  if (!res.isError && res.content) noteAddresses(rt.job, res.content, args);
  if (kind === 'tool' && !res.isError) advancePlan(rt);
  return { ...res, cites };
}


/** How old a card may be before an approved step is looked at again (ToolDef.recheck). */
export const RECHECK_AFTER_MS = 10 * 60_000;

export const lapsedText = (h: number) => `Nobody answered within ${h} hours, so this was not done. Do not try it again; say in your report what was left undone.`;
