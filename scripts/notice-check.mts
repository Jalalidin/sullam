// The organisation's AI-use notice and the AI labels (#291), end to end on the sample pack: nothing is shown or
// labelled until an administrator publishes or turns it on; each published version is shown again at the next
// sign-in and each reading is a notice.accepted line in the ledger naming the version; only an administrator
// sees who has read it; a Word file gets a footer line and a document property in the chosen language; a desk
// letter says "reviewed by" only when the ledger shows the person who approved that very letter, and not when the
// AI second check let it go out from a conversation.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/notice-check.mts
import JSZip from 'jszip';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, raw, as } = k;
const { makeFile } = await import('../server/create/make.ts');
const { letterLabel } = await import('../server/labels.ts');
const { all } = await import('../server/db.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { getUserById } = await import('../server/auth.ts');

/** A fresh sign-in, as the next time the person opens Sullam: what /api/me says to that new session. */
async function meAfterSignIn(user: string) {
  const r = await raw(null, 'POST', '/api/auth/demo', { userId: user });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  const res = await app.fetch(new Request('http://x/api/me', { headers: { cookie } }));
  return (await res.json()) as any;
}
const ADMIN = 'u_aisha';
const STAFF = 'u_noura';
const HEAD = 'u_khalid';
const parts = async (buf: Buffer) => Object.keys((await JSZip.loadAsync(buf)).files).sort();
const part = async (buf: Buffer, name: string) => (await JSZip.loadAsync(buf)).file(name)?.async('string') ?? '';
const accepted = (user: string) => all<any>("SELECT data_json FROM ledger WHERE action = 'notice.accepted' AND actor = ? ORDER BY seq", user).map((r) => JSON.parse(r.data_json).version);

// ---- 1. Nothing by default -------------------------------------------------------------------------------
const plainDoc = await makeFile({ name: 'Note.docx', content: '# Note\n\nA short note.' }, 'Noura');
const plainParts = await parts(plainDoc.buf);
{
  const me = await as(STAFF, 'GET', '/api/me');
  check('no notice is shown until one is published', me.aiNotice === null, me.aiNotice);
  const view = await as(ADMIN, 'GET', '/api/admin/notice');
  check('the administrator starts from a plain text in both languages, with blanks to fill', view.notice === null && /\[/.test(view.starter.en) && /\[/.test(view.starter.ar) && /الذكاء الاصطناعي/.test(view.starter.ar), view.starter);
  check('the labels are off by default', view.labels.docx === false && view.labels.letters === false, view.labels);
  check('a Word file has no footer and no added property while the label is off', !plainParts.includes('word/footer1.xml') && !plainParts.includes('docProps/custom.xml') && !/footerReference/.test(await part(plainDoc.buf, 'word/document.xml')), plainParts);
  check('a desk letter label is nothing while it is off', letterLabel('any') === null);
}

// ---- 2. Only an administrator manages the notice or sees who has read it -----------------------------------
{
  const view = await raw(STAFF, 'GET', '/api/admin/notice');
  const put = await raw(STAFF, 'PUT', '/api/admin/notice', { en: 'x', ar: 'س' });
  const labels = await raw(STAFF, 'PUT', '/api/admin/notice/labels', { docx: true });
  check('a person who is not an administrator cannot see who has read it, publish, or change the labels', view.status === 403 && put.status === 403 && labels.status === 403, [view.status, put.status, labels.status]);
  const half = await raw(ADMIN, 'PUT', '/api/admin/notice', { en: 'How we use AI', ar: '' });
  check('a notice needs both languages', half.status === 400 && !!half.body.error_ar, half);
  const { starter } = await as(ADMIN, 'GET', '/api/admin/notice');
  const blank = await raw(ADMIN, 'PUT', '/api/admin/notice', starter);
  const filledEn = await raw(ADMIN, 'PUT', '/api/admin/notice', { en: 'How we use AI', ar: starter.ar });
  check('the starting text is not published while its [bracket] blanks are left, in either language', blank.status === 400 && !!blank.body.error_ar && blank.body.blanks?.length > 0 && filledEn.status === 400 && filledEn.body.blanks?.length > 0 && filledEn.body.blanks.every((b: string) => starter.ar.includes(b) && filledEn.body.error_ar.includes(b)), [blank, filledEn]);
  check('so still nothing is shown', (await as(STAFF, 'GET', '/api/me')).aiNotice === null);
}

// ---- 3. Version 1: shown, read, recorded -------------------------------------------------------------------
const V1 = { en: '# How we use AI\n\nWe use Sullam to draft letters. A person decides.', ar: '# كيف نستخدم الذكاء الاصطناعي\n\nنستخدم سُلّم لصياغة الخطابات، والقرار لشخص.' };
{
  const r = await as(ADMIN, 'PUT', '/api/admin/notice', V1);
  check('publishing makes version 1', r.notice.version === 1, r.notice);
  let me = await as(STAFF, 'GET', '/api/me');
  check('a person is shown version 1, in both languages, not yet read', me.aiNotice?.version === 1 && !me.aiNotice.accepted && me.aiNotice.ar === V1.ar && me.aiNotice.en === V1.en, me.aiNotice);
  const wrong = await raw(STAFF, 'POST', '/api/notice/accept', { version: 7 });
  check('reading a version that is not the one in force is refused', wrong.status === 409, wrong);
  await as(STAFF, 'POST', '/api/notice/accept', { version: 1 });
  await as(STAFF, 'POST', '/api/notice/accept', { version: 1 });
  me = await as(STAFF, 'GET', '/api/me');
  check('once read, it is not shown again', me.aiNotice?.accepted === true && !!me.aiNotice.acceptedAt, me.aiNotice);
  check('the reading is one ledger line naming version 1', JSON.stringify(accepted(STAFF)) === '[1]', accepted(STAFF));
  const view = await as(ADMIN, 'GET', '/api/admin/notice');
  const noura = view.people.find((p: any) => p.id === STAFF);
  const first = view.people.findIndex((p: any) => p.acceptedAt);
  check('the administrator sees who has read it, people who have not first', !!noura?.acceptedAt && view.people.filter((p: any) => p.acceptedAt).length === 1 && first === view.people.length - 1, view.people);
  const service = all<any>("SELECT id FROM users WHERE roles_json LIKE '%\"service\"%'").map((u) => u.id);
  check('integration accounts are not listed as readers', !view.people.some((p: any) => service.includes(p.id)) && view.people.some((p: any) => p.id === HEAD), { service, people: view.people.map((p: any) => p.id) });
  const same = await as(ADMIN, 'PUT', '/api/admin/notice', V1);
  check('publishing the same text again makes no new version', same.notice.version === 1, same.notice);
}

// ---- 4. Version 2: everyone sees it at their next sign-in ---------------------------------------------------
{
  const r = await as(ADMIN, 'PUT', '/api/admin/notice', { en: V1.en + '\n\nAsk for a human review at any time.', ar: V1.ar + '\n\nيمكنك طلب مراجعة بشرية في أي وقت.' });
  check('a changed text makes version 2', r.notice.version === 2, r.notice);
  const me = await meAfterSignIn(STAFF);
  check('at the next sign-in a person who read version 1 is shown version 2', me.aiNotice?.version === 2 && me.aiNotice.accepted === false, me.aiNotice);
  const other = await meAfterSignIn('u_sara');
  check('and so is everyone else', other.aiNotice?.version === 2 && other.aiNotice.accepted === false, other.aiNotice);
  const old = await raw(STAFF, 'POST', '/api/notice/accept', { version: 1 });
  check('reading the old version does not count for the new one', old.status === 409, old);
  await as(STAFF, 'POST', '/api/notice/accept', { version: 2 });
  check('each reading is its own ledger line naming its version', JSON.stringify(accepted(STAFF)) === '[1,2]', accepted(STAFF));
  const view = await as(ADMIN, 'GET', '/api/admin/notice');
  check('the list is for version 2', view.notice.version === 2 && view.people.filter((p: any) => p.acceptedAt).map((p: any) => p.id).join() === STAFF, view.people);
  const lg = all<any>("SELECT data_json FROM ledger WHERE action = 'notice.published' ORDER BY seq").map((r) => JSON.parse(r.data_json));
  check('each publication is in the ledger with its version and text', lg.length === 2 && lg.map((d) => d.version).join() === '1,2' && lg.every((d) => d.en && d.ar), lg);
}

// ---- 5. Word files: footer line and property, in the chosen language -------------------------------------
{
  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { docx: true, docxLang: 'ar' });
  const doc = await makeFile({ name: 'Note.docx', content: '# Note\n\nA short note in English.' }, 'Noura');
  const footer = await part(doc.buf, 'word/footer1.xml');
  const custom = await part(doc.buf, 'docProps/custom.xml');
  const body = await part(doc.buf, 'word/document.xml');
  const types = await part(doc.buf, '[Content_Types].xml');
  const rels = await part(doc.buf, 'word/_rels/document.xml.rels');
  check('with the label on in Arabic, the footer has the Arabic line, right to left', /أُعدّ بمساعدة الذكاء الاصطناعي/.test(footer) && /<w:bidi\/>/.test(footer) && /<w:rtl\/>/.test(footer), footer);
  check('and the document property holds it too', /أُعدّ بمساعدة الذكاء الاصطناعي/.test(custom) && /name="المساعدة بالذكاء الاصطناعي"/.test(custom), custom);
  check('the page points at the footer, and Word is told about both parts', /<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter1"\/>/.test(body) && /footer1\.xml/.test(rels) && /\/word\/footer1\.xml/.test(types) && /\/docProps\/custom\.xml/.test(types), { types, rels });
  check('the document itself is unchanged', body.includes('A short note in English.') && !/الذكاء/.test(body));

  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { docxLang: 'auto', text: { en: 'Drafted with AI help.' } });
  const en = await makeFile({ name: 'Note.docx', content: '# Note\n\nA short note in English.' }, 'Noura');
  const enFooter = await part(en.buf, 'word/footer1.xml');
  check('"the document’s own" language gives an English document the organisation’s English line, left to right', /Drafted with AI help\./.test(enFooter) && !/<w:bidi\/>/.test(enFooter) && /name="AI assistance"/.test(await part(en.buf, 'docProps/custom.xml')), enFooter);
  const ar = await makeFile({ name: 'ملاحظة.docx', content: '# ملاحظة\n\nملاحظة قصيرة بالعربية.' }, 'Noura');
  check('and an Arabic document the Arabic line', /أُعدّ بمساعدة الذكاء الاصطناعي/.test(await part(ar.buf, 'word/footer1.xml')));

  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { docx: false });
  const off = await makeFile({ name: 'Note.docx', content: '# Note\n\nA short note.' }, 'Noura');
  check('turned off again, a Word file has exactly the parts it had before', JSON.stringify(await parts(off.buf)) === JSON.stringify(plainParts), await parts(off.buf));

  const arOnly = await as(ADMIN, 'PUT', '/api/admin/notice/labels', { text: { ar: 'أعددناه بمساعدة الذكاء الاصطناعي.' } });
  check('saving the Arabic line keeps the English line as it was saved', arOnly.labels.text.en === 'Drafted with AI help.' && arOnly.labels.text.ar === 'أعددناه بمساعدة الذكاء الاصطناعي.', arOnly.labels.text);
  const enOnly = await as(ADMIN, 'PUT', '/api/admin/notice/labels', { text: { en: 'Drafted with AI help.' } });
  check('and saving the English line keeps the Arabic line', enOnly.labels.text.ar === 'أعددناه بمساعدة الذكاء الاصطناعي.', enOnly.labels.text);
  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { text: { ar: 'أُعدّ بمساعدة الذكاء الاصطناعي.' } });
}

// ---- 6. Desk letters: "reviewed by" only with a person's acceptance in the ledger --------------------------
{
  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { letters: true });
  const before = letterLabel('rv_not_decided');
  check('with no acceptance on record, the letter label does not say reviewed', !!before && before.en === 'Drafted with AI help.' && !/Reviewed|راجعه/.test(before.en + before.ar), before);
  const desk = await as(HEAD, 'GET', '/api/desks/licensing');
  const rv = desk.reviews.find((r: any) => r.ref === 'TL-2026-0408' && r.status === 'pending');
  check('the sample desk has the 0408 draft waiting', !!rv, desk.reviews.map((r: any) => r.ref));
  if (rv) {
    await as(HEAD, 'POST', `/api/reviews/${rv.id}/accept`, {});
    const after = await as(HEAD, 'GET', '/api/desks/licensing');
    const out = after.outbox.find((o: any) => o.review_id === rv.id);
    const body = String(out?.body || '');
    check('the queued letter ends each language with the label and who reviewed it', /Drafted with AI help\. Reviewed by Khalid Al Nuaimi\./.test(body) && /أُعدّ بمساعدة الذكاء الاصطناعي\. راجعه \S/.test(body), body.slice(-400));
    const ledger = all<any>("SELECT actor, data_json FROM ledger WHERE subject = ? AND action IN ('review.accepted', 'review.edited')", rv.id);
    check('the name comes from the acceptance in the ledger', ledger.length === 1 && ledger[0].actor === HEAD && JSON.parse(ledger[0].data_json).reviewedBy === HEAD, ledger);
    const review = await as(HEAD, 'GET', `/api/reviews/${rv.id}`);
    const kept = JSON.stringify(review);
    check('the review keeps the letter as accepted, without the label', !/Drafted with AI help/.test(kept), kept.slice(0, 300));
  }

  // Sent from a conversation (send_letter): "Reviewed by" names the person who approved that letter on its card,
  // and nobody when the AI second check (or "approve similar actions") let it go ahead.
  const ctxFor = (user: string, extra: Record<string, unknown> = {}) => ({ user: getUserById(user)!, jobId: null, touchClass: () => {}, cite: () => 1, ...extra }) as any;
  const draftOf = async (ref: string) => (await getTool('desk_draft')!.handler({ ref }, ctxFor(STAFF))).data?.reviewId as string | undefined;
  const send = getTool('send_letter')!;
  const queued = async (id: string) => String((await as(HEAD, 'GET', '/api/desks/licensing')).outbox.find((o: any) => o.review_id === id)?.body || '');
  const viaLine = (id: string) => all<any>("SELECT actor, data_json FROM ledger WHERE subject = ? AND action IN ('review.accepted', 'review.edited')", id).map((r) => ({ actor: r.actor, ...JSON.parse(r.data_json) }));

  const checked = await draftOf('TL-2026-0411');
  check('a fresh draft for 0411 is waiting', !!checked, checked);
  if (checked) {
    const ctx = ctxFor(STAFF, { reviewed: true });
    ctx.approved = { draft: send.draft!({ id: checked }, ctx), edited: false };
    await send.handler({ id: checked }, ctx);
    const body = await queued(checked);
    const line = viaLine(checked);
    check('a letter the second check let go out has the AI line and no "Reviewed by"', /Drafted with AI help\./.test(body) && /أُعدّ بمساعدة الذكاء الاصطناعي\./.test(body) && !/Reviewed by|راجعه/.test(body), body.slice(-300));
    check('its ledger line names nobody as reviewer', line.length === 1 && line[0].via === 'chat' && line[0].reviewedBy === null, line);
  }

  const approvedOnCard = await draftOf('TL-2026-0410');
  check('a fresh draft for 0410 is waiting', !!approvedOnCard, approvedOnCard);
  if (approvedOnCard) {
    // Noura's conversation; Khalid, the desk's approver, approved this letter on its card.
    const ctx = ctxFor(STAFF, { personApproved: true, approvedBy: HEAD });
    ctx.approved = { draft: send.draft!({ id: approvedOnCard }, ctx), edited: false };
    await send.handler({ id: approvedOnCard }, ctx);
    const body = await queued(approvedOnCard);
    const line = viaLine(approvedOnCard);
    check('a letter a person approved on its card names that person, not the owner of the conversation', /Reviewed by Khalid Al Nuaimi\./.test(body) && !/Reviewed by Noura/.test(body), body.slice(-300));
    check('its ledger line keeps who approved it', line.length === 1 && line[0].actor === STAFF && line[0].reviewedBy === HEAD, line);
  }

  // The same through a real card (#570): the two above hand the tool who approved, so they would pass if the
  // tool runner stopped passing it on. Here Noura's own conversation asks to send the letter, she says yes on the
  // card, and the runner sets who approved it.
  const viaCard = await draftOf('TL-2026-0409');
  check('a fresh draft for 0409 is waiting', !!viaCard, viaCard);
  if (viaCard) {
    k.script('notice_letter', [{ name: 'send_letter', arguments: { id: viaCard } }]);
    const run = await k.chat(STAFF, '[K:notice_letter] Send the letter for TL-2026-0409');
    const body = await queued(viaCard);
    const line = viaLine(viaCard);
    const card = run.approvals.find((a: any) => a.tool === 'send_letter');
    check('a letter sent from a conversation after a yes on its card names who said yes', card?.status === 'approved' && /Reviewed by Noura/.test(body) && /Drafted with AI help\./.test(body), { card: card && [card.status, card.decided_by], steps: run.steps.map((x: any) => [x.tool, x.status]), body: body.slice(-300) });
    check('its ledger line keeps who said yes', line.length === 1 && line[0].via === 'chat' && line[0].reviewedBy === STAFF, line);
  }

  await as(ADMIN, 'PUT', '/api/admin/notice/labels', { letters: false });
  check('turned off, the letter label is nothing again', letterLabel(rv?.id || 'x') === null);
}

k.done('notice-check');
