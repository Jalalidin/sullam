// The browser tools (stage 5C reads, 5D acts). Reading a page is like reading the web: the person's
// choice for the web applies, and a confidential conversation never goes to a site. Acting (click,
// type, choose, press a key) asks each time unless the person chose "Always allow on <site>", and always
// asks, whatever was allowed, before anything that would send, pay, sign in, delete, upload or grant
// access. Sullam never types into a password, card or one-time-code field: it hands over instead.
import { getSetting, setSetting } from '../db.ts';
import { classRank } from '../config.ts';
import { registerTool, type Place, type ToolContext, type ToolResult } from '../agent/tools.ts';
import { askInTool, jobDataClass } from '../agent/harness.ts';
import { LinkError, checkLink } from '../attachments/fetchLink.ts';
import { browserWhere, getDriver } from './driver.ts';
import * as P from './page.ts';

export type BrowserMode = 'off' | 'read' | 'act';
const MODES: BrowserMode[] = ['off', 'read', 'act'];
const rank = (m: BrowserMode) => MODES.indexOf(m);

/** What IT allows at most (SULLAM_BROWSER), and what the workspace chose (Settings, off at first). */
export const browserCeiling = (): BrowserMode => (MODES.includes(process.env.SULLAM_BROWSER as BrowserMode) ? (process.env.SULLAM_BROWSER as BrowserMode) : 'act');
export const chosenMode = (): BrowserMode => {
  const v = getSetting<string>('browser_mode', 'off');
  return MODES.includes(v as BrowserMode) ? (v as BrowserMode) : 'off';
};
export const browserMode = (): BrowserMode => (rank(chosenMode()) <= rank(browserCeiling()) ? chosenMode() : browserCeiling());
export function setBrowserMode(m: BrowserMode) {
  setSetting('browser_mode', m);
}

const keyOf = (ctx: ToolContext) => ctx.jobId || `user:${ctx.user.id}`;
const sitePlace = (host: string): Place | null => (host ? { kind: 'site', value: host, scope: host, label: { en: `on ${host}`, ar: `على ${host}` } } : null);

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

/** What a click, a key or a submit would do that always needs the person, in words, or ''. */
const RISKY: [RegExp, string][] = [
  [/\b(pay|payment|checkout|check out|buy|purchase|place (an |the )?order|order now|donate|transfer|top ?up)\b|ادفع|دفع|شراء|اشتر|إتمام الطلب|تحويل/i, 'This would pay or buy something.'],
  [/\b(sign ?in|log ?in|sign ?up|register|create (an )?account|continue with (google|apple|microsoft|facebook))\b|تسجيل الدخول|دخول|إنشاء حساب|التسجيل/i, 'This would sign in or create an account.'],
  [/\b(delete|remove|erase|close (my )?account|cancel (my )?(account|subscription|order|booking)|unsubscribe)\b|حذف|إزالة|إلغاء الاشتراك|إغلاق الحساب/i, 'This would delete or cancel something.'],
  [/\b(upload|attach( a)? file)\b|رفع|إرفاق ملف/i, 'This would upload a file.'],
  [/\b(allow|grant|authori[sz]e|accept( all)?|agree|give access|connect (my )?account)\b|السماح|منح|أوافق|موافق|قبول/i, 'This would grant access or accept terms.'],
  [/\b(send|submit|post|publish|share|book( now)?|reserve|confirm|apply|subscribe)\b|إرسال|أرسل|نشر|حجز|تأكيد|تقديم|اشترك/i, 'This would send or submit something.'],
];
export function riskyWhy(words: string): string {
  for (const [re, why] of RISKY) if (re.test(words)) return why;
  return '';
}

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
  out.target = { kind: it.kind, label: it.label };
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
function actTool(def: { name: string; title: { en: string; ar: string }; description: string; parameters: any; verb: (a: any) => string; check?: (it: P.Item | null, a: any) => string | null; risky: (it: P.Item | null, a: any) => string; run: (s: P.Session, a: any) => Promise<P.Snapshot> }) {
  registerTool({
    name: def.name,
    title: def.title,
    description: def.description,
    parameters: def.parameters,
    risk: 'write',
    source: 'core',
    available: () => !actWhere(),
    guard: (_a, ctx) => actWhere() || confidential(ctx),
    fix: (args, ctx) => {
      const { out, it } = target(args, ctx, 'ref' in def.parameters.properties);
      const no = def.check?.(it, out);
      if (no) throw new Error(no);
      const why = def.risky(it, out);
      return why ? { ...out, risky: why } : out;
    },
    // A risky step names no place, so "Always allow" on the site never covers it.
    resource: (args) => (args?.risky ? null : sitePlace(String(args?.site || ''))),
    // Always a reason: the engine then skips the card where the person allowed this site
    // (and says so on the step), and only there. A risky step has no place, so it is always asked.
    asks: (args) => (args?.risky ? `${args.risky} Sullam always asks before that, even on a site you allowed.` : `Sullam asks before it acts on ${args?.site || 'a website'}.`),
    preview: (args) => `${def.verb(args)} on ${args?.site || 'the page'}`,
    // "I'll do it myself" on the card (stage 9A): the person does this step in Sullam's window instead.
    takeOver: { can: canShowFor, run: (args, ctx) => handOver(ctx, `${def.verb(args)}, yourself.`) },
    handler: async (args, ctx) => {
      const s = P.sessionIfAny(keyOf(ctx));
      if (!s) return fail('The page is no longer open. Open it again with browser_open.');
      try {
        const snap = await P.serial(s, () => def.run(s, args));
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

/**
 * Shows Sullam's browser window to the person, asks them to say Done, hides it again and reads the page:
 * browser_hand_over, and "I'll do it myself" on an approval card (stage 9A). Sullam does not see what they type.
 */
async function handOver(ctx: ToolContext, reason: string): Promise<ToolResult> {
  const s = P.sessionIfAny(keyOf(ctx));
  if (!s?.snap) return fail('No page is open in Sullam’s browser for this work.');
  if (!getDriver().canShow || !s.page.show) return fail(`There is no window to show here. Ask the person to do this themselves at ${s.snap.url}, then carry on.`);
  const site = P.hostOf(s.snap.url);
  await s.page.show(reason);
  try {
    const answer = await askInTool(ctx, {
      question: `Sullam’s browser is open on ${site}: ${reason}`,
      why: 'Do it in that window yourself, then press Done. Sullam does not see what you type there.',
      options: [
        { id: 'done', label: 'Done' },
        { id: 'skip', label: 'I could not do it' },
      ],
    });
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
    guard: (_a, ctx) => readWhere() || confidential(ctx),
    resource: (args) => {
      try {
        return sitePlace(new URL(String(args?.url || '')).hostname.replace(/^www\./, '').toLowerCase());
      } catch {
        return null;
      }
    },
    preview: (args) => `Open ${String(args?.url || '').slice(0, 120)} in Sullam’s browser`,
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
    description: 'Clicks one numbered thing on the page open in Sullam’s browser (a link, a button, a box, a tick box), then reads the page again. The person is asked first unless they allowed this site; anything that sends, pays, signs in, deletes or grants access is always asked.',
    parameters: { type: 'object', properties: { ref: { type: 'number', description: 'The number of the thing, from the last reading of the page.' } }, required: ['ref'] },
    verb: (a) => `Click ${quote(a?.target)}`,
    check: (it) => (it?.file ? 'That is a file field. Sullam does not upload files from its browser; ask the person to do it (browser_hand_over).' : null),
    risky: (it) => (it && ['button', 'link', 'menu item', 'option', 'checkbox'].includes(it.kind) ? riskyWhy(`${it.label} ${it.href || ''}`) : ''),
    run: (s, a) => P.click(s, a.ref),
  });
  actTool({
    name: 'browser_type',
    title: { en: 'Type on a page', ar: 'الكتابة في صفحة' },
    description: 'Types text into one numbered box on the page open in Sullam’s browser (what was there is replaced), then reads the page again. With submit: true it then presses Enter, which usually sends the form, so the person is always asked. Never for passwords, card numbers or codes: hand over instead.',
    parameters: { type: 'object', properties: { ref: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean', description: 'Press Enter after typing.' } }, required: ['ref', 'text'] },
    verb: (a) => `Type “${String(a?.text || '').slice(0, 40)}${String(a?.text || '').length > 40 ? '…' : ''}” into ${quote(a?.target)}${a?.submit ? ' and press Enter' : ''}`,
    check: (it) =>
      it?.secret
        ? 'That is a password, card or code field. Sullam never types into one: use browser_hand_over so the person types it in Sullam’s browser themselves.'
        : it && !['text box', 'textbox', 'searchbox', 'combobox'].includes(it.kind)
        ? `Number ${it.ref} is a ${it.kind}, not a box to type in.`
        : null,
    risky: (it, a) => (a?.submit ? 'Pressing Enter would send what is filled in.' : ''),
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
    description: `Presses one key on the page open in Sullam’s browser (${Object.keys(P.KEYS).join(', ')}), then reads the page again. Enter usually sends a form, so the person is always asked for it.`,
    parameters: { type: 'object', properties: { key: { type: 'string', enum: Object.keys(P.KEYS) } }, required: ['key'] },
    verb: (a) => `Press ${a?.key}`,
    check: (_it, a) => (P.KEYS[String(a?.key)] ? null : `Sullam presses only these keys: ${Object.keys(P.KEYS).join(', ')}.`),
    risky: (_it, a) => (a?.key === 'Enter' ? 'Pressing Enter could send what is filled in.' : ''),
    run: (s, a) => P.press(s, String(a.key)),
  });

  registerTool({
    name: 'browser_hand_over',
    title: { en: 'Hand the browser to the person', ar: 'تسليم المتصفح للشخص' },
    description:
      'Shows Sullam’s browser window to the person so they do a step themselves (sign in, type a password or code, pass a check), then reads the page again when they say they are done. Sullam does not see what they type. Only in the Sullam app for Mac.',
    parameters: { type: 'object', properties: { reason: { type: 'string', description: 'What the person should do there, in one sentence.' } }, required: ['reason'] },
    risk: 'read',
    source: 'core',
    available: () => !actWhere() && browserWhere().kind === 'mac',
    guard: (_a, ctx) => actWhere() || confidential(ctx),
    handler: async (args, ctx) => handOver(ctx, String(args?.reason || 'Finish this step yourself.').replace(/\s+/g, ' ').slice(0, 300)),
  });
}
