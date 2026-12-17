// Related words for the built-in offline search. The hash embedding only knows spelling, so
// "elderly discount" would never meet "senior citizens … reduction", and an English question
// would never meet an Arabic passage. A small bilingual concept list closes most of that gap
// until a real multilingual model is installed (see docs/KNOWLEDGE.md). A pack can add its own
// groups under library/manifest.yaml → synonyms: [[en words…, ar words…], …].
import { getSetting } from '../db.ts';
import { isArabicText, terms } from './text.ts';

const BUILT_IN: string[][] = [
  ['senior citizen', 'senior', 'elderly', 'older people', 'aged 60', 'pensioner', 'retiree', 'كبار السن', 'كبار المواطنين', 'المسنين', 'المتقاعدين'],
  ['waiver', 'exemption', 'exempt', 'waive', 'free of charge', 'إعفاء', 'معفى', 'معفاة'],
  ['discount', 'reduction', 'relief', 'rebate', 'concession', 'lower fee', 'تخفيض', 'خصم', 'تخفيف'],
  ['fee', 'charge', 'cost', 'price', 'tariff', 'how much', 'رسوم', 'رسم', 'تكلفة', 'سعر'],
  ['licence', 'license', 'permit', 'trade licence', 'رخصة', 'ترخيص', 'الرخص', 'تصريح'],
  ['renew', 'renewal', 'extend', 'تجديد', 'يجدد'],
  ['food truck', 'mobile food', 'food cart', 'food van', 'عربة طعام', 'عربات الطعام', 'عربات الطعام المتنقلة'],
  ['site plan', 'layout plan', 'floor plan', 'location map', 'مخطط الموقع', 'مخطط'],
  ['inspection', 'inspector', 'site visit', 'تفتيش', 'معاينة', 'مفتش'],
  ['penalty', 'fine', 'late fee', 'surcharge', 'غرامة', 'مخالفة', 'غرامات'],
  ['people of determination', 'disability', 'disabled', 'أصحاب الهمم', 'ذوي الإعاقة'],
  ['circular', 'notice', 'announcement', 'directive', 'تعميم', 'إعلان'],
  ['policy', 'rule', 'regulation', 'سياسة', 'لائحة', 'قواعد'],
  ['letter', 'template', 'reply', 'خطاب', 'نموذج', 'رسالة'],
  ['approve', 'approval', 'grant', 'accepted', 'موافقة', 'اعتماد', 'قبول'],
  ['reject', 'rejection', 'refuse', 'refusal', 'deny', 'رفض'],
  ['required documents', 'requirements', 'documents needed', 'what do i need', 'المستندات المطلوبة', 'متطلبات', 'الوثائق المطلوبة'],
  ['deadline', 'how long', 'processing time', 'service level', 'working days', 'مهلة', 'مدة', 'أيام عمل'],
  ['backlog', 'delay', 'delayed', 'overdue', 'pending', 'تراكم', 'تأخير', 'متأخرة'],
  ['investor', 'investment', 'incentive', 'مستثمر', 'استثمار', 'حوافز'],
  ['change', 'amend', 'amendment', 'modify', 'update', 'تعديل', 'تغيير'],
  ['restaurant', 'cafe', 'food business', 'eatery', 'مطعم', 'مقهى', 'منشأة غذائية'],
  ['meeting', 'discussed', 'minutes', 'said', 'اجتماع', 'محضر', 'ناقش'],
  ['audit', 'finding', 'review', 'تدقيق', 'ملاحظة', 'مراجعة'],
  ['refund', 'reimburse', 'money back', 'استرداد', 'إرجاع الرسوم'],
  ['issued', 'granted', 'new licences', 'صادرة', 'صدرت', 'الصادرة'],
  ['business', 'company', 'establishment', 'shop', 'store', 'منشأة', 'شركة', 'محل'],
  ['apply', 'application', 'submit', 'request', 'طلب', 'تقديم'],
  ['cancel', 'cancellation', 'close', 'closure', 'إلغاء', 'شطب'],
  // Contract words. A lawyer should check the Arabic before treating it as final (issue 452).
  ['indemnity', 'indemnify', 'indemnification', 'تعويض', 'التعويض'],
  ['clause', 'بند', 'البند'],
  ['schedule', 'annex', 'ملحق'],
];

interface Phrase {
  text: string;
  ar: boolean;
  seq: string[];
}
let cache: { key: string; groups: Phrase[][] } | null = null;

function groups(): Phrase[][] {
  const extra = getSetting<string[][]>('kb.synonyms', []) || [];
  const key = JSON.stringify(extra);
  if (cache?.key !== key) {
    cache = {
      key,
      groups: [...BUILT_IN, ...extra.filter(Array.isArray)].map((g) =>
        g.map((text) => ({ text: String(text), ar: isArabicText(String(text)), seq: terms(String(text), false) })).filter((p) => p.seq.length),
      ),
    };
  }
  return cache.groups;
}

const contains = (hay: string[], needle: string[]) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};

export interface Expansion {
  same: string[]; // related words in the query's language
  other: string[]; // the same ideas in the other language
  matched: string[]; // which query words triggered them
}

/** Related words for a query, split by language. Words already in the query are left out. */
export function expand(q: string): Expansion {
  const qt = terms(q, false);
  const qAr = isArabicText(q);
  const out: Expansion = { same: [], other: [], matched: [] };
  if (!qt.length) return out;
  const have = new Set(qt);
  for (const g of groups()) {
    const hit = g.find((p) => contains(qt, p.seq));
    if (!hit) continue;
    out.matched.push(hit.text);
    for (const p of g) {
      if (p === hit || p.seq.every((t) => have.has(t))) continue;
      (p.ar === qAr ? out.same : out.other).push(p.text);
    }
  }
  return out;
}
