// What memory does not keep about a person unless they say so, and what it never keeps (#72).
//
// The kinds Gulf and EU data-protection laws treat as sensitive personal data. Six of them stay out of memory by
// default, and the person can turn each on under Memory ("Sensitive details"); a note of a kind turned on is kept
// and marked. Three are never kept, whoever asks: ID and passport numbers (server/sensitive.ts finds them, with
// their check digits), visa or immigration status, and criminal records. Only notes about a person are checked
// (asked for in a conversation, typed on the Memory page, the "About you" text, the overnight review, a note
// proposed after a piece of work), not the notes an administrator shares with everyone, which are about the office.
//
// Word lists in both languages, written to catch a fact about someone, not every sentence that touches the subject:
// "Allergic to peanuts" (what a lunch booking needs), "Leaves for Friday prayer at 12:15", "Books travel on the
// company Visa card", "Works on the hospital licensing team" and "Handles visa applications for staff" are kept.
// Arabic is matched with its marks and letter forms folded (أ إ آ → ا, ة → ه, ى → ي), at the start of a word
// after و ف ب ل ك and ال at most, and with the common endings allowed (ه ها ي هم ك ات ين ون).
import { findPersonal, foldDigits } from '../sensitive.ts';

export const SPECIALS = ['health', 'belief', 'ethnicity', 'politics', 'sexuality', 'biometric', 'id_number', 'immigration', 'criminal'] as const;
export type Special = (typeof SPECIALS)[number];
/** The kinds a person can turn on. */
export const CAN_TURN_ON: readonly Special[] = ['health', 'belief', 'ethnicity', 'politics', 'sexuality', 'biometric'];
/** The kinds never kept, even with every other kind turned on. */
export const NEVER_KEPT: readonly Special[] = ['id_number', 'immigration', 'criminal'];

/** What each kind is called, as "nothing about …". */
export const SPECIAL_WORDS: Record<Special, { en: string; ar: string }> = {
  health: { en: 'health', ar: 'الحالة الصحية' },
  belief: { en: 'religion or belief', ar: 'الدين أو المعتقد' },
  ethnicity: { en: 'ethnic origin', ar: 'الأصل العرقي' },
  politics: { en: 'political views or union membership', ar: 'الآراء السياسية أو العضوية النقابية' },
  sexuality: { en: 'sexual orientation or sex life', ar: 'التوجه الجنسي أو الحياة الجنسية' },
  biometric: { en: 'biometric or genetic data', ar: 'البيانات الحيوية أو الوراثية' },
  id_number: { en: 'ID or passport numbers', ar: 'أرقام الهوية أو جواز السفر' },
  immigration: { en: 'visa or immigration status', ar: 'التأشيرة أو وضع الإقامة' },
  criminal: { en: 'criminal records', ar: 'السوابق الجنائية' },
};

const foldAr = (s: string) =>
  s
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
const AR_ENDINGS = '(?:ه|ها|ي|هم|ك|ات|ين|ون)?';
const en = (words: string) => new RegExp(`\\b(?:${words})\\b`, 'i');
const ar = (words: string) => new RegExp(`(?<!\\p{L})[وفبلك]?(?:ال)?(?:${foldAr(words)})${AR_ENDINGS}(?!\\p{L})`, 'u');

const WORDS: Partial<Record<Special, RegExp[]>> = {
  health: [
    en(
      String.raw`diabet(?:es|ic)|cancer|tumou?rs?|chemo(?:therapy)?|radiotherapy|hiv|hepatitis|asthma(?:tic)?|epilep(?:sy|tic)|migraines?|hypertension|high blood pressure|heart (?:condition|disease|attack|failure|surgery)|depression|depressive|anxiety disorder|panic attacks?|bipolar|schizophreni\w*|adhd|autis(?:m|tic)|dyslexi\w*|ocd|ptsd|eating disorder|anorexi\w*|bulimi\w*|insomnia|dementia|alzheimer\w*|parkinson\w*|multiple sclerosis|arthritis|kidney (?:disease|failure|stones?)|dialysis|thyroid|cholesterol|obes(?:e|ity)|pregnan(?:t|cy)|miscarriage|ivf|infertil\w*|disabilit(?:y|ies)|wheelchair|hearing loss|deaf|visually impaired|(?:medical|health|mental health|chronic) (?:condition|illness|issue|problem)s?|mental (?:health|illness)|chronically ill|diagnosed with|diagnosis of|(?:takes?|taking|on|prescribed|needs?) (?:(?:his|her|their|my|daily|regular) )?medication|medication for|insulin|inhaler|(?:sees?|seeing) a (?:therapist|psychiatrist|psychologist|counsell?or)|therapy sessions?|psychiatric|surgery|hospitali[sz]ed|blood type`,
    ),
    ar(
      'مرض السكري|مرض السكر|داء السكري|مصاب بالسكري|مصابه بالسكري|مريض سكري|مريض السكري|السكري من النوع|سكري النوع|سرطان|ورم|اورام|العلاج الكيميائي|علاج كيميائي|ايدز|التهاب الكبد|ربو|صرع|الصداع النصفي|ضغط الدم|ارتفاع الضغط|امراض القلب|مرض القلب|جلطه|نوبه قلبيه|اكتئاب|اضطراب نفسي|اضطراب القلق|اضطرابات الاكل|نوبات هلع|نوبه هلع|ثنائي القطب|فصام|انفصام|التوحد|فرط الحركه|عسر القراءه|الوسواس القهري|خرف|زهايمر|باركنسون|التصلب اللويحي|التهاب المفاصل|فشل كلوي|غسيل الكلي|الغده الدرقيه|كوليسترول|سمنه|حامل في|فتره الحمل|اثناء الحمل|اجهاض|اطفال الانابيب|عقم|اعاقه|ذوي الاعاقه|اصحاب الهمم|كرسي متحرك|ضعف السمع|اصم|صماء|كفيف|ضعف البصر|حاله صحيه|حاله طبيه|مرض مزمن|امراض مزمنه|الصحه النفسيه|مرض نفسي|تم تشخيص|(?:يتناول|ياخذ|اتناول|اخذ|تتناول|تاخذ) (?:ال)?(?:دواء|ادويه|علاج)|انسولين|علاج نفسي|طبيب نفسي|معالج نفسي|عمليه جراحيه|جراحه|دخل المستشفي|فصيله الدم|زمره الدم|مريض|مريضه',
    ),
  ],
  belief: [
    en(String.raw`religion|religious (?:beliefs?|views|background|practice)|is (?:very |quite |deeply )?religious|muslim|is (?:a )?christian|christian (?:faith|church|family)|catholic|protestant|coptic|hindu|jewish|jew|buddhist|sikh|atheist|agnostic|shia|shiite|shi'?a|sunni|druze|baha'?i|evangelical|mormon|jehovah'?s? witness|converted to (?:islam|christianity|judaism|hinduism|buddhism)`),
    ar('ديانه|مسيحي|مسيحيه|قبطي|قبطيه|كاثوليكي|كاثوليكيه|بروتستانتي|يهودي|يهوديه|هندوسي|هندوسيه|بوذي|بوذيه|سيخي|ملحد|ملحده|لاديني|لادينيه|شيعي|شيعيه|درزي|درزيه|بهائي|بهائيه|اعتنق|المذهب الشيعي|المذهب السني|مذهب|(?:انا|هو|هي) (?:مسلم|مسلمه)'),
  ],
  ethnicity: [en(String.raw`ethnicity|ethnic (?:origin|background|group|minority)|racial|caste`), ar('عرقي|عرقيه|الاصل العرقي|اصل عرقي|اثني|اثنيه')],
  politics: [
    en(String.raw`political (?:views?|opinions?|party|parties|affiliation|leanings?|beliefs?|activist|activism)|votes? for|voted for|(?:member|supporter) of the [\w\s]{1,30}?party|party member(?:ship)?|trade union|union member(?:ship)?`),
    ar('اراء سياسيه|رأي سياسي|راي سياسي|انتماء سياسي|ميول سياسيه|حزب سياسي|عضو في حزب|عضو حزب|ينتمي الي حزب|ينتمي لحزب|يصوت|عضو في نقابه|عضو نقابه|نقابه عمال|نقابي'),
  ],
  sexuality: [
    en(String.raw`gay|lesbian|bisexual|homosexual|heterosexual|transgender|queer|lgbt\w*|non-binary|sexual (?:orientation|preference|life|history|partners?)|sex life|sexuality`),
    ar('مثلي الجنس|مثليه الجنس|المثليه الجنسيه|مثليي الجنس|المثليين|ميول جنسيه|الميول الجنسيه|التوجه الجنسي|متحول جنسيا|متحوله جنسيا|عابر جنسيا|عابره جنسيا|الحياه الجنسيه|ثنائي الجنس'),
  ],
  biometric: [
    en(String.raw`biometric\w*|dna|genetic (?:test|testing|condition|disorder|disease|results?|data|screening|profile)|genome|iris scan|retina(?:l)? scan|fingerprint (?:data|scans?|records?)|face ?print|voice ?print`),
    ar('بيومتري|بيومتريه|الحمض النووي|فحص جيني|اختبار جيني|مرض وراثي|حاله وراثيه|فحص وراثي|بصمه الاصبع|بصمات الاصابع|بصمه الوجه|بصمه العين|بصمه الصوت'),
  ],
  immigration: [
    en(
      String.raw`(?:my|his|her|their|your) (?:\w+ )?visas?|visa (?:status|expir\w*|renewal|runs out|is due|cancell?ation|cancell?ed|on hold|ends)|(?:on|holds?|has) an? (?:\w+ )?visa|(?:golden|residence|residency|visit|tourist|student|employment|work|investor|freelance|spouse|family|transit) visa|residence permit|residency (?:status|permit|card)|work permit|labou?r card|immigration (?:status|case|application|papers|hold)|immigrant|asylum|refugee status|is a refugee|(?:was|were|is|been) deported|deportation|overstay\w*|abscond\w*|green card|stateless`,
    ),
    ar(
      'تاشيرتي|تاشيرته|تاشيرتها|تاشيرتهم|تاشيره (?:ال)?(?:اقامه|زياره|عمل|سياحيه|ذهبيه)|الاقامه الذهبيه|تجديد (?:ال)?اقامه|انتهاء (?:ال)?اقامه|(?:اقامتي|اقامته|اقامتها)(?:\\s+\\S+){0,2}?\\s+(?:تنتهي|منتهيه|انتهت|ملغاه|ملغيه|ساريه)|تصريح (?:ال)?عمل|تصريح (?:ال)?اقامه|وضع (?:ال)?اقامه|اللجوء|لاجئ|لاجئه|تم ترحيل|ترحيله|ترحيلها|مخالف (?:ل)?قانون الاقامه|بطاقه العمل',
    ),
  ],
  criminal: [
    en(String.raw`criminal (?:record|history|conviction|charges?|case|offen[cs]es?|past)|convicted|conviction|(?:was|been|went to|spent \w+ in|time in|in) (?:prison|jail)|jailed|imprisoned|imprisonment|arrested|parole|felon(?:y|ies)?|misdemeanou?r|police record|served time|served a sentence|sentenced to`),
    ar('سجل جنائي|السجل الجنائي|سوابق جنائيه|صحيفه السوابق|له سوابق|لديه سوابق|ادين بتهمه|مدان|سجن|دخل السجن|مسجون|محكوم عليه|حكم عليه|قضيه جنائيه|اعتقل|معتقل|افراج مشروط'),
  ],
};

/** An ID or passport number: found with its check digits (server/sensitive.ts), or a number beside the word for it. */
const ID_WORDS = /(?:\b(?:emirates\s+id|national\s+id|identity\s+(?:card\s+)?(?:no|number)|id\s+(?:no|number|card\s+number)|iqama|passport\s+(?:no|number))\b|رقم\s+(?:ال)?هويه|الهويه\s+الاماراتيه|رقم\s+(?:ال)?اقامه|رقم\s+(?:ال)?جواز)[^\d\n]{0,14}\d{6,}/iu;
const ID_KINDS = new Set(['emirates_id', 'saudi_id', 'passport']);

/** The sensitive kinds a piece of text is about, in the order of SPECIALS. */
export function specialIn(text: string): Special[] {
  const s = String(text || '');
  if (!s.trim()) return [];
  const folded = foldAr(foldDigits(s));
  const out = new Set<Special>();
  for (const k of SPECIALS) if (WORDS[k]?.some((re) => re.test(folded))) out.add(k);
  if (findPersonal(s, { contacts: false }).some((f) => ID_KINDS.has(f.kind)) || ID_WORDS.test(folded)) out.add('id_number');
  return SPECIALS.filter((k) => out.has(k));
}

export interface Refusal {
  kind: Special;
  never: boolean;
  /** For the person, in both languages. */
  en: string;
  ar: string;
  /** For the model, as a tool's result. */
  forModel: string;
}

/** Why a note about a person is not kept, given the kinds they turned on; null when it may be kept. Never-kept kinds come first. */
export function refusalFor(text: string, turnedOn: readonly string[] = []): Refusal | null {
  const found = specialIn(text);
  const kind = found.find((k) => NEVER_KEPT.includes(k)) || found.find((k) => !turnedOn.includes(k));
  if (!kind) return null;
  const w = SPECIAL_WORDS[kind];
  const never = NEVER_KEPT.includes(kind);
  return never
    ? {
        kind,
        never,
        en: `Not saved: memory never keeps anything about ${w.en}, even with sensitive details turned on.`,
        ar: `لم تُحفظ: لا تحفظ الذاكرة أي شيء عن ${w.ar} أبدًا، حتى مع تفعيل المعلومات الحساسة.`,
        forModel: `Not saved: memory never keeps anything about ${w.en}, whoever asks. Tell the person so in one line, and do not try to save it another way.`,
      }
    : {
        kind,
        never,
        en: `Not saved: memory keeps nothing about ${w.en} unless you turn it on under Memory, “Sensitive details”.`,
        ar: `لم تُحفظ: لا تحفظ الذاكرة شيئًا عن ${w.ar} إلا إذا فعّلت ذلك من صفحة الذاكرة، تحت «المعلومات الحساسة».`,
        forModel: `Not saved: memory keeps nothing about ${w.en} until it is turned on under Memory, “Sensitive details”. Tell the person so in one line, and do not try to save it another way.`,
      };
}

/** The kinds a note of a kind turned on is marked with: those a person can turn on, found in it. */
export const markOf = (text: string): Special[] => specialIn(text).filter((k) => CAN_TURN_ON.includes(k));

/** Only kinds a person can turn on, once each, in order. */
export const turnOnList = (v: unknown): Special[] => (Array.isArray(v) ? CAN_TURN_ON.filter((k) => v.includes(k)) : []);
