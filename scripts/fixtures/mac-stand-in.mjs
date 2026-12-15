// A stand-in for the Mac helper (desktop/bin/sullam-mac) and for /usr/bin/osascript, for checks (stage 11).
// It keeps a small pretend calendar, reminders, contacts and notes in a JSON file (SULLAM_MAC_WORLD) and
// logs every call there, so a check can say what Sullam asked for. Nothing on the real Mac is touched.
//   as the helper:    node mac-stand-in.mjs <command>       (request JSON on stdin)
//   as osascript:     node mac-stand-in.mjs - <args…>       (the script on stdin; its first line names it)
import fs from 'node:fs';

const file = process.env.SULLAM_MAC_WORLD;
const world = JSON.parse(fs.readFileSync(file, 'utf8'));
world.log ||= [];
const input = fs.readFileSync(0, 'utf8');
// Written beside the file, then renamed over it: another call reading the world meanwhile sees the old
// file or the new one, never a half-written or empty one.
const save = () => {
  const next = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(next, JSON.stringify(world, null, 2));
  fs.renameSync(next, file);
};
const reply = (obj, code = 0) => {
  save();
  process.stdout.write(JSON.stringify(obj) + '\n');
  process.exit(code);
};
const fail = (code, exit, kind, message) => reply({ ok: false, code, kind, message }, exit);
const EXIT = { not_determined: 10, denied: 11, restricted: 12, write_only: 13 };

const argv = process.argv.slice(2);
if (argv[0] === '-') {
  // ---- osascript -------------------------------------------------------------------------------------
  const name = (input.match(/^-- sullam:([\w.]+)/) || [])[1] || '?';
  const args = argv.slice(1);
  world.log.push({ osa: name, args, script: input });
  if (world.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, world.slow);
  if (world.notesDenied) {
    save();
    process.stderr.write('execution error: Not authorized to send Apple events to Notes. (-1743)\n');
    process.exit(1);
  }
  const notes = (world.notes ||= []);
  const flat = (s) => String(s).replace(/[\t\n\r]+/g, ' ');
  const out = (s) => {
    save();
    process.stdout.write(s + '\n');
    process.exit(0);
  };
  const find = (id) => notes.find((n) => n.id === id) || (save(), process.stderr.write("Can't get note id. (-1728)\n"), process.exit(1));
  if (name.startsWith('mail.')) {
    if (world.mailDenied) {
      save();
      process.stderr.write('execution error: Not authorized to send Apple events to Mail. (-1743)\n');
      process.exit(1);
    }
    const mail = (world.mail ||= { running: true, accounts: [], messages: [], sent: [] });
    const key = (m) => [m.account, m.box, String(m.id)];
    const findM = (acc, box, id) => mail.messages.find((m) => m.account === acc && m.box === box && String(m.id) === String(id)) || (save(), process.stderr.write("Can't get message. (-1728)\n"), process.exit(1));
    const split = (t) => (t ? t.split(',') : []);
    switch (name) {
      case 'mail.running':
        out(String(!!mail.running));
      case 'mail.accounts':
        out(mail.accounts.map((a) => `${a.name}\t${a.address || ''}`).join('\n'));
      case 'mail.headers': {
        const [acc, n, box] = [args[0], Number(args[1]), args[2]];
        const rowsOut = [];
        for (const a of mail.accounts) {
          if (acc && a.name !== acc) continue;
          const inBox = mail.messages.filter((m) => m.account === a.name && (box ? m.box === box : m.box === a.inbox)).sort((x, y) => y.date - x.date).slice(0, n);
          for (const m of inBox) rowsOut.push(`${a.name}\t${m.box}\t${m.id}\t${flat(m.subject)}\t${flat(m.from)}\t${m.date}\t${!m.unread}\t${!!m.flagged}`);
        }
        out(rowsOut.join('\n'));
      }
      case 'mail.read': {
        const m = findM(args[0], args[1], args[2]);
        out(`${flat(m.subject)}\t${flat(m.from)}\t${m.date}\t${(m.to || []).join(', ')}\t${(m.cc || []).join(', ')}\t${(m.attachments || []).join(', ')}\n---\n${m.text}`);
      }
      case 'mail.compose':
        mail.sent.push({ mode: args[6], to: split(args[0]), cc: split(args[1]), bcc: split(args[2]), subject: args[3], body: args[4], from: args[5] });
        out(args[6] === 'send' ? 'sent' : 'draft');
      case 'mail.reply': {
        const m = findM(args[0], args[1], args[2]);
        mail.sent.push({ mode: args[5], replyTo: key(m), all: args[4] === 'all', body: args[3] });
        out(args[5] === 'send' ? 'sent' : 'draft');
      }
      case 'mail.change': {
        const [act, dest] = args;
        let n = 0;
        for (let i = 2; i + 2 < args.length + 1; i += 3) {
          const m = findM(args[i], args[i + 1], args[i + 2]);
          if (act === 'read') m.unread = false;
          if (act === 'unread') m.unread = true;
          if (act === 'flag') m.flagged = true;
          if (act === 'unflag') m.flagged = false;
          if (act === 'archive') m.box = 'Archive';
          if (act === 'move') m.box = dest;
          n++;
        }
        out(String(n));
      }
      case 'mail.unread':
        out(String(mail.messages.filter((m) => m.unread).length));
    }
  }
  switch (name) {
    case 'notes.probe':
      out(String(notes.length));
    case 'notes.search': {
      const q = args[0];
      const hits = notes.filter((n) => !q || n.title.includes(q) || n.text.includes(q));
      out(hits.map((n) => `${n.id}\t${flat(n.title)}\t${n.modified}`).join('\n'));
    }
    case 'notes.snippets':
      out(args.map((id) => `${id}\t${flat(find(id).text.slice(0, 240))}`).join('\n'));
    case 'notes.read': {
      const n = find(args[0]);
      out(`${flat(n.title)}\t${flat(n.folder)}\t${n.modified}\t${(n.attachments || []).join(', ')}\n---\n${n.text}`);
    }
    case 'notes.create': {
      const id = `x-coredata://note/p${notes.length + 100}`;
      notes.push({ id, title: args[0], body: args[1], text: args[1].replace(/<[^>]+>/g, '\n').trim(), folder: args[2] || 'Notes', modified: Math.floor(Date.now() / 1000), attachments: [] });
      out(id);
    }
    case 'notes.body': {
      const n = find(args[0]);
      out(`${(n.attachments || []).length}\n${n.body || ''}`);
    }
    case 'notes.setbody': {
      const n = find(args[0]);
      n.body = args[1];
      out('ok');
    }
    case 'notes.remove': {
      world.notes = notes.filter((n) => n.id !== args[0]);
      out('ok');
    }
    default:
      save();
      process.stderr.write(`unknown script ${name}\n`);
      process.exit(1);
  }
}

// ---- the helper ----------------------------------------------------------------------------------------
const cmd = argv[0] || 'version';
const req = input.trim() ? JSON.parse(input) : {};
world.log.push({ cmd, req });
if (world.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, world.slow);
const status = (world.status ||= { calendar: 'not_determined', reminders: 'not_determined', contacts: 'not_determined' });
const need = (kind) => {
  if (status[kind] !== 'granted') fail(status[kind], EXIT[status[kind]] || 11, kind, 'Not allowed.');
};
const iso = (s) => new Date(s).toISOString();
let seq = (world.seq ||= 100);
const nextId = (p) => `${p}${(world.seq = ++seq)}`;

switch (cmd) {
  case 'version':
    reply({ ok: true, data: { version: 1 } });
  case 'status':
    reply({ ok: true, data: status });
  case 'request':
    if (status[req.kind] === 'not_determined') status[req.kind] = world.answer || 'granted';
    reply({ ok: true, data: status });
  case 'calendar.list':
    need('calendar');
    reply({ ok: true, data: { calendars: world.calendars || [] } });
  case 'calendar.events': {
    need('calendar');
    const from = new Date(req.from).getTime();
    const to = new Date(req.to).getTime();
    let ev = (world.events || []).filter((e) => new Date(e.end).getTime() > from && new Date(e.start).getTime() < to);
    if (req.query) ev = ev.filter((e) => (e.title + (e.location || '') + (e.notes || '')).toLowerCase().includes(String(req.query).toLowerCase()));
    if (req.calendars) ev = ev.filter((e) => req.calendars.includes(e.calendar));
    ev.sort((a, b) => a.start.localeCompare(b.start));
    reply({ ok: true, data: { events: ev.slice(0, req.limit || 50), total: ev.length } });
  }
  case 'calendar.add': {
    need('calendar');
    const start = new Date(req.start);
    const e = { id: nextId('ev'), uid: nextId('uid-'), title: req.title, start: iso(start), end: req.end ? iso(req.end) : new Date(start.getTime() + (req.minutes || 60) * 60000).toISOString(), allDay: !!req.allDay, calendar: req.calendar || 'Home', repeats: !!req.repeat, others: 0, location: req.location, notes: req.notes };
    (world.events ||= []).push(e);
    reply({ ok: true, data: { event: e } });
  }
  case 'calendar.change': {
    need('calendar');
    const e = (world.events || []).find((x) => x.id === req.id);
    if (!e) fail('not_found', 20, 'calendar', 'That event was not found.');
    if (e.others) fail('read_only', 21, 'calendar', 'This event has other people invited; change it in Calendar.');
    const before = { ...e };
    const s = req.set || {};
    if (s.title !== undefined) e.title = s.title;
    if (s.start) {
      const len = new Date(e.end) - new Date(e.start);
      e.start = iso(s.start);
      e.end = new Date(new Date(e.start).getTime() + len).toISOString();
    }
    if (s.end) e.end = iso(s.end);
    if (s.location !== undefined) e.location = s.location;
    reply({ ok: true, data: { before, event: e } });
  }
  case 'calendar.remove': {
    need('calendar');
    const e = (world.events || []).find((x) => x.id === req.id || (req.uid && x.uid === req.uid));
    if (!e) fail('not_found', 20, 'calendar', 'That event was not found.');
    if (e.others) fail('read_only', 21, 'calendar', 'This event has other people invited; remove it in Calendar.');
    world.events = world.events.filter((x) => x !== e);
    reply({ ok: true, data: { before: e } });
  }
  case 'reminders.lists':
    need('reminders');
    reply({ ok: true, data: { lists: world.lists || [] } });
  case 'reminders.list': {
    need('reminders');
    let r = world.reminders || [];
    if (req.show === 'done') r = r.filter((x) => x.done);
    else if (req.show === 'open') r = r.filter((x) => !x.done);
    else r = r.filter((x) => !x.done && x.due && new Date(x.due) < new Date(req.dueBefore || Date.now() + 2 * 86400000));
    reply({ ok: true, data: { reminders: r.slice(0, req.limit || 50), total: r.length } });
  }
  case 'reminders.add': {
    need('reminders');
    const r = { id: nextId('rem'), title: req.title, list: req.list || 'Reminders', done: false, priority: req.priority || 0, due: req.due ? iso(req.due) : undefined, dueHasTime: !!req.due && String(req.due).includes('T'), notes: req.notes };
    (world.reminders ||= []).push(r);
    reply({ ok: true, data: { reminder: r } });
  }
  case 'reminders.change': {
    need('reminders');
    const r = (world.reminders || []).find((x) => x.id === req.id);
    if (!r) fail('not_found', 20, 'reminders', 'That reminder was not found.');
    const before = { ...r };
    Object.assign(r, req.set || {});
    reply({ ok: true, data: { before, reminder: r } });
  }
  case 'reminders.remove': {
    need('reminders');
    const r = (world.reminders || []).find((x) => x.id === req.id);
    if (!r) fail('not_found', 20, 'reminders', 'That reminder was not found.');
    world.reminders = world.reminders.filter((x) => x !== r);
    reply({ ok: true, data: { before: r } });
  }
  case 'contacts.find': {
    need('contacts');
    const q = String(req.query || '').toLowerCase();
    if (q.length < 2) fail('bad_request', 2, 'contacts', 'Give at least two letters to look for.');
    const c = (world.contacts || []).filter((x) => (x.name + x.organisation + x.emails.join(' ')).toLowerCase().includes(q));
    reply({ ok: true, data: { contacts: c.slice(0, req.limit || 10), total: c.length } });
  }
  case 'files.trash': {
    // A pretend Trash beside the world file; the real one is never touched.
    const path = await import('node:path');
    if (!String(req.path || '').startsWith('/')) fail('bad_request', 2, 'files', 'Give the full path.');
    if (!fs.existsSync(req.path)) fail('not_found', 20, 'files', 'That file was not found.');
    const trash = path.join(path.dirname(file), 'Trash');
    fs.mkdirSync(trash, { recursive: true });
    let landed = path.join(trash, path.basename(req.path));
    for (let i = 2; fs.existsSync(landed); i++) landed = path.join(trash, `${path.basename(req.path)} ${i}`);
    fs.renameSync(req.path, landed);
    reply({ ok: true, data: { trashed: landed } });
  }
  // ---- the screen (stage 14): pretend apps with pretend windows, and a log of every action ----------------
  case 'screen.status':
  case 'screen.request':
  case 'screen.apps':
  case 'screen.read':
  case 'screen.act':
  case 'screen.shot':
  case 'screen.release': {
    const sc = (world.screen ||= { accessibility: 'off', screen: 'off', locked: false, apps: [], windows: {} });
    const log = (sc.log ||= []);
    log.push({ cmd, req });
    const front = () => sc.apps.find((a) => a.front)?.bundle || '';
    if (cmd === 'screen.status') reply({ ok: true, data: { accessibility: sc.accessibility, screen: sc.screen, locked: sc.locked, front: front() } });
    if (cmd === 'screen.request') {
      if (req.kind === 'accessibility') sc.accessibility = world.answer === 'denied' ? 'off' : 'granted';
      else if (req.kind === 'screen') sc.screen = 'granted';
      else fail('bad_request', 2, 'screen', 'Unknown kind.');
      reply({ ok: true, data: { accessibility: sc.accessibility, screen: sc.screen, locked: sc.locked, front: front() } });
    }
    if (cmd === 'screen.apps') reply({ ok: true, data: { apps: sc.apps } });
    if (cmd === 'screen.release') reply({ ok: true, data: { released: true } });
    if (sc.accessibility !== 'granted' && cmd !== 'screen.shot') fail('denied', 11, 'screen', 'macOS does not let Sullam use apps yet.');
    if (sc.locked) fail('locked', 31, 'screen', 'The screen is locked.');
    const app = sc.apps.find((a) => a.bundle === req.bundle);
    if (!app) fail('not_running', 20, 'screen', 'That app is not open.');
    const win = sc.windows[req.bundle];
    if (!win) fail('not_found', 20, 'screen', 'That app has no open window.');
    // A browser's page (stage 16): its address, and enhanced when asked to build an empty page's tree.
    if (cmd === 'screen.read') reply({ ok: true, data: { app: app.name, bundle: app.bundle, window: win.window, windows: win.windows || [win.window], frame: win.frame, items: win.items, truncated: false, front: app.front, ...(win.page !== undefined ? { page: win.page } : {}), ...(req.enhance && win.enhanceable ? { enhanced: true } : {}) } });
    if (cmd === 'screen.shot') {
      if (sc.screen !== 'granted') fail('denied', 11, 'screen', 'macOS does not let Sullam see the screen yet.');
      reply({ ok: true, data: { jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', width: 1280, height: 960, frame: win.frame } });
    }
    // screen.act: bring to front (unless something holds the front), then act on the item the path names.
    if (sc.holdFront) fail('not_front', 30, 'screen', `${app.name} did not come to the front: ${sc.holdFront} is in front, perhaps with a question for the person.`);
    for (const a of sc.apps) a.front = a.bundle === app.bundle;
    const at = (path) => win.items.find((i) => i.path === path);
    const item = () => {
      const it = at(req.path);
      if (!it || (req.role && it.role !== req.role) || (req.label && it.label !== req.label)) fail('changed', 32, 'screen', 'That item is no longer there: the window changed. Read it again.');
      return it;
    };
    // On a page: the page, and the item's frame, must still have the addresses the server weighed.
    const bare = (u) => String(u || '').split('#')[0];
    if (req.expect) {
      if (sc.switchBeforeAct) ((win.page = sc.switchBeforeAct), delete sc.switchBeforeAct);
      if (!req.expect.page || bare(win.page) !== bare(req.expect.page)) fail('page_changed', 34, 'screen', 'The page is not the one Sullam read (another tab, address or frame), so nothing was done. Read it again.');
      if (['click', 'menu'].includes(req.action) || (req.action === 'type' && !req.path)) fail('refused', 33, 'screen', 'On a page Sullam presses and types only into the numbered items.');
      if (req.path) {
        const it = item();
        if (bare(it.in || win.page) !== bare(req.expect.in || req.expect.page)) fail('page_changed', 34, 'screen', 'The page is not the one Sullam read (another tab, address or frame), so nothing was done. Read it again.');
      }
      if (req.action === 'type' && /[\r\n]/.test(String(req.text))) fail('refused', 33, 'screen', 'On a page Sullam types no line breaks: Return is a step of its own.');
      if (req.action === 'type' && item().noFocus) fail('changed', 32, 'screen', 'The field did not take the focus, so nothing was typed. Read the page again.');
    }
    let did = '';
    if (req.action === 'press') {
      const it = item();
      if (it.role === 'checkbox') it.state = [it.state?.[0] === 'on' ? 'off' : 'on'];
      if (it.adds) win.items.push(...it.adds.splice(0));
      if (it.retitle) win.window = it.retitle;
      // A link that goes somewhere: the page changes to its address (and its items, when given).
      if (it.goes) ((win.page = it.goes.page), (win.window = it.goes.window || win.window), it.goes.items && (win.items = it.goes.items));
      did = 'pressed';
    } else if (req.action === 'type') {
      const it = req.path ? item() : win.items.find((i) => i.state?.includes('focused'));
      if (it?.role === 'password field') fail('refused', 33, 'screen', 'Sullam does not type into password fields.');
      if (it) it.value = req.replace ? req.text : `${it.value || ''}${req.text}`;
      did = 'typed';
    } else if (req.action === 'key') {
      const canon = String(req.keys).toLowerCase();
      if (['cmd+tab', 'cmd+q', 'cmd+space', 'ctrl+cmd+q'].includes(canon)) fail('refused', 33, 'screen', `Sullam does not press ${canon}.`);
      did = `pressed ${canon}`;
    } else if (req.action === 'scroll') did = `scrolled ${req.direction}`;
    else if (req.action === 'menu') did = `chose ${req.menu.join(' > ')}`;
    else if (req.action === 'click') did = 'clicked';
    else fail('bad_request', 2, 'screen', `Unknown action ${req.action}.`);
    if (sc.frontAfter) for (const a of sc.apps) a.front = a.bundle === sc.frontAfter;
    reply({ ok: true, data: { did, front: sc.frontAfter || app.bundle } });
  }
  default:
    fail('bad_request', 2, '', `Unknown command ${cmd}.`);
}
