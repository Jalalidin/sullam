// The browser tools (stage 5C reads, 5D acts). Reading a page is like reading the web: the person's
// choice for the web applies, and a confidential conversation never goes to a site. Acting (click,
// type, choose, press a key) asks each time unless the person chose "Always allow on <site>", and always
// asks, whatever was allowed, before anything that would send, pay, sign in, delete, upload or grant
// access. Sullam never types into a password, card or one-time-code field: it hands over instead.
// At "Act and report" (server/agent/rules.ts) a plain step on a page runs without asking; what would send,
// upload or grant goes to the second check; paying, signing in and deleting stay the person's own.
// Just before any step on a numbered thing, the page is looked at again: what is clicked is what was read.
import { addressNote, siteLabel } from '../lookalike.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { ENTER, alsoDoes, builtOf, kindOfWhy, riskyAr, riskyWhy, type RiskyKind } from '../agent/words.ts';
export { riskyWhy };
export type { RiskyKind };
import { getSetting, setSetting } from '../db.ts';
import { classRank } from '../config.ts';
import { attachmentsMadeBy, getAttachment, threadAttachments, type AttachmentRow } from '../attachments/store.ts';
import { originalOf } from '../attachments/service.ts';
import { isPersonal } from '../workspace.ts';
import { holdsSecret } from '../skills/package.ts';
import { registerTool, type Place, type ToolContext, type ToolResult } from '../agent/tools.ts';
import { askInTool, jobDataClass, watched } from '../agent/harness.ts';
import { missionOfJob, parkFor, siteOf } from '../agent/missions.ts';
import { notify } from '../notify.ts';
import { record } from '../ledger.ts';
import { LinkError, checkLink } from '../attachments/fetchLink.ts';
import { browserWhere, getDriver } from './driver.ts';
import * as P from './page.ts';
import { NO_SITE } from './reading.ts';

export type BrowserMode = 'off' | 'read' | 'act';
const MODES: BrowserMode[] = ['off', 'read', 'act'];
const rank = (m: BrowserMode) => MODES.indexOf(m);

/**
 * What IT allows at most (SULLAM_BROWSER), and what the workspace chose in Settings. Until someone chooses:
 * on where one person runs Sullam for themself (acting still asks, or is checked, step by step), off in an organisation.
 */
export const browserCeiling = (): BrowserMode => (MODES.includes(process.env.SULLAM_BROWSER as BrowserMode) ? (process.env.SULLAM_BROWSER as BrowserMode) : 'act');
export const chosenMode = (): BrowserMode => {
  const first: BrowserMode = isPersonal() ? 'act' : 'off';
  const v = getSetting<string>('browser_mode', first);
  return MODES.includes(v as BrowserMode) ? (v as BrowserMode) : first;
};
export const browserMode = (): BrowserMode => (rank(chosenMode()) <= rank(browserCeiling()) ? chosenMode() : browserCeiling());
export function setBrowserMode(m: BrowserMode) {
  setSetting('browser_mode', m);
}

const keyOf = (ctx: Pick<ToolContext, 'user' | 'jobId'>) => ctx.jobId || `user:${ctx.user.id}`;
/**
 * The page this work has open, as it was last read (ToolDef.same): two browser steps are the same step only
 * when this is the same too. So "click number 7" on the next page is a new step, a second "next part" reads
 * on, and no browser call is ever answered from an earlier result.
 */
const pageMark = (ctx: Pick<ToolContext, 'user' | 'jobId'>) => {
  const s = P.sessionIfAny(keyOf(ctx));
  if (!s?.snap) return 'no page';
  const items = s.snap.items.map((i) => `${i.ref}:${i.kind}:${i.label}:${i.value ?? ''}:${i.checked ?? ''}`).join('|');
  return createHash('sha1').update(`${s.snap.url}\n${s.offset}\n${s.snap.text}\n${items}`).digest('base64').slice(0, 16);
};
const sitePlace = (host: string): Place | null => (host ? { kind: 'site', value: host, scope: host, label: siteLabel(host) } : null);

function confidential(ctx: ToolContext): string | null {
  return classRank(jobDataClass(ctx)) >= classRank('confidential')
    ? 'This conversation holds confidential material, so Sullam does not open web pages from it: an address or what is typed could carry that material out. Tell the person to start a new chat for this.'
    : null;
}

const fail = (content: string): ToolResult => ({ content, isError: true, summary: content.split('. ')[0].slice(0, 160) });
const result = (ctx: ToolContext, snap: P.Snapshot, s: P.Session, lead: string, extra: Record<string, any> = {}): ToolResult => {
  const { text } = P.pageText(snap, s.offset);
  // The page is a numbered source the answer can cite, like a web search result.
  const n = /^https?:/i.test(snap.url) ? ctx.cite({ title: snap.title || P.hostOf(snap.url) || snap.url, external: snap.url, locator: P.hostOf(snap.url), snippet: snap.text.slice(0, 240) || undefined }) : 0;
  return { content: `${lead}${n ? ` Cite this page as [${n}].` : ''}\n\n${text}`, summary: `${snap.title || P.hostOf(snap.url) || 'Page'} · ${P.hostOf(snap.url)}`, data: { url: snap.url, title: snap.title, host: P.hostOf(snap.url), items: snap.items.length, ...extra } };
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The words that make a step ask, and the kind of step they name, are one list for Sullam's own browser
// and the person's own (server/agent/words.ts): riskyWhy, kindOfWhy, alsoDoes.
/** At "Act and report" the second check may answer for these; the rest stay the person's own at every level. */
const CHECKABLE = new Set<RiskyKind>(['send', 'upload', 'grant']);
/** How strictly each kind is handled: paying is the person's own click; signing in and deleting always go to them; the rest may go to the second check. */
const STRICT: Record<RiskyKind, number> = { pay: 3, signin: 2, delete: 2, access: 2, approve: 2, upload: 1, grant: 1, send: 1 };
/** A button or link that opens a file picker says so: upload, attach, browse, choose a file. */
const PICKS_FILE = /\b(upload|attach|browse)\b|\b(choose|select|add)\b.{0,20}\b(files?|documents?|cv|resume|résumé|photos?|images?|pictures?|attachments?)\b|رفع|إرفاق|اختر ملف|اختيار ملف|أضف ملف/i;
/**
 * Boxes to type in and lists to choose from: clicking one does nothing of itself, whatever its label says. Only the
 * kinds read from a real tag (reading.ts); a role a page sets ("combobox" on a button) is judged like any control.
 */
const TYPING = new Set(['text box', 'password box', 'choice']);

/**
 * Before Enter or Space: what has the focus. A key on a focused button or link would press it unseen, so it is
 * clicked instead, by its number, where its words are judged. Enter inside a frame from another site would send
 * that site's form under the page's name. Says why not, or null.
 */
function pressGuard(key: string, f: (P.Focused & { host?: string }) | null): string | null {
  if (key !== 'Enter' && key !== 'Space') return null;
  if (!f) return null;
  if (f.inFrame) return key === 'Enter' ? 'The focus is inside a frame Sullam cannot read, so it cannot say what Enter would do there. Click the form’s own button with browser_click instead.' : null;
  if (!TYPING.has(f.kind)) return `${key} would press the ${f.kind}${f.label ? ` “${f.label.slice(0, 60)}”` : ''} that has the focus. Click it with browser_click, by its number, so Sullam can look at what it does.`;
  if (key === 'Enter' && f.host) return `Pressing Enter there would send a form inside a frame from ${f.host}. Click that form’s own send button with browser_click, so that site’s rules apply.`;
  return null;
}

/**
 * "Prepare only": sites whose own terms forbid programs from applying or sending for a person. Sullam reads
 * and fills in everything there, and the last step (send, submit, upload, accept) stays the person's at every
 * level: the second check may not answer for it, and in a mission it is left for them. A site's sub-domains
 * count. Settings → Tools and access; adding a site works from anywhere, taking one off at the computer only.
 */
export const PREPARE_ONLY_DEFAULT = ['indeed.com', 'linkedin.com'];
export function prepareOnlySites(): string[] {
  const v = getSetting<unknown>('browser_prepare_only', PREPARE_ONLY_DEFAULT);
  return Array.isArray(v) ? [...new Set(v.map(siteOf).filter((x): x is string => !!x))] : PREPARE_ONLY_DEFAULT;
}
export const setPrepareOnlySites = (sites: string[]) => setSetting('browser_prepare_only', [...new Set(sites.map(siteOf).filter((x): x is string => !!x))].slice(0, 100));
export const prepareOnly = (host: unknown) => {
  const h = siteOf(host);
  return !!h && prepareOnlySites().some((s) => h === s || h.endsWith(`.${s}`));
};

/**
 * A check that a person is there (a CAPTCHA). Sullam never does those itself, at any level, and uses no
 * service that would: the step is the person's (hand-over).
 */
const HUMAN = /\b(re?captcha|hcaptcha|turnstile|captcha|i.?m not a robot|not a robot|i am (a )?human|verify (that )?(you are|you.?re) (a )?human|human verification)\b|لست روبوت|لست برنامج|أنك إنسان/i;
export const humanCheck = (it: Pick<P.Item, 'label' | 'frame'> | null) => !!it && HUMAN.test(`${it.label} ${it.frame || ''}`);

/** The page and the numbered thing a call acts on, added to its input before any approval card. */
function target(args: any, ctx: ToolContext, needRef = true) {
  const s = P.sessionIfAny(keyOf(ctx));
  if (!s?.snap) throw new Error('No page is open in Sullam’s browser for this work. Open one with browser_open first.');
  const out: any = { ...args, site: P.hostOf(s.snap.url), url: s.snap.url };
  if (!needRef) return { s, out, it: null as P.Item | null };
  const ref = Math.round(Number(args?.ref));
  const it = P.itemOf(s, ref);
  if (!it) throw new Error(`Nothing numbered ${args?.ref} was on the page when it was last read. Read the page again (browser_read).`);
  out.ref = ref;
  out.target = { kind: it.kind, label: it.label, ...(it.href ? { href: it.href } : {}), ...(it.frame ? { frame: it.frame } : {}), ...(it.host ? { host: it.host } : {}) };
  // Inside a frame from another site, the step acts on that site too: its terms and the mission's count.
  if (it.host && it.host !== out.site) out.frameSite = it.host;
  return { s, out, it };
}

const actWhere = () => {
  if (browserMode() !== 'act') return browserMode() === 'off' ? 'Sullam’s browser is switched off.' : 'Acting on websites is switched off; Sullam’s browser may only read pages.';
  const w = browserWhere();
  return w.ok ? null : w.why;
};
const readWhere = () => {
  if (browserMode() === 'off') return 'Sullam’s browser is switched off.';
  const w = browserWhere();
  return w.ok ? null : w.why;
};

/** One act tool: the page is read again after the action and returned. */
function actTool(def: {
  name: string;
  title: { en: string; ar: string };
  description: string;
  parameters: any;
  verb: (a: any) => string;
  available?: () => boolean;
  check?: (it: P.Item | null, a: any) => string | null;
  /** Adds what the card and the second check should see to the call (the file's name and size); throws to refuse. */
  prepare?: (out: any, ctx: ToolContext, s: P.Session) => void;
  risky: (it: P.Item | null, a: any, s: P.Session) => string;
  run: (s: P.Session, a: any, ctx: ToolContext) => Promise<P.Snapshot>;
}) {
  registerTool({
    name: def.name,
    title: def.title,
    description: def.description,
    parameters: def.parameters,
    risk: 'write',
    source: 'core',
    available: () => !actWhere() && (def.available?.() ?? true),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => actWhere() || confidential(ctx),
    fix: (args, ctx) => {
      // What kind of step this is comes from Sullam's own reading of the page, never from the call: only the
      // parameters the tool declares are kept, and the rest is added here.
      const asked = Object.fromEntries(Object.entries(args || {}).filter(([k]) => k in def.parameters.properties));
      const { s, out, it } = target(asked, ctx, 'ref' in def.parameters.properties);
      if (humanCheck(it)) throw new Error('That is a check that a person is there. Sullam never does those itself: hand the step to the person with browser_hand_over (where there is no window, tell them the address).');
      const no = def.check?.(it, out);
      if (no) throw new Error(no);
      def.prepare?.(out, ctx, s);
      const why = def.risky(it, out, s);
      if (!why) return out;
      const riskyKind = kindOfWhy(why);
      return { ...out, risky: why, riskyKind, ...(CHECKABLE.has(riskyKind) && (prepareOnly(out.site) || prepareOnly(out.frameSite)) ? { prepareOnly: true } : {}) };
    },
    // A risky step names no place, so "Always allow" on the site never covers it.
    resource: (args) => (args?.risky || args?.frameSite === NO_SITE ? null : sitePlace(String(args?.frameSite || args?.site || ''))),
    // Every step here follows a page, which is outside text: "Always allow" on this site keeps counting for
    // plain steps there (ToolDef.afterOutside). A risky step has no place, so it is asked whatever was allowed.
    afterOutside: 'place',
    // Always a reason: the engine then skips the card where the person allowed this site
    // (and says so on the step), and only there. A risky step has no place, so it is always asked.
    // The two everyday reasons are given in both languages for the card (stage 16).
    asks: (args, ctx) => {
      const risky = args?.risky ? String(args.risky) : '';
      if (risky && args.prepareOnly) return `${risky} ${prepareOnly(args.frameSite) ? args.frameSite : args.site}’s terms do not allow programs to do this for you, so Sullam prepares it and this last step is yours.`;
      // Read by the second check, not on a card: when the check leaves the step to the person, the card says so.
      if (risky && ctx.acting && CHECKABLE.has(args.riskyKind)) return `${risky} The second check looks at it first.`;
      if (risky) return { en: `${risky} Sullam always asks before that, even on a site you allowed.`, ar: `${riskyAr(risky)} يسألك سُلّم دائمًا قبل ذلك، حتى على موقع سمحت به.` };
      // At "Act and report" a plain step on a page (a link, a box, a choice) runs.
      const where = args?.frameSite || args?.site;
      return ctx.acting ? null : { en: `Sullam asks before it acts on ${where || 'a website'}.`, ar: `يسألك سُلّم قبل أن يتصرّف في ${where || 'موقع'}.` };
    },
    check: (args) => CHECKABLE.has(args?.riskyKind) && !args?.prepareOnly,
    // Paying, buying or moving money: Sullam prepares it, and the last click is the person's, even with an OK (round 19).
    personDoes: (args) => (args?.riskyKind === 'pay' ? 'Paying is always your own click. Sullam filled in what it could; press it yourself.' : null),
    preview: (args) => `${def.verb(args)} on ${args?.frameSite ? `${args.frameSite}, in a frame on ${args.site}` : args?.site || 'the page'}`,
    // "I'll do it myself" on the card (stage 9A): the person does this step in Sullam's window instead.
    takeOver: { can: canShowFor, run: (args, ctx) => handOver(ctx, `${def.verb(args)}, yourself.`) },
    handler: async (args, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('The page is no longer open. Open it again with browser_open.');
      try {
        // What was read, and said yes to, is what is acted on: the page is looked at again first.
        if (args?.ref && args?.target) {
          const changed = await P.serial(s, () => P.still(s, args.ref, args.target));
          if (changed) return fail(changed);
        }
        const snap = await P.serial(s, () => def.run(s, args, ctx));
        return result(ctx, snap, s, `Done: ${def.verb(args)}.`);
      } catch (e) {
        return fail(`Could not ${def.verb(args).toLowerCase()}: ${errText(e)}`);
      }
    },
  });
}

const quote = (t?: { label?: string; kind?: string }) => (t?.label ? `“${t.label.slice(0, 60)}”` : t?.kind || 'it');

/** Whether this work's page can be shown to the person now (the Mac app, a page open). */
const canShowFor = (jobId: string) => !actWhere() && getDriver().canShow && !!P.sessionIfAny(jobId)?.page.show;

const sizeOf = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** The files this work may put on a website: what the person attached in this conversation, and what Sullam made in it. */
function filesFor(ctx: ToolContext): AttachmentRow[] {
  const rows = [...(ctx.threadId ? threadAttachments(ctx.threadId) : []), ...(ctx.jobId ? attachmentsMadeBy(ctx.jobId) : [])];
  const seen = new Set<string>();
  // A file read from the person's own folders keeps no copy (round 15): it goes from where it is (fileFrom).
  return rows.filter((a) => a.user_id === ctx.user.id && a.kind === 'file' && (!!a.path || !!a.meta?.localPath) && !seen.has(a.id) && !!seen.add(a.id));
}
/** Where a file's bytes are: Sullam's own copy, or the original it was read from while that is unchanged. */
const fileFrom = (a: AttachmentRow) => a.path || originalOf(a);
const movedText = (a: AttachmentRow) => `${a.meta?.localShown || a.name} has changed or moved since Sullam read it; read it again first.`;

/**
 * Shows Sullam's browser window to the person, asks them to say Done, hides it again and reads the page:
 * browser_hand_over, and "I'll do it myself" on an approval card (stage 9A). Sullam does not see what they type.
 */
const HANDOVER_MS = () => Math.max(1_000, Number(process.env.SULLAM_HANDOVER_MS ?? 5 * 60_000) || 0);

/**
 * Leaves a step for the person and tells them, so work they are not with goes on without it: at "Act and
 * report" a sign-in or a check that a person is there stops that one site, not the whole piece of work.
 */
function leaveFor(ctx: ToolContext, s: P.Session, reason: string): ToolResult {
  const url = s.snap?.url || '';
  const site = P.hostOf(url) || 'a website';
  // In a mission it is also written down with the mission, so its summary and report list it.
  const m = missionOfJob(ctx.jobId);
  if (m) parkFor(m, { what: `Your turn on ${site}`, why: reason, site: P.hostOf(url) || null, jobId: ctx.jobId || null });
  notify(`user:${ctx.user.id}`, {
    kind: 'handover',
    title: `Sullam needs you on ${site}`,
    body: `${reason} Open it from Settings → Permissions → Sullam’s own browser → “Sign in to a site”.`,
    href: '#/settings/tools',
    attention: true,
    data: { site, url, jobId: ctx.jobId || null },
  });
  record({ actor: 'sullam', actorType: 'agent', action: 'browser.left_for_person', subject: site, jobId: ctx.jobId || undefined, summary: `Sullam left a step on ${site} for ${ctx.user.name}: ${reason}`, data: { url, reason } });
  return {
    content: `Nobody is at the computer to do this now, so it is left for the person: they have been told that ${site} needs them (${reason}). Do not try ${site} again in this work. Carry on with everything that does not need it, and say in your report that ${site} waits for them.`,
    summary: `Left for you: ${site}`,
    data: { site, url, left: true },
  };
}

async function handOver(ctx: ToolContext, reason: string): Promise<ToolResult> {
  const s = P.sessionIfAny(keyOf(ctx));
  if (!s?.snap) return fail('No page is open in Sullam’s browser for this work.');
  if (!getDriver().canShow || !s.page.show) return ctx.acting ? leaveFor(ctx, s, reason) : fail(`There is no window to show here. Ask the person to do this themselves at ${s.snap.url}, then carry on.`);
  // Work nobody is with does not open a window on an empty desk and wait: the step is left for the person.
  if (ctx.acting && !watched(ctx)) return leaveFor(ctx, s, reason);
  const site = P.hostOf(s.snap.url);
  await s.page.show(reason);
  try {
    const answer = await askInTool(
      ctx,
      {
        question: `Sullam’s browser is open on ${site}: ${reason}`,
        why: 'Do it in that window yourself, then press Done. Sullam does not see what you type there.',
        options: [
          { id: 'done', label: 'Done' },
          { id: 'skip', label: 'I could not do it' },
        ],
      },
      // At "Act and report" the wait has an end, and then the work goes on without this site.
      ctx.acting ? { giveUpMs: HANDOVER_MS() } : {},
    );
    if (answer === null && ctx.acting) return leaveFor(ctx, s, reason);
    const snap = await P.serial(s, () => P.snapshot(s));
    if (answer === null) return { ...result(ctx, snap, s, 'Nobody answered; the window was hidden again.'), isError: true };
    return result(ctx, snap, s, /could not/i.test(answer) ? 'The person could not do it.' : 'The person did this step themselves and says it is done. Read the page below before going on.');
  } finally {
    await s.page.hide?.();
  }
}

export function registerBrowserTools() {
  // ---- reading (5C) ----
  registerTool({
    name: 'browser_open',
    title: { en: 'Open a page in Sullam’s browser', ar: 'فتح صفحة في متصفح سُلّم' },
    description:
      'Opens a web page in Sullam’s own browser and reads it as it really appears after its scripts run: the visible text and the numbered things on it (links, buttons, boxes, lists). Use it for pages read_page cannot read (built by scripts, behind a cookie notice) or when you will need to act on the page. The page stays open for this work.',
    parameters: { type: 'object', properties: { url: { type: 'string', description: 'The full address, https://…' } }, required: ['url'] },
    risk: 'read',
    address: (a) => (typeof a?.url === 'string' ? a.url : null),
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    resource: (args) => {
      try {
        return sitePlace(new URL(String(args?.url || '')).hostname.replace(/^www\./, '').toLowerCase());
      } catch {
        return null;
      }
    },
    preview: (args) => {
      const note = addressNote(args?.url);
      return `Open ${String(args?.url || '').slice(0, 120)} in Sullam’s browser${note ? `. ${note.en}` : ''}`;
    },
    handler: async (args, ctx) => {
      let url: URL;
      try {
        url = checkLink(String(args?.url || ''));
      } catch (e) {
        return fail(e instanceof LinkError ? e.message : errText(e));
      }
      try {
        const s = await P.sessionFor(keyOf(ctx), ctx.user.id);
        const snap = await P.serial(s, () => P.goto(s, url.href));
        return result(ctx, snap, s, `Opened ${snap.url} in Sullam’s browser.`);
      } catch (e) {
        return fail(`Sullam’s browser could not open ${url.host}: ${errText(e)}`);
      }
    },
  });

  registerTool({
    name: 'browser_read',
    title: { en: 'Read the page again', ar: 'قراءة الصفحة مجددًا' },
    description: 'Reads the page open in Sullam’s browser again (after it changed), or, with more: true, the next part of its text.',
    parameters: { type: 'object', properties: { more: { type: 'boolean', description: 'The next part of a long page.' } } },
    risk: 'read',
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    resource: (_a, ctx) => sitePlace(P.hostOf(P.sessionIfAny(keyOf(ctx as ToolContext))?.snap?.url || '')),
    handler: async (args, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('No page is open in Sullam’s browser for this work. Open one with browser_open first.');
      try {
        const snap = await P.serial(s, async () => {
          const before = s.snap?.url;
          const v = await P.snapshot(s);
          s.offset = args?.more && v.url === before ? Math.min(s.offset + P.TEXT_CHUNK, Math.max(0, v.text.length - 1)) : 0;
          return v;
        });
        return result(ctx, snap, s, args?.more ? 'The next part of the page:' : 'The page as it is now:');
      } catch (e) {
        return fail(`Could not read the page: ${errText(e)}`);
      }
    },
  });

  registerTool({
    name: 'browser_back',
    title: { en: 'Go back a page', ar: 'الرجوع صفحة' },
    description: 'Goes back to the previous page in Sullam’s browser and reads it.',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    handler: async (_a, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('No page is open in Sullam’s browser for this work.');
      try {
        const snap = await P.serial(s, () => P.back(s));
        return result(ctx, snap, s, 'Went back.');
      } catch (e) {
        return fail(`Could not go back: ${errText(e)}`);
      }
    },
  });

  registerTool({
    name: 'browser_wait',
    title: { en: 'Wait for the page', ar: 'انتظار الصفحة' },
    description: 'Waits up to 15 seconds for the page in Sullam’s browser to show some words (or just waits), then reads it.',
    parameters: { type: 'object', properties: { seconds: { type: 'number', description: '1 to 15.' }, text: { type: 'string', description: 'Words to wait for.' } } },
    risk: 'read',
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    handler: async (args, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('No page is open in Sullam’s browser for this work.');
      try {
        const { snap, found } = await P.serial(s, () => P.waitFor(s, Number(args?.seconds) || 5, args?.text ? String(args.text) : undefined));
        return result(ctx, snap, s, args?.text ? (found ? `“${args.text}” is on the page now.` : `“${args.text}” did not appear.`) : 'Waited.');
      } catch (e) {
        return fail(`Could not wait for the page: ${errText(e)}`);
      }
    },
  });

  registerTool({
    name: 'browser_screenshot',
    title: { en: 'Take a picture of the page', ar: 'التقاط صورة للصفحة' },
    description: 'Takes a picture of what the page in Sullam’s browser shows, for the person to see in the conversation. You do not see the picture; read the page for its content.',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    handler: async (_a, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('No page is open in Sullam’s browser for this work.');
      try {
        const id = await P.serial(s, () => P.screenshot(s, ctx.user.id));
        return { content: `A picture of ${s.snap?.url || 'the page'} was taken; the person sees it in this work’s steps. You do not see it.`, summary: `Picture of ${P.hostOf(s.snap?.url || '') || 'the page'}`, data: { shot: `/api/browser/shots/${id}`, url: s.snap?.url } };
      } catch (e) {
        return fail(`Could not take a picture of the page: ${errText(e)}`);
      }
    },
  });

  // Looking at the page as a picture (stage 9B), for a model that sees pictures: a chart, a map, a layout.
  registerTool({
    name: 'browser_look',
    title: { en: 'Look at the page', ar: 'النظر إلى الصفحة' },
    description: 'Looks at the page open in Sullam’s browser as a picture, when its text is not enough: a chart, a map, a photo, a layout, or a page that does not read well as text. Read it with browser_read first; a picture costs more.',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    source: 'core',
    available: () => !readWhere(),
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    handler: async (_a, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s?.snap) return fail('No page is open in Sullam’s browser for this work. Open one with browser_open first.');
      try {
        const data = await P.serial(s, () => P.look(s));
        const host = P.hostOf(s.snap.url);
        return {
          content: `The page ${s.snap.title ? `“${s.snap.title}” ` : ''}on ${host || s.snap.url}, as it looks now, is attached as a picture. Say only what you can see in it; quote the page's text, not the picture, as the source.`,
          summary: `Looked at ${host || 'the page'}`,
          data: { url: s.snap.url, host },
          images: [{ mime: 'image/jpeg', data }],
        };
      } catch (e) {
        return fail(`Could not look at the page: ${errText(e)}`);
      }
    },
  });

  // ---- acting (5D) ----
  actTool({
    name: 'browser_click',
    title: { en: 'Click on a page', ar: 'النقر في صفحة' },
    description:
      'Clicks one numbered thing on the page open in Sullam’s browser (a link, a button, a box, a tick box), then reads the page again. A link that opens a new tab is followed. Sullam’s own rules decide whether the person is asked first; a click that would pay, sign in or delete is always theirs to allow. ' +
      'If the page then asks “are you sure?”, Sullam answers Cancel and tells you what it asked; click again with confirm: true to answer OK.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'number', description: 'The number of the thing, from the last reading of the page.' },
        confirm: { type: 'boolean', description: 'Answer OK if the page asks “are you sure?”. Only after the page asked and you read its question.' },
      },
      required: ['ref'],
    },
    verb: (a) => `Click ${quote(a?.target)}${a?.confirm ? ' and answer OK to the page’s question' : ''}`,
    check: (it) => (it?.file ? (P.canUpload() ? 'That is a file field. Put a file into it with browser_upload.' : 'That is a file field. Sullam does not upload files from its browser here; ask the person to do it (browser_hand_over).') : null),
    // What the page asked is part of what an OK would do.
    // What the page asked is part of what an OK would do, and OK goes to that question only (chrome.ts).
    prepare: (out, _ctx, s) => {
      if (!out.confirm) return void delete out.confirm;
      const asked = P.askedBy(s).slice(0, 200);
      if (!asked) throw new Error('The page has not asked anything to answer OK to. Click without confirm: if the page then asks “are you sure?”, Sullam answers Cancel and says what it asked.');
      out.asked = asked;
    },
    risky: (it, a) => {
      // Anything clicked is judged by its words (a tab, a switch, a menu item…), except boxes to type in.
      const words = it && !TYPING.has(it.kind) ? `${it.label} ${it.href || ''}` : '';
      const why = riskyWhy(`${words} ${a?.confirm ? a.asked || '' : ''}`);
      // And by what it does on the page, whatever its words say: a control that sends a form with a card,
      // password, one-time code or file in it, or to another site, says so, unless its words name a stricter
      // step (paying stays the person's own click); a plain form sent by POST counts when the words say nothing.
      const built = builtOf(it?.submits);
      if (built && (built.strong || !why) && (!why || STRICT[kindOfWhy(built.why.en)] >= STRICT[kindOfWhy(why)])) return built.why.en;
      return why || (a?.confirm ? 'This would send or submit something.' : '');
    },
    run: (s, a) => P.click(s, a.ref, a.confirm && a.asked ? { confirm: String(a.asked) } : {}),
  });
  actTool({
    name: 'browser_upload',
    title: { en: 'Put a file into a page', ar: 'إرفاق ملف في صفحة' },
    description:
      'Puts one file into a numbered file field on the page open in Sullam’s browser (or into the file picker a numbered button opens), then reads the page again. Only a file the person attached in this conversation or one you made in this work, named as it is listed there. It does not send the form.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'number', description: 'The number of the file field, or of the button that opens a file picker.' },
        file: { type: 'string', description: 'The file’s name or id (att_…), as attached in this conversation or made in this work.' },
      },
      required: ['ref', 'file'],
    },
    available: () => P.canUpload(),
    verb: (a) => `Put the file “${String(a?.file || '').slice(0, 60)}”${a?.fileSize ? ` (${a.fileSize})` : ''} into ${quote(a?.target)}`,
    // A button is clicked to open its picker, so it has to say that is what it does, and nothing more.
    check: (it) => {
      if (!it || it.file) return null;
      if (!['button', 'link'].includes(it.kind)) return `Number ${it.ref} is a ${it.kind}, not a file field.`;
      if (!PICKS_FILE.test(it.label)) return `Number ${it.ref} is the ${it.kind} ${quote(it)}, which does not say it opens a file picker. Use a file field, or a button that says upload, attach or choose a file.`;
      const also = alsoDoes(`${it.label} ${it.href || ''}`);
      return also ? `The ${it.kind} ${quote(it)} would do more than open a file picker (${also.replace(/^This would /, '').replace(/\.$/, '')}). Use a file field, or hand the step to the person with browser_hand_over.` : null;
    },
    prepare: (out, ctx) => {
      const mine = filesFor(ctx);
      const key = String(out.file || '').trim().toLowerCase();
      const a = mine.find((x) => x.id.toLowerCase() === key) || mine.find((x) => x.name.toLowerCase() === key);
      if (!a) throw new Error(`No file “${out.file}” is attached in this conversation or made in this work. There ${mine.length === 1 ? 'is' : 'are'}: ${mine.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}. Sullam puts no other file on a website.`);
      if (classRank(a.classification as any) >= classRank('confidential')) throw new Error(`“${a.name}” is marked confidential, so Sullam does not put it on a website.`);
      if (!a.path && !fileFrom(a)) throw new Error(movedText(a));
      out.file = a.name;
      out.fileId = a.id;
      out.fileSize = sizeOf(a.size);
      out.fileHash = a.sha256?.slice(0, 16) || undefined;
    },
    risky: () => 'This would upload a file.',
    run: async (s, a, ctx) => {
      const row = getAttachment(String(a.fileId || ''));
      const from = row && row.user_id === ctx.user.id ? fileFrom(row) : null;
      if (!row || !from || !fs.existsSync(from)) throw new Error(row && row.user_id === ctx.user.id && !row.path && row.meta?.localPath ? movedText(row) : `The file “${a.file}” is no longer there.`);
      return P.upload(s, a.ref, { name: row.name, mimeType: row.mime || 'application/octet-stream', buffer: fs.readFileSync(from) });
    },
  });
  actTool({
    name: 'browser_type',
    title: { en: 'Type on a page', ar: 'الكتابة في صفحة' },
    description: 'Types text into one numbered box on the page open in Sullam’s browser (what was there is replaced), then reads the page again. With submit: true it then presses Enter, which usually sends the form, so that is looked at first. Never for passwords, card numbers or codes: hand over instead.',
    parameters: { type: 'object', properties: { ref: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean', description: 'Press Enter after typing.' } }, required: ['ref', 'text'] },
    verb: (a) => `Type “${String(a?.text || '').slice(0, 40)}${String(a?.text || '').length > 40 ? '…' : ''}” into ${quote(a?.target)}${a?.submit ? ' and press Enter' : ''}`,
    check: (it, a) =>
      it?.secret
        ? 'That is a password, card or code field. Sullam never types into one: use browser_hand_over so the person types it in Sullam’s browser themselves.'
        : holdsSecret(String(a?.text ?? ''))
        ? 'That text looks like a password, a key or a card number. Sullam never types one into a page: use browser_hand_over so the person types it themselves.'
        : it && !['text box', 'textbox', 'searchbox', 'combobox'].includes(it.kind)
        ? `Number ${it.ref} is a ${it.kind}, not a box to type in.`
        : null,
    risky: (it, a) => (a?.submit ? ENTER.en : ''),
    run: async (s, a) => {
      const snap = await P.typeInto(s, a.ref, String(a.text ?? ''));
      return a.submit ? P.press(s, 'Enter') : snap;
    },
  });
  actTool({
    name: 'browser_select',
    title: { en: 'Choose on a page', ar: 'الاختيار في صفحة' },
    description: 'Chooses one option in a numbered list on the page open in Sullam’s browser, then reads the page again.',
    parameters: { type: 'object', properties: { ref: { type: 'number' }, option: { type: 'string', description: 'The option’s words as the page shows them.' } }, required: ['ref', 'option'] },
    verb: (a) => `Choose “${String(a?.option || '').slice(0, 40)}” in ${quote(a?.target)}`,
    check: (it) => (it && it.kind !== 'choice' ? `Number ${it.ref} is a ${it.kind}, not a list to choose from.` : null),
    risky: () => '',
    run: (s, a) => P.choose(s, a.ref, String(a.option ?? '')),
  });
  actTool({
    name: 'browser_press',
    title: { en: 'Press a key on a page', ar: 'ضغط مفتاح في صفحة' },
    description: `Presses one key on the page open in Sullam’s browser (${Object.keys(P.KEYS).join(', ')}), then reads the page again. Enter usually sends a form, so that is looked at first.`,
    parameters: { type: 'object', properties: { key: { type: 'string', enum: Object.keys(P.KEYS) } }, required: ['key'] },
    verb: (a) => `Press ${a?.key}`,
    check: (_it, a) => (P.KEYS[String(a?.key)] ? null : `Sullam presses only these keys: ${Object.keys(P.KEYS).join(', ')}.`),
    risky: (_it, a) => (a?.key === 'Enter' ? ENTER.en : ''),
    run: async (s, a) => {
      const no = pressGuard(String(a.key), await P.focused(s));
      if (no) throw new Error(no);
      return P.press(s, String(a.key));
    },
  });

  registerTool({
    name: 'browser_hand_over',
    title: { en: 'Hand the browser to the person', ar: 'تسليم المتصفح للشخص' },
    description:
      'Hands a step on the page to the person: signing in, typing a password or a code, passing a check that a person is there. Where they sit at the computer Sullam runs on, its browser window is shown to them and the page is read again when they say they are done; Sullam does not see what they type. When nobody is there, the step is left for them with a notice and you carry on with the rest.',
    parameters: { type: 'object', properties: { reason: { type: 'string', description: 'What the person should do there, in one sentence.' } }, required: ['reason'] },
    risk: 'read',
    source: 'core',
    // Offered wherever there is a window to show; work at "Act and report" may also leave the step for the person.
    available: () => !actWhere() && browserWhere().canShow,
    same: (_a, ctx) => pageMark(ctx),
    guard: (_a, ctx) => actWhere() || confidential(ctx),
    handler: async (args, ctx) => handOver(ctx, String(args?.reason || 'Finish this step yourself.').replace(/\s+/g, ' ').slice(0, 300)),
  });
}
