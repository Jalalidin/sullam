// A printed document's copies and layout (server/documents, web/pages/apps/DocumentPage.tsx). Issue 740: the
// sheet's date and the letter's own "Date:" line were today's on every view, so Copy 2 printed a month later
// disagreed with the original; the document is now dated when its original was printed, marked as a draft
// before that, and a copy says when and by whom it was reprinted. Issue 742: a bilingual sheet followed the
// screen language of whoever printed it; the side the Arabic goes on is now the organisation's setting
// (branding.letterArabicSide, from the pack's theme or Settings → Branding), the same for every reader.
// Offline; no model. Usage: node --import tsx scripts/document-copies-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { entityFor } = await import('../server/modules/registry.ts');
const { record } = await import('../server/ledger.ts');
const { getSetting } = await import('../server/db.ts');
const { longDate } = await import('../server/routines/templates.ts');

// The licensing application gets a printable decision letter, as a pack would give it (docs/PACK_FORMAT.md).
const ent = entityFor('licensing', 'application')!;
ent.documents = [{ id: 'decision', title: { en: 'Decision letter', ar: 'خطاب القرار' }, template: 'letter-conditional-approval', layout: 'bilingual' }];
const REC = 'app_0408';
const view = async (who = 'u_khalid') => (await k.raw(who, 'GET', `/api/documents/${REC}/decision`)).body;
const line = (text: string | null | undefined, start: string) => (text || '').split('\n').find((l) => l.startsWith(start)) || '';
const today = { en: longDate(new Date(), 'en'), ar: longDate(new Date(), 'ar') };

// 1. Not printed yet: dated today, as a draft.
const draft = await view();
k.check('an unprinted document is dated today and marked as a draft', draft?.document?.date?.draft === true && draft.document.date.en === today.en && draft.document.date.ar === today.ar, draft?.document?.date);

// 2. The original was printed on 2 November (written to the Ledger as the print route writes it).
record({ at: '2026-11-02T06:30:00.000Z', actor: 'u_khalid', actorType: 'user', action: 'document.issued', subject: REC, summary: 'Khalid Al Nuaimi printed “Decision letter” for TL-2026-0408.', data: { doc: 'decision', template: 'letter-conditional-approval', copy: 1 } });
const orig = await view();
const d = orig?.document;
k.check('once the original is printed the sheet carries its date, not today’s', d?.date?.draft === false && d.date.en === '2 November 2026' && d.date.ar === longDate(new Date('2026-11-02T06:30:00Z'), 'ar'), d?.date);
k.check('…and so does the letter’s own Date line, in English and Arabic', line(d?.en, 'Date:') === 'Date: 2 November 2026' && line(d?.ar, 'التاريخ:') === `التاريخ: ${d?.date?.ar}`, [line(d?.en, 'Date:'), line(d?.ar, 'التاريخ:')]);

// 3. Copy 2, printed today: the same date on the sheet and in the letter, and a line saying when and by whom.
const second = await k.raw('u_khalid', 'POST', `/api/documents/${REC}/decision/issue`, { reason: 'Conditions are written in by hand at the counter.' });
const after = await view();
const two = after?.issued?.[1];
k.check('a reprint is logged as copy 2', second.status === 200 && second.body?.copy === 2, second);
k.check('…and still carries the original’s date, on the sheet and in the letter', after?.document?.date?.en === '2 November 2026' && line(after?.document?.en, 'Date:') === 'Date: 2 November 2026', [after?.document?.date, line(after?.document?.en, 'Date:')]);
k.check('…while the copy says it was printed today, by whom, in both languages', two?.on?.en === today.en && two?.on?.ar === today.ar && two?.by_name?.en === 'Khalid Al Nuaimi' && two?.by_name?.ar === 'خالد النعيمي', two);
k.check('…and the original says when it was printed', after?.issued?.[0]?.on?.en === '2 November 2026', after?.issued?.[0]);

// 4. The layout is the organisation's, whoever reads it.
k.check('the pack’s default puts the Arabic on the right', getSetting<any>('branding', {}).letterArabicSide === 'right' && after?.document?.arabicSide === 'right', getSetting<any>('branding', {}));
const arabicReader = await view('u_noura');
k.check('an Arabic reader gets the same layout, side and date', arabicReader?.document?.layout === 'bilingual' && arabicReader.document.arabicSide === 'right' && arabicReader.document.date.en === '2 November 2026', arabicReader?.document);
const set = await k.raw('u_aisha', 'PUT', '/api/admin/branding', { letterArabicSide: 'left' });
const left = await view('u_noura');
const leftEn = await view();
k.check('an administrator can put the Arabic on the left, for every reader', set.status === 200 && left?.document?.arabicSide === 'left' && leftEn?.document?.arabicSide === 'left', [set.status, left?.document?.arabicSide]);
const wrong = await k.raw('u_aisha', 'PUT', '/api/admin/branding', { letterArabicSide: 'middle' });
const officer = await k.raw('u_noura', 'PUT', '/api/admin/branding', { letterArabicSide: 'right' });
k.check('…only right or left, and only with the branding permission', wrong.status === 400 && officer.status === 403 && getSetting<any>('branding', {}).letterArabicSide === 'left', [wrong.status, officer.status]);

k.done('document-copies-check');
