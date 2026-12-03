// Goals a person can start from with one click. Each works with whatever this person has connected; the
// agent says what it could not reach rather than failing.
import type { Bi, When } from './types.ts';

export interface GoalTemplate {
  id: string;
  title: Bi;
  brief: Bi;
  when: When;
  watch?: 'folder' | 'mail' | 'calendar';
  quiet: boolean;
}

export const TEMPLATES: GoalTemplate[] = [
  {
    id: 'morning',
    title: { en: 'Top 5 for today', ar: 'أهم 5 لليوم' },
    brief: {
      en: 'Give me my five most important things for today: meetings, replies I owe, deadlines and reminders. Use my agenda in Sullam and any calendar or mail I connected. Most important first, one line each.',
      ar: 'أعطني أهم خمسة أمور لليوم: الاجتماعات، والردود التي عليّ، والمواعيد النهائية، والتذكيرات. استخدم جدولي في سُلّم وأي تقويم أو بريد ربطته. الأهم أولًا، سطر لكل أمر.',
    },
    when: { kind: 'weekdays', at: '07:30' },
    quiet: false,
  },
  {
    id: 'inbox',
    title: { en: 'Watch my inbox', ar: 'راقب بريدي' },
    brief: {
      en: 'When new mail arrives, tell me only about messages that need a reply or a decision from me, with a one-line draft reply for each.',
      ar: 'عند وصول بريد جديد، أخبرني فقط بالرسائل التي تحتاج ردًّا أو قرارًا مني، مع مسودة رد من سطر واحد لكل منها.',
    },
    when: { kind: 'watch' },
    watch: 'mail',
    quiet: true,
  },
  {
    id: 'folder',
    title: { en: 'New files in a folder', ar: 'ملفات جديدة في مجلد' },
    brief: {
      en: 'When files are added or changed in this folder, read them and tell me in a few lines what is new and whether anything needs me.',
      ar: 'عند إضافة ملفات أو تغييرها في هذا المجلد، اقرأها وأخبرني في أسطر قليلة بما هو جديد وهل يحتاج شيء مني.',
    },
    when: { kind: 'watch' },
    watch: 'folder',
    quiet: true,
  },
  {
    id: 'week',
    title: { en: 'Friday wrap-up', ar: 'خلاصة الجمعة' },
    brief: {
      en: 'Summarise what I worked on in Sullam this week, what was decided, and what is still open for next week.',
      ar: 'لخّص ما عملت عليه في سُلّم هذا الأسبوع، وما تقرر، وما بقي مفتوحًا للأسبوع القادم.',
    },
    when: { kind: 'weekly', day: 5, at: '16:00' },
    quiet: false,
  },
  {
    id: 'news',
    title: { en: 'News on a topic', ar: 'أخبار عن موضوع' },
    brief: {
      en: 'Search the web for news about [your topic] and tell me only what is new since your last report, with sources.',
      ar: 'ابحث في الويب عن أخبار [موضوعك] وأخبرني فقط بما استجد منذ تقريرك الأخير، مع المصادر.',
    },
    when: { kind: 'daily', at: '08:00' },
    quiet: true,
  },
];
