// One way to put a failure into words for people (stage 7A). Screens show a failure through errorText,
// toastError (ui/overlays.tsx) or LoadError, never through an Error's own message:
// - a sentence the server wrote for people passes; in Arabic, the server's own Arabic (error_ar or ar),
//   else the sentence if it is known here, else a plain Arabic line with the English after it;
// - anything technical (a code, a stack, an HTML page, the browser's own words, a bare status) becomes a
//   plain sentence for its kind of failure. The cause stays in the console and the server's log.
import { currentLang, isArabic, type Lang } from './i18n.tsx';

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status: number, data: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** The message of an ApiError (status 0) when the request never reached the server. */
export const NETWORK_ERROR = 'Could not reach the server.';

type Words = { en: string; ar: string };
const OFFLINE: Words = { en: 'Could not connect. Check the connection, then try again.', ar: 'تعذّر الاتصال. تحقّق من الاتصال ثم أعد المحاولة.' };
const SERVER: Words = { en: 'Something went wrong. Try again in a moment.', ar: 'حدث خطأ. أعد المحاولة بعد قليل.' };
const PAGE: Words = { en: 'Something went wrong on this page. Try again.', ar: 'حدث خطأ في هذه الصفحة. أعد المحاولة.' };
const REFUSED: Words = { en: 'The browser did not allow that. Check its permission for Sullam, then try again.', ar: 'لم يسمح المتصفح بذلك. تحقّق من أذوناته لسُلّم ثم أعد المحاولة.' };
const BY_STATUS: Record<number, Words> = {
  400: { en: 'That could not be done. Check what you entered, then try again.', ar: 'تعذّر ذلك. راجع ما أدخلته ثم أعد المحاولة.' },
  401: { en: 'Your sign-in has ended. Sign in again.', ar: 'انتهت جلستك. سجّل الدخول من جديد.' },
  403: { en: 'You do not have access to this.', ar: 'لا تملك صلاحية الوصول إلى هذا.' },
  404: { en: 'This is no longer here. It may have been deleted.', ar: 'لم يعد هذا موجودًا، فربما حُذف.' },
  409: { en: 'This changed in the meantime. Reload, then try again.', ar: 'تغيّر هذا في أثناء ذلك. أعد التحميل ثم حاول مجددًا.' },
  413: { en: 'That is too large to send.', ar: 'هذا أكبر من أن يُرسل.' },
  422: { en: 'That could not be done. Check what you entered, then try again.', ar: 'تعذّر ذلك. راجع ما أدخلته ثم أعد المحاولة.' },
  429: { en: 'Too many requests at once. Wait a moment, then try again.', ar: 'طلبات كثيرة في وقت واحد. انتظر قليلًا ثم أعد المحاولة.' },
};

/** How browsers word a request or a code file that never arrived. */
export const FETCH_FAILED = /failed to fetch|load failed|networkerror|network error|dynamically imported module|importing a module script|error loading/i;

// Words that only a program writes: error codes, stack frames, markup, JSON, the runtime's own phrasing,
// and the bare status names a server sends when nobody wrote a sentence.
const TECHNICAL = new RegExp(
  [
    String.raw`\bE(?:CONN\w+|NOTFOUND|TIMEDOUT|AI_AGAIN|NOENT|ACCES|PERM|PIPE|EXIST|ISDIR|NOTDIR|ADDRINUSE|HOSTUNREACH|NETUNREACH|MFILE|NOSPC)\b`,
    String.raw`\b(?:SQLITE_[A-Z_]+|ERR_[A-Z_]+)\b`,
    String.raw`Cannot read propert|is not a function|is not defined|is not iterable|Maximum call stack|\bundefined\b|\bnull\b|\bNaN\b`,
    String.raw`Unexpected (?:token|end of|character)|in JSON at|JSON\.parse|\[object \w+\]|Failed to (?:execute|construct|read|set) '`,
    String.raw`<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>|\bat (?:async )?[\w.$<>]+ \(|\.(?:ts|tsx|js|mjs|cjs):\d+`,
    String.raw`^\s*[{[]|^(?:HTTP )?\d{3}(?:$|:|\s+[A-Z])|\bstatus code \d{3}\b`,
    String.raw`^(?:Request failed|Internal Server Error|Bad Gateway|Bad Request|Service Unavailable|Gateway Time-?out|Not Implemented|Forbidden|Unauthorized|Too Many Requests|Payload Too Large|Conflict|Unprocessable Entity|Error|Unknown error)\.?$`,
  ].join('|'),
);

/** True for text no person should be shown as it is. */
export function looksTechnical(msg: string): boolean {
  return !msg.trim() || msg.length > 400 || TECHNICAL.test(msg);
}

// The server's sentences people meet most often, in Arabic, for when it did not send its own.
const KNOWN_AR: [RegExp, string | ((m: RegExpMatchArray) => string)][] = [
  [/^Something went wrong on the server/, SERVER.ar],
  [/^That is too large to send/, BY_STATUS[413].ar],
  [/^(?:[\w ]+ )?not found\.?$|^No such [\w ]+\.?$/i, BY_STATUS[404].ar],
  [/does not exist,? or (?:your access does not include it|you do not have access to it)/, 'هذا غير موجود، أو لا يشمله وصولك.'],
  [/^Sign in first/, 'سجّل الدخول أولًا.'],
  [/^Your current password is not right/, 'كلمة المرور الحالية غير صحيحة.'],
  [/^This installation is already set up/, 'هذا التثبيت مُعدّ من قبل. سجّل الدخول بدلًا من ذلك.'],
  [/^Only an? (?:administrator|admin)\b/, 'هذا متاح للمسؤول فقط.'],
  [/^Your role cannot add documents to the library/, 'لا يسمح دورك بإضافة مستندات إلى المكتبة.'],
  [/^Your role cannot do this/, 'لا يسمح دورك بهذا.'],
  [/^Your role can read this record but not add notes to it/, 'يسمح لك دورك بقراءة هذا السجل دون إضافة ملاحظات إليه.'],
  [/^Using a subscription is turned off here/, 'استخدام الاشتراك متوقف هنا. اسأل المسؤول.'],
  [/^Your administrator has turned off personal AI accounts/, 'أوقف المسؤول حسابات الذكاء الاصطناعي الشخصية.'],
  [/^That model is not available to you/, 'هذا النموذج غير متاح لك.'],
  [/looks like a password, key or card number/, 'يبدو هذا كلمة مرور أو مفتاحًا أو رقم بطاقة، والذاكرة ليست مكانه.'],
  [/^Open this on your phone/, 'افتح هذا على هاتفك.'],
  [/^Pair this phone with your Mac first/, 'اربط هذا الهاتف بجهاز الماك أولًا.'],
  [/^Do this on your Mac/, 'افعل هذا على جهاز الماك، من تطبيق سُلّم.'],
  [/^That call is over/, 'انتهت هذه المكالمة.'],
  [/^The original file is missing/, 'الملف الأصلي مفقود.'],
  [/is no longer waiting/, 'لم يعد هذا بانتظار ردّ.'],
  [/(?:was )?already (?:been )?decided/, 'تم البت في هذا من قبل.'],
  [/^Say what to be reminded of/, 'اكتب ما تريد التذكير به.'],
  [/^Pick a time that is still ahead/, 'اختر وقتًا لم يأتِ بعد.'],
  [/^Give the project a name/, 'أعطِ المشروع اسمًا.'],
  [/^Give the workflow a name/, 'أعطِ سير العمل اسمًا.'],
  [/^Write the (?:question|note) first/, 'اكتب النص أولًا.'],
  [/^Choose a file to upload/, 'اختر ملفًا لرفعه.'],
  [/^Files must be (\d+) MB or smaller/, (m) => `يجب ألا يزيد حجم الملف على ${m[1]} ميغابايت.`],
  [/^You cannot stop this job/, 'لا يمكنك إيقاف هذه المهمة.'],
  [/^You have (\d+) goals\. Archive one first/, (m) => `لديك ${m[1]} هدفًا. أرشف واحدًا أولًا.`],
  // The desk engine's sentences (pages/desks).
  [/^Say briefly why/, 'اذكر السبب باختصار ليتعلّم منه سُلّم.'],
  [/can read drafts but not decide/, 'يسمح دورك بقراءة المسودات دون البت فيها.'],
  [/already approved this lesson/, 'سبق أن اعتمدت هذا الدرس، ويلزم اعتماد شخص ثانٍ.'],
  [/Test the lesson on past cases/, 'اختبر الدرس على حالات سابقة قبل اعتماده.'],
  [/being tested now/, 'يجري اختبار هذا الدرس الآن.'],
  [/already past testing/, 'تجاوز هذا الدرس مرحلة الاختبار.'],
  [/not waiting for approval/, 'هذا الدرس ليس بانتظار الاعتماد.'],
  [/not in shadow mode/, 'هذا الدرس ليس في وضع الظل.'],
  [/^Not ready yet/, 'المهمة ليست جاهزة بعد للانتقال إلى الدرجة التالية.'],
  [/one rung at a time/, 'ترتقي المهمة درجة واحدة في كل مرة.'],
  [/^At Watch/, 'في درجة المراقبة يكتفي سُلّم بالملاحظة. ارفع المهمة إلى درجة الاقتراح أولًا.'],
  [/already at that rung/, 'المهمة في هذه الدرجة بالفعل.'],
  [/can no longer be rejected/, 'لم يعد من الممكن رفض هذا الدرس.'],
  [/(?:approve|reject) lessons/, 'لا يعتمد الدروس أو يرفضها إلا مالك المكتب أو رئيس قسم عضو فيه أو مسؤول النظام.'],
  [/Only desk members/, 'هذا الإجراء متاح لأعضاء المكتب فقط.'],
  [/Only the desk owner/, 'هذا الإجراء متاح لمالك المكتب أو لمسؤول النظام فقط.'],
  [/Only a .* can sign off/, 'لا يعتمد الموافقة المشروطة إلا رئيس القسم.'],
  [/^Assigned to/, 'هذه المسودة مسندة إلى شخص آخر.'],
  [/Choose at least one/, 'اختر مسودة واحدة على الأقل.'],
  [/not a member of this desk/, 'لست عضوًا في هذا المكتب.'],
  [/no sealed test cases/, 'لا توجد حالات اختبار مختومة لهذه المهمة بعد.'],
];

const statusOf = (e: unknown): number => (e instanceof ApiError ? e.status : typeof (e as any)?.status === 'number' ? (e as any).status : -1);

/** The sentence for a failure, in the reader's language. Works for an ApiError, any Error, or a string. */
export function errorText(e: unknown, lang: Lang = currentLang()): string {
  const pick = (w: Words) => (lang === 'ar' ? w.ar : w.en);
  const status = statusOf(e);
  if (status === 0) return pick(OFFLINE);
  const msg = String(typeof e === 'string' ? e : ((e as Error)?.message ?? '')).trim();
  if (msg === NETWORK_ERROR || FETCH_FAILED.test(msg)) return pick(OFFLINE);
  // The browser refused something (the clipboard, the microphone, a download): say so, not its own words.
  if (typeof DOMException !== 'undefined' && e instanceof DOMException) return e.name === 'NotAllowedError' || e.name === 'SecurityError' ? pick(REFUSED) : pick(PAGE);
  // A program error in the page itself (a TypeError and the like) says nothing a person can act on.
  const pageBug = e instanceof Error && !(e instanceof ApiError) && /^(?:Type|Reference|Syntax|Range|Internal|Eval|URI)Error$/.test(e.name);
  // A string is a failure the server kept (a job's, a test's); an Error from the page itself is the page's.
  if (pageBug || looksTechnical(msg)) return pick(BY_STATUS[status] || (e instanceof Error && !(e instanceof ApiError) ? PAGE : SERVER));
  if (lang !== 'ar' || isArabic(msg)) return msg;
  const data = e instanceof ApiError ? e.data : null;
  const own = data && (typeof data.error_ar === 'string' ? data.error_ar : typeof data.ar === 'string' ? data.ar : '');
  if (own) return own;
  for (const [re, out] of KNOWN_AR) {
    const m = msg.match(re);
    if (m) return typeof out === 'string' ? out : out(m);
  }
  return `تعذّر إتمام الطلب: ${msg}`;
}

/** True for the sentence errorText gives when nothing reached the server (LoadError words it its own way). */
export const isOffline = (text: string | null | undefined) => !!text && (text === OFFLINE.en || text === OFFLINE.ar || text === NETWORK_ERROR);
