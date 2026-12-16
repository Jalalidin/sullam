// A Library file can be withdrawn or have its access changed, and a new version of one language
// leaves a notice on the other (issues 488 and 483). Nothing is closed just because the wording
// looks like a cancellation: the uploader chooses, and that choice is recorded.
//
//   node --import tsx scripts/library-retire-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const NOURA = 'u_noura';
const AISHA = 'u_aisha';
const OMAR = 'u_omar';
const KHALID = 'u_khalid';

const WITHDRAWN_EN = 'This document was withdrawn.';
const TWIN_EN = 'A newer version exists in the other language.';
const TWIN_AR = 'يوجد إصدار أحدث باللغة الأخرى.';

async function upload(user: string, name: string, text: string, fields: Record<string, string>) {
  const form = new FormData();
  form.set('file', new File([text], name, { type: 'text/plain' }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const res = await k.app.fetch(new Request('http://x/api/library/upload', { method: 'POST', headers: { cookie: await k.login(user) }, body: form }));
  const raw = await res.text();
  let body: any = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = { raw };
  }
  if (res.status >= 400) throw new Error(`upload ${name} → ${res.status} ${raw.slice(0, 400)}`);
  return body as { document: { id: string; status?: string; version?: string }; cancelCandidates?: { id: string; number?: string; year?: string }[]; twin?: { id?: string } };
}

const searchText = async (user: string, q: string) => JSON.stringify((await k.as(user, 'POST', '/api/library/search', { q, mode: 'keyword' })).results || []);
const opened = (user: string, id: string) => k.raw(user, 'GET', `/api/library/documents/${id}`);
const statusOf = async (user: string, id: string) => (await opened(user, id)).body?.document?.status as string | undefined;

function citesOf(thread: any) {
  return (thread?.messages || []).flatMap((m: any) => m.citations || []);
}

// ---- withdraw the file, and keep a citation that says so (issue 488) --------------------------------
const mistaken = await upload(NOURA, 'mistake.txt', 'The quillwithdraw8841 note was filed by mistake.\n', {
  title: 'Mistake note',
  collection: 'Guides',
  acl: JSON.stringify(['all']),
});
const mistakeId = mistaken.document.id;
k.check('search finds a file before it is withdrawn', (await searchText(NOURA, 'quillwithdraw8841')).includes('quillwithdraw8841'));
k.script('wd', [{ name: 'search_knowledge', arguments: { query: 'quillwithdraw8841' } }]);
const cited = await k.chat(NOURA, '[K:wd] Where is quillwithdraw8841 mentioned?');
k.check('an answer cites the file', cited.outs.some((o) => o.includes('quillwithdraw8841')));

const stranger = await k.raw(OMAR, 'DELETE', `/api/library/documents/${mistakeId}`);
k.check('someone else cannot withdraw a document', stranger.status === 403, stranger.status);

const withdrawn = await k.raw(NOURA, 'DELETE', `/api/library/documents/${mistakeId}`);
k.check('the uploader can withdraw a document', withdrawn.status < 300 && withdrawn.body?.withdrawn === true, withdrawn.status);

const page = await opened(NOURA, mistakeId);
const pageText = JSON.stringify(page.body || {});
k.check(
  'opening a withdrawn document says so and does not return its text',
  page.status < 300 && page.body?.withdrawn === true && pageText.includes(WITHDRAWN_EN) && !pageText.includes('quillwithdraw8841'),
  { status: page.status, withdrawn: page.body?.withdrawn },
);
const file = await k.raw(NOURA, 'GET', `/api/library/file/${mistakeId}`);
k.check('the file link does not return the text', file.status !== 200 || !String(file.text || '').includes('quillwithdraw8841'), file.status);
k.check('search no longer returns the text', !(await searchText(NOURA, 'quillwithdraw8841')).includes('quillwithdraw8841'));
k.script('wd2', [{ name: 'search_knowledge', arguments: { query: 'quillwithdraw8841' } }]);
const after = await k.chat(NOURA, '[K:wd2] Look up quillwithdraw8841 again.');
// The person's own question is echoed when nothing is found. The document's sentence must not be.
k.check('a later answer does not return the text', !after.outs.some((o) => o.includes('filed by mistake')));

const again = await k.as(NOURA, 'GET', `/api/threads/${cited.threadId}`);
const againText = JSON.stringify(citesOf(again));
k.check('a reopened chat says the cited document was withdrawn', againText.includes(WITHDRAWN_EN) && !againText.includes('quillwithdraw8841'));

const ledger = JSON.stringify((await k.as(AISHA, 'GET', '/api/ledger?action=library.document.withdrawn&limit=30')).entries || []);
k.check('the ledger records the withdrawal by id only', ledger.includes(mistakeId) && !ledger.includes('quillwithdraw8841') && !ledger.includes('Mistake note'));

const others = await upload(NOURA, 'other.txt', 'adminwithdraw3391 belongs to the uploader.\n', {
  title: 'Another note',
  collection: 'Guides',
  acl: JSON.stringify(['all']),
});
const byAdmin = await k.raw(AISHA, 'DELETE', `/api/library/documents/${others.document.id}`);
k.check('an administrator can withdraw a document they did not upload', byAdmin.status < 300 && byAdmin.body?.withdrawn === true, byAdmin.status);
k.check('search drops that document too', !(await searchText(AISHA, 'adminwithdraw3391')).includes('adminwithdraw3391'));

// ---- change who can see it, without uploading again (issue 488) ---------------------------------------
const limited = await upload(NOURA, 'limited.txt', 'aclprivate7721 stays with one person.\n', {
  title: 'Desk note',
  collection: 'Guides',
  classification: 'internal',
  acl: JSON.stringify(['all']),
});
const limitedId = limited.document.id;
k.check('the note is visible before its access changes', (await opened(OMAR, limitedId)).status < 300);
const notTheirs = await k.raw(KHALID, 'PATCH', `/api/library/documents/${limitedId}`, { acl: ['user:u_khalid'] });
k.check('someone else cannot change access', notTheirs.status === 403, notTheirs.status);
const tooHigh = await k.raw(NOURA, 'PATCH', `/api/library/documents/${limitedId}`, { classification: 'secret' });
k.check('a class above the uploader’s clearance is refused', tooHigh.status === 403, tooHigh.status);
const moved = await k.raw(NOURA, 'PATCH', `/api/library/documents/${limitedId}`, { acl: ['user:u_noura'], classification: 'confidential' });
k.check('the uploader changes who can see it and its class', moved.status < 300 && moved.body?.document?.classification === 'confidential', moved.status);
k.check('a person left off the list cannot open it', (await opened(OMAR, limitedId)).status === 404);
k.check('a person left off the list cannot search it', !(await searchText(OMAR, 'aclprivate7721')).includes('aclprivate7721'));
k.check('the uploader can still open it', (await opened(NOURA, limitedId)).status < 300);
const accessLedger = JSON.stringify((await k.as(AISHA, 'GET', '/api/ledger?action=library.document.access&limit=30')).entries || []);
k.check('the ledger records the access change without the document text', accessLedger.includes(limitedId) && !accessLedger.includes('aclprivate7721') && !accessLedger.includes('Desk note'));

// ---- one language, no twin: a new version behaves as it does today (issue 483) -------------------------
const sole = await upload(NOURA, 'sole-v1.txt', 'solelangmarker3301 is the first edition of the stall rule.\n', {
  title: 'Stall rule',
  collection: 'Guides',
  version: '1',
  validFrom: '2020-01-01',
  acl: JSON.stringify(['all']),
});
const soleNext = await upload(NOURA, 'sole-v2.txt', 'solelangmarker3301 is the second edition of the stall rule.\n', {
  title: 'Stall rule',
  collection: 'Guides',
  version: '2',
  supersedes: sole.document.id,
  acl: JSON.stringify(['all']),
});
k.check('a single-language library still retires the old version', (await statusOf(NOURA, sole.document.id)) === 'superseded');
k.check('a single-language library still serves the new version', (await statusOf(NOURA, soleNext.document.id)) === 'current');
k.check('a document with no other language is not marked as needing one', (await opened(NOURA, sole.document.id)).body?.document?.needsMatch !== true);
const soleHits = await searchText(NOURA, 'solelangmarker3301');
k.check('default search uses the version in force', soleHits.includes(soleNext.document.id) && !soleHits.includes(sole.document.id));

// ---- the other language stays, with a notice, until the uploader deals with it (issue 483) -------------
const english = await upload(NOURA, 'twin-en-v1.txt', 'twinmarkerEN5519 is the English stall rule, version one.\n', {
  title: 'Stall rule bilingual',
  collection: 'Guides',
  lang: 'en',
  version: '1',
  validFrom: '2020-01-01',
  acl: JSON.stringify(['all']),
});
const arabic = await upload(NOURA, 'twin-ar-v1.txt', 'twinmarkerAR5519 هو نص القاعدة بالعربية، الإصدار الأول.\n', {
  title: 'قاعدة الأكشاك',
  title_ar: 'قاعدة الأكشاك',
  collection: 'Guides',
  lang: 'ar',
  version: '1',
  validFrom: '2020-01-01',
  pairWith: english.document.id,
  acl: JSON.stringify(['all']),
});
k.script('twin', [{ name: 'search_knowledge', arguments: { query: 'twinmarkerAR5519' } }]);
const beforeTwin = await k.chat(NOURA, '[K:twin] ماذا تقول twinmarkerAR5519؟');
k.check('the Arabic twin is found before the English replacement', beforeTwin.outs.some((o) => o.includes('twinmarkerAR5519')));
// Stored against version 1. After version 2, a reopened chat should name the replacement.
k.script('cite', [{ name: 'search_knowledge', arguments: { query: 'twinmarkerEN5519' } }]);
const citedEn = await k.chat(NOURA, '[K:cite] What does twinmarkerEN5519 say?');

const englishNext = await upload(NOURA, 'twin-en-v2.txt', 'twinmarkerEN5519 is the English stall rule, version two.\n', {
  title: 'Stall rule bilingual',
  collection: 'Guides',
  lang: 'en',
  version: '2',
  supersedes: english.document.id,
  acl: JSON.stringify(['all']),
});
const arPage = await opened(NOURA, arabic.document.id);
k.check('the English version was replaced', (await statusOf(NOURA, english.document.id)) === 'superseded' && (await statusOf(NOURA, englishNext.document.id)) === 'current');
k.check('the Arabic twin is still current', arPage.body?.document?.status === 'current', arPage.body?.document?.status);
const arNotice = JSON.stringify(arPage.body?.document?.twinNotice || arPage.body?.twinNotice || {});
k.check(
  'the Arabic document says a newer version exists in the other language',
  arPage.body?.document?.needsMatch === true && arNotice.includes(TWIN_EN) && arNotice.includes(TWIN_AR),
  arPage.body?.document?.needsMatch,
);
k.script('twin2', [{ name: 'search_knowledge', arguments: { query: 'twinmarkerAR5519' } }]);
const arabicAnswer = await k.chat(NOURA, '[K:twin2] ماذا بقي من twinmarkerAR5519؟');
const arabicOut = arabicAnswer.outs.join('\n');
k.check('an Arabic question’s result mentions the newer other-language version', arabicOut.includes(TWIN_EN) && arabicOut.includes(TWIN_AR) && arabicOut.includes('twinmarkerAR5519'));

const unresolved = (await k.as(NOURA, 'GET', '/api/library/documents?needsMatch=1')).documents || [];
k.check(
  'the unresolved-twin list is that Arabic document',
  unresolved.length === 1 && unresolved[0].id === arabic.document.id && unresolved[0].needsMatch === true,
  unresolved.map((d: any) => d.id),
);

// Both versions stay visible to this person, so the reopened chat may name the new one.
const reopened = JSON.stringify(citesOf(await k.as(NOURA, 'GET', `/api/threads/${citedEn.threadId}`)));
k.check(
  'a reopened chat names the version that replaced the one it used',
  reopened.includes('replaced by version 2') && reopened.includes(englishNext.document.id),
  reopened.slice(0, 500),
);

// A replacement the reader cannot see is not named.
const hiddenV1 = await upload(NOURA, 'hidden-v1.txt', 'citeword6612 is the public rule.\n', {
  title: 'Public rule',
  collection: 'Guides',
  version: '1',
  validFrom: '2020-01-01',
  acl: JSON.stringify(['all']),
});
k.script('hide', [{ name: 'search_knowledge', arguments: { query: 'citeword6612' } }]);
const hiddenChat = await k.chat(NOURA, '[K:hide] Where is citeword6612 written?');
await upload(NOURA, 'hidden-v2.txt', 'citeword6612 is now secret. ZX991 must not leak.\n', {
  title: 'Secret replacement ZX991',
  collection: 'Guides',
  version: '2',
  supersedes: hiddenV1.document.id,
  acl: JSON.stringify(['user:u_noura']),
  classification: 'confidential',
});
const asAisha = JSON.stringify(citesOf(await k.as(AISHA, 'GET', `/api/threads/${hiddenChat.threadId}`)));
k.check('a reader who cannot see the new version is not shown its title', !asAisha.includes('ZX991') && !asAisha.includes('Secret replacement'));
const asNoura = JSON.stringify(citesOf(await k.as(NOURA, 'GET', `/api/threads/${hiddenChat.threadId}`)));
k.check('the person who can see the new version is told it replaced the old one', asNoura.includes('replaced by version 2') && !asNoura.includes('ZX991'));

// ---- wording that cancels an earlier circular asks, and waits (issue 483) -----------------------------
async function circular(title: string, text: string, version: string, year: string) {
  return upload(NOURA, `${version}.txt`, text, {
    title,
    collection: 'Circulars',
    version,
    validFrom: `${year}-01-01`,
    acl: JSON.stringify(['all']),
  });
}
const c41 = await circular('Circular 41 of 2019', 'Circular no. 41 of 2019 keeps the stall fee. circ41marker2019 is the mark.\n', '41', '2019');
const c52 = await circular('Circular 52 of 2017', 'Circular no. 52 of 2017 sets the inspection day.\n', '52', '2017');
const c53 = await circular('Circular 53 of 2016', 'Circular no. 53 of 2016 sets the sign size.\n', '53', '2016');
const hijri = await upload(NOURA, 'hijri.txt', 'هذا التعميم رقم ٤١ لسنة ١٤٤٦. oldhijri4419\n', {
  title: 'تعميم ٤١ لسنة ١٤٤٦',
  title_ar: 'تعميم ٤١ لسنة ١٤٤٦',
  collection: 'Circulars',
  lang: 'ar',
  version: '41',
  validFrom: '2024-01-01',
  acl: JSON.stringify(['all']),
});

const cancels = await upload(NOURA, 'cancels.txt', 'This circular cancels circular no. 41 of 2019 and sets a new fee.\n', {
  title: 'Circular on fees',
  collection: 'Circulars',
  acl: JSON.stringify(['all']),
});
const supersedes = await upload(NOURA, 'supersedes.txt', 'This circular supersedes circular no. 52 of 2017.\n', {
  title: 'Circular on inspections',
  collection: 'Circulars',
  acl: JSON.stringify(['all']),
});
const amends = await upload(NOURA, 'amends.txt', 'This circular amends circular no. 53 of 2016.\n', {
  title: 'Circular on signs',
  collection: 'Circulars',
  acl: JSON.stringify(['all']),
});
const arabicCancel = await upload(NOURA, 'yulgha.txt', 'يُلغى التعميم رقم ٤١ لسنة ١٤٤٦ ويحل محل العمل السابق.\n', {
  title: 'تعميم لاحق',
  title_ar: 'تعميم لاحق',
  collection: 'Circulars',
  lang: 'ar',
  acl: JSON.stringify(['all']),
});
const none = await upload(NOURA, 'none.txt', 'This circular cancels circular no. 99 of 1888. nomatchmarker2290\n', {
  title: 'Circular with no match',
  collection: 'Circulars',
  acl: JSON.stringify(['all']),
});

const picked = (body: { cancelCandidates?: { id: string }[] }, id: string) => (body.cancelCandidates || []).some((c) => c.id === id);
k.check('a circular that says it cancels no. 41 of 2019 asks the uploader to choose', picked(cancels, c41.document.id), cancels.cancelCandidates);
k.check('“supersedes” asks the same way', picked(supersedes, c52.document.id), supersedes.cancelCandidates);
k.check('“amends” asks the same way', picked(amends, c53.document.id), amends.cancelCandidates);
k.check('Arabic wording and Arabic-Indic digits ask the same way', picked(arabicCancel, hijri.document.id), arabicCancel.cancelCandidates);
k.check('a number that matches nothing does not ask', (none.cancelCandidates || []).length === 0);
k.check(
  'nothing closes before the uploader chooses',
  (await statusOf(NOURA, c41.document.id)) === 'current' &&
    (await statusOf(NOURA, c52.document.id)) === 'current' &&
    (await statusOf(NOURA, c53.document.id)) === 'current' &&
    (await statusOf(NOURA, hijri.document.id)) === 'current',
);

const choice = await k.raw(NOURA, 'POST', `/api/library/documents/${cancels.document.id}/choice`, { candidateId: c41.document.id, choice: 'end' });
k.check('the uploader’s choice is accepted', choice.status < 300, choice.status);
k.check('the earlier circular ends only after that choice', (await statusOf(NOURA, c41.document.id)) !== 'current');
k.check('a circular the uploader did not choose stays current', (await statusOf(NOURA, c52.document.id)) === 'current');
const choiceLedger = JSON.stringify((await k.as(AISHA, 'GET', '/api/ledger?action=library.document.choice&limit=30')).entries || []);
k.check(
  'the ledger names both documents and not the circular’s text',
  choiceLedger.includes(cancels.document.id) && choiceLedger.includes(c41.document.id) && !choiceLedger.includes('circ41marker2019') && !choiceLedger.includes('Circular 41'),
);

const ignored = await k.raw(NOURA, 'POST', `/api/library/documents/${amends.document.id}/choice`, { candidateId: c53.document.id, choice: 'ignore' });
k.check('ignoring a detection changes nothing', ignored.status < 300 && (await statusOf(NOURA, c53.document.id)) === 'current', ignored.status);

k.done('library-retire-check');
