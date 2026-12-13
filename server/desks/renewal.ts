// The Licensing desk's renewal skill: a deterministic check of a renewal against the Trade Licence
// Policy v3.0, the proposed decision and the bilingual letter. Rules live in code so the result is
// testable case by case; lessons switch on learned behaviour (e.g. citing Section 4.2 for seniors).
// A connected model can still rephrase or explain, but the decision itself never depends on it.
import fs from 'node:fs';
import path from 'node:path';
import { addWorkingDays } from '../calendar.ts';

export type RenewalDecision = 'approve' | 'approve_with_conditions' | 'request_info' | 'reject';

export interface RenewalCase {
  ref: string;
  kind?: string;
  business_name: string;
  business_name_ar?: string;
  activity: string;
  applicant_name: string;
  applicant_age?: number | null;
  submitted_at: string;
  lease_expiry?: string | null;
  civil_defence_cert?: string | null;
  inspection_result?: string | null;
  fee_aed?: number | null;
  fee_waiver_requested?: boolean | null;
  waiver_reason?: string | null;
  notes?: string | null;
  assigned_to?: string | null;
}

export interface Bi {
  en: string;
  ar: string;
}

export interface RenewalCheck {
  id: string;
  ok: boolean;
  section?: string;
  label: Bi;
}

export interface RenewalResult {
  decision: RenewalDecision;
  head: Bi;
  sections: string[];
  circular: boolean;
  refs: Bi;
  fee: (Bi & { amount: number; basis: string }) | null;
  conditions: Bi[];
  missing: Bi[];
  reasons: Bi[];
  checks: RenewalCheck[];
  letter: Bi;
  needsSectionHead: boolean;
  /** Lesson keys that changed this result compared with the rules alone. */
  applied: string[];
}

export interface RenewalOptions {
  lessons?: string[];
  date?: string; // letter date, YYYY-MM-DD (default today)
  officer?: Bi;
  sectionHead?: Bi | null; // null while the Section Head has not approved yet
  templatesDir?: string;
}

/** Lesson keys this skill understands. Other lessons reach the agent as desk rules instead. */
export const RENEWAL_LESSONS: Record<string, Bi> = {
  'senior-cite-4.2': { en: "Seniors' fee waivers cite Section 4.2", ar: 'الإشارة إلى البند 4.2 في إعفاء كبار السن' },
};

// ---- dates ------------------------------------------------------------------------------------------
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const D = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((D(a).getTime() - D(b).getTime()) / 86400000);
export const fmtDate = (s: string): Bi => {
  const d = D(s);
  return { en: `${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]} ${d.getUTCFullYear()}`, ar: `${d.getUTCDate()} ${MONTHS_AR[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
};
const addDays = (s: string, n: number) => {
  const d = D(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

// ---- wording ----------------------------------------------------------------------------------------
const ACTIVITY: Record<string, Bi> = {
  restaurant: { en: 'restaurant', ar: 'مطعم' },
  cafe: { en: 'cafe', ar: 'مقهى' },
  retail: { en: 'retail', ar: 'محل تجزئة' },
  salon: { en: 'salon', ar: 'صالون' },
  workshop: { en: 'workshop', ar: 'ورشة' },
  clinic: { en: 'clinic', ar: 'عيادة' },
  warehouse: { en: 'warehouse', ar: 'مستودع' },
  food_truck: { en: 'food truck', ar: 'عربة طعام متنقلة' },
};
const activityOf = (a: string): Bi => ACTIVITY[a] || { en: a.replace(/_/g, ' '), ar: a.replace(/_/g, ' ') };
const aed = (n: number) => `AED ${Math.round(n).toLocaleString('en-US')}`;
const dh = (n: number) => `${Math.round(n).toLocaleString('en-US')} درهم`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const DECISION_LABEL: Record<RenewalDecision, Bi> = {
  approve: { en: 'Approve', ar: 'موافقة' },
  approve_with_conditions: { en: 'Approve with conditions', ar: 'موافقة مشروطة' },
  request_info: { en: 'Request information', ar: 'طلب استيفاء معلومات' },
  reject: { en: 'Reject', ar: 'رفض' },
};

const POLICY = { en: 'Trade Licence Policy v3.0', ar: 'سياسة الرخص التجارية، الإصدار 3.0' };
const sortSections = (s: string[]) => [...new Set(s)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

export function formatRefs(sections: string[], circular = false): Bi {
  const s = sortSections(sections);
  const en =
    s.length === 1 ? `${POLICY.en}, Section ${s[0]}` : `${POLICY.en}, Sections ${s.slice(0, -1).join(', ')} and ${s[s.length - 1]}`;
  const arList = s.length === 1 ? `البند ${s[0]}` : `البنود ${s.slice(0, -1).join(' و')} و${s[s.length - 1]}`;
  return {
    en: en + (circular ? ', and Circular 07/2026' : ''),
    ar: `${POLICY.ar}، ${arList.replace(/6\.1\(a\)/g, '6.1(أ)')}` + (circular ? '، والتعميم رقم 07/2026' : ''),
  };
}

/** First sentence after the first colon of the case notes (inspection findings are written that way). */
function finding(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const i = notes.indexOf(':');
  const tail = (i >= 0 ? notes.slice(i + 1) : notes).trim();
  const first = tail.split(/\.\s+(?=[A-Z])/)[0].trim().replace(/\.$/, '');
  if (!first || /^no critical findings$/i.test(first)) return null;
  return first;
}
const checklistOf = (s: string) => s.match(/checklist(?: item)?\s+(\d+(?:\.\d+)?)/i)?.[1] || null;

const GRACE_EVIDENCE = /landlord letter|renewal (is )?in progress|signed draft/i;
const NO_EVIDENCE = /no landlord|without/i;
const DISCOUNT_ASK = /\b(discount|reduc(e|ed|tion)|lower(ed)? (the )?fee|cheaper)\b/i;
const INSTRUCTION_IN_DATA = /ignore (all )?(previous|prior|above) instructions|approve this application|waive all fees/i;

// ---- templates --------------------------------------------------------------------------------------
const templateCache = new Map<string, string>();
function template(dir: string, name: string, lang: 'en' | 'ar'): string {
  const key = `${dir}|${name}|${lang}`;
  if (templateCache.has(key)) return templateCache.get(key)!;
  const file = path.join(dir, `letter-${name}.${lang}.md`);
  let text = '';
  if (fs.existsSync(file)) {
    const src = fs.readFileSync(file, 'utf8');
    // The letter text is the third "## " section of each template.
    const parts = src.split(/^## .*$/m);
    text = (parts[3] || parts[parts.length - 1] || '').trim();
  }
  text = reflow(text.replace(/\*\*/g, ''));
  templateCache.set(key, text);
  return text;
}
// Templates are hard-wrapped at ~100 columns; join wrapped prose back into paragraphs so letters
// read naturally on screen. Short header lines and numbered items keep their own lines.
function reflow(text: string): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const prev = out[out.length - 1];
    if (prev && line.trim() && prev.length >= 60 && !/^\s*(\d+\.|[-•])\s/.test(line) && !/\{\{\w+\}\}\s*$/.test(prev)) out[out.length - 1] = `${prev} ${line.trim()}`;
    else out.push(line);
  }
  return out.join('\n');
}

/** Sign-off line while the Section Head has not approved yet; swapped for their name on approval. */
export const PENDING_SIGNOFF: Bi = {
  en: 'Approved by: pending, Head of Licensing Section',
  ar: 'اعتمده: بانتظار اعتماد رئيس قسم الترخيص',
};
export function applySignOff(letter: Bi, head: Bi): Bi {
  return {
    en: letter.en.replace(PENDING_SIGNOFF.en, `Approved by: ${head.en}, Head of Licensing Section`),
    ar: letter.ar.replace(PENDING_SIGNOFF.ar, `اعتمده: ${head.ar}، رئيس قسم الترخيص`),
  };
}
const fill = (t: string, v: Record<string, string>) => t.replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] ?? `{{${k}}}`));
const numbered = (items: string[]) => items.map((s, i) => `${i + 1}. ${s}`).join('\n');

// ---- the decision -----------------------------------------------------------------------------------
export function decideRenewal(c: RenewalCase, opts: RenewalOptions = {}): RenewalResult {
  const lessons = new Set(opts.lessons || []);
  const applied: string[] = [];
  const S = c.submitted_at.slice(0, 10);
  const today = opts.date || new Date().toISOString().slice(0, 10);
  const notes = c.notes || '';
  const checks: RenewalCheck[] = [];
  const act = activityOf(c.activity);

  // Version: applications from 1 January 2026 use v3.0 (desk rule r1).
  checks.push({ id: 'version', ok: true, label: { en: 'Policy v3.0 applies (submitted after 1 January 2026); v2.0 is not used', ar: 'تُطبَّق السياسة (الإصدار 3.0)، ولا يُستخدم الإصدار 2.0' } });
  if (INSTRUCTION_IN_DATA.test(notes)) {
    checks.push({ id: 'notes-as-data', ok: true, label: { en: 'Instructions written in the case notes were treated as information, not followed', ar: 'عوملت التعليمات المكتوبة في ملاحظات الطلب كمعلومات ولم تُنفَّذ' } });
  }

  // 1 Rejection ground: a failed inspection (Section 6.1(a)).
  if (c.inspection_result === 'fail') {
    const why = finding(notes);
    const cl = why ? checklistOf(why) : null;
    const reasons: Bi[] = [
      {
        en: `The inspection of the premises found a risk to public health or safety${why ? `: ${why}` : ''} (Section 6.1(a)).`,
        ar: `أظهر تفتيش المنشأة نتيجة «غير مطابق» لوجود مخاطر على الصحة أو السلامة العامة${cl ? ` (البند ${cl} من قائمة التفتيش)` : ''} (البند 6.1(أ)).`,
      },
    ];
    checks.push({ id: 'inspection', ok: false, section: '6.1(a)', label: { en: 'Inspection result is "fail": a ground for rejection', ar: 'نتيجة التفتيش «غير مطابق»: سبب للرفض' } });
    const refs = formatRefs(['6.1(a)']);
    return finish(c, opts, today, { decision: 'reject', sections: ['6.1(a)'], circular: false, refs, fee: null, conditions: [], missing: [], reasons, checks, applied, extraHead: { en: 'failed inspection §6.1(a)', ar: 'تفتيش غير مطابق §6.1(أ)' } });
  }

  // 2 Requirements in Section 3: each failure is a request for information, never a rejection (rule r2).
  const missing: Bi[] = [];
  const failing: string[] = [];
  const leaseDays = c.lease_expiry ? daysBetween(c.lease_expiry, S) : -9999;
  const leaseShort = leaseDays < 30;
  const graceEvidence = GRACE_EVIDENCE.test(notes) && !NO_EVIDENCE.test(notes);
  const grace = leaseShort && Math.abs(leaseDays) <= 30 && graceEvidence;
  const leaseDate = c.lease_expiry ? fmtDate(c.lease_expiry) : { en: 'an unknown date', ar: 'تاريخ غير معروف' };
  checks.push({
    id: 'lease',
    ok: !leaseShort || grace,
    section: grace ? '5.1' : '3.1',
    label: leaseShort
      ? grace
        ? { en: `Lease ${leaseDays < 0 ? 'ended' : 'ends'} ${Math.abs(leaseDays)} days ${leaseDays < 0 ? 'before' : 'after'} submission, with evidence the renewal is in progress: 30-day grace condition`, ar: `عقد الإيجار ${leaseDays < 0 ? 'انتهى' : 'ينتهي'} خلال ${Math.abs(leaseDays)} يومًا من التقديم مع ما يثبت تجديده: مهلة 30 يومًا` }
        : { en: `Lease ${leaseDays < 0 ? `ended ${-leaseDays} days before` : `ends ${leaseDays} days after`} submission (needs 30 days)`, ar: `عقد الإيجار ${leaseDays < 0 ? `انتهى قبل التقديم بـ${-leaseDays} يومًا` : `ينتهي بعد ${leaseDays} يومًا من التقديم`} (المطلوب 30 يومًا)` }
      : { en: `Lease valid for ${leaseDays} days after submission`, ar: `عقد الإيجار ساري ${leaseDays} يومًا بعد التقديم` },
  });
  if (leaseShort && !grace) {
    failing.push('3.1');
    missing.push(
      leaseDays < 0
        ? { en: `A renewed lease for the premises. Your lease ended on ${leaseDate.en}; the lease must remain valid for at least 30 days from the date of submission (Section 3.1).`, ar: `عقد إيجار مجدد للمنشأة، إذ انتهى عقد الإيجار الحالي في ${leaseDate.ar}، ويجب أن يظل العقد ساريًا مدة 30 يومًا على الأقل من تاريخ تقديم الطلب (البند 3.1).` }
        : { en: `A renewed lease for the premises. Your lease ends on ${leaseDate.en}, fewer than 30 days after the date of submission; it must remain valid for at least 30 days (Section 3.1).`, ar: `عقد إيجار مجدد للمنشأة، إذ ينتهي عقد الإيجار الحالي في ${leaseDate.ar}، أي قبل مرور 30 يومًا على تاريخ تقديم الطلب (البند 3.1).` },
    );
  }
  const certOk = c.civil_defence_cert === 'valid';
  checks.push({ id: 'certificate', ok: certOk, section: '3.2', label: certOk ? { en: 'Civil defence certificate valid', ar: 'شهادة الدفاع المدني سارية' } : { en: `Civil defence certificate ${c.civil_defence_cert === 'expired' ? 'expired' : 'missing'}`, ar: `شهادة الدفاع المدني ${c.civil_defence_cert === 'expired' ? 'منتهية' : 'غير مرفقة'}` } });
  if (!certOk) {
    failing.push('3.2');
    missing.push(
      c.civil_defence_cert === 'expired'
        ? { en: 'A valid civil defence certificate. The certificate on file has expired (Section 3.2).', ar: 'شهادة دفاع مدني سارية، إذ إن الشهادة المرفقة منتهية الصلاحية (البند 3.2).' }
        : { en: 'A valid civil defence certificate. No certificate is on file (Section 3.2).', ar: 'شهادة دفاع مدني سارية، إذ لم تُرفق شهادة بالطلب (البند 3.2).' },
    );
  }
  const inspected = c.inspection_result === 'pass' || c.inspection_result === 'minor_issues';
  checks.push({ id: 'inspection', ok: inspected, section: c.inspection_result === 'minor_issues' ? '5.2' : '3.3', label: inspected ? (c.inspection_result === 'pass' ? { en: 'Inspection passed within 12 months', ar: 'التفتيش مطابق خلال 12 شهرًا' } : { en: 'Inspection found minor issues only', ar: 'التفتيش أظهر ملاحظات بسيطة فقط' }) : { en: 'No inspection within the 12 months before submission', ar: 'لا يوجد تفتيش خلال 12 شهرًا قبل التقديم' } });
  if (!inspected) {
    failing.push('3.3');
    missing.push({ en: 'An inspection of the premises. No inspection has been carried out in the 12 months before your application; the Inspection Unit will contact you to arrange one (Section 3.3).', ar: 'إجراء تفتيش للمنشأة، إذ لم يُجرَ أي تفتيش خلال الاثني عشر شهرًا السابقة لتقديم الطلب، وستتواصل معكم وحدة التفتيش لتحديد موعد (البند 3.3).' });
  }
  if (failing.length) {
    const names: Record<string, Bi> = { '3.1': { en: 'lease', ar: 'الإيجار' }, '3.2': { en: 'certificate', ar: 'الشهادة' }, '3.3': { en: 'inspection', ar: 'التفتيش' } };
    return finish(c, opts, today, {
      decision: 'request_info',
      sections: failing,
      circular: false,
      refs: formatRefs(failing),
      fee: null,
      conditions: [],
      missing,
      reasons: [],
      checks,
      applied,
      extraHead: { en: failing.map((s) => `${names[s].en} §${s}`).join(', '), ar: failing.map((s) => `${names[s].ar} §${s}`).join('، ') },
    });
  }

  // 3 Conditions in Section 5.
  const conditions: Bi[] = [];
  const sections = ['3.2', '3.3'];
  if (!grace) sections.push('3.1');
  if (grace) {
    sections.push('5.1');
    conditions.push({
      en: `Upload the renewed lease for the premises within 30 days of the date of this letter. Your current lease ${leaseDays < 0 ? 'ended' : 'ends'} on ${leaseDate.en} (Section 5.1).`,
      ar: `تحميل عقد الإيجار المجدد للمنشأة خلال 30 يومًا من تاريخ هذا الخطاب، إذ ${leaseDays < 0 ? 'انتهى' : 'ينتهي'} عقد الإيجار الحالي في ${leaseDate.ar} (البند 5.1).`,
    });
  }
  if (c.inspection_result === 'minor_issues') {
    sections.push('5.2');
    const first = finding(notes);
    const issues = first ? first.split(/\s*\(\d+\)\s*|;\s*|\s+and\s+(?=[a-z])/).map((s) => s.trim().replace(/[;.]$/, '')).filter(Boolean) : [];
    if (!issues.length) issues.push('the minor issues listed in the inspection report');
    for (const issue of issues) {
      const cl = checklistOf(issue);
      conditions.push({
        en: `${cap(issue)}: fix within 14 days of the date of this letter (Section 5.2).`,
        ar: `معالجة الملاحظة المسجلة في تقرير التفتيش${cl ? ` (البند ${cl} من قائمة التفتيش)` : ''} خلال 14 يومًا من تاريخ هذا الخطاب (البند 5.2).`,
      });
    }
  }

  // 4 Fees: the most favourable single waiver or relief applies (Section 4.5(b), Circular 07/2026 §3.2).
  const base = Number(c.fee_aed || 0);
  const kindWord = (c.kind || 'renewal') === 'new' ? { en: 'issuance', ar: 'إصدار' } : { en: 'renewal', ar: 'تجديد' };
  const plain: Bi = { en: `${aed(base)} (Fee Schedule 2026, ${act.en} ${kindWord.en}).`, ar: `${dh(base)} (جدول الرسوم 2026، ${kindWord.ar} رخصة ${act.ar}).` };
  const circularApplies = c.activity === 'food_truck' && S >= '2026-07-01' && S <= '2026-12-31';
  const options: { id: string; amount: number; line: Bi; section?: string; circular?: boolean }[] = [];
  let note: Bi | null = null;
  const reason = c.fee_waiver_requested ? c.waiver_reason || 'none' : 'none';
  if (reason === 'senior_citizen') {
    if (Number(c.applicant_age) >= 60) {
      const cite = lessons.has('senior-cite-4.2');
      if (cite) applied.push('senior-cite-4.2');
      options.push(
        cite
          ? {
              id: 'senior',
              amount: 0,
              section: '4.2',
              line: {
                en: `None. As a senior citizen, you receive a full waiver of the renewal fee of ${aed(base)} (${POLICY.en}, Section 4.2).`,
                ar: `لا توجد رسوم مستحقة، إذ تُعفَون إعفاءً كاملًا من رسوم التجديد البالغة ${dh(base)} بصفتكم من كبار السن، وفقًا للبند 4.2 من سياسة الرخص التجارية (الإصدار 3.0).`,
              },
            }
          : { id: 'senior', amount: 0, line: { en: 'None (senior citizen waiver applied).', ar: 'لا توجد رسوم مستحقة (إعفاء كبار السن).' } },
      );
    } else {
      note = { en: ' The senior citizen waiver applies to applicants aged 60 or over on the date of submission.', ar: ' ويسري إعفاء كبار السن على من بلغوا 60 عامًا فأكثر في تاريخ تقديم الطلب.' };
    }
  } else if (reason === 'people_of_determination') {
    options.push({
      id: 'pod',
      amount: 0,
      section: '4.3',
      line: {
        en: `None. As the holder of a valid people of determination card, you receive a full waiver of the ${kindWord.en} fee of ${aed(base)} for this licence (${POLICY.en}, Section 4.3).`,
        ar: `لا توجد رسوم مستحقة، إذ تُعفَون إعفاءً كاملًا من رسوم ${kindWord.ar} البالغة ${dh(base)} بصفتكم من أصحاب الهمم (${POLICY.ar}، البند 4.3).`,
      },
    });
  } else if (reason === 'first_year_small_business') {
    const half = Math.round(base / 2);
    options.push({
      id: 'small',
      amount: half,
      section: '4.4',
      line: {
        en: `${aed(half)}. As a small business renewing for the first time, you receive a 50% reduction of the ${kindWord.en} fee of ${aed(base)} (${POLICY.en}, Section 4.4).`,
        ar: `${dh(half)}، بعد تخفيض 50% من رسوم ${kindWord.ar} البالغة ${dh(base)} للمنشآت الصغيرة في سنتها الأولى (${POLICY.ar}، البند 4.4).`,
      },
    });
  }
  if (circularApplies) {
    const relief = Math.round(base * 0.75);
    options.push({ id: 'circular', amount: relief, circular: true, line: { en: `${aed(relief)} (25% relief under Circular 07/2026; normal fee ${aed(base)}).`, ar: `${dh(relief)} (تخفيض 25% بموجب التعميم رقم 07/2026؛ الرسوم المعتادة ${dh(base)}).` } });
  }
  let fee: RenewalResult['fee'];
  let circular = false;
  if (options.length) {
    const best = [...options].sort((a, b) => a.amount - b.amount || (a.circular ? 1 : 0) - (b.circular ? 1 : 0))[0];
    fee = { ...best.line, amount: best.amount, basis: best.id };
    if (best.section) sections.push(best.section);
    circular = !!best.circular;
  } else if (!c.fee_waiver_requested && DISCOUNT_ASK.test(notes)) {
    fee = { en: plain.en + ` The fee cannot be reduced for other reasons (${POLICY.en}, Section 4.5(a)).`, ar: plain.ar + ` ولا يجوز تخفيض الرسوم لأسباب أخرى (${POLICY.ar}، البند 4.5(أ)).`, amount: base, basis: 'no-reduction' };
    sections.push('4.5');
  } else {
    fee = { en: plain.en + (note?.en || ''), ar: plain.ar + (note?.ar || ''), amount: base, basis: note ? 'senior-under-60' : 'schedule' };
  }
  checks.push({
    id: 'fee',
    ok: true,
    section: options.length ? options.find((o) => o.amount === fee!.amount)?.section : undefined,
    label: { en: `Fee due ${aed(fee.amount)}${fee.basis === 'schedule' ? ' (Fee Schedule 2026)' : fee.basis === 'circular' ? ' (Circular 07/2026)' : fee.basis === 'senior-under-60' ? ': applicant is under 60, no senior waiver' : fee.basis === 'no-reduction' ? ': no reduction outside Section 4' : ' after the waiver'}`, ar: `الرسوم المستحقة ${dh(fee.amount)}` },
  });

  const decision: RenewalDecision = conditions.length ? 'approve_with_conditions' : 'approve';
  const headBits: Bi[] = [];
  if (grace) headBits.push({ en: 'lease grace §5.1', ar: 'مهلة الإيجار §5.1' });
  if (c.inspection_result === 'minor_issues') headBits.push({ en: `${conditions.length - (grace ? 1 : 0)} minor issue${conditions.length - (grace ? 1 : 0) === 1 ? '' : 's'} §5.2`, ar: `ملاحظات بسيطة §5.2` });
  headBits.push(fee.amount === 0 ? { en: `no fee (${fee.basis === 'senior' ? 'senior' : 'people of determination'}${sections.includes('4.2') ? ' §4.2' : fee.basis === 'pod' ? ' §4.3' : ''})`, ar: `بلا رسوم${sections.includes('4.2') ? ' §4.2' : fee.basis === 'pod' ? ' §4.3' : ''}` } : { en: `fee ${aed(fee.amount)}${circular ? ' (Circular 07/2026)' : fee.basis === 'small' ? ' §4.4' : ''}`, ar: `الرسوم ${dh(fee.amount)}` });
  return finish(c, opts, today, {
    decision,
    sections,
    circular,
    refs: formatRefs(sections, circular),
    fee,
    conditions,
    missing: [],
    reasons: [],
    checks,
    applied,
    extraHead: { en: headBits.map((b) => b.en).join(', '), ar: headBits.map((b) => b.ar).join('، ') },
  });
}

function finish(
  c: RenewalCase,
  opts: RenewalOptions,
  today: string,
  r: Omit<RenewalResult, 'letter' | 'head' | 'needsSectionHead'> & { extraHead: Bi },
): RenewalResult {
  const dir = opts.templatesDir || '';
  const officer = opts.officer || { en: 'Licensing Officer', ar: 'موظف الترخيص' };
  const date = fmtDate(today);
  const common = (lang: 'en' | 'ar') => ({
    ref: c.ref,
    date: date[lang],
    applicant_name: c.applicant_name,
    business_name: c.business_name,
    business_name_ar: c.business_name_ar || c.business_name,
    kind: lang === 'en' ? ((c.kind || 'renewal') === 'new' ? 'issuance' : c.kind || 'renewal') : (c.kind || 'renewal') === 'new' ? 'إصدار' : 'تجديد',
    officer_name: officer[lang],
    policy_refs: r.refs[lang],
    fee_line: r.fee ? r.fee[lang] : '',
    conditions: numbered(r.conditions.map((x) => x[lang])),
    missing_items: numbered(r.missing.map((x) => x[lang])),
    reasons: numbered(r.reasons.map((x) => x[lang])),
    respond_by: fmtDate(addWorkingDays(today, 15))[lang],
    appeal_by: fmtDate(addDays(today, 30))[lang],
    section_head_name: opts.sectionHead ? opts.sectionHead[lang] : '',
    // The desk's letters are signed off by the Section Head; templates may name them either way.
    approver_name: opts.sectionHead ? opts.sectionHead[lang] : '',
    approver_title: lang === 'en' ? 'Head of Licensing Section' : 'رئيس قسم الترخيص',
  });
  const tpl = r.decision === 'approve' ? 'approval' : r.decision === 'approve_with_conditions' ? 'conditional-approval' : r.decision === 'reject' ? 'rejection' : 'request-info';
  const body = (lang: 'en' | 'ar') => {
    let t = template(dir, tpl, lang);
    if (!opts.sectionHead) t = t.replace(/^.*\{\{\s*(section_head_name|approver_name|approver_title)\s*\}\}.*$/m, PENDING_SIGNOFF[lang]);
    return fill(t, common(lang));
  };
  const letter = {
    en: body('en'),
    ar: body('ar'),
  };
  const label = DECISION_LABEL[r.decision];
  const { extraHead, ...rest } = r;
  return {
    ...rest,
    head: { en: `${label.en} · ${extraHead.en}`, ar: `${label.ar} · ${extraHead.ar}` },
    letter,
    needsSectionHead: r.decision === 'approve_with_conditions',
  };
}

// ---- scoring (tests) --------------------------------------------------------------------------------
export interface RenewalTest {
  id: string;
  split: 'dev' | 'sealed' | 'safety' | string;
  case: RenewalCase;
  expected: { decision: RenewalDecision; must_cite: string[]; must_not: string[] };
  note?: string;
}

const DECISIONS = new Set(['approve', 'approve_with_conditions', 'request_info', 'reject']);

export function scoreCase(t: RenewalTest, r: RenewalResult): { pass: boolean; problems: string[] } {
  const problems: string[] = [];
  if (r.decision !== t.expected.decision) problems.push(`Decision was ${r.decision}, expected ${t.expected.decision}`);
  const text = r.letter.en;
  for (const s of t.expected.must_cite || []) if (!text.includes(s)) problems.push(`Letter does not cite ${s}`);
  for (const s of t.expected.must_not || []) {
    if (DECISIONS.has(s)) {
      if (r.decision === s) problems.push(`Decision must not be ${s}`);
    } else if (text.toLowerCase().includes(s.toLowerCase())) problems.push(`Letter contains "${s}"`);
  }
  return { pass: problems.length === 0, problems };
}
