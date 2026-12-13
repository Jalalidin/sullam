// Data class and clearance, in one place (server/agent/clearance.ts, threadClass in server/agent/store.ts):
// - a conversation's class is the highest its work reached: its own work, the class it was given, the work
//   behind answers a branch copied, and the conversation a side chat reads;
// - a class put into a conversation raises it and never lowers it;
// - "cleared" compares a person's clearance with a class, and an unknown class counts as Internal;
// - a reading of something that is not one's own is written once for each person, thing and day;
// - a live stream asks again for every event, so what a listener is sent can stop or lose its detail.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/clearance-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, login } = k;
const S = await import('../server/agent/store.ts');
const { all } = await import('../server/db.ts');
const { getUserById } = await import('../server/auth.ts');
const { asClass, cleared, highestClass, viewedOnce } = await import('../server/agent/clearance.ts');
const { publish, registerTopicGuard, registerTopicView } = await import('../server/events.ts');

const SARA = 'u_sara'; // clearance internal
const NOURA = 'u_noura'; // clearance confidential
const AISHA = 'u_aisha'; // clearance secret

// ---- classes -------------------------------------------------------------------------------------------
check('the highest of some classes, never below Internal', highestClass(['public', 'confidential', 'internal']) === 'confidential' && highestClass([]) === 'internal' && highestClass(['public']) === 'internal' && highestClass(['public'], 'public') === 'public');
check('an unknown or missing class counts as Internal', asClass('top-top') === 'internal' && asClass(null) === 'internal' && asClass('secret') === 'secret' && highestClass(['nonsense', null, undefined]) === 'internal');
{
  const sara = getUserById(SARA)!;
  const noura = getUserById(NOURA)!;
  const aisha = getUserById(AISHA)!;
  check('clearance covers a class at or below it', cleared(sara, 'internal') && cleared(sara, 'public') && cleared(noura, 'confidential') && cleared(aisha, 'secret') && cleared(sara, null));
  check('clearance does not cover a class above it', !cleared(sara, 'confidential') && !cleared(noura, 'secret') && !cleared(sara, 'secret'));
}

// ---- a conversation's class ----------------------------------------------------------------------------
const job = (threadId: string | null, dataClass: string, extra: any = {}) => S.insertJob({ user_id: NOURA, thread_id: threadId, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: dataClass, ...extra } as any);
{
  const t = S.createThread(NOURA, 'A plain conversation');
  check('a new conversation is Internal', S.threadClass(t.id) === 'internal');
  check('no conversation is Internal', S.threadClass(null) === 'internal' && S.threadClass('th_none') === 'internal');
  const j1 = job(t.id, 'internal');
  S.addMessage({ threadId: t.id, role: 'user', content: 'First question', jobId: j1.id });
  const a1 = S.addMessage({ threadId: t.id, role: 'assistant', content: 'First answer', jobId: j1.id });
  const j2 = job(t.id, 'confidential');
  S.addMessage({ threadId: t.id, role: 'user', content: 'Second question', jobId: j2.id });
  const a2 = S.addMessage({ threadId: t.id, role: 'assistant', content: 'Second answer', jobId: j2.id });
  check('a conversation is as sensitive as its most sensitive work', S.threadClass(t.id) === 'confidential', S.threadDataClasses(t.id));
  job(t.id, 'internal');
  check('later work at a lower class does not lower it', S.threadClass(t.id) === 'confidential');

  // A branch keeps the answers it copied, and with them the class of the work behind them.
  const early = S.createThread(NOURA, t.title, null, { kind: 'branch', parentId: t.id, branchSeq: a1.seq });
  S.copyMessages(t.id, early.id, a1.seq);
  check('a branch cut before the sensitive answer stays Internal', S.threadClass(early.id) === 'internal', S.threadDataClasses(early.id));
  const late = S.createThread(NOURA, t.title, null, { kind: 'branch', parentId: t.id, branchSeq: a2.seq });
  S.copyMessages(t.id, late.id, a2.seq);
  check('a branch that copied the sensitive answer carries its class', S.threadClass(late.id) === 'confidential', S.threadDataClasses(late.id));

  // A side chat reads the conversation it is about as background.
  const side = S.createThread(NOURA, 'A side question', null, { kind: 'side', parentId: t.id });
  check('a side chat carries the class of the conversation it reads', S.threadClass(side.id) === 'confidential', S.threadDataClasses(side.id));
  const sideOfEarly = S.createThread(NOURA, 'A side question', null, { kind: 'side', parentId: early.id });
  check('a side chat of an Internal conversation is Internal', S.threadClass(sideOfEarly.id) === 'internal');

  // Something of a class put into a conversation (a report, an import) raises it; nothing lowers it.
  const plain = S.createThread(NOURA, 'A report arrives');
  S.raiseThreadClass(plain.id, 'confidential');
  check('a class given to a conversation raises it', S.threadClass(plain.id) === 'confidential');
  S.raiseThreadClass(plain.id, 'internal');
  S.raiseThreadClass(plain.id, 'not-a-class');
  S.raiseThreadClass(plain.id, null);
  check('a lower or unknown class leaves it where it was', S.threadClass(plain.id) === 'confidential');
  S.raiseThreadClass(plain.id, 'secret');
  check('a higher class raises it again', S.threadClass(plain.id) === 'secret');
  const sideOfPlain = S.createThread(NOURA, 'Beside the report', null, { kind: 'side', parentId: plain.id });
  check('and whatever is made from it starts there', S.threadClass(sideOfPlain.id) === 'secret');
}

// ---- reading what is not one's own is written once a day -------------------------------------------------
{
  const omar = getUserById('u_omar')!;
  const aisha = getUserById(AISHA)!;
  const lines = () => all<any>("SELECT * FROM ledger WHERE action = 'check.viewed' AND subject = 'thing_1'");
  const first = viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_1', summary: `${omar.name} opened a thing` });
  const again = viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_1', summary: `${omar.name} opened a thing` });
  check('the first reading is written to the activity record', first === true && lines().length === 1 && lines()[0].actor === omar.id);
  check('the same person reading it again that day adds nothing', again === false && lines().length === 1);
  viewedOnce({ user: aisha, action: 'check.viewed', subject: 'thing_1', summary: `${aisha.name} opened a thing` });
  viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_2', summary: `${omar.name} opened another thing` });
  check('another person, or another thing, is written', lines().length === 2 && all<any>("SELECT 1 FROM ledger WHERE action = 'check.viewed'").length === 3);
}

// ---- a live stream asks again for every event ---------------------------------------------------------------
{
  // A made-up topic: anyone may listen; what each listener is sent is decided event by event.
  let closed = false;
  registerTopicGuard('check:', () => true);
  registerTopicView('check:', (u, rest) =>
    rest === 'plain' || u.id === AISHA
      ? null // nothing to say about this listener: every event as it is
      : (ev) => (closed ? null : ev.data?.secret ? { ...ev, data: { ...ev.data, secret: undefined, words: 'held back' } } : ev),
  );
  const open = async (user: string, topics: string) => {
    const ctl = new AbortController();
    const res = await app.fetch(new Request(`http://x/api/events?topics=${topics}`, { headers: { cookie: await login(user) }, signal: ctl.signal }));
    const reader = res.body!.getReader();
    let said = '';
    let reading: ReturnType<typeof reader.read> | null = null;
    const read = async (until: (s: string) => boolean, ms = 3000) => {
      for (const end = Date.now() + ms; !until(said) && Date.now() < end; ) {
        reading ||= reader.read();
        const r = await Promise.race([reading, new Promise<null>((ok) => setTimeout(() => ok(null), 50))]);
        if (!r) continue;
        reading = null;
        if (r.done) break;
        said += new TextDecoder().decode(r.value);
      }
      return said;
    };
    await read((s) => /event: ready/.test(s));
    return { read, text: () => said, close: () => (ctl.abort(), reader.cancel().catch(() => {})) };
  };
  const sara = await open(SARA, 'check:one,check:plain');
  const aisha = await open(AISHA, 'check:one');
  publish('check:one', 'said', { words: 'first', n: 1 });
  publish('check:one', 'said', { words: 'the detail', secret: true, n: 2 });
  publish('check:plain', 'said', { words: 'no view here', secret: true, n: 3 });
  await sara.read((s) => /"n":3/.test(s));
  await aisha.read((s) => /"n":2/.test(s));
  check('an event the view passes arrives as it is', /"words":"first"/.test(sara.text()));
  check('an event the view changes arrives without its detail', /"words":"held back","n":2|"n":2,"words":"held back"/.test(sara.text()) && !/the detail/.test(sara.text()), sara.text().slice(-400));
  check('a topic with no view for this listener is untouched', /no view here/.test(sara.text()) && /the detail/.test(aisha.text()));
  closed = true;
  publish('check:one', 'said', { words: 'after it closed', n: 4 });
  publish('check:plain', 'said', { words: 'still open', n: 5 });
  await sara.read((s) => /"n":5/.test(s));
  await aisha.read((s) => /"n":4/.test(s));
  check('once the view says no, nothing more of that topic is sent', !/after it closed/.test(sara.text()) && /still open/.test(sara.text()));
  check('a listener the view has nothing to say about still hears it', /after it closed/.test(aisha.text()));
  await sara.close();
  await aisha.close();
}

k.done('clearance-check');
