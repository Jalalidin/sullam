// Words on a page that mean a step needs the person, shared by Sullam's own browser (server/browser) and
// the person's own browser on the screen (server/screen, stage 16). Pattern matching catches the common
// buttons, not every one: the card and the person reading it are the control.

export type Said = { en: string; ar: string };
/**
 * The kind of step the words name. At "Act and report" the second check may answer for send, upload and
 * grant (accepting terms, letting an app in: server/browser/tools.ts CHECKABLE, a mission's terms). Pay,
 * signin, delete, access (giving someone access: taking it away is signin) and approve (approving, merging,
 * putting something live) stay the person's own.
 */
export type RiskyKind = 'pay' | 'signin' | 'delete' | 'upload' | 'grant' | 'access' | 'approve' | 'send';

/** What a click, a key or a submit would do that always needs the person, and its kind. First match wins. */
const RISKY: [RegExp, Said, RiskyKind][] = [
  [/\b(pay|payment|checkout|check out|buy|purchase|place (an |the )?order|order now|donate|transfer|top ?up)\b|ادفع|دفع|شراء|اشتر|إتمام الطلب|تحويل/i, { en: 'This would pay or buy something.', ar: 'هذا سيدفع أو يشتري شيئًا.' }, 'pay'],
  [/\b(sign ?in|log ?in|sign ?up|register|create (an )?account|continue with (google|apple|microsoft|facebook))\b|تسجيل الدخول|دخول|إنشاء حساب|التسجيل/i, { en: 'This would sign in or create an account.', ar: 'هذا سيسجّل الدخول أو ينشئ حسابًا.' }, 'signin'],
  [/\b(sign ?out|log ?out|revoke|disconnect|deactivate|turn off two|disable two)\b|تسجيل الخروج|خروج|إلغاء الربط|إبطال/i, { en: 'This would sign out or take access away.', ar: 'هذا سيسجّل الخروج أو يسحب صلاحية.' }, 'signin'],
  [/\b(delete|remove|erase|close (my )?account|cancel (my )?(account|subscription|order|booking|plan)|unsubscribe|discard|archive)\b|حذف|إزالة|إلغاء الاشتراك|إغلاق الحساب|أرشفة/i, { en: 'This would delete or cancel something.', ar: 'هذا سيحذف أو يلغي شيئًا.' }, 'delete'],
  [/\b(upload|attach( a)? file)\b|رفع|إرفاق ملف/i, { en: 'This would upload a file.', ar: 'هذا سيرفع ملفًا.' }, 'upload'],
  [/\b(invite|add (a )?(member|people|user|collaborator)|transfer ownership|make (an )?(admin|owner)|change role|grant)\b|دعوة|إضافة عضو|نقل الملكية|مشرف/i, { en: 'This would give someone access.', ar: 'هذا سيمنح أحدًا صلاحية.' }, 'access'],
  [/\b(allow|authori[sz]e|accept( all)?|agree|give access|connect (my )?account|install)\b|السماح|منح|أوافق|موافق|قبول|تثبيت/i, { en: 'This would grant access or accept terms.', ar: 'هذا سيمنح صلاحية أو يقبل شروطًا.' }, 'grant'],
  [/\b(approve|merge|deploy|release|go live|squash)\b|اعتماد|دمج|نشر الإصدار/i, { en: 'This would approve or merge something.', ar: 'هذا سيعتمد أو يدمج شيئًا.' }, 'approve'],
  [/\b(send|submit|post|publish|share|reply|comment|book( now)?|reserve|confirm|apply|subscribe|save changes)\b|إرسال|أرسل|نشر|مشاركة|ردّ|تعليق|حجز|تأكيد|تقديم|اشترك|حفظ التغييرات/i, { en: 'This would send or submit something.', ar: 'هذا سيرسل أو يقدّم شيئًا.' }, 'send'],
];

/** Pressing Return or submitting a form: it usually sends what is filled in. */
export const ENTER: Said = { en: 'Pressing Return could send what is filled in.', ar: 'ضغط Return قد يرسل ما تمّت تعبئته.' };

/**
 * What a control that sends a form does, from the form itself (server/browser/reading.ts, Item.submits),
 * whatever its words say. A form sent by GET to its own site (a search, a filter) is not one of these.
 */
const BUILT: Record<'card' | 'password' | 'code' | 'file' | 'away' | 'post', [Said, RiskyKind]> = {
  card: [{ en: 'This sends a form with a card field, so it would pay.', ar: 'هذا يرسل نموذجًا فيه حقل بطاقة، لذا سيدفع.' }, 'pay'],
  password: [{ en: 'This sends a form with a password field, so it would sign in.', ar: 'هذا يرسل نموذجًا فيه حقل كلمة مرور، لذا سيسجّل الدخول.' }, 'signin'],
  code: [{ en: 'This sends a form with a one-time code, so it would confirm a sign-in or a payment.', ar: 'هذا يرسل نموذجًا فيه رمز لمرة واحدة، لذا سيؤكد تسجيل دخول أو دفعة.' }, 'signin'],
  file: [{ en: 'This sends a form with a file in it, so it would upload that file.', ar: 'هذا يرسل نموذجًا فيه ملف، لذا سيرفع ذلك الملف.' }, 'upload'],
  away: [{ en: 'This sends a form to another site.', ar: 'هذا يرسل نموذجًا إلى موقع آخر.' }, 'send'],
  post: [{ en: 'This sends a form to the site.', ar: 'هذا يرسل نموذجًا إلى الموقع.' }, 'send'],
};
/**
 * Why sending this form needs the person, from the form itself, and whether that names a field or another
 * site (strong: it goes on the card even when the control's words also say something), or null.
 */
export function builtOf(s?: { method?: string; fields?: string[]; to?: string } | null): { why: Said; strong: boolean } | null {
  if (!s) return null;
  const f = new Set(s.fields || []);
  const key = f.has('card') ? 'card' : f.has('password') ? 'password' : f.has('code') ? 'code' : f.has('file') ? 'file' : s.to ? 'away' : s.method === 'post' ? 'post' : null;
  return key ? { why: BUILT[key][0], strong: key !== 'post' } : null;
}

/** Why these words need the person, in both languages, or null. */
export function riskyOf(words: string): Said | null {
  for (const [re, why] of RISKY) if (re.test(words)) return why;
  return null;
}
/** Why these words need the person, in English, or ''. */
export const riskyWhy = (words: string) => riskyOf(words)?.en || '';
/** The Arabic for an English reason given by riskyWhy or ENTER (the English when it is not one of them). */
export function riskyAr(en: string): string {
  if (en === ENTER.en) return ENTER.ar;
  for (const [, why] of RISKY) if (why.en === en) return why.ar;
  for (const [why] of Object.values(BUILT)) if (why.en === en) return why.ar;
  return en;
}
/** Which kind of risky step an English reason names; pressing Return (its own sentence) sends. */
export const kindOfWhy = (why: string): RiskyKind => RISKY.find(([, w]) => w.en === why)?.[2] || Object.values(BUILT).find(([w]) => w.en === why)?.[1] || 'send';
/** What a button's words say it does besides putting a file in (send, pay, accept…), in English, or ''. */
export const alsoDoes = (words: string) => RISKY.find(([re, , k]) => k !== 'upload' && re.test(words))?.[1].en || '';

/**
 * A field Sullam never types into or reads aloud: passwords, card numbers, security codes, one-time codes,
 * PINs. Matched on a field's label, name, placeholder or id. Its source is also built into the page script
 * of Sullam's own browser (server/browser/reading.ts), so keep it a plain pattern.
 */
export const SECRET = /password|passcode|passphrase|(^|[^a-z])(pass|pwd|otp|pin|cvv|cvc|csc|iban)([^a-z]|$)|card.?(number|no)|cc.?num|security.?code|expir|one.?time|verification.?code|كلمة (السر|المرور)|رقم البطاقة|رمز (التحقق|الأمان)|الرمز السري/i;
