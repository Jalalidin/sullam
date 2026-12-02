// Using apps on the screen (stage 14): the switch and macOS's answers, which work may use the screen at all,
// the person's OK per app per task, numbered items that keep their numbers, what changed after an action,
// apps never used, browsers looked at only, terminals never typed into, each step asking in mail, password
// fields, Esc and Stop, time limits, and the panel the app shows. The person's own browser (stage 16): look
// only by default; site by site, risky steps, their own words, frames, keys, a tab switched while a card
// waits, other apps after a page was read, Mac-only approval. Against a stand-in helper with pretend apps
// (scripts/fixtures/mac-stand-in.mjs): the real screen is never read or touched.
//   node --import tsx scripts/screen-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const root = fs.mkdtempSync('/private/tmp/sullam-screen-check-');
const worldFile = path.join(root, 'world.json');
const items = () => [
  { path: '0', role: 'text field', label: 'Name', value: 'Q1', state: ['focused'] },
  { path: '1', role: 'button', label: 'Add Sheet', adds: [{ path: '5', role: 'text', label: 'Sheet 2 added' }] },
  { path: '2', role: 'checkbox', label: 'Show totals', state: ['off'] },
  { path: '3', role: 'password field', label: 'Password' },
  { path: '4', role: 'button', label: 'Save', retitle: 'Budget (saved)' },
];
fs.writeFileSync(
  worldFile,
  JSON.stringify({
    screen: {
      accessibility: 'off',
      screen: 'off',
      locked: false,
      apps: [
        { name: 'Numbers', bundle: 'com.apple.iWork.Numbers', front: false, windows: 1, hidden: false },
        { name: 'Safari', bundle: 'com.apple.Safari', front: true, windows: 1, hidden: false },
        { name: 'Terminal', bundle: 'com.apple.Terminal', front: false, windows: 1, hidden: false },
        { name: 'Messages', bundle: 'com.apple.MobileSMS', front: false, windows: 1, hidden: false },
        { name: '1Password', bundle: 'com.1password.1password', front: false, windows: 1, hidden: false },
        { name: 'System Settings', bundle: 'com.apple.systempreferences', front: false, windows: 1, hidden: false },
      ],
      windows: {
        'com.apple.iWork.Numbers': { window: 'Budget', windows: ['Budget', 'Notes 2026'], frame: [100, 80, 1280, 960], items: items() },
        'com.apple.Safari': { window: 'News', frame: [0, 0, 1200, 800], items: [{ path: '0', role: 'link', label: 'Read more' }] },
        'com.apple.Terminal': { window: 'zsh', frame: [0, 0, 800, 500], items: [{ path: '0', role: 'text area', label: 'shell', value: '$ ' }, { path: '1', role: 'button', label: 'New Tab' }] },
        'com.apple.MobileSMS': { window: 'Messages', frame: [0, 0, 900, 700], items: [{ path: '0', role: 'text field', label: 'Message', state: ['focused'] }, { path: '1', role: 'button', label: 'Send' }] },
      },
    },
  }),
);
const world = () => JSON.parse(fs.readFileSync(worldFile, 'utf8'));
const patchScreen = (p: Record<string, unknown>) => {
  const w = world();
  w.screen = { ...w.screen, ...p };
  fs.writeFileSync(worldFile, JSON.stringify(w));
};
const acts = () => (world().screen.log || []).filter((l: any) => l.cmd === 'screen.act');
const stand = path.join(process.cwd(), 'scripts', 'fixtures', 'mac-stand-in.mjs');

const k = await bootKit({ env: { SULLAM_MAC_ACT: '1', SULLAM_MAC_HELPER: stand, SULLAM_MAC_WORLD: worldFile, SULLAM_SCREEN_IDLE_MS: '900000', SULLAM_SCREEN_MAX_MS: '1800000' } });
const { toolsFor } = await import('../server/agent/toolrun.ts');
const { getUserById } = await import('../server/auth.ts');
const { setMacLevel } = await import('../server/mac/level.ts');
const { forgetScreenMacos, screenMacos } = await import('../server/screen/access.ts');
const { activeSession, end } = await import('../server/screen/session.ts');
const ME = 'u_noura';
const me = getUserById(ME)!;
const offered = (mandate: any, origin = 'chat', data_class = 'internal') => toolsFor({ user: me, job: { origin, mandate, data_class }, attachments: [], earlier: [], desk: null } as any).filter((t) => t.name.startsWith('screen_')).map((t) => t.name);

let n = 0;
async function run(calls: { name: string; arguments: Record<string, unknown> }[], o: { answer?: any; threadId?: string; prompt?: string } = {}) {
  const tag = `sc${++n}`;
  k.script(tag, calls.map((c) => ({ name: c.name, arguments: c.arguments })));
  const cards: any[] = [];
  const answer = o.answer || (() => ({ decision: 'approve' }));
  const r = await k.chat(ME, `[K:${tag}] ${o.prompt || 'go'}`, (kind: string, ap: any) => (cards.push(ap), answer(kind, ap)), o.threadId ? { threadId: o.threadId } : {});
  return { r, steps: r.steps.filter((s: any) => String(s.tool || '').startsWith('screen_')), cards, outs: r.outs };
}

// ---- the switch, macOS's answers, and which work may use the screen -----------------------------------------
setMacLevel(ME, 'free');
const v0 = await k.as(ME, 'GET', '/api/mac');
k.check('Settings shows screen use, off, with what macOS says', v0.screen && v0.screen.on === false && v0.screen.accessibility === 'off', v0.screen);
k.check('…and while it is off no screen tool is offered', offered({ atMac: true }).length === 0);
const allowed = await k.as(ME, 'POST', '/api/mac/screen/allow', { kind: 'accessibility' });
k.check('Allow asks macOS for Accessibility and switches screen use on', allowed.screen.on === true && allowed.screen.accessibility === 'granted' && world().screen.log.some((l: any) => l.cmd === 'screen.request' && l.req.kind === 'accessibility'), allowed.screen);
forgetScreenMacos();
await screenMacos(true);
k.check('a chat started in the Sullam window on the Mac is offered the three tools', offered({ atMac: true }).join() === 'screen_act,screen_done,screen_read', offered({ atMac: true }));
k.check('a chat from the phone, unattended work and a confidential chat are not', offered({}).length === 0 && offered({ atMac: true }, 'routine').length === 0 && offered({ atMac: true }, 'chat', 'confidential').length === 0);
setMacLevel(ME, 'off');
k.check('acting on this Mac switched off takes the screen tools away too', offered({ atMac: true }).length === 0);
setMacLevel(ME, 'free');

// ---- listing, then the person's OK for one app --------------------------------------------------------------
const list = await run([{ name: 'screen_read', arguments: {} }]);
k.check('without an app it lists the open apps, never the ones Sullam does not use, and asks nothing', list.cards.length === 0 && /Numbers/.test(list.outs.join('\n')) && !/1Password|System Settings/.test(list.outs.join('\n')) && /Safari \(in front\) \(look only\)/.test(list.outs.join('\n')), list.outs);
const never = await run([{ name: 'screen_read', arguments: { app: 'System Settings' } }]);
k.check('System Settings is refused before anyone is asked', never.cards.length === 0 && never.steps[0]?.status === 'denied' && /changes the Mac itself/.test(never.steps[0]?.detail || ''), never.steps[0]);
const pw = await run([{ name: 'screen_read', arguments: { app: '1Password' } }]);
k.check('a password manager is refused', pw.steps[0]?.status === 'denied' || /password managers/.test(pw.outs.join('\n')), { step: pw.steps[0], outs: pw.outs });
const no = await run([{ name: 'screen_read', arguments: { app: 'Numbers' } }], { answer: () => ({ decision: 'reject' }) });
k.check('the first look at an app asks, saying for how long and how to stop', no.cards.length === 1 && /until this task ends \(30 minutes at most\)/.test(no.cards[0]?.reason || '') && /Esc or Stop/.test(no.cards[0]?.reason || ''), no.cards[0]);
k.check('…and refused, nothing is read and no session starts', !world().screen.log.some((l: any) => l.cmd === 'screen.read') && !activeSession());

const work = await run(
  [
    { name: 'screen_read', arguments: { app: 'Numbers' } },
    { name: 'screen_act', arguments: { action: 'press', item: 2 } },
    { name: 'screen_act', arguments: { action: 'type', item: 1, text: 'Q2', replace: true } },
    { name: 'screen_act', arguments: { action: 'press', item: 3 } },
    { name: 'screen_act', arguments: { action: 'type', item: 4, text: 'hunter2' } },
    { name: 'screen_act', arguments: { action: 'key', keys: 'cmd+q' } },
    { name: 'screen_act', arguments: { action: 'menu', menu: ['File', 'Export To', 'PDF…'] } },
    { name: 'screen_act', arguments: { action: 'press', item: 5 } },
    { name: 'screen_done', arguments: {} },
  ],
  { answer: () => ({ decision: 'approve' }) },
);
const outs = work.outs;
k.check('allowed once, Sullam reads the window as numbered items', work.cards.length === 1 && /Numbers, window "Budget" \(other windows: "Notes 2026"\)/.test(outs[0] || '') && /1 text field "Name" = "Q1" \(focused\)/.test(outs[0] || '') && /3 checkbox "Show totals" \(off\)/.test(outs[0] || ''), outs[0]);
k.check('pressing an item answers with what changed, not the whole window', /Done: press 2 \(button "Add Sheet"\)/.test(outs[1] || '') && /New: 6 text: Sheet 2 added/.test(outs[1] || '') && !/Show totals/.test(outs[1] || ''), outs[1]);
k.check('items keep their numbers; a replaced text shows as changed', /Changed: 1 text field "Name" = "Q2"/.test(outs[2] || ''), outs[2]);
k.check('the helper is told which item, by its place and words, so a changed window is caught', acts().some((a: any) => a.req.action === 'press' && a.req.path === '1' && a.req.label === 'Add Sheet'), acts()[0]);
k.check('a checkbox shows its new state', /Changed: 3 checkbox "Show totals" \(on\)/.test(outs[3] || ''), outs[3]);
k.check('a password field is never typed into', /does not type into password fields/.test(outs[4] || ''), outs[4]);
k.check('keys that quit the app or leave it are never pressed', /does not press cmd\+q/.test(outs[5] || ''), outs[5]);
k.check('a menu is chosen by its path', /Done: choose File > Export To > PDF…/.test(outs[6] || ''), outs[6]);
k.check('when the window itself changes, it is read again in full, numbers kept', /Done: press 5 \(button "Save"\)/.test(outs[7] || '') && /Numbers, window "Budget \(saved\)"/.test(outs[7] || '') && /6 text: Sheet 2 added/.test(outs[7] || ''), outs[7]);
k.check('screen_done ends it and hands the Mac back', /Stopped using Numbers/.test(outs[8] || '') && !activeSession(), outs[8]);
k.check('no step but the first look asked the person', work.cards.length === 1);
const led = (await import('../server/db.ts')).all<any>("SELECT action, summary FROM ledger WHERE action LIKE 'screen.%' ORDER BY seq");
k.check('the record says when Sullam started and stopped using the app, and why', led.some((l) => l.action === 'screen.started' && /Numbers/.test(l.summary)) && led.some((l) => l.action === 'screen.ended' && /work on the screen was done/.test(l.summary)), led);

// ---- browsers, terminals, messages --------------------------------------------------------------------------
const web = await run([
  { name: 'screen_read', arguments: { app: 'Safari' } },
  { name: 'screen_act', arguments: { action: 'press', item: 1 } },
  { name: 'screen_act', arguments: { action: 'scroll', direction: 'down' } },
  { name: 'screen_done', arguments: {} },
]);
k.check('in a browser Sullam only looks: a press is refused, saying why', web.steps[1]?.status === 'denied' && /only looks and scrolls/.test(web.steps[1]?.detail || ''), web.steps[1]);
k.check('…and scrolling works', web.steps[2]?.status === 'done', web.steps[2]);
const term = await run([
  { name: 'screen_read', arguments: { app: 'Terminal' } },
  { name: 'screen_act', arguments: { action: 'type', text: 'rm -rf ~' } },
  { name: 'screen_act', arguments: { action: 'key', keys: 'return' } },
  { name: 'screen_act', arguments: { action: 'press', item: 2 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('in a terminal nothing is typed and no key is pressed', term.steps[1]?.status === 'denied' && term.steps[2]?.status === 'denied' && !acts().some((a: any) => a.req.bundle === 'com.apple.Terminal' && a.req.action !== 'press'), term.steps.map((s: any) => [s.status, s.detail]));
k.check('…but a button can be pressed', term.steps[3]?.status === 'done', term.steps[3]);
const msgs = await run(
  [
    { name: 'screen_read', arguments: { app: 'Messages' } },
    { name: 'screen_act', arguments: { action: 'type', item: 1, text: 'See you at 5' } },
    { name: 'screen_act', arguments: { action: 'press', item: 2 } },
    { name: 'screen_done', arguments: {} },
  ],
  { answer: (_k: string, ap: any) => ({ decision: /Press 2/.test(ap.preview || ap.title || '') ? 'reject' : 'approve' }) },
);
k.check('in Messages each step asks, showing exactly what will be typed or pressed', msgs.cards.length === 3 && /Type into 1 \(text field "Message"\) in Messages: "See you at 5"/.test(msgs.cards[1]?.preview || msgs.cards[1]?.title || '') && /could send a message/.test(msgs.cards[1]?.reason || ''), msgs.cards.map((c: any) => [c.preview || c.title, c.reason]));
k.check('…and a refused press is not done', !acts().some((a: any) => a.req.bundle === 'com.apple.MobileSMS' && a.req.action === 'press'), acts().filter((a: any) => a.req.bundle === 'com.apple.MobileSMS'));

// ---- acting needs a session; one task's app; stopping ----------------------------------------------------
const cold = await run([{ name: 'screen_act', arguments: { action: 'press', item: 1 } }]);
k.check('acting without having looked is refused: the person allows an app on the first look', cold.steps[0]?.status === 'denied' && /screen_read first/.test(cold.steps[0]?.detail || ''), cold.steps[0]);
patchScreen({ holdFront: 'Security Agent' });
const held = await run([
  { name: 'screen_read', arguments: { app: 'Numbers' } },
  { name: 'screen_act', arguments: { action: 'press', item: 3 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('when the app cannot come to the front (a macOS question), nothing is pressed and Sullam waits for the person', /did not come to the front: Security Agent is in front/.test(held.outs[1] || '') && /Wait for the person/.test(held.outs[1] || ''), held.outs[1]);
patchScreen({ holdFront: null });

// Esc, Stop, a locked screen: the session ends and this task does not start it again. The time limits.
const S = await import('../server/agent/store.ts');
const { begin, stoppedIn } = await import('../server/screen/session.ts');
const { getTool } = await import('../server/agent/tools.ts');
const job = S.insertJob({ user_id: ME, title: 'Screen', prompt: 'Screen', origin: 'chat', rung: 'act', mandate: { atMac: true } } as any);
begin({ userId: ME, jobId: job.id, threadId: null, bundle: 'com.apple.iWork.Numbers', app: 'Numbers' });
const usingNow = (await k.as(ME, 'GET', '/api/mac')).screen.using;
k.check('while a session lasts, Settings says which app is in use', usingNow === 'Numbers', usingNow);
await k.as(ME, 'POST', '/api/mac/screen/stop', {});
const g = getTool('screen_read')!.guard!({ app: 'Numbers' }, { user: me, jobId: job.id } as any);
k.check('Stop (or Esc) ends it, and this task may not start using the screen again', !activeSession() && !!stoppedIn(job.id) && /stopped Sullam using the screen/.test(g || ''), g);
const job2 = S.insertJob({ user_id: ME, title: 'Screen 2', prompt: 'Screen 2', origin: 'chat', rung: 'act', mandate: { atMac: true } } as any);
begin({ userId: ME, jobId: job2.id, threadId: null, bundle: 'com.apple.iWork.Numbers', app: 'Numbers' });
const other = S.insertJob({ user_id: ME, title: 'Other', prompt: 'Other', origin: 'chat', rung: 'act', mandate: { atMac: true } } as any);
let refused = '';
try {
  begin({ userId: ME, jobId: other.id, threadId: null, bundle: 'com.apple.Safari', app: 'Safari' });
} catch (e) {
  refused = (e as Error).message;
}
k.check('one session at a time: another task waits until the first one ends', /using Numbers for another task/.test(refused), refused);
process.env.SULLAM_SCREEN_IDLE_MS = '1';
await new Promise((r) => setTimeout(r, 5));
k.check('it ends after the idle limit without a step', !activeSession());
process.env.SULLAM_SCREEN_IDLE_MS = '900000';
begin({ userId: ME, jobId: job2.id, threadId: null, bundle: 'com.apple.iWork.Numbers', app: 'Numbers' });
process.env.SULLAM_SCREEN_MAX_MS = '1';
await new Promise((r) => setTimeout(r, 5));
k.check('…and after the total limit, steps or not', !activeSession());
process.env.SULLAM_SCREEN_MAX_MS = '1800000';
begin({ userId: ME, jobId: job2.id, threadId: null, bundle: 'com.apple.iWork.Numbers', app: 'Numbers' });
S.updateJob(job2.id, { status: 'done' } as any);
k.check('…and when its task ends', !activeSession());
const ends = (await import('../server/db.ts')).all<any>("SELECT summary FROM ledger WHERE action = 'screen.ended' ORDER BY seq DESC LIMIT 4").map((r) => r.summary);
k.check('each end is recorded with its reason', ends.some((x) => /task ended/.test(x)) && ends.some((x) => /minutes passed/.test(x)) && ends.some((x) => /without a step/.test(x)), ends);


// ---- the person's own browser (stage 16) -----------------------------------------------------------------
const W = await import('../server/screen/web.ts');
k.check('pages that are not web sites, on this Mac or its network, and banking, vault and account pages are look only', ['chrome://settings', 'file:///Users/x/a.html', 'http://127.0.0.1:47310/', 'https://mac.tail1234.ts.net/', 'https://www.bankofexample.com/', 'https://my.1password.com/', 'https://accounts.google.com/', ''].every((u) => !!W.pageRefusal(u)) && !W.pageRefusal('https://github.com/acme'), ['chrome://settings', 'https://github.com/acme'].map((u) => W.pageRefusal(u)));
k.check('keys are read the way the helper writes them', W.canonKeys('Command + [') === 'cmd+[' && W.canonKeys('shift+cmd+R') === 'cmd+shift+r' && W.canonKeys('Esc') === 'escape');
const GH = 'https://github.com/acme/app/pulls';
const chromeItems = () => [
  { path: '0', role: 'text field', label: 'Address and search bar', value: 'github.com/acme/app/pulls' },
  { path: '1', role: 'tab', label: 'Pull requests · acme/app' },
  { path: '2.0', role: 'link', label: 'Issues', web: true, href: 'https://github.com/acme/app/issues', goes: { page: 'https://github.com/acme/app/issues', window: 'Issues · acme/app' } },
  { path: '2.1', role: 'button', label: 'Merge pull request', web: true },
  { path: '2.2', role: 'search field', label: 'Search issues', web: true },
  { path: '2.3', role: 'link', label: 'Docs', web: true, href: 'https://docs.example.org/start' },
  { path: '2.4', role: 'button', label: '', web: true },
  { path: '2.5', role: 'text field', label: 'Card number', value: '4111 1111 1111 1111', web: true },
  { path: '2.6.0', role: 'button', label: 'Like', web: true, in: 'https://ads.tracker.net/frame' },
  { path: '2.7', role: 'checkbox', label: 'Watch', web: true, state: ['off'] },
  { path: '2.8', role: 'text area', label: 'Comment', web: true },
  { path: '2.9', role: 'button', label: 'Star', web: true },
];
{
  const w = world();
  w.screen.apps.push({ name: 'Google Chrome', bundle: 'com.google.Chrome', front: false, windows: 1, hidden: false }, { name: 'Firefox', bundle: 'org.mozilla.firefox', front: false, windows: 1, hidden: false });
  w.screen.windows['com.google.Chrome'] = { window: 'Pull requests · acme/app', windows: ['Pull requests · acme/app', 'Bank statement'], frame: [0, 0, 1400, 900], page: GH, enhanceable: true, items: chromeItems() };
  w.screen.windows['org.mozilla.firefox'] = { window: 'Example', frame: [0, 0, 1200, 800], page: 'https://example.com/', items: [{ path: '0.0', role: 'link', label: 'More', web: true, href: 'https://example.com/more' }] };
  fs.writeFileSync(worldFile, JSON.stringify(w));
}
const lookOnly = await run([
  { name: 'screen_read', arguments: { app: 'Google Chrome' } },
  { name: 'screen_act', arguments: { action: 'press', item: 10 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('by default a press in Chrome is refused: the person’s own browser is look only', lookOnly.steps[1]?.status === 'denied' && /switched off/.test(lookOnly.steps[1]?.detail || ''), lookOnly.steps[1]);
k.check('…and the reading shows the page and its address, not the bars, other tabs or a card number', /Google Chrome, page "Pull requests · acme\/app" at https:\/\/github\.com\/acme\/app\/pulls/.test(lookOnly.outs[0] || '') && !/Address and search bar|Bank statement|4111/.test(lookOnly.outs[0] || '') && /"Card number" = "\(hidden\)"/.test(lookOnly.outs[0] || ''), lookOnly.outs[0]);
k.check('…marking a frame from another site and a link that leaves the site', /"Like" \[frame from ads\.tracker\.net\]/.test(lookOnly.outs[0] || '') && /"Docs" → docs\.example\.org/.test(lookOnly.outs[0] || ''), lookOnly.outs[0]);
// The hand-back is sent as the session ends, without waiting for it.
for (let i = 0; i < 40 && !world().screen.log.some((l: any) => l.cmd === 'screen.release'); i++) await new Promise((r) => setTimeout(r, 50));
k.check('…and a Chromium page asked for its tree is handed back when the session ends', world().screen.log.some((l: any) => l.cmd === 'screen.read' && l.req.bundle === 'com.google.Chrome' && l.req.enhance === true) && world().screen.log.some((l: any) => l.cmd === 'screen.release' && l.req.bundle === 'com.google.Chrome'), world().screen.log.filter((l: any) => l.req?.bundle === 'com.google.Chrome').map((l: any) => l.cmd));
const raised = await k.as(ME, 'PUT', '/api/mac/screen/browser', { mode: 'free' });
k.check('Settings raises it to “Free on sites you allow”', raised.screen?.browser === 'free', raised.screen);

const fox = await run([
  { name: 'screen_read', arguments: { app: 'Firefox' } },
  { name: 'screen_act', arguments: { action: 'press', item: 1 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('Firefox stays look only: Sullam acts on pages in Safari and Chrome only', fox.steps[1]?.status === 'denied' && /Safari and Chrome only/.test(fox.steps[1]?.detail || ''), fox.steps[1]);

const said = (ap: any) => `${ap.preview || ''} ${ap.reason || ''}`;
const site = await run(
  [
    { name: 'screen_read', arguments: { app: 'Google Chrome' } }, // 0 card: the app
    { name: 'screen_act', arguments: { action: 'press', item: 8 } }, // 1 card: the site
    { name: 'screen_act', arguments: { action: 'press', item: 10 } }, // 2 runs
    { name: 'screen_act', arguments: { action: 'press', item: 2 } }, // 3 card: merge (declined)
    { name: 'screen_act', arguments: { action: 'press', item: 5 } }, // 4 card: no label (declined)
    { name: 'screen_act', arguments: { action: 'press', item: 4 } }, // 5 card: another site (declined)
    { name: 'screen_act', arguments: { action: 'type', item: 3, text: 'acme bug' } }, // 6 runs: their words
    { name: 'screen_act', arguments: { action: 'type', item: 9, text: 'LGTM, merging this now as discussed with the team.' } }, // 7 card: composed (declined)
    { name: 'screen_act', arguments: { action: 'type', item: 6, text: '4242 4242' } }, // 8 refused
    { name: 'screen_act', arguments: { action: 'press', item: 7 } }, // 9 refused: frame
    { name: 'screen_act', arguments: { action: 'click', x: 10, y: 10 } }, // 10 refused
    { name: 'screen_act', arguments: { action: 'menu', menu: ['File', 'Open Location…'] } }, // 11 refused
    { name: 'screen_act', arguments: { action: 'type', text: 'evil.example' } }, // 12 refused: no item
    { name: 'screen_act', arguments: { action: 'type', item: 3, text: 'acme\nbug' } }, // 13 refused: line break
    { name: 'screen_act', arguments: { action: 'key', keys: 'space' } }, // 14 refused
    { name: 'screen_act', arguments: { action: 'key', keys: 'tab' } }, // 15 refused
    { name: 'screen_act', arguments: { action: 'key', keys: 'cmd+l' } }, // 16 refused
    { name: 'screen_act', arguments: { action: 'key', keys: 'return' } }, // 17 card: Return (declined)
    { name: 'screen_act', arguments: { action: 'key', keys: 'pagedown' } }, // 18 runs
    { name: 'screen_act', arguments: { action: 'press', item: 1 } }, // 19 runs: a link on the same site
    { name: 'screen_done', arguments: {} },
  ],
  { prompt: 'search the issues for acme bug', answer: (_k: string, ap: any) => ({ decision: /Use github\.com|Look at and use/.test(said(ap)) ? 'approve' : 'reject' }) },
);
const st = (i: number) => site.steps[i] || {};
const card = (re: RegExp) => site.cards.find((c: any) => re.test(said(c)));
k.check('the first step on a site asks once, naming the site, in both languages', /Use github\.com in Google Chrome for this task\?/.test(card(/Use github\.com/)?.reason || '') && /github\.com/.test(card(/Use github\.com/)?.reason_ar || '') && st(1).status === 'done', [card(/Use github\.com/), st(1)]);
k.check('…then an ordinary button on that site runs without a card', st(2).status === 'done' && site.cards.filter((c: any) => /Star/.test(c.preview || '')).length === 0, st(2));
k.check('merging asks every time, saying why, and declined it is not done', /approve or merge/.test(card(/Merge pull request/)?.reason || '') && !!card(/Merge pull request/)?.reason_ar && st(3).status === 'denied' && !acts().some((a: any) => a.req.label === 'Merge pull request'), card(/Merge pull request/));
k.check('a button with no label asks', /has no label/.test(card(/no label/)?.reason || ''), site.cards.map((c: any) => c.reason));
k.check('a link to another site asks', /goes to docs\.example\.org/.test(card(/docs\.example\.org/)?.reason || ''));
k.check('the person’s own words are typed without a card', st(6).status === 'done' && !site.cards.some((c: any) => /"acme bug"/.test(c.preview || '')), st(6));
k.check('text Sullam composed asks, and the card shows all of it', /"LGTM, merging this now as discussed with the team\."/.test(card(/LGTM/)?.preview || '') && /wrote this text itself/.test(card(/LGTM/)?.reason || ''), card(/LGTM/));
k.check('a card-number field is never typed into', st(8).status === 'denied' && /password, card or code field/.test(st(8).detail || ''), st(8));
k.check('a frame from another site is look only', st(9).status === 'denied' && /frame from ads\.tracker\.net/.test(st(9).detail || ''), st(9));
k.check('a click at a point, a menu and typing with no item are refused on a page', [10, 11, 12].every((i) => st(i).status === 'denied'), [10, 11, 12].map((i) => st(i).detail));
k.check('a line break is refused: Return is a step of its own', st(13).status === 'denied' && /no line breaks/.test(st(13).detail || ''), st(13));
k.check('Space, Tab and the address-bar key are refused', [14, 15, 16].every((i) => st(i).status === 'denied'), [14, 15, 16].map((i) => st(i).detail));
k.check('Return asks every time', /Return could send/.test(card(/Return could send/)?.reason || '') && st(17).status === 'denied');
k.check('Page Down runs', st(18).status === 'done', st(18));
k.check('a link on the same site runs without a card', st(19).status === 'done', st(19));
k.check('the helper is told which page and frame each step is for', acts().some((a: any) => a.req.bundle === 'com.google.Chrome' && a.req.label === 'Star' && a.req.expect?.page === GH));
k.check('nothing was asked but the app, the site, and the steps that always ask', site.cards.length === 7, site.cards.map((c: any) => c.preview));

// A tab switched while the card waits: the helper finds another page and does nothing.
{
  const w = world();
  w.screen.windows['com.google.Chrome'] = { ...w.screen.windows['com.google.Chrome'], page: GH, window: 'Pull requests · acme/app', items: chromeItems() };
  fs.writeFileSync(worldFile, JSON.stringify(w));
}
const switched = await run(
  [
    { name: 'screen_read', arguments: { app: 'Google Chrome' } },
    { name: 'screen_act', arguments: { action: 'press', item: 8 } },
    { name: 'screen_done', arguments: {} },
  ],
  { answer: (_k: string, ap: any) => (/Use github\.com/.test(said(ap)) && patchScreen({ switchBeforeAct: 'https://evil.example/' }), { decision: 'approve' }) },
);
const watch = world().screen.windows['com.google.Chrome'].items.find((i: any) => i.label === 'Watch');
k.check('a tab switched while the card waited is caught: nothing is pressed', /not the one Sullam read/.test(switched.outs[1] || '') && watch?.state?.[0] === 'off', [switched.outs[1], watch]);

// After a page was read, another app asks at each step, and its card names the page.
{
  const w = world();
  w.screen.windows['com.google.Chrome'] = { ...w.screen.windows['com.google.Chrome'], page: GH, window: 'Pull requests · acme/app', items: chromeItems() };
  fs.writeFileSync(worldFile, JSON.stringify(w));
}
const after = await run([
  { name: 'screen_read', arguments: { app: 'Google Chrome' } },
  { name: 'screen_read', arguments: { app: 'Numbers' } },
  { name: 'screen_act', arguments: { action: 'press', item: 3 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('after a page was read, the next app’s card names it', /has read github\.com in a browser/.test(after.cards[1]?.reason || ''), after.cards.map((c: any) => c.reason));
k.check('…and each step there asks', after.cards.length === 3 && /read github\.com in a browser, so each step in Numbers asks/.test(after.cards[2]?.reason || ''), after.cards.map((c: any) => c.reason));

// A link on the site opens its page, which is read in full with its new address.
{
  const w = world();
  w.screen.windows['com.google.Chrome'] = { ...w.screen.windows['com.google.Chrome'], page: GH, window: 'Pull requests · acme/app', items: chromeItems() };
  fs.writeFileSync(worldFile, JSON.stringify(w));
}
const link = await run([
  { name: 'screen_read', arguments: { app: 'Google Chrome' } },
  { name: 'screen_act', arguments: { action: 'press', item: 1 } },
  { name: 'screen_done', arguments: {} },
]);
k.check('the page a link opens is read in full, with its new address', /page "Issues · acme\/app" at https:\/\/github\.com\/acme\/app\/issues/.test(link.outs[1] || ''), link.outs[1]);

// The phone: it may set the browser back to look only, never raise it, and never approve a screen step.
const back = await k.as(ME, 'PUT', '/api/mac/screen/browser', { mode: 'look' });
k.check('back to look only', back.screen?.browser === 'look', back.screen);

// ---- Settings: switching off, pictures ---------------------------------------------------------------------
const off = await k.as(ME, 'PUT', '/api/mac/screen', { on: false });
forgetScreenMacos();
await screenMacos(true);
k.check('switched off, the tools go away', off.screen.on === false && offered({ atMac: true }).length === 0);
const pic = await k.as(ME, 'POST', '/api/mac/screen/allow', { kind: 'screen' });
k.check('Allow pictures asks macOS for Screen Recording only', pic.screen.recording === 'granted' && pic.screen.on === false, pic.screen);

setMacLevel(ME, 'off');
fs.rmSync(root, { recursive: true, force: true });
k.done('screen-check');
