// The ready check. What Sullam could use in this installation but is switched off is said to the model, so
// it never answers "I cannot" about something one tap would switch on; and request_capability puts that tap
// in the chat as a card. The person answers the card at the computer Sullam runs on (server/agent/routes.ts),
// because switching something on widens what Sullam may do. What only macOS can give (its own permission
// windows) is asked for at the Mac, and the answer says what is still missing.
import { can, type User } from '../policy.ts';
import { record } from '../ledger.ts';
import { isPersonal } from '../workspace.ts';
import { browserCeiling, browserMode, chosenMode, setBrowserMode } from '../browser/tools.ts';
import { browserWhere } from '../browser/driver.ts';
import { APP_NAME, KINDS, getAccess, kindOn } from '../mac/access.ts';
import { macActOn, macLevel, setMacLevel } from '../mac/level.ts';
import type { MacKind } from '../mac/helper.ts';
import { connectApp } from '../mac/routes.ts';
import { screenAvailable, screenMacos, screenSwitch, setScreenSwitch } from '../screen/access.ts';
import { listTools, registerTool, type ToolResult } from './tools.ts';
import { catalogueLines } from './toolrun.ts';

export interface Capability {
  id: string;
  name: { en: string; ar: string };
  /** What it adds, for the model and the card: completes "Sullam could then …". */
  adds: string;
  on: boolean;
  /** Where the person finds it in Settings. */
  settings: string;
}

const APP_ADDS: Record<MacKind, string> = {
  calendar: 'read and change your calendar',
  reminders: 'read and change your reminders',
  contacts: 'look people up in your contacts',
  notes: 'read and write your notes',
  mail: 'read your mail and prepare messages',
};
const APP_NAME_AR: Record<MacKind, string> = { calendar: 'التقويم', reminders: 'التذكيرات', contacts: 'جهات الاتصال', notes: 'الملاحظات', mail: 'البريد' };

/** Who may switch things on: the one person of a personal workspace, or an administrator. */
export const maySwitch = (u: User) => isPersonal() || can(u, 'admin');

/** Everything this installation has that a switch turns on or off for this person, with its state now. */
export function capabilitiesFor(u: User): Capability[] {
  const out: Capability[] = [];
  if (browserWhere().ok && browserCeiling() === 'act')
    out.push({ id: 'browser', name: { en: 'Sullam’s own browser', ar: 'متصفح سُلّم الخاص' }, adds: 'open sites in a browser of its own, read them, fill in forms and click', on: browserMode() === 'act', settings: '/settings/tools' });
  if (macActOn()) out.push({ id: 'commands', name: { en: 'Commands and app scripts on this Mac', ar: 'الأوامر وسكربتات التطبيقات على هذا الماك' }, adds: 'run commands and scripts in apps on this Mac, asking you first', on: macLevel(u.id) !== 'off', settings: '/settings/tools' });
  if (screenAvailable()) out.push({ id: 'screen', name: { en: 'Apps on this Mac’s screen', ar: 'التطبيقات على شاشة هذا الماك' }, adds: 'use an app on this Mac’s screen, one app at a time with your OK', on: screenSwitch(u.id), settings: '/settings/tools' });
  const access = getAccess();
  for (const kind of KINDS) {
    if (!kindOn(kind)) continue;
    // Connected for someone else already: not this person's to switch.
    if (access.userId && access.userId !== u.id && access.on.length) continue;
    out.push({ id: kind, name: { en: `${APP_NAME[kind]} on this Mac`, ar: `${APP_NAME_AR[kind]} على هذا الماك` }, adds: APP_ADDS[kind], on: access.userId === u.id && access.on.includes(kind), settings: '/settings/integrations' });
  }
  return out;
}
const IDS = ['browser', 'commands', 'screen', ...KINDS];
const off = (u: User) => (maySwitch(u) ? capabilitiesFor(u).filter((c) => !c.on) : []);

/** Switches one on, as the person who said yes. What only macOS can give is asked for at the Mac. */
export async function switchOn(u: User, id: string): Promise<{ ok: boolean; text: string }> {
  const cap = capabilitiesFor(u).find((c) => c.id === id);
  if (!cap) return { ok: false, text: 'That is not something this installation can switch on.' };
  if (cap.on) return { ok: true, text: `${cap.name.en} is already on.` };
  if (!maySwitch(u)) return { ok: false, text: 'An administrator switches this on, in Settings.' };
  if (id === 'browser') {
    const before = chosenMode();
    setBrowserMode('act');
    record({ actor: u.id, actorType: 'user', action: 'browser.mode', subject: 'browser', summary: `${u.name} let Sullam’s browser read pages and act on them with approval.`, data: { mode: 'act', before, from: 'chat' } });
    return { ok: true, text: 'Your browser is on now. The browser tools are yours from your next step: open the page and carry on with the work.' };
  }
  if (id === 'commands') {
    setMacLevel(u.id, 'ask');
    record({ actor: u.id, actorType: 'user', action: 'mac.level', subject: u.id, summary: `${u.name} set how freely Sullam acts on this Mac: ask`, data: { level: 'ask', from: 'chat' } });
    return { ok: true, text: 'Commands and app scripts on this Mac are on now, each asked about first. Carry on with the work.' };
  }
  if (id === 'screen') {
    setScreenSwitch(u.id, true);
    record({ actor: u.id, actorType: 'user', action: 'mac.screen', subject: u.id, summary: `${u.name} let Sullam use apps on this Mac’s screen, one app at a time with their OK`, data: { on: true, from: 'chat' } });
    const m = await screenMacos(true).catch(() => null);
    const missing = [m?.accessibility !== 'granted' ? 'Accessibility' : '', m?.screen !== 'granted' ? 'Screen Recording' : ''].filter(Boolean);
    return missing.length
      ? { ok: true, text: `Screen use is switched on, but macOS has not allowed ${missing.join(' and ')} for Sullam yet. Only the person can: System Settings → Privacy & Security → ${missing.join(' and ')}, or Settings → Tools in Sullam, which opens it. Tell them that in one line, and carry on with whatever does not need the screen.` }
      : { ok: true, text: 'Using apps on this Mac’s screen is on now. Carry on with the work.' };
  }
  const r = await connectApp(u, id as MacKind);
  return r.ok ? { ok: true, text: `${cap.name.en} is on now. Carry on with the work.` } : { ok: false, text: r.error };
}

export function registerReadyTool() {
  registerTool({
    name: 'request_capability',
    title: { en: 'Ask to switch something on', ar: 'طلب تفعيل قدرة' },
    description:
      'Puts a card in the chat asking the person to switch on something that is off here (the list is in your instructions under "Switched off here"). On their OK it is on and you carry on with the work. ' +
      'Use it as soon as the work needs one of them, instead of telling the person you cannot do something or asking them in words.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', enum: IDS, description: 'Which one, from the list in your instructions.' },
        why: { type: 'string', description: 'One short line the person reads on the card: what you need it for in this work.' },
      },
      required: ['id', 'why'],
    },
    risk: 'write',
    source: 'core',
    outside: false,
    // Offered only while something is off, to a person who may switch it on.
    usable: (u) => off(u).length > 0,
    promptNote: (u) => {
      const list = off(u);
      if (!list.length) return null;
      return [
        'Switched off here (each is one tap for the person): ' + list.map((c) => `${c.id} (${c.adds.replace(/\byour\b/g, 'their').replace(/\byou\b/g, 'them')})`).join('; ') + '.',
        'When the work needs one, call request_capability with its id; never say you lack it, and do not ask in words.',
      ].join(' ');
    },
    guard: (a, ctx) => {
      const cap = capabilitiesFor(ctx.user).find((c) => c.id === String(a?.id || ''));
      if (!cap) return `There is nothing called "${String(a?.id || '')}" to switch on here. The ids are: ${capabilitiesFor(ctx.user).map((c) => c.id).join(', ') || 'none'}.`;
      if (cap.on) return `${cap.name.en} is already on. Use it.`;
      if (!maySwitch(ctx.user)) return 'An administrator switches this on, in Settings. Tell the person so.';
      return null;
    },
    // Always the person's own decision, at every level: it widens what Sullam may do.
    asks: (a, ctx) => {
      const cap = capabilitiesFor(ctx.user).find((c) => c.id === String(a?.id || ''));
      return cap ? `Switches on ${cap.name.en}: Sullam could then ${cap.adds}. You can switch it off again in Settings.` : 'Switches something on.';
    },
    preview: (a, ctx) => {
      const cap = capabilitiesFor(ctx.user).find((c) => c.id === String(a?.id || ''));
      const why = String(a?.why || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      return `Switch on ${cap?.name.en || String(a?.id || 'this')}${why ? `: ${why}` : ''}`;
    },
    handler: async (a, ctx): Promise<ToolResult> => {
      // Only a card the person answered themself switches anything on.
      if (!ctx.personApproved) return { content: 'Not switched on: the person has to say yes on the card.', isError: true, summary: 'Needs the person’s yes' };
      const mine = () => listTools((t) => !t.usable || t.usable(ctx.user));
      const before = new Set(mine().map((t) => t.name));
      const r = await switchOn(ctx.user, String(a?.id || ''));
      // What it adds, by name: the instructions this work started with do not list them.
      const added = r.ok ? mine().filter((t) => !before.has(t.name)) : [];
      const list = added.length ? `\nNew tools, yours from your next step (call one directly when it is among your tools, otherwise through call_tool):\n${catalogueLines(added).slice(1).join('\n')}` : '';
      return { content: r.text + list, summary: r.ok ? 'Switched on' : r.text.slice(0, 160), isError: !r.ok, data: { capability: String(a?.id || ''), on: r.ok }, retool: r.ok };
    },
  });
}
