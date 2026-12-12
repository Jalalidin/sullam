// Sullam on a page in the person's own Safari or Chrome, through the screen (stage 16). The person is signed
// in there, and a page can carry planted instructions, so each step is weighed here before the card:
//
//   refused      the browser's own bars, menus and keys; a frame from another site; password, card and code
//                fields; line breaks; pages that are not web sites, on this Mac or its network, password,
//                banking, payment and account pages; any press on a page with a sign-in form
//   asks always  paying, sending, signing in or out, deleting, granting, merging (words.ts); a press with no
//                label; a link to another site or to something that is not a page; Return; text Sullam
//                composed (the person's own words from the chat type freely)
//   asks once    the first step on a site in this task ("Use github.com in Chrome for this task?")
//   runs         the rest, on a site the person allowed, at "Free on sites you allow"; at "Ask each step"
//                every press, typing and Return asks
//
// The helper checks again, right before acting, that the page and the item's frame still have the
// addresses decided on here (screen.swift, expect), so a tab switched while a card waits is never acted on.
import { personSaid } from '../agent/addresses.ts';
import type { ToolContext } from '../agent/tools.ts';
import { ENTER, riskyOf, SECRET, type Said } from '../agent/words.ts';
import { isLocalHost } from '../integrations/egress.ts';
import type { BrowserMode } from './rules.ts';
import { siteAllowed, type Item, type ScreenSession } from './session.ts';

/** A page's site: its host without www., or '' for anything that is not an http(s) address. */
export function siteOf(url: string | undefined): string {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return '';
  }
}

const MONEY = /(^|\.)(1password\.(com|eu|ca)|bitwarden\.(com|eu)|lastpass\.com|dashlane\.com|keepersecurity\.com|nordpass\.com|pass\.proton\.me|paypal\.com|stripe\.com|wise\.com|revolut\.com|venmo\.com|cash\.app|coinbase\.com|binance\.com|kraken\.com|robinhood\.com|etrade\.com|schwab\.com|fidelity\.com|vanguard\.com|interactivebrokers\.com)$|bank/;
const ACCOUNTS = /^(accounts\.google\.com|myaccount\.google\.com|appleid\.apple\.com|account\.apple\.com|idmsa\.apple\.com|login\.microsoftonline\.com|login\.live\.com|account\.microsoft\.com|account\.live\.com)$/;

/** Why Sullam only looks at this page, or null when it may act there. */
export function pageRefusal(url: string): Said | null {
  if (!url) return { en: 'Sullam cannot read this page’s address, so it only looks here.', ar: 'لا يستطيع سُلّم قراءة عنوان هذه الصفحة، لذا ينظر فقط.' };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { en: 'Sullam cannot read this page’s address, so it only looks here.', ar: 'لا يستطيع سُلّم قراءة عنوان هذه الصفحة، لذا ينظر فقط.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { en: 'This is not a web site (a browser page, a file or an empty tab), so Sullam only looks here.', ar: 'هذه ليست صفحة موقع (صفحة للمتصفح أو ملف أو تبويب فارغ)، لذا ينظر سُلّم فقط.' };
  const h = u.hostname.toLowerCase();
  if (isLocalHost(h) || h.endsWith('.ts.net')) return { en: 'This page is on this Mac or your own network, so Sullam only looks here.', ar: 'هذه الصفحة على هذا الماك أو شبكتك، لذا ينظر سُلّم فقط.' };
  if (MONEY.test(h)) return { en: 'This is a password, banking or payment site, so Sullam only looks here.', ar: 'هذا موقع كلمات مرور أو بنك أو دفع، لذا ينظر سُلّم فقط.' };
  if (ACCOUNTS.test(h)) return { en: 'This is a sign-in or account page, so Sullam only looks here.', ar: 'هذه صفحة دخول أو حساب، لذا ينظر سُلّم فقط.' };
  return null;
}

/** Keys as the helper writes them: lower case, modifiers in a fixed order. */
export function canonKeys(keys: string): string {
  const parts = String(keys || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .split('+')
    .filter(Boolean)
    .map((p) => ({ command: 'cmd', control: 'ctrl', alt: 'option', esc: 'escape' })[p] || p);
  const last = parts.pop() || '';
  const order = ['ctrl', 'cmd', 'option', 'shift', 'fn'];
  return [...order.filter((m) => parts.includes(m)), last].join('+');
}
/** Keys that only move about or leave a page: scrolling, Esc, back, forward, reload. */
const FREE_KEYS = new Set(['pageup', 'pagedown', 'home', 'end', 'escape', 'cmd+[', 'cmd+]', 'cmd+r']);
const RETURN_KEYS = new Set(['return', 'enter']);
export const KEYS_SAID = 'Page Up, Page Down, Home, End, Esc, Back (cmd+[), Forward (cmd+]) and Reload (cmd+r); Return asks the person';

/** A sign-in form on the page: signing in is the person's. */
const signInForm = (s: ScreenSession) => [...s.items.values()].some((it) => it.web && it.role === 'password field');

export interface WebStep {
  /** The site acted on, and the page's address when the step was weighed. */
  site: string;
  page: string;
  /** The item's frame address, when it is not the page's own (a frame from the same site). */
  frame?: string;
  /** Why not at all, for the model. */
  refuse?: string;
  /** site: the first step on this site in the task (approving it allows the site); step: this step always asks. */
  ask?: 'site' | 'step';
  why?: Said;
}

const ALWAYS: Said = { en: 'Sullam always asks before that, even on a site you allowed.', ar: 'يسألك سُلّم دائمًا قبل ذلك، حتى على موقع سمحت به.' };
const step = (base: WebStep, why: Said): WebStep => ({ ...base, ask: 'step', why: { en: `${why.en} ${ALWAYS.en}`, ar: `${why.ar} ${ALWAYS.ar}` } });

/** How one screen_act step on a page is handled. `app`: the browser's name. */
export function webStep(s: ScreenSession, a: any, ctx: ToolContext, mode: BrowserMode, app: string): WebStep {
  const action = String(a?.action || '');
  const site = siteOf(s.page);
  const base: WebStep = { site, page: s.page };
  if (action === 'scroll') return base;
  const no = pageRefusal(s.page);
  if (no) return { ...base, refuse: no.en };
  if (action === 'click' || action === 'menu') return { ...base, refuse: 'On a page Sullam presses and types only into the numbered items: a point or a menu could reach the browser itself. To go to an address, use mac_open.' };
  if (signInForm(s)) return { ...base, refuse: 'This page has a password field, and signing in is the person’s. Ask them to sign in themselves (ask_person), then read the page again.' };
  let why: Said | null = null;
  if (action === 'key') {
    const k = canonKeys(a?.keys);
    if (RETURN_KEYS.has(k)) why = ENTER;
    else if (!FREE_KEYS.has(k)) return { ...base, refuse: `On a page Sullam presses only ${KEYS_SAID}. Other keys could type into the page or reach the browser.` };
  } else {
    const it: Item | undefined = typeof a?.item === 'number' ? s.items.get(a.item) : undefined;
    if (!it) return { ...base, refuse: action === 'type' ? 'On a page Sullam types only into a numbered field: give its item.' : `There is no item ${a?.item} in the last reading of the page: read it again.` };
    if (!it.web) return { ...base, refuse: `That is part of ${app} itself (its address bar, tabs or toolbar), not the page: Sullam only looks there. To go to an address, use mac_open.` };
    if (it.in) {
      const fs = siteOf(it.in);
      if (!fs || fs !== site) return { ...base, refuse: `That is inside a frame from ${fs || 'another address'}, not ${site}: Sullam only looks there.` };
      base.frame = it.in;
    }
    if (action === 'type') {
      const text = String(a?.text ?? '');
      if (/[\r\n]/.test(text)) return { ...base, refuse: 'Sullam types no line breaks on a page: press Return as a step of its own (it asks the person).' };
      if (it.role === 'password field' || SECRET.test(it.label)) return { ...base, refuse: 'That is a password, card or code field: Sullam never types there. Ask the person to fill it in themselves.' };
      if (!personSaid(ctx.threadId, ctx.jobId, text)) why = { en: 'Sullam wrote this text itself, so you see it before it is typed.', ar: 'كتب سُلّم هذا النص بنفسه، لذا تراه قبل أن يُكتب.' };
    } else {
      const to = it.href ? siteOf(it.href) : '';
      why = riskyOf(`${it.label} ${it.href || ''}`);
      if (!why && !it.label) why = { en: 'This has no label, so Sullam cannot tell what it does.', ar: 'ليس لهذا اسم، لذا لا يعرف سُلّم ما يفعله.' };
      if (!why && it.href && !to) why = { en: 'This link does not go to a web page: it may open another app or run something.', ar: 'هذا الرابط لا يذهب إلى صفحة: قد يفتح تطبيقًا آخر أو يشغّل شيئًا.' };
      if (!why && to && to !== site) why = { en: `This link goes to ${to}, another site.`, ar: `هذا الرابط يذهب إلى ${to}، وهو موقع آخر.` };
    }
  }
  if (why) return step(base, why);
  if (mode !== 'free') return { ...base, ask: 'step', why: { en: `You chose to be asked at each step in your own browser (${site}).`, ar: `اخترت أن تُسأل عند كل خطوة في متصفحك (${site}).` } };
  if (!ctx.jobId || !siteAllowed(ctx.jobId, site))
    return {
      ...base,
      ask: 'site',
      why: {
        en: `Use ${site} in ${app} for this task? Sullam may then follow links, press ordinary buttons and type your own words there. Paying, sending, signing in, deleting and text it wrote still ask.`,
        ar: `هل يستخدم سُلّم ${site} في ${app} لهذه المهمة؟ يمكنه عندها فتح الروابط والضغط على الأزرار العادية وكتابة كلماتك أنت. الدفع والإرسال والدخول والحذف والنص الذي كتبه يبقى بسؤالك.`,
      },
    };
  return base;
}

/**
 * What a reading shows the model: card and code values hidden in any app, and in a browser (onlyPage) the page
 * alone when it could be read, without the bars and tabs around it.
 */
export function pageItems(items: Item[], onlyPage: boolean): Item[] {
  const web = onlyPage && items.some((it) => it.web);
  return items.filter((it) => !web || it.web).map((it) => (it.value && SECRET.test(it.label) ? { ...it, value: '(hidden)' } : it));
}

/** The line's extra words on a page: a frame from another site, a link that leaves the site. */
export function pageMark(it: Item, site: string): string {
  if (it.in && siteOf(it.in) !== site) return ` [frame from ${siteOf(it.in) || 'another address'}]`;
  const to = it.href ? siteOf(it.href) : '';
  if (it.href && to !== site) return ` → ${to || 'not a web page'}`;
  return '';
}

/** For the model, once per reading of a browser it may act in. */
export const PAGE_RULES =
  'On this page: press and type only the numbered items; the first step on a site asks the person; paying, sending, signing in, deleting, links to other sites, Return and text you composed ask each time; password, card and code fields never. To go to an address, use mac_open.';
