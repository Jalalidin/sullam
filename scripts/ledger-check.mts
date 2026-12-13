// Checking the activity record's chain. Only those who read the whole record (auditors, administrators) may ask
// for it. A check goes on from where the last one ended, so the admin overview stays quick however long the record
// grows; a check from the first entry runs a part at a time, so the server keeps answering while it runs, and
// asked for by many at once it runs once. A change to an entry before the checkpoint is found by the next full
// check, and reported from then on until the chain is whole again; one after it is found at once.
// Usage: node --import tsx scripts/ledger-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, raw } = k;
const { all, get, run, tx } = await import('../server/db.ts');
const L = await import('../server/ledger.ts');
const { verifyChain, record } = L;
const fullCheck = (L as any).fullCheck as undefined | (() => Promise<any>);

// ---- who may ask ------------------------------------------------------------------------------------------
const staff = await raw('u_sara', 'GET', '/api/ledger/verify');
check('someone who does not read the whole record cannot ask for the chain check: 403, in English and Arabic', staff.status === 403 && !!staff.body?.error_ar, staff.status);
const auditor = await raw('u_omar', 'GET', '/api/ledger/verify');
const admin = await raw('u_aisha', 'GET', '/api/ledger/verify');
check('an auditor and an administrator can', auditor.status === 200 && auditor.body?.ok === true && admin.status === 200 && admin.body?.ok === true, { auditor: auditor.status, admin: admin.status });
check('…and a full check is for them alone too', (await raw('u_sara', 'GET', '/api/ledger/verify?full=1')).status === 403);

// ---- a long record ----------------------------------------------------------------------------------------
// Long enough that checking all of it at once holds the server a good while: a year of a busy office or more.
const scanAll = () => {
  const t = performance.now();
  L.verifyRows(all<any>('SELECT * FROM ledger ORDER BY seq ASC'));
  return performance.now() - t;
};
let scanMs = 0;
while (get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger')!.n < 400_000) {
  tx(() => {
    for (let i = 0; i < 25_000; i++) record({ actor: 'system', actorType: 'system', action: 'check.filled', subject: `s${i}`, summary: `Entry ${i} of a long record.`, data: { i } });
  });
  if ((scanMs = scanAll()) >= 500) break;
}
const total = get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger')!.n;
verifyChain(); // the first check after this many new entries goes through them once
let t = performance.now();
const quick = verifyChain();
const quickMs = performance.now() - t;
check(`with ${total} entries (${Math.round(scanMs)} ms to check all at once here), a check after the last one checks only what is new, and is quick`, quick.ok && quick.checked === total && quickMs < 50, { ok: quick.ok, checked: quick.checked, total, ms: Math.round(quickMs) });
for (let i = 0; i < 5; i++) record({ actor: 'system', actorType: 'system', action: 'check.more', summary: `One more ${i}.` });
t = performance.now();
const ov = await raw('u_aisha', 'GET', '/api/admin/overview');
const ovMs = performance.now() - t;
check('the admin overview answers in under 300 ms', ov.status === 200 && ov.body?.ledger?.ok === true && ovMs < 300, { status: ov.status, ms: Math.round(ovMs) });

// ---- a full check lets the server answer, and runs once however many ask -----------------------------------
// The longest the server is held at a stretch, measured between turns of its event loop, while ten ask at once.
let last = performance.now();
let held = 0;
let ticking = true;
const healths: number[] = [];
const tick = () => {
  const n = performance.now();
  held = Math.max(held, n - last);
  last = n;
  if (!ticking) return;
  if (healths.length < 20) {
    const sent = performance.now();
    void Promise.resolve(app.fetch(new Request('http://x/api/health'))).then(() => healths.push(performance.now() - sent));
  }
  setTimeout(tick, 2);
};
setTimeout(tick, 0);
const answers = await Promise.all(Array.from({ length: 10 }, () => raw('u_omar', 'GET', '/api/ledger/verify?full=1')));
ticking = false;
held = Math.max(held, performance.now() - last); // the stretch since the last turn counts too
check('while a full check runs, the server is never held for more than 100 ms, and the health check answers within 100 ms', held < 100 && healths.length > 0 && Math.max(...healths) < 100, { held: Math.round(held), healths: healths.length, slowest: Math.round(Math.max(0, ...healths)) });
const ats = new Set(answers.map((a) => a.body?.full?.at));
check('ten asking for a full check at once share one check of every entry', answers.every((a) => a.status === 200 && a.body?.ok === true && a.body?.checked === total + 5 && !!a.body?.full?.at) && ats.size === 1, { statuses: answers.map((a) => a.status), ats: [...ats], checked: answers[0].body?.checked });

// ---- a change is found ------------------------------------------------------------------------------------
const early = get<any>('SELECT seq, summary FROM ledger ORDER BY seq LIMIT 1 OFFSET 10');
run("UPDATE ledger SET summary = 'Nothing happened here.' WHERE seq = ?", early.seq);
const found = await fullCheck?.();
check('a change to an early entry is found by the next full check, at that entry', found?.ok === false && found?.brokenAt === early.seq, found);
const after = verifyChain();
check('…and every check reports it from then on', after.ok === false && after.brokenAt === early.seq, after);
const page = await raw('u_omar', 'GET', '/api/ledger/verify');
check('…the activity page too', page.body?.ok === false && page.body?.brokenAt === early.seq, page.body);
run('UPDATE ledger SET summary = ? WHERE seq = ?', early.summary, early.seq);
const whole = await fullCheck?.();
check('once the entry is as it was, the next full check finds the chain whole, and so do the checks after it', whole?.ok === true && verifyChain().ok === true, whole);
record({ actor: 'system', actorType: 'system', action: 'check.late', summary: 'A late entry.' });
const late = get<any>('SELECT seq FROM ledger ORDER BY seq DESC LIMIT 1');
record({ actor: 'system', actorType: 'system', action: 'check.later', summary: 'A later entry.' });
run("UPDATE ledger SET summary = 'Changed afterwards.' WHERE seq = ?", late.seq);
const now = verifyChain();
check('a change to an entry after the last check is found at once', now.ok === false && now.brokenAt === late.seq, now);

k.done('ledger-check');
