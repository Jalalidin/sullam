// Shared pieces for the Admin area: the section list, live refresh, plain-language tables for
// residency, data classes and permissions, and small presentational helpers.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { CopyButton, Icon, PageHead, RelTime, Spinner, cx } from '../../ui/index.tsx';

export type Bi2 = { en: string; ar: string };
export type Residency = 'on-box' | 'client-network' | 'in-country-cloud' | 'global-cloud';
export const CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];
export const classRank = (c: string | null | undefined) => Math.max(0, CLASSES.indexOf((c || 'internal') as DataClass));
/** English count with the right noun: enN(1, 'token', 'tokens') → "1 token". Arabic copy keeps its own phrasing. */
export const enN = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Model names are admin-typed text; only the built-in "Auto" has a known Arabic name. */
export const modelName = (t: (en: string, ar: string) => string, name: string | null | undefined) => (name === 'Auto' ? t('Auto', 'تلقائي') : name || '');

export interface SectionDef {
  id: string;
  icon: string;
  label: Bi2;
  sub: Bi2;
  perm: string | null; // null: every signed-in person
  group: 'you' | 'assistant' | 'connections' | 'workspace' | 'governance';
  /** A page of its own elsewhere (Skills, Memory, Ledger): Settings lists it and marks it while it is open. */
  href?: string;
  /**
   * For one person's own assistant: listed first (main), behind "Advanced", or only once it is used by a
   * team. Every page still opens by its address and from ⌘K. It may also have plainer words there.
   */
  solo: { tier: 'main' | 'advanced' | 'team'; label?: Bi2; sub?: Bi2 };
}

export const GROUPS: Record<SectionDef['group'], Bi2> = {
  you: { en: 'You', ar: 'أنت' },
  assistant: { en: 'Assistant', ar: 'المساعد' },
  connections: { en: 'Connections', ar: 'الارتباطات' },
  workspace: { en: 'Workspace', ar: 'مساحة العمل' },
  governance: { en: 'Governance', ar: 'الحوكمة' },
};

// The order here is the order in the Settings list: what one person sets for themself first, then how
// the assistant thinks, what it is connected to, and last what an administrator runs for everyone.
export const SECTIONS: SectionDef[] = [
  { id: 'general', icon: 'settings-2', label: { en: 'General', ar: 'عام' }, sub: { en: 'Language, appearance and your account.', ar: 'اللغة والمظهر وحسابك.' }, perm: null, group: 'you', solo: { tier: 'main' } },
  { id: 'reach', icon: 'bell-ring', label: { en: 'Reaching you', ar: 'طرق الوصول إليك' }, sub: { en: 'When Sullam may reach out, on this Mac, your phone and Telegram.', ar: 'متى يجوز لسُلّم أن يتواصل معك، على هذا الجهاز وهاتفك وتيليجرام.' }, perm: null, group: 'you', solo: { tier: 'main' } },
  { id: 'voice', icon: 'audio-lines', label: { en: 'Voice', ar: 'الصوت' }, sub: { en: 'Talking with Sullam out loud: the call, its voice and how it looks.', ar: 'التحدث مع سُلّم بصوت مسموع: المكالمة وصوتها وشكلها.' }, perm: null, group: 'you', solo: { tier: 'main' } },
  { id: 'usage', icon: 'chart-column', label: { en: 'Usage', ar: 'الاستخدام' }, sub: { en: 'How much Sullam asks of your AI accounts, and a daily limit for its own work.', ar: 'كم يطلب سُلّم من حساباتك في الذكاء الاصطناعي، وحد يومي لعمله الذاتي.' }, perm: null, group: 'you', solo: { tier: 'main' } },
  { id: 'me', icon: 'user-round-cog', label: { en: 'My AI accounts', ar: 'حساباتي للذكاء الاصطناعي' }, sub: { en: 'Sign in with your AI subscription, or use your own API key.', ar: 'سجّلوا الدخول باشتراككم في الذكاء الاصطناعي، أو استخدموا مفتاحكم الخاص.' }, perm: null, group: 'you', solo: { tier: 'main', label: { en: 'AI models', ar: 'نماذج الذكاء الاصطناعي' }, sub: { en: 'The AI Sullam thinks with: a plan you pay for, an API key, or a model on this computer.', ar: 'الذكاء الاصطناعي الذي يفكّر به سُلّم: اشتراك تدفع له، أو مفتاح، أو نموذج على هذا الحاسوب.' } } },
  { id: 'memory', icon: 'brain', label: { en: 'Memory', ar: 'الذاكرة' }, sub: { en: 'What Sullam remembers about you and your work.', ar: 'ما يتذكره سُلّم عنك وعن عملك.' }, perm: null, group: 'you', href: '/memory', solo: { tier: 'main' } },
  { id: 'skills', icon: 'wand-sparkles', label: { en: 'Skills', ar: 'المهارات' }, sub: { en: 'Things Sullam knows how to do, called with “/”.', ar: 'ما يتقن سُلّم فعله، ويُستدعى بـ«/».' }, perm: null, group: 'you', href: '/skills', solo: { tier: 'main' } },
  { id: 'models', icon: 'cpu', label: { en: 'Models', ar: 'النماذج' }, sub: { en: 'Which AI models Sullam may use, where they run and what data they may see.', ar: 'النماذج التي يستخدمها سُلّم وأين تعمل وما البيانات التي يجوز لها رؤيتها.' }, perm: 'models', group: 'assistant', solo: { tier: 'team' } },
  { id: 'reading', icon: 'scan-text', label: { en: 'Reading files', ar: 'قراءة الملفات' }, sub: { en: 'How Sullam reads scans, photos of documents and recordings, and which engines may see them.', ar: 'كيف يقرأ سُلّم المسوحات الضوئية وصور المستندات والتسجيلات، وأي المحركات يجوز لها رؤيتها.' }, perm: 'admin', group: 'assistant', solo: { tier: 'advanced', sub: { en: 'How Sullam reads scans, photos of documents and recordings.', ar: 'كيف يقرأ سُلّم المسوحات الضوئية وصور المستندات والتسجيلات.' } } },
  { id: 'tools', icon: 'globe', label: { en: 'Tools and access', ar: 'الأدوات والصلاحيات' }, sub: { en: 'What Sullam may use beyond the conversation: folders on this computer, running code, and the web.', ar: 'ما يجوز لسُلّم استخدامه خارج المحادثة: المجلدات على هذا الجهاز، وتشغيل الشيفرة، والويب.' }, perm: null, group: 'assistant', solo: { tier: 'main', label: { en: 'Permissions', ar: 'الأذونات' }, sub: { en: 'What Sullam may do on its own, and what it asks you first.', ar: 'ما يجوز لسُلّم فعله وحده، وما يستأذنك فيه أولًا.' } } },
  { id: 'proactive', icon: 'radar', label: { en: 'Proactivity', ar: 'المبادرة' }, sub: { en: 'What Sullam watches without being asked, how far it may go on its own, and when it may interrupt.', ar: 'ما يراقبه سُلّم دون طلب، وإلى أي حد يتصرف بنفسه، ومتى يجوز له المقاطعة.' }, perm: 'admin', group: 'assistant', solo: { tier: 'advanced', sub: { en: 'What Sullam watches for you without being asked, and when it may interrupt.', ar: 'ما يراقبه سُلّم لك دون طلب، ومتى يجوز له المقاطعة.' } } },
  { id: 'parameters', icon: 'sliders-horizontal', label: { en: 'Rule settings', ar: 'إعدادات القواعد' }, sub: { en: 'The figures your rules depend on, who may change them and on what basis.', ar: 'القيم التي تعتمد عليها قواعدكم، ومن يجوز له تغييرها وبأي سند.' }, perm: null, group: 'assistant', solo: { tier: 'team' } },
  { id: 'phone', icon: 'smartphone', label: { en: 'Phone', ar: 'الهاتف' }, sub: { en: 'Use Sullam from your own phone, wherever you are.', ar: 'استخدموا سُلّم من هاتفكم أينما كنتم.' }, perm: null, group: 'connections', solo: { tier: 'main' } },
  { id: 'integrations', icon: 'plug-zap', label: { en: 'Integrations', ar: 'التكاملات' }, sub: { en: 'Outside agents that use Sullam, and outside tools Sullam can use.', ar: 'الوكلاء الخارجيون الذين يستخدمون سُلّم، والأدوات الخارجية التي يستخدمها سُلّم.' }, perm: 'admin', group: 'connections', solo: { tier: 'main', label: { en: 'Connections', ar: 'الاتصالات' }, sub: { en: 'Apps and services Sullam can use for you.', ar: 'التطبيقات والخدمات التي يستطيع سُلّم استخدامها لك.' } } },
  { id: 'systems', icon: 'cable', label: { en: 'Connected systems', ar: 'الأنظمة المرتبطة' }, sub: { en: 'The systems you already run that Sullam and workflows can read from and act in.', ar: 'الأنظمة القائمة لديكم التي يقرأ منها سُلّم ومسارات العمل وينفّذون فيها.' }, perm: 'admin', group: 'connections', solo: { tier: 'team' } },
  { id: 'agents', icon: 'bot', label: { en: 'Outside agents', ar: 'الوكلاء الخارجيون' }, sub: { en: 'Other agents Sullam can hand a task to.', ar: 'وكلاء آخرون يستطيع سُلّم أن يسلّمهم مهمة.' }, perm: 'admin', group: 'connections', solo: { tier: 'team' } },
  { id: 'tokens', icon: 'key-round', label: { en: 'API tokens', ar: 'رموز الوصول' }, sub: { en: 'Tokens that let a tool or another agent act as a person.', ar: 'رموز تتيح لأداة أو وكيل آخر العمل باسم شخص.' }, perm: 'admin', group: 'connections', solo: { tier: 'advanced', sub: { en: 'Keys that let another app or agent use Sullam as you.', ar: 'مفاتيح تتيح لتطبيق أو وكيل آخر استخدام سُلّم باسمك.' } } },
  { id: 'overview', icon: 'gauge', label: { en: 'Overview', ar: 'نظرة عامة' }, sub: { en: 'Health of this installation at a glance.', ar: 'حالة هذا التثبيت في لمحة.' }, perm: 'admin', group: 'workspace', solo: { tier: 'advanced', sub: { en: 'How Sullam is doing on this computer, at a glance.', ar: 'حال سُلّم على هذا الحاسوب في لمحة.' } } },
  { id: 'users', icon: 'users-round', label: { en: 'People and roles', ar: 'الأشخاص والأدوار' }, sub: { en: 'Who can do what, and which data each person may see.', ar: 'من يستطيع فعل ماذا، وما البيانات التي يجوز لكل شخص رؤيتها.' }, perm: 'identity', group: 'workspace', solo: { tier: 'team' } },
  { id: 'identity', icon: 'fingerprint', label: { en: 'Sign-in', ar: 'تسجيل الدخول' }, sub: { en: "Single sign-on with your organisation's identity provider.", ar: 'تسجيل دخول موحّد عبر مزوّد الهوية لدى جهتكم.' }, perm: 'identity', group: 'workspace', solo: { tier: 'team' } },
  { id: 'branding', icon: 'palette', label: { en: 'Branding', ar: 'الهوية البصرية' }, sub: { en: 'Your name and colours across Sullam.', ar: 'اسم جهتكم وألوانها في سُلّم.' }, perm: 'branding', group: 'workspace', solo: { tier: 'team' } },
  { id: 'notice', icon: 'megaphone', label: { en: 'AI notice', ar: 'إشعار الذكاء الاصطناعي' }, sub: { en: 'Tell people how AI is used here, see who has read it, and label what Sullam writes.', ar: 'أخبروا الناس كيف يُستخدم الذكاء الاصطناعي هنا، واعرفوا من قرأ ذلك، ووسموا ما يكتبه سُلّم.' }, perm: 'admin', group: 'workspace', solo: { tier: 'team' } },
  { id: 'incidents', icon: 'siren', label: { en: 'Incidents', ar: 'الحوادث' }, sub: { en: 'When personal data may have leaked: the deadline for telling the regulator, who was affected, and the record of what you did.', ar: 'عند احتمال تسرّب بيانات شخصية: مهلة إبلاغ الجهة الرقابية، ومن تأثّر، وسجل ما قمتم به.' }, perm: 'incident.read', group: 'workspace', solo: { tier: 'team' } },
  { id: 'emergency', icon: 'octagon-x', label: { en: 'Emergency stop', ar: 'الإيقاف الطارئ' }, sub: { en: 'Stop every agent from changing anything, at once.', ar: 'إيقاف كل الوكلاء عن تغيير أي شيء فورًا.' }, perm: 'emergency', group: 'workspace', solo: { tier: 'team' } },
  { id: 'ledger', icon: 'scroll-text', label: { en: 'Ledger', ar: 'السجل' }, sub: { en: 'Every action Sullam took, in order, and who approved it.', ar: 'كل إجراء اتخذه سُلّم بالترتيب، ومن وافق عليه.' }, perm: null, group: 'workspace', href: '/ledger', solo: { tier: 'advanced', label: { en: 'Activity record', ar: 'سجل النشاط' }, sub: { en: 'Everything Sullam did, in order, and what you said yes to.', ar: 'كل ما فعله سُلّم بالترتيب، وما وافقت عليه.' } } },
  { id: 'backups', icon: 'archive', label: { en: 'Backups', ar: 'النسخ الاحتياطية' }, sub: { en: 'Daily copies of the data on this server, and how to put one back.', ar: 'نسخ يومية من البيانات على هذا الخادم، وطريقة استعادة إحداها.' }, perm: 'admin', group: 'workspace', solo: { tier: 'main', sub: { en: 'Copies of your conversations, memory and settings, made every day on this computer.', ar: 'نسخ من محادثاتك وذاكرتك وإعداداتك، تُنشأ كل يوم على هذا الجهاز.' } } },
  { id: 'reset', icon: 'rotate-ccw', label: { en: 'Reset demo', ar: 'إعادة ضبط العرض' }, sub: { en: 'Start the demo again from the original pack.', ar: 'بدء العرض من جديد من الحزمة الأصلية.' }, perm: 'admin', group: 'workspace', solo: { tier: 'advanced', sub: { en: 'Start the demo again from the beginning.', ar: 'ابدأ العرض التجريبي من جديد.' } } },
  { id: 'register', icon: 'clipboard-list', label: { en: 'AI uses', ar: 'استخدامات الذكاء الاصطناعي' }, sub: { en: 'Every place Sullam does work: who owns it, what it is for, how risky it is and how closely a person checks it.', ar: 'كل موضع يعمل فيه سُلّم: من يملكه، وما غرضه، وما مدى خطورته، وإلى أي حد يتحقق منه شخص.' }, perm: 'ledger.read', group: 'governance', solo: { tier: 'team' } },
  { id: 'privacy', icon: 'file-lock-2', label: { en: 'Privacy records', ar: 'سجلات الخصوصية' }, sub: { en: 'Records of processing and impact-assessment drafts for each AI use, for the DPO to check and sign off.', ar: 'سجلات المعالجة ومسودات تقييم الأثر لكل استخدام للذكاء الاصطناعي، يراجعها مسؤول حماية البيانات ويعتمدها.' }, perm: 'ledger.read', group: 'governance', solo: { tier: 'team' } },
];

/** Where a section opens: its own page under /settings, or the page it points at. */
export const sectionHref = (s: SectionDef) => s.href || `/settings/${s.id}`;

/** Settings that are changed on the Mac itself, so a paired phone does not list them. */
const MAC_SETTINGS = new Set(['me', 'models', 'reading', 'tools', 'parameters', 'integrations', 'systems', 'agents', 'tokens', 'users', 'identity', 'branding', 'notice', 'register', 'privacy', 'reset']);

// Sections that exist only on a demonstration installation (me.demo).
const DEMO_ONLY = new Set(['reset']);
export const demoOnly = (id: string) => DEMO_ONLY.has(id);

/** A section in the words this workspace uses: one person's own assistant has plainer names for some. */
export function sectionText(s: SectionDef, personal: boolean): { label: Bi2; sub: Bi2 } {
  return personal ? { label: s.solo.label || s.label, sub: s.solo.sub || s.sub } : { label: s.label, sub: s.sub };
}

/**
 * The sections this person may open, in the words of this workspace. For one person's own assistant the
 * list leaves out what only a team uses; those pages still open by address and from ⌘K.
 */
export function useSections() {
  const { can, me } = useSession();
  const personal = me?.workspace?.kind === 'personal';
  // Rule settings hold the figures an installed app's rules use: one person sees them once an app is installed.
  const rules = !personal || !!me?.workspace?.apps;
  // Phone access belongs to the Sullam that runs on this Mac, and is set up from the Mac itself.
  const phone = !!me?.desktop && me?.door !== 'phone';
  // On the owner's phone, Settings holds what a person changes for themself. Accounts, models, folders,
  // connections and people are changed on the Mac (the server refuses them from a phone: server/phone/door.ts).
  const onMacOnly = (id: string) => me?.door === 'phone' && MAC_SETTINGS.has(id);
  return SECTIONS.filter((s) => (!s.perm || can(s.perm)) && (me?.demo || !demoOnly(s.id)) && (s.id !== 'phone' || phone) && !onMacOnly(s.id) && (s.id === 'parameters' ? rules : !(personal && s.solo.tier === 'team'))).map((s) =>
    personal ? { ...s, ...sectionText(s, true), solo: s.id === 'parameters' ? { ...s.solo, tier: 'advanced' as const } : s.solo } : s,
  );
}

/** Refreshes when another tab or person changes something this section shows. */
export function useLive(types: string[], fn: () => void, topic = 'global') {
  useEvents([topic], (ev) => {
    if (ev.type === 'demo.reset' || types.includes(ev.type)) fn();
  });
}

// ---- plain words ------------------------------------------------------------------

export const RESIDENCY: Record<Residency, { label: Bi2; short: Bi2; icon: string; ceiling: DataClass }> = {
  'on-box': { label: { en: 'On this server', ar: 'على هذا الخادم' }, short: { en: 'On this server', ar: 'على الخادم' }, icon: 'server', ceiling: 'secret' },
  'client-network': { label: { en: 'Inside your network', ar: 'داخل شبكتكم' }, short: { en: 'Your network', ar: 'شبكتكم' }, icon: 'building-2', ceiling: 'secret' },
  'in-country-cloud': { label: { en: 'Cloud in the UAE', ar: 'سحابة داخل الدولة' }, short: { en: 'UAE cloud', ar: 'سحابة محلية' }, icon: 'map-pin', ceiling: 'confidential' },
  'global-cloud': { label: { en: 'Cloud outside the UAE', ar: 'سحابة خارج الدولة' }, short: { en: 'Global cloud', ar: 'سحابة عالمية' }, icon: 'globe', ceiling: 'internal' },
};

export const CLASS_TEXT: Record<DataClass, { label: Bi2; text: Bi2 }> = {
  public: { label: { en: 'Public', ar: 'عام' }, text: { en: 'Published or publishable information.', ar: 'معلومات منشورة أو قابلة للنشر.' } },
  internal: { label: { en: 'Internal', ar: 'داخلي' }, text: { en: 'Everyday work that is not for the public.', ar: 'العمل اليومي غير المخصّص للجمهور.' } },
  confidential: { label: { en: 'Confidential', ar: 'سري' }, text: { en: 'Personal data, cases and decisions in progress.', ar: 'البيانات الشخصية والمعاملات والقرارات قيد الإعداد.' } },
  secret: { label: { en: 'Secret', ar: 'سري للغاية' }, text: { en: 'The most sensitive material.', ar: 'أكثر المواد حساسية.' } },
};

export const PERM_TEXT: Record<string, Bi2> = {
  admin: { en: 'Everything in Settings', ar: 'كل ما في الإعدادات' },
  models: { en: 'Connect AI models', ar: 'ربط نماذج الذكاء الاصطناعي' },
  identity: { en: 'Sign-in and people', ar: 'تسجيل الدخول والأشخاص' },
  'modules.install': { en: 'Install apps', ar: 'تثبيت التطبيقات' },
  branding: { en: 'Branding', ar: 'الهوية البصرية' },
  emergency: { en: 'Emergency stop', ar: 'الإيقاف الطارئ' },
  'ledger.export': { en: 'Export the ledger', ar: 'تصدير السجل' },
  'ledger.read': { en: 'Read the ledger', ar: 'قراءة السجل' },
  'incident.manage': { en: 'Open and handle incidents', ar: 'فتح الحوادث ومعالجتها' },
  'incident.read': { en: 'Read incidents', ar: 'الاطلاع على الحوادث' },
  'desk.configure': { en: 'Set up desks', ar: 'إعداد المكاتب' },
  'lesson.approve': { en: 'Approve lessons', ar: 'اعتماد الدروس' },
  'rung.approve': { en: 'Approve rung changes', ar: 'اعتماد تغيير الدرجة' },
  'routine.publish': { en: 'Publish workflows', ar: 'نشر مسارات العمل' },
  'approval.decide': { en: 'Decide approvals', ar: 'البت في الموافقات' },
  'approval.decide.low': { en: 'Decide low-risk approvals', ar: 'البت في الموافقات منخفضة المخاطر' },
};

export const RISK_TEXT: Record<string, { label: Bi2; text: Bi2; tone: 'ok' | 'info' | 'attention' | 'danger' }> = {
  read: { label: { en: 'Reads', ar: 'قراءة' }, text: { en: 'Only looks things up.', ar: 'يبحث ويطّلع فقط.' }, tone: 'ok' },
  draft: { label: { en: 'Drafts', ar: 'صياغة' }, text: { en: 'Prepares something a person reviews.', ar: 'يعدّ شيئًا يراجعه شخص.' }, tone: 'info' },
  write: { label: { en: 'Changes records', ar: 'يغيّر السجلات' }, text: { en: 'Changes something in your records or systems.', ar: 'يغيّر شيئًا في السجلات أو الأنظمة.' }, tone: 'attention' },
  external: { label: { en: 'Reaches outside', ar: 'يتواصل خارجيًا' }, text: { en: 'Sends something out, to other people or other systems.', ar: 'يرسل شيئًا إلى الخارج، إلى أشخاص أو أنظمة أخرى.' }, tone: 'danger' },
};

// ---- model catalog (fetched once) ----------------------------------------------------

export interface FieldSpec {
  id: string;
  label: Bi2;
  placeholder?: string;
  hint?: Bi2;
  options?: { id: string; label: Bi2 }[];
  required?: boolean;
  default?: string;
  multiline?: number;
  showIf?: { field: string; is: string[] };
}
export interface ProviderInfo {
  kind: string;
  label: string;
  label_ar?: string;
  blurb: Bi2;
  icon: string;
  group: 'cloud' | 'network' | 'builtin';
  baseUrl?: string;
  baseUrlRequired?: boolean;
  baseUrlHint?: Bi2;
  key: 'required' | 'optional' | 'none';
  keyLabel?: Bi2;
  fields: FieldSpec[];
  residency: Residency;
  maxClass: DataClass;
  models: string[];
  listModels: boolean;
  embeds: boolean;
  personal: boolean;
  addable: boolean;
}
export interface Preset {
  id: string;
  kind: string;
  label: string;
  name: string;
  blurb: Bi2;
  icon: string;
  baseUrl?: string;
  residency: Residency;
  maxClass: DataClass;
  extra?: Record<string, any>;
  models: string[];
  key: 'required' | 'optional' | 'none';
}
export interface Catalog {
  providers: ProviderInfo[];
  presets: Preset[];
  residency: Record<Residency, { label: Bi2; text: Bi2; icon: string; ceiling: DataClass }>;
  classes: Record<DataClass, { label: Bi2; text: Bi2 }>;
  purposes: Record<string, Bi2>;
  ceilings: Record<Residency, DataClass>;
  personalCeiling: DataClass;
}

let catalog: Catalog | null = null;
let catalogLoad: Promise<Catalog> | null = null;
export function useCatalog(): Catalog | null {
  const [c, setC] = useState(catalog);
  useEffect(() => {
    if (catalog) return;
    catalogLoad ||= api<Catalog>('models/catalog').then((x) => (catalog = x));
    catalogLoad.then(setC).catch(() => (catalogLoad = null));
  }, []);
  return c;
}
export const providerOf = (cat: Catalog | null, kind: string) => cat?.providers.find((p) => p.kind === kind);

// ---- small pieces --------------------------------------------------------------------

export type Tone = 'accent' | 'attention' | 'danger' | 'ok' | 'info' | 'ink';

export function Tile({ icon, tone, size }: { icon: string; tone?: Tone; size?: 'sm' | 'lg' }) {
  return (
    <span className={cx('admin-tile', tone, size)}>
      <Icon name={icon} size={size === 'lg' ? 22 : size === 'sm' ? 14 : 17} />
    </span>
  );
}

export function ResidencyChip({ r }: { r: Residency | string }) {
  const { tx, t } = useI18n();
  const { me } = useSession();
  const info = RESIDENCY[r as Residency];
  if (!info) return null;
  // One person's own assistant runs on their computer, not on "this server".
  const here = r === 'on-box' && me?.workspace?.kind === 'personal';
  return (
    <span className={cx('admin-res', r)} title={here ? t('On this computer', 'على هذا الحاسوب') : tx(info.label)}>
      <Icon name={here ? 'monitor-cog' : info.icon} size={12} />
      {here ? t('On this computer', 'على هذا الحاسوب') : tx(info.short)}
    </span>
  );
}

/** ok/failed dot + message + when. */
export function StatusLine({ status, idle }: { status?: { ok?: boolean; message?: string; at?: string; latencyMs?: number } | null; idle?: ReactNode }) {
  const { t } = useI18n();
  if (!status) return <span className="admin-status idle">{idle ?? t('Not tested yet', 'لم يُختبر بعد')}</span>;
  return (
    <span className={cx('admin-status', status.ok ? 'ok' : 'bad')}>
      <span className={cx('dot', status.ok ? 'ok' : 'danger')} />
      <span className="ellipsis">{status.message || (status.ok ? t('Working', 'يعمل') : t('Failed', 'فشل'))}</span>
      {status.at && <RelTime at={status.at} className="muted nowrap" />}
    </span>
  );
}

/**
 * A note on a settings page. One that only explains (no title, no action, nothing wrong) is plain text
 * beside an icon; a box is kept for a state the person should notice or act on.
 */
export function Callout({ tone = 'info', icon, title, children, action }: { tone?: 'info' | 'attention' | 'danger' | 'ok' | 'accent'; icon?: string; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={cx('admin-callout', tone, !title && !action && (tone === 'info' || tone === 'ok' || tone === 'accent') && 'plain')}>
      <Icon name={icon || (tone === 'danger' ? 'octagon-alert' : tone === 'attention' ? 'triangle-alert' : tone === 'ok' ? 'circle-check' : 'info')} size={17} />
      <div className="grow">
        {title && <b className="admin-callout-title">{title}</b>}
        {children && <div className="small">{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function CodeLine({ text, label }: { text: string; label?: ReactNode }) {
  return (
    <div className="admin-code">
      {label && <span className="caps">{label}</span>}
      <code dir="ltr" title={text}>
        {text}
      </code>
      <CopyButton icon text={text} />
    </div>
  );
}

/** A secret field: never shows the stored value, only its hint. */
/** `label` names the field for screen readers: the visible label sits outside, beside the show/hide button. */
export function SecretInput({ value, onChange, hint, placeholder, autoFocus, label }: { value: string; onChange: (v: string) => void; hint?: string; placeholder?: string; autoFocus?: boolean; label?: string }) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  return (
    <div className="admin-secret">
      <input
        className="input mono"
        dir={value ? 'ltr' : undefined}
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        spellCheck={false}
        value={value}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={hint ? t(`Saved (${hint}). Type to replace.`, `محفوظ (${hint}). اكتب للاستبدال.`) : placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="button" className="btn icon sm ghost" onClick={() => setShow((s) => !s)} aria-label={show ? t('Hide', 'إخفاء') : t('Show', 'إظهار')}>
        <Icon name={show ? 'eye-off' : 'eye'} />
      </button>
    </div>
  );
}

/** Header inside a card: tile, title, one line of explanation, actions. */
export function CardHead({ icon, title, sub, extra, tone }: { icon?: string; title: ReactNode; sub?: ReactNode; extra?: ReactNode; tone?: Tone }) {
  return (
    <div className="admin-card-head">
      {icon && <Tile icon={icon} tone={tone} />}
      <div className="grow">
        <h3>{title}</h3>
        {sub && <p className="small muted">{sub}</p>}
      </div>
      {extra}
    </div>
  );
}


/** Page header for a section: "Settings · Group" eyebrow, the section's name and one line of purpose. */
export function Head({ id, actions, children }: { id: string; actions?: ReactNode; children?: ReactNode }) {
  const { tx } = useI18n();
  const { me } = useSession();
  const def = sectionText(SECTIONS.find((s) => s.id === id)!, me?.workspace?.kind === 'personal');
  return (
    <PageHead
      title={tx(def.label)}
      sub={tx(def.sub)}
      actions={actions}
    >
      {children}
    </PageHead>
  );
}

/** Data-class picker. Steps above the ceiling are visible but disabled, with the reason as a tooltip. */
export function ClassPicker({ value, onChange, ceiling = 'secret', ceilingWhy }: { value: DataClass; onChange: (c: DataClass) => void; ceiling?: DataClass; ceilingWhy?: string }) {
  const { tx } = useI18n();
  return (
    <div className="admin-classes" role="radiogroup">
      {CLASSES.map((c) => {
        const off = classRank(c) > classRank(ceiling);
        return (
          <button key={c} type="button" role="radio" aria-checked={value === c} className={cx(value === c && 'on')} disabled={off} title={off ? ceilingWhy : tx(CLASS_TEXT[c].text)} onClick={() => onChange(c)}>
            {off && <Icon name="lock" />}
            {tx(CLASS_TEXT[c].label)}
          </button>
        );
      })}
    </div>
  );
}

export interface TestResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  firstTokenMs?: number;
  reply?: string;
  tools?: boolean | null;
  error?: string;
  context?: 'ok' | 'cut';
  kept?: number;
}

/** 1,048,576 → "1M", 200,000 → "200k", 4,096 → the person's own grouping ("4,096"). */
export function tokenCount(n: number, format: (n: number) => string): string {
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  if (n >= 10_000 && n % 1000 === 0) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return format(n);
  return String(n);
}

/** The connection test, or the model card, when this server keeps less than Sullam needs. Digits follow num(). */
export function contextCut(t: (en: string, ar: string) => string, num: (n: number) => string, kept: number): string {
  return t(
    `Context is cut: this model keeps ${num(kept)} tokens. Sullam needs at least ${num(32_000)}.`,
    `السياق مقطوع: هذا النموذج يحتفظ بـ ${num(kept)} رمزًا فقط، ويحتاج سُلّم إلى ${num(32_000)} على الأقل.`,
  );
}

/** The outcome of "Test connection" in plain words. */
export function TestLine({ r, busy }: { r: TestResult | null; busy?: boolean }) {
  const { t, num } = useI18n();
  if (busy)
    return (
      <div className="admin-test">
        <Spinner />
        <span>{t('Sending a short test message…', 'جارٍ إرسال رسالة اختبار قصيرة…')}</span>
      </div>
    );
  if (!r) return null;
  if (!r.ok)
    return (
      <div className="admin-test bad" role="status">
        <Icon name="circle-x" />
        <div className="grow">
          <b>{t('The test did not work', 'لم ينجح الاختبار')}</b>
          <div className="admin-mt4 wrap-any" title={r.error}>
            {errorText(r.error || '')}
          </div>
        </div>
      </div>
    );
  return (
    <div className="admin-test ok" role="status">
      <Icon name="circle-check" />
      <div className="grow">
        <b>
          {t('Working', 'يعمل')} · {num(r.latencyMs)} {t('ms', 'ملّي ثانية')}
        </b>
        <div className="row wrap gap-4 admin-mt4">
          {r.model && <span className="badge mono">{r.model}</span>}
          {r.tools === true && <span className="badge ok">{t('Tools work', 'الأدوات تعمل')}</span>}
          {r.tools === false && <span className="badge attention">{t('No tool calls: agents need tools', 'لا يستدعي الأدوات، والوكلاء يحتاجونها')}</span>}
          {r.context === 'ok' && <span className="badge ok">{t('Context ok', 'السياق سليم')}</span>}
          {r.context === 'cut' && r.kept ? <span className="tiny wrap-any">{contextCut(t, num, r.kept)}</span> : null}
          {r.reply && (
            <span className="muted ellipsis" dir="auto">
              “{r.reply}”
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ModelRow {
  id: string;
  label?: string;
  contextWindow?: number;
  capabilities?: string[];
}

/** "List models": fetches on demand and shows a filterable list under the field it fills. */
export function ModelBrowser({ load, value, onPick, suggestions = [], canList = true }: { load: () => Promise<{ ok: boolean; models: ModelRow[]; error?: string }>; value: string; onPick: (id: string) => void; suggestions?: string[]; canList?: boolean }) {
  const { t, num } = useI18n();
  const [state, setState] = useState<{ busy: boolean; models?: ModelRow[]; error?: string }>({ busy: false });
  const [q, setQ] = useState('');
  const shown = useMemo(() => (state.models || []).filter((m) => !q || m.id.toLowerCase().includes(q.toLowerCase())).slice(0, 300), [state.models, q]);
  const run = async () => {
    setState({ busy: true });
    try {
      const r = await load();
      setState({ busy: false, models: r.models, error: r.ok ? undefined : r.error });
    } catch (e) {
      setState({ busy: false, error: errorText(e) });
    }
  };
  return (
    <div className="col">
      <div className="row wrap">
        {suggestions.length > 0 && (
          <div className="admin-suggest grow">
            {suggestions.map((s) => (
              <button key={s} type="button" className={cx(s === value && 'on')} onClick={() => onPick(s)} dir="ltr">
                {s}
              </button>
            ))}
          </div>
        )}
        {canList && (
          <button type="button" className="btn sm ms-auto" onClick={run} disabled={state.busy}>
            {state.busy ? <Spinner /> : <Icon name="list" />}
            {t('List models', 'عرض النماذج')}
          </button>
        )}
      </div>
      {state.error && <div className="admin-test bad"><Icon name="circle-x" /><span className="grow wrap-any">{errorText(state.error)}</span></div>}
      {state.models && !state.error && (
        <div className="col gap-4 rise">
          <div className="row">
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t(`Filter ${state.models.length} models`, `تصفية ${num(state.models.length)} نموذجًا`)} dir="ltr" />
          </div>
          <div className="admin-models-list">
            {shown.map((m) => (
              <button key={m.id} type="button" className={cx(m.id === value && 'on')} onClick={() => onPick(m.id)} dir="ltr">
                <span className="grow ellipsis">{m.id}</span>
                {m.capabilities?.includes('tools') && <span className="badge ok">tools</span>}
                {m.capabilities?.includes('embed') && <span className="badge info">embed</span>}
                {m.contextWindow ? <span className="tiny muted">{tokenCount(m.contextWindow, num)}</span> : null}
              </button>
            ))}
            {!shown.length && <div className="small muted pad-12">{t('No models match.', 'لا توجد نماذج مطابقة.')}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** A person's display name in the current language. */
export const personName = (lang: string, u: { name?: string; name_ar?: string } | null | undefined) => (lang === 'ar' ? u?.name_ar || u?.name : u?.name) || '';
