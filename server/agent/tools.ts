// The tool registry. Every capability the agent has (search, module records, routines,
// outside MCP servers) is registered here with a risk level. The harness never calls a
// handler without asking policy.decide() first.
import type { Risk } from '../policy.ts';
import type { User } from '../policy.ts';
import type { DataClass } from '../config.ts';
import type { Draft } from '../drafts.ts';

export interface ToolContext {
  user: User;
  deskId?: string | null;
  jobId?: string | null;
  threadId?: string | null;
  /**
   * Raise the data class of the conversation (e.g. after reading a confidential document). `why`, a whole clause
   * in each language, is shown on the step and in a refusal when no model is approved for the new class.
   */
  touchClass: (c: DataClass, why?: { en: string; ar: string; found?: string[]; where?: string }) => void;
  /** Add a citation the final answer can refer to. Returns its number, e.g. 1 for [1]. */
  cite: (c: Citation) => number;
  signal?: AbortSignal;
  /** Set when a person approved this call: the letter exactly as they approved it, with their edits. */
  approved?: { draft: Draft; edited: boolean };
  /** A person approved this very call on its card (stage 14): what starts only with their OK checks it. */
  personApproved?: boolean;
  /**
   * The user id of the person who approved this very call on its card, or before a restart. Unset when the
   * second check, "similar actions in this job" or "always allowed" let it go ahead: then no person saw it.
   */
  approvedBy?: string | null;
  /** At "Act and report" the second check allowed this call in the person's place (server/agent/reviewer.ts). */
  reviewed?: boolean;
  /**
   * This step is judged at "Act and report", with the second check standing in for the person
   * (server/agent/rules.ts): a tool's own rule (asks) may then ask less, and say which steps the check may answer.
   */
  acting?: boolean;
}

export interface Citation {
  docId?: string;
  chunkId?: string;
  recordId?: string;
  title: string;
  locator?: string; // "p. 4 · §4.2" or "00:12:31"
  snippet?: string;
  version?: string;
  classification?: string;
  url?: string; // in-app link, e.g. #/library/doc/<id>?chunk=<chunkId>
  attachmentId?: string; // a file, link or pasted text attached to the conversation
  part?: number; // which part of that attachment
  external?: string; // the web page an attached link came from
  local?: string; // the file in a shared folder it was read from, as "Folder/path/file.ext"
  at?: string; // when this copy was read: the page fetched, the file added, the passage found (ISO)
}

export interface ToolResult {
  /** What the model sees. Keep it compact. */
  content: string;
  /** What the UI shows on the step card. */
  summary?: string;
  data?: any;
  isError?: boolean;
  /**
   * Pictures for the model to look at with the text (stage 9B: browser_look). They reach only a model that
   * sees pictures; another is told one was taken. They are not kept in the record of what the model saw.
   */
  images?: { mime: string; data: string }[];
  /**
   * This call changed which tools the work may use (something was switched on, server/agent/ready.ts): the
   * list is worked out again before the next model turn.
   */
  retool?: boolean;
  /**
   * An error whose text is the outside source's own words (a server's error message, a system's error
   * answer): it counts as outside text like a result does, so the conversation is marked (outside.ts).
   */
  fromSource?: boolean;
}

/** A place a tool call touches: what it touches (`value`) and what "Always allow" there would cover (`scope`). */
export interface Place {
  /** command (stage 13): a command line run outside the box; "Always allow" covers that command's start. app: one app's scripts, by its bundle id. */
  kind: 'site' | 'folder' | 'command' | 'app';
  value: string; // the site's host, or <grant id>/<path of the file>, or the command's words
  scope: string; // the site's host, or <grant id>/<the file's folder>, or the start of the command
  label: { en: string; ar: string }; // "on example.com", "in Documents/Reports"
}

/** A reason for asking: plain English, or both languages when the card should show it to the person. */
export type Reason = string | { en: string; ar: string };

export interface ToolDef {
  /**
   * A step that is the person's to look at every time it applies, whatever they allowed always: no standing
   * permission, "similar actions" or second check covers it (a change to a file other programs run by
   * themselves, server/folders/tools.ts). Returns the reason the card shows, or null.
   */
  holds?: (args: any, ctx: ToolContext) => { en: string; ar: string } | null;
  name: string; // snake_case, unique, e.g. search_knowledge or crm_account_create
  title: { en: string; ar?: string }; // plain words for the step log
  description: string; // for the model
  parameters: any; // JSON Schema object
  risk: Risk;
  alwaysApprove?: boolean;
  /** The approval card offers "Always allow": once chosen, this person is not asked for this tool again. */
  remember?: boolean;
  /**
   * What a standing permission for this tool is stored under, when its name is not enough to say which tool
   * it is (server/agent/always.ts). A connector's tool gives its server's id and the server's own name for
   * it, so "Always allow" for one server's tool never covers a tool of another server that has the same name.
   */
  grant?: string;
  /**
   * After a conversation read outside text, no standing permission covers a step that changes something
   * (server/agent/toolrun.ts). The one exception a tool may claim: 'place' keeps the person's "Always allow"
   * for the place the call touches, and lets the card there offer it. Only for a tool whose every call follows
   * outside text by its nature and that asks on its own before anything risky: a plain step on a page in
   * Sullam's browser, on a site the person allowed (stage 5D). Never the tool everywhere.
   */
  afterOutside?: 'place';
  /**
   * The place this call touches (a folder, a web site), so "Always allow" can cover that place only and
   * an organisation rule can name it (server/agent/always.ts). Null when the call names no place.
   */
  resource?: (args: any, ctx: Pick<ToolContext, 'user'>) => Place | null;
  /** personal: the person's own apps on this Mac (calendar, reminders, notes, contacts, mail), stage 11. */
  source: 'core' | 'knowledge' | 'module' | 'routine' | 'mcp' | 'desk' | 'agent' | 'system' | 'personal';
  /**
   * Whether a finished call brought in outside text (server/agent/outside.ts): true names the tool, a
   * function names where (a site, an account), false says never. Left out, connectors, connected systems
   * and the person's apps count, and so do the web and browser tools; so does any other tool that only reads
   * (risk 'read'), because it has not said its text is the person's own or Sullam's own.
   */
  outside?: boolean | ((args: any, res: ToolResult) => string | null);
  /**
   * The web address this call opens (stage 13). After outside text, an address that came from neither the
   * person nor a tool's answer waits for them (server/agent/addresses.ts), unless they allowed that site always.
   */
  address?: (args: any) => string | null;
  /**
   * What this call sends to an outside party that the model chose (a live connected system's query values),
   * the party's name, and the start of the tool names whose earlier steps went to that same party. After
   * outside text, a value that party was not sent or shown before in this conversation waits for the person,
   * as an address does (server/agent/addresses.ts): it could carry what was read there. Null when nothing
   * leaves Sullam (a simulated system).
   */
  sends?: (args: any) => { values: string[]; to: { en: string; ar: string }; tools: string } | null;
  /**
   * The words this call sends out to be searched for (a web search). After outside text, words that came from
   * what Sullam read here (a document, a record, a file, a note, a connected system) and from neither the person
   * nor the web wait for the person, and so does an address in them that came from nowhere
   * (server/agent/addresses.ts carriedWords).
   */
  words?: (args: any) => string | null;
  /**
   * The most sensitive class the party this call reaches may receive (an outside MCP server, a live
   * connected system, a mail account Sullam writes to), and its name. Work more sensitive than that is
   * refused before anything is sent; work above Internal and within it asks every time, whatever was
   * allowed before (server/agent/toolrun.ts). `change` says how that can change, when an administrator
   * cannot. Null when nothing leaves Sullam.
   */
  ceiling?: (args: any, user: { id: string }) => { max: DataClass; to: { en: string; ar: string }; change?: string } | null;
  moduleId?: string;
  /**
   * Whether this workspace has what the tool works on. A tool that answers false is left out of every
   * list (the model, outside agents, counts), so a personal workspace is never offered a desk's work.
   */
  available?: () => boolean;
  /**
   * Whether this person has anything for the tool to work on yet (a shared folder, a library document,
   * a record). A tool that answers false is left out of their model turns, which saves its description on
   * every turn; it comes back on the next request once there is something.
   */
  usable?: (u: User) => boolean;
  /**
   * A core tool that has little to do for this person yet (list_folder with no folder shared): listed in one
   * line under "More tools" instead of sent in full (round 15). Its note still tells the model why.
   */
  listed?: (u: User) => boolean;
  /**
   * Whether this call needs the person's OK, decided per call instead of by the ladder alone: a reason
   * (shown on the card) to ask, or null when the person's own settings say it needs none. Reading-only
   * rungs and the emergency stop still refuse it first. Used where the rule depends on what the
   * conversation has read or on a setting (making an agent, server/resident/agent-tools.ts).
   * Given in both languages, the reason is the card's own line in a personal workspace too (stage 16).
   */
  asks?: (args: any, ctx: ToolContext) => Reason | null;
  /**
   * For a tool with its own rule (asks): whether, at "Act and report", the second check may give the OK this
   * call needs instead of the person (server/agent/rules.ts). Left out, the person is asked.
   */
  check?: (args: any, ctx: ToolContext) => boolean;
  /**
   * What else, beyond its input, makes two calls the same step: for a tool that works on something its
   * input does not name (the page open in the browser), a short mark of that thing as it is now. With it,
   * "click number 7" on a second page is a new step, not a repeat; and the call is never answered from an
   * earlier result, since what it reads may have changed.
   */
  same?: (args: any, ctx: Pick<ToolContext, 'user' | 'jobId'>) => string | null;
  /** Optional extra permission check beyond risk. Return a reason string to deny. */
  guard?: (args: any, ctx: ToolContext) => string | null;
  /**
   * Adds to a call's input what the person approves along with it, before the step and any approval
   * card are made (stage 4C: the text and fingerprint of a skill's script, so the card shows the program
   * that will run and a later change to the skill stops it). Throwing refuses the call with the message.
   */
  fix?: (args: any, ctx: ToolContext) => any;
  /** A line for the instructions when this tool is offered, e.g. which folders this person shared. */
  promptNote?: (u: User) => string | null;
  /** Plain sentence describing what will happen, shown on approval cards. Both languages when the tool has them; a string stays English. */
  preview?: (args: any, ctx: ToolContext) => string | { en: string; ar: string };
  /**
   * For tools that send a letter or message: the text the approval card shows in full and lets the
   * person edit. The handler must then send ctx.approved.draft, not its own arguments.
   */
  draft?: (args: any, ctx: ToolContext) => Draft | null | Promise<Draft | null>;
  /**
   * The person may do this step themselves instead of approving it (stage 9A: "I'll do it myself" on a browser
   * action). `can` says whether that is possible for this work now; `run` hands the step over, waits for the
   * person and returns what the tool would have returned.
   */
  takeOver?: { can(jobId: string): boolean; run(args: any, ctx: ToolContext): Promise<ToolResult> };
  /**
   * A step only the person may do, even with their OK (round 19: paying). When it gives a reason, the card
   * offers "I'll do it myself" or Decline, never Approve; an approval is refused; with no window to hand it
   * over, the step is refused with the address; in a mission it is set aside for the person.
   */
  personDoes?: (args: any) => string | null;
  /**
   * Whether this step can be put back once done (round 19), said on the approval card: yes (the person can
   * put it back, as with a file change), partly, or no. Left out, a step that reaches outside is "no" and
   * anything else says nothing.
   */
  undo?: (args: any) => 'yes' | 'partly' | 'no' | null;
  /**
   * Looked at again just before an approved step runs, when the card was shown more than ten minutes earlier
   * (round 19): a reason means the situation changed since (a newer message in the thread a reply answers),
   * so the step is not done and the person is told why. `since` is when the card was shown.
   */
  recheck?: (args: any, ctx: ToolContext, since: string) => Promise<string | null>;
  handler: (args: any, ctx: ToolContext) => Promise<ToolResult>;
}

const tools = new Map<string, ToolDef>();

/** Who a tool belongs to: Sullam itself, a module, or one tool of one connection. */
const ownerOf = (t: ToolDef) => `${t.source}|${t.moduleId ?? ''}|${t.grant ?? ''}`;

/**
 * Adds a tool, or replaces its own earlier definition. A name another owner's tool already has is not
 * taken over: that would hand calls (and anything allowed for the name) to a different server or module.
 * Returns false then, and the caller says so.
 */
export function registerTool(def: ToolDef): boolean {
  const had = tools.get(def.name);
  if (had && ownerOf(had) !== ownerOf(def)) {
    console.warn(`[tools] ${def.name} already belongs to ${had.moduleId || had.source}; ${def.moduleId || def.source} did not take it over.`);
    return false;
  }
  tools.set(def.name, def);
  return true;
}
export function unregisterTools(predicate: (t: ToolDef) => boolean) {
  for (const [k, t] of tools) if (predicate(t)) tools.delete(k);
}
export function getTool(name: string) {
  return tools.get(name);
}
/** The English sentence, when a preview is one string or both languages. */
export function previewEn(raw: string | { en: string; ar: string } | null | undefined): string {
  return typeof raw === 'string' ? raw : raw?.en || '';
}
const offered = (t: ToolDef) => {
  try {
    return !t.available || t.available();
  } catch {
    return false;
  }
};
/** The tools this workspace can use right now. */
export function listTools(filter?: (t: ToolDef) => boolean) {
  return [...tools.values()].filter((t) => offered(t) && (filter ? filter(t) : true));
}
