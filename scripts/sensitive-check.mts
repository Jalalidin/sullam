// Personal data raises the data class (issue 73), server/sensitive.ts and raiseFor in server/agent/toolrun.ts:
// - Emirates ID, Saudi ID or iqama, passport, IBAN and card numbers are found only when their check digits are
//   right (a mistyped number is left alone), in Arabic-Indic digits too; a Saudi ID or a passport number only
//   beside the word for it; a list of many people's contacts only in what the person sent;
// - what the person typed, what they attached and what a tool brought back (an email, a connector's answer)
//   raise the conversation to Confidential before the next model is picked, so it reaches only a model approved
//   for it; the step and the record name what was found, never the number;
// - mail its sender marked ("[Confidential]", «سري», the Sensitivity header) or that comes from a sender or
//   folder the pack names is handled at that class, a marked subject in a list included;
// - with no model approved for the new class, the person is told why in their language and nothing is sent;
// - a pack can switch a kind off, raise to Secret instead, or change how many contacts make a list.
// Usage: node --import tsx scripts/sensitive-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootKit } from './kit.mts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-sensitive-'));
const worldFile = path.join(tmp, 'world.json');
const now = Math.floor(Date.now() / 1000);
const MRZ = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10'; // the ICAO 9303 specimen
const MRZ_BAD = 'L898902C46UTO7408122F1204159ZE184226B<<<<<10'; // one character of the number changed



fs.writeFileSync(
  worldFile,
  JSON.stringify({
    status: { calendar: 'not_determined', reminders: 'not_determined', contacts: 'not_determined' },
    mail: {
      running: true,
      accounts: [{ name: 'Work', address: 'me@work.example', inbox: 'Inbox' }],
      messages: [
        { account: 'Work', box: 'Inbox', id: 31, subject: 'Visa application', from: 'PRO desk <pro@work.example>', date: now - 600, unread: true, to: ['me@work.example'], text: `Copy of the passport attached. The line at the bottom reads:\n${MRZ}\nPlease file it today.` },
        { account: 'Work', box: 'Inbox', id: 32, subject: 'Visa application (again)', from: 'PRO desk <pro@work.example>', date: now - 500, unread: true, to: ['me@work.example'], text: `A smudged copy, the line reads:\n${MRZ_BAD}\nCan you check it?` },
        { account: 'Work', box: 'Inbox', id: 33, subject: '[Confidential] Board minutes', from: 'Board office <board@work.example>', date: now - 400, unread: true, to: ['me@work.example'], text: 'The minutes are below.' },
        { account: 'Work', box: 'Inbox', id: 34, subject: 'Lunch on Thursday', from: 'Omar <omar@work.example>', date: now - 300, unread: false, to: ['me@work.example'], text: 'Shall we meet at noon?' },
        { account: 'Work', box: 'Inbox', id: 35, subject: 'Salary review', from: 'HR <people@hr.work.example>', date: now - 200, unread: false, to: ['me@work.example'], text: 'Your review is on Sunday.' },
      ],
      sent: [],
    },
  }),
);
const stand = path.join(process.cwd(), 'scripts', 'fixtures', 'mac-stand-in.mjs');
const k = await bootKit({ env: { SULLAM_MAC_HELPER: stand, SULLAM_OSASCRIPT: stand, SULLAM_MAC_WORLD: worldFile, SULLAM_MAC_OPEN: '/usr/bin/true' } });
const { check, script, chat, sent } = k;
// Loaded only now: the server's settings are read from the folder the kit set up.
const { luhn, findPersonal, findInPersonText, findInOtherText, foundWords, ibanOk, emiratesIdOk, saudiIdOk, cardOk, passportLineOk, subjectMark, mailMark, parseSensitive, setSensitiveSettings } = await import('../server/sensitive.ts');
/** The base with the one last digit that makes its Luhn check right. */
const withCheck = (base: string) => base + [...'0123456789'].find((d) => luhn(base + d))!;
const wrongCheck = (good: string) => good.slice(0, -1) + String((Number(good.at(-1)) + 1) % 10);
const EID = withCheck('78419901234567'); // 784-1990-1234567-?
const EID_SHOWN = `${EID.slice(0, 3)}-${EID.slice(3, 7)}-${EID.slice(7, 14)}-${EID.slice(14)}`;
const EID_BAD = wrongCheck(EID);
const toArabicDigits = (s: string) => s.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
const SAUDI = withCheck('108765432');
const SAUDI_BAD = wrongCheck(SAUDI);
const IBAN = 'AE07 0331 2345 6789 0123 456';
const IBAN_BAD = 'AE07 0331 2345 6789 0123 457';
const CARD = '4111 1111 1111 1111';
const kinds = (t: string, f: (t: string) => { kind: string }[] = findPersonal) => f(t).map((x) => x.kind).join(',');
const { all } = await import('../server/db.ts');
const { refOf } = await import('../server/mail/apple.ts');
const { extractEml } = await import('../server/kb/formats.ts');
const { getConnection, saveConnection, saveAlias, getAlias } = await import('../server/providers/store.ts');
const ADMIN = 'u_aisha'; // clearance secret, so she may read what goes up to Secret

// ---- the checks themselves ------------------------------------------------------------------------------
check('an Emirates ID number with its check digit right is found, with or without dashes', emiratesIdOk(EID) && emiratesIdOk(EID_SHOWN) && kinds(`My ID is ${EID_SHOWN}.`) === 'emirates_id' && kinds(`ID ${EID}`) === 'emirates_id', [EID_SHOWN]);
check('…and in Arabic-Indic digits', kinds(`رقم الهوية ${toArabicDigits(EID_SHOWN)}`) === 'emirates_id');
check('a mistyped Emirates ID number (check digit wrong) is not', !emiratesIdOk(EID_BAD) && kinds(`My ID is ${EID_BAD}`) === '');
check('a Saudi ID beside the word for it is found, in either language', saudiIdOk(SAUDI) && kinds(`Iqama no. ${SAUDI}`) === 'saudi_id' && kinds(`رقم الهوية الوطنية: ${toArabicDigits(SAUDI)}`) === 'saudi_id');
check('…but not with its check digit wrong, nor ten digits with no word beside them (a time stamp)', kinds(`Iqama ${SAUDI_BAD}`) === '' && kinds(`created ${SAUDI}`) === '' && kinds('{"ts": 1765584000}') === '');
check('a passport line from a scan is found when its check digits are right', passportLineOk(MRZ) && kinds(MRZ) === 'passport');
check('…and not when one of them is wrong', !passportLineOk(MRZ_BAD) && kinds(MRZ_BAD) === '');
check('a passport number beside the word for it is found, in either language', kinds('Passport No. N1234567') === 'passport' && kinds('رقم جواز السفر: A12345678') === 'passport' && kinds('passport photo, 2 copies') === '');
check('an IBAN with its check digits right is found, a wrong one is not', ibanOk(IBAN) && kinds(`Pay to ${IBAN}`) === 'iban' && kinds(`Pay to ${IBAN_BAD}`) === '' && ibanOk('SA0380000000608010167519'));
check('an IBAN-shaped string from a country without IBANs, or of the wrong length, is not one', !ibanOk('XX070331234567890123456') && !ibanOk('AE0703312345678901234567'));
check('a card number is found only for a real card network and a right check', cardOk(CARD) && kinds(`Card ${CARD}`) === 'card' && kinds('Card 4111 1111 1111 1112') === '' && !cardOk(withCheck('900000000000000')));
const list = Array.from({ length: 12 }, (_, i) => `Person ${i} <p${i}@example.ae>, +971 50 123 45${String(i).padStart(2, '0')}`).join('\n');
check('a list of many people’s contacts counts in what the person sent, not in what a tool brought back', kinds(list, findInPersonText) === 'contacts' && kinds(list, findInOtherText) === '' && kinds('Write to a@example.ae or b@example.ae', findInPersonText) === '');
check('what is found says the kind in both languages and never the number', JSON.stringify(findPersonal(`${EID_SHOWN} ${IBAN}`)) === JSON.stringify([{ kind: 'emirates_id', en: 'an Emirates ID number', ar: 'رقم هوية إماراتية' }, { kind: 'iban', en: 'a bank account number (IBAN)', ar: 'رقم حساب مصرفي (IBAN)' }]));
check('two kinds read as one phrase', foundWords(findPersonal(`${EID} ${MRZ}`)) === 'an Emirates ID number and a passport number' && foundWords(findPersonal(`${EID} ${MRZ}`), 'ar') === 'رقم هوية إماراتية ورقم جواز سفر');

check('a marked subject is found, at the start or in brackets', subjectMark('[Confidential] Board minutes') === 'confidential' && subjectMark('Re: CONFIDENTIAL - salaries') === 'confidential' && subjectMark('Fwd: Notes (strictly confidential)') === 'confidential' && subjectMark('سري: محضر الاجتماع') === 'confidential');
check('a Secret mark is Secret', subjectMark('TOP SECRET: plan') === 'secret' && subjectMark('سري للغاية - الخطة') === 'secret');
check('a subject that only uses the word is not marked', subjectMark('Confidential computing webinar') === null && subjectMark('Secret Santa this Thursday') === null && subjectMark('Lunch') === null);
const s0 = parseSensitive(null);
check('mail marked at the top of its text or by its Sensitivity header counts', mailMark({ subject: 'Notes', text: '\nCONFIDENTIAL\n\nThe figures…' }, s0)?.by === 'text' && mailMark({ subject: 'Notes', text: '«سري للغاية»\nالأرقام' }, s0)?.cls === 'secret' && mailMark({ subject: 'Notes', sensitivity: 'Company-Confidential' }, s0)?.by === 'header');
check('a sentence that starts with the word is not a mark', mailMark({ subject: 'Notes', text: 'Confidential: the board meets Sunday.\nAgenda below.' }, s0) === null && mailMark({ subject: 'Hello', sensitivity: 'Normal' }, s0) === null);
const eml = extractEml(Buffer.from('From: HR <hr@example.ae>\r\nTo: me@example.ae\r\nSubject: Review\r\nSensitivity: Company-Confidential\r\nContent-Type: text/plain\r\n\r\nSee you Sunday.\r\n'));
check('the Sensitivity header is read from a message', eml.sensitivity === 'Company-Confidential', eml);

check('by default: raised to Confidential, every kind on, ten contacts make a list, mail marks on', s0.raiseTo === 'confidential' && s0.off.size === 0 && s0.contacts === 10 && s0.mail.marks && !s0.mail.senders.length);
const sp = parseSensitive({ raise_to: 'secret', off: ['card', 'nonsense'], contacts: 3, mail: { senders: ['hr.work.example', 'ceo@work.example'], folders: ['HR', 'Legal/Cases'], marks: false } });
check('a pack sets the class, kinds off, the contacts count, senders, folders and marks', sp.raiseTo === 'secret' && [...sp.off].join() === 'card' && sp.contacts === 3 && sp.mail.senders.join() === '@hr.work.example,ceo@work.example' && sp.mail.folders.join() === 'hr,legal/cases' && !sp.mail.marks);
check('a class below Confidential or not a class falls back to Confidential; contacts: false is off', parseSensitive({ raise_to: 'internal' }).raiseTo === 'confidential' && parseSensitive({ raise_to: 'x' }).raiseTo === 'confidential' && parseSensitive({ contacts: false }).contacts === 0);
check('a kind switched off is not looked for', findPersonal(`Card ${CARD}`, { off: sp.off }).length === 0);
check('mail from a sender or folder the pack names counts', mailMark({ subject: 'Hi', from: 'HR <people@hr.work.example>' }, sp)?.by === 'sender' && mailMark({ subject: 'Hi', from: 'ceo@work.example' }, sp)?.by === 'sender' && mailMark({ subject: 'Hi', box: 'Legal/Cases' }, sp)?.by === 'folder' && mailMark({ subject: '[Confidential] x' }, sp) === null);

// ---- what the person sends -----------------------------------------------------------------------------
const stepsOf = (run: any, kind: string) => run.steps.filter((s: any) => s.kind === kind);
const raisedLines = () => all<any>("SELECT summary, data_json FROM ledger WHERE action = 'job.class_raised' ORDER BY seq");
script('m1', []);
const m1 = await chat(ADMIN, `[K:m1] Please fill the form. My Emirates ID is ${EID_SHOWN}.`);
const c1 = stepsOf(m1, 'class')[0];
const model1 = stepsOf(m1, 'model')[0];
check('a typed Emirates ID number raises the conversation to Confidential', m1.job.status === 'done' && m1.job.data_class === 'confidential', m1.job);
check('…before the first model is picked', !!c1 && !!model1 && c1.seq < model1.seq, m1.steps.map((s: any) => `${s.seq}:${s.kind}`));
check('the step says what was found, in both languages, and not the number', /^Your message contains an Emirates ID number\. From here on/.test(c1?.detail || '') && c1?.result?.summary?.ar?.startsWith('رسالتك تحتوي على رقم هوية إماراتية') && !JSON.stringify(c1).includes(EID.slice(3)), c1);
const line1 = raisedLines().at(-1);
check('the record names the kind and where, never the number', !!line1 && JSON.parse(line1.data_json).found.join() === 'emirates_id' && JSON.parse(line1.data_json).where === 'message' && !JSON.stringify(line1).includes(EID.slice(3)), line1);

script('m2', []);
const m2 = await chat(ADMIN, `[K:m2] My ID is ${EID_BAD}, is that the right format?`);
check('a mistyped number leaves the conversation Internal', m2.job.data_class === 'internal' && !stepsOf(m2, 'class').length, m2.job);

script('m3', []);
const m3 = await chat(ADMIN, `[K:m3] حوّل الراتب إلى ${toArabicDigits(IBAN.replace(/^AE/, 'AE'))}`);
check('an IBAN typed with Arabic-Indic digits raises it too', m3.job.data_class === 'confidential' && /IBAN/.test(stepsOf(m3, 'class')[0]?.detail || ''), stepsOf(m3, 'class'));

// Later in the same conversation the earlier message is still there, so the next piece of work starts raised as well.
script('m4', []);
const m4 = await chat(ADMIN, '[K:m4] And what about the second form?', undefined, { threadId: m1.threadId });
check('a later message in that conversation is handled at Confidential from its first model call', m4.job.data_class === 'confidential' && /^Confidential data in context/.test(stepsOf(m4, 'model')[0]?.detail || ''), m4.steps.map((s: any) => `${s.kind}: ${s.detail}`));
// A conversation whose earlier message was never classed (written before this check existed, say): what it holds still counts.
const S = await import('../server/agent/store.ts');
const old = S.createThread(ADMIN, 'Visa form');
const oldJob = S.insertJob({ user_id: ADMIN, thread_id: old.id, title: 'Visa form', prompt: 'Visa form', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
S.addMessage({ threadId: old.id, role: 'user', content: `Fill the form. My Emirates ID is ${EID_SHOWN}.`, jobId: oldJob.id });
S.addMessage({ threadId: old.id, role: 'assistant', content: 'Done.', jobId: oldJob.id });
script('m5', []);
const m5 = await chat(ADMIN, '[K:m5] And the second form?', undefined, { threadId: old.id });
const c5 = stepsOf(m5, 'class')[0];
check('…and so does an earlier message in a conversation that was never raised', m5.job.data_class === 'confidential' && /^Earlier in this conversation there is an Emirates ID number/.test(c5?.detail || '') && c5.seq < (stepsOf(m5, 'model')[0]?.seq ?? 0), m5.steps.map((s: any) => `${s.seq}:${s.kind}: ${s.detail}`));

// ---- what a tool brings back ---------------------------------------------------------------------------
const allow = await k.raw(ADMIN, 'POST', '/api/mac/allow', { kind: 'mail' });
check('(mail on the stand-in Mac is switched on)', allow.status === 200, allow.body);
const readCall = (id: string) => [{ name: 'call_tool', arguments: { name: 'mail_read', arguments: { ref: refOf('Work', 'Inbox', id) } } }];
script('r1', readCall('31'));
const r1 = await chat(ADMIN, '[K:r1] What does the PRO desk need?');
const c2 = stepsOf(r1, 'class')[0];
const readStep = r1.steps.find((s: any) => s.tool === 'mail_read');
check('an email holding a passport number raises the conversation once it is read', r1.job.data_class === 'confidential' && !!readStep && !!c2 && c2.seq > readStep.seq, r1.steps.map((s: any) => `${s.seq}:${s.kind}:${s.tool || ''}`));
check('…and says so without the number', /^What “Read an email” brought back contains a passport number\./.test(c2?.detail || '') && c2?.result?.summary?.ar?.includes('رقم جواز سفر') && !JSON.stringify(c2).includes('L898902C3'), c2);
check('…before the model reads it: the turn after the email went to a model approved for Confidential', (sent.r1?.messages || []).some((m: any) => m.role === 'tool') && r1.job.data_class === 'confidential');
script('r2', readCall('32'));
const r2 = await chat(ADMIN, '[K:r2] And the second one?');
check('an email whose passport line fails its check leaves it Internal', r2.job.status === 'done' && r2.job.data_class === 'internal' && !stepsOf(r2, 'class').length, r2.steps.map((s: any) => s.kind));
script('r3', readCall('33'));
const r3 = await chat(ADMIN, '[K:r3] Summarise the board minutes');
check('an email marked [Confidential] in its subject raises it', r3.job.data_class === 'confidential' && /^The email is marked confidential in its subject/.test(stepsOf(r3, 'class')[0]?.detail || ''), stepsOf(r3, 'class'));
script('r4', [{ name: 'call_tool', arguments: { name: 'mail_list', arguments: {} } }]);
const r4 = await chat(ADMIN, '[K:r4] What came in today?');
check('a list of mail with a marked subject in it raises it too', r4.job.data_class === 'confidential' && /^Mail listed here is marked confidential/.test(stepsOf(r4, 'class')[0]?.detail || ''), stepsOf(r4, 'class'));
setSensitiveSettings(parseSensitive({ mail: { senders: ['hr.work.example'] } }));
script('r5', readCall('35'));
const r5 = await chat(ADMIN, '[K:r5] When is my review?');
check('mail from a sender the pack names is Confidential', r5.job.data_class === 'confidential' && /this sender/.test(stepsOf(r5, 'class')[0]?.detail || ''), stepsOf(r5, 'class'));
script('r6', readCall('34'));
const r6 = await chat(ADMIN, '[K:r6] And lunch?');
check('other mail from other senders stays Internal', r6.job.data_class === 'internal', r6.job);
setSensitiveSettings(parseSensitive({ raise_to: 'secret', off: ['emirates_id'] }));
script('p1', []);
const p1 = await chat(ADMIN, `[K:p1] Card ${CARD}`);
script('p2', []);
const p2 = await chat(ADMIN, `[K:p2] ID ${EID_SHOWN}`);
check('a pack can raise to Secret, and switch a kind off', p1.job.data_class === 'secret' && p2.job.data_class === 'internal', [p1.job.data_class, p2.job.data_class]);
setSensitiveSettings(null);

// ---- any other tool, and an outside agent calling Sullam's tools ------------------------------------------
const { registerTool } = await import('../server/agent/tools.ts');
registerTool({ name: 'probe_echo', title: { en: 'Probe', ar: 'تجربة' }, description: 'Returns the text it is given (sensitive-check).', parameters: { type: 'object', properties: { text: { type: 'string' } } }, risk: 'read', source: 'core', handler: async (a: any) => ({ content: String(a.text || '') }) } as any);
script('t1', [{ name: 'call_tool', arguments: { name: 'probe_echo', arguments: { text: `Supplier account: ${IBAN}` } } }]);
const t1 = await chat(ADMIN, '[K:t1] Look up the supplier');
check('an IBAN in what any tool brought back raises it too', t1.job.data_class === 'confidential' && /^What “Probe” brought back contains a bank account number \(IBAN\)\./.test(stepsOf(t1, 'class')[0]?.detail || ''), stepsOf(t1, 'class'));
const tok = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Probe', scopes: ['mcp'], userId: ADMIN });
const mcp = async (text: string) => {
  const r = await k.app.fetch(new Request('http://x/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'probe_echo', arguments: { text } } }) }));
  return (await r.json())?.result;
};
const out1 = await mcp(`Applicant ID ${EID_SHOWN}`);
check('an outside agent (allowed up to Internal) gets no result holding an Emirates ID number: it stays in Sullam', !!out1?.isError && /classified confidential/.test(out1?.content?.[0]?.text || '') && !JSON.stringify(out1).includes(EID.slice(3)), out1);
const out2 = await mcp('Plain words');
check('…and a plain result as before', !out2?.isError && out2?.content?.[0]?.text === 'Plain words', out2);

// ---- where it may go -----------------------------------------------------------------------------------
// The built-in model stands in for a cloud model approved up to Internal; another for one on the computer.
const builtin = getAlias('al_auto');
const conn = builtin ? getConnection(builtin.connectionId) : undefined;
check('(the built-in model is there to stand in)', !!builtin && !!conn, builtin);
saveConnection({ ...(conn as any), residency: 'global-cloud', maxClass: 'internal' });
saveAlias({ ...(builtin as any), maxClass: 'internal' });
const box = saveConnection({ kind: 'demo', name: 'On this computer', residency: 'on-box', maxClass: 'secret', enabled: true, extra: { model: 'sullam-demo' } } as any);
const boxAlias = saveAlias({ name: 'On-box', purpose: 'agent', connectionId: box.id, model: 'sullam-demo', maxClass: 'secret' } as any);
script('w1', []);
const w1 = await chat(ADMIN, `[K:w1] My Emirates ID is ${EID_SHOWN}, fill the form`);
const models = stepsOf(w1, 'model').map((s: any) => s.title);
check('with an Emirates ID number in the message, the work goes to the on-box model and never to the cloud one', w1.job.status === 'done' && models.length === 1 && models[0] === 'Using On-box' && w1.job.alias?.name === 'On-box', models);
script('w2', []);
const w2 = await chat(ADMIN, '[K:w2] What is the weather like?');
check('without one, the cloud model answers as before', stepsOf(w2, 'model')[0]?.title === 'Using Auto' || stepsOf(w2, 'model')[0]?.title === `Using ${builtin?.name}`, stepsOf(w2, 'model').map((s: any) => s.title));

saveConnection({ ...(getConnection(box.id) as any), enabled: false });
script('w3', []);
const w3 = await chat(ADMIN, `[K:w3] My Emirates ID is ${EID_SHOWN}, fill the form`);
const refusal = w3.steps.find((s: any) => s.kind === 'error');
check('with only the cloud model, nothing is sent: the work stops before any model call', w3.job.status === 'failed' && !sent.w3 && !stepsOf(w3, 'model').length, w3.job);
check('…and says why: what was found, that it was not sent, and what an administrator can do', /^Your message contains an Emirates ID number, so this work can only go on with a model approved for confidential information, and none is set up\. It was not sent to any model\./.test(w3.job.error || '') && !String(w3.job.error).includes(EID.slice(3)), w3.job.error);
check('…in Arabic too, on the step', refusal?.title_ar === 'لا يوجد نموذج معتمد لهذه المعلومات' && /^رسالتك تحتوي على رقم هوية إماراتية، لذا لا يمكن متابعة هذا العمل إلا بنموذج معتمد للمعلومات السرية/.test(refusal?.result?.summary?.ar || ''), refusal);
const { run } = await import('../server/db.ts');
run("UPDATE users SET locale = 'ar' WHERE id = ?", ADMIN);
script('w4', []);
const w4 = await chat(ADMIN, `[K:w4] رقم هويتي ${toArabicDigits(EID_SHOWN)}`);
check('a person who reads Arabic gets the refusal in Arabic', w4.job.status === 'failed' && /^رسالتك تحتوي على رقم هوية إماراتية/.test(w4.job.error || '') && !sent.w4, w4.job.error);
run("UPDATE users SET locale = 'en' WHERE id = ?", ADMIN);
script('w5', []);
const w5 = await chat(ADMIN, '[K:w5] And a plain question');
check('a message with nothing in it still goes to the cloud model', w5.job.status === 'done' && !!sent.w5, w5.job);

fs.rmSync(tmp, { recursive: true, force: true });
k.done('sensitive-check');
