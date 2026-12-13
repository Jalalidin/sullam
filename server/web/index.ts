// The open web: the agent's web_search and read_page tools, and their settings (Settings → Tools and access).
// A question that plainly asks about the world as it is now is searched before the model starts, when a
// search that takes about a second is set up (or when the person switched on "Web" for that message): the
// results and the best pages are in the first request, so the answer comes in one step instead of three.
import type { Feature } from '../feature.ts';
import { setFirstStep } from '../agent/harness.ts';
import { getSetting } from '../db.ts';
import { webRouter } from './routes.ts';
import { registerWebTools } from './tools.ts';
import { fastSearch, webSettings } from './search.ts';

// Words that say the answer is out in the world and changes: news, a price, a score, the weather, a date set by someone else.
const CURRENT_EN = /\b(today|tonight|this (morning|afternoon|evening|week|weekend|month|year)|right now|currently|latest|newest|recent(ly)?|news|headlines?|prices?|cost of|how much (is|are|does|do)|exchange rate|stocks?|shares? price|scores?|results? of|who won|winner|weather|forecast|temperature|open now|opening hours|release date|released|launch(ed|es)?|announced?|schedule|fixtures?|traffic|flight status|election|polls?)\b/i;
const CURRENT_AR = /(اليوم|الليلة|الآن|حاليا|حاليًا|أحدث|آخر الأخبار|الأخبار|أخبار|سعر|أسعار|كم سعر|سعر الصرف|الطقس|درجة الحرارة|النتيجة|نتيجة مباراة|من فاز|الفائز|موعد|مواعيد|أعلن|إعلان|الانتخابات)/;
// …unless it is about the person's own things, which the web does not have.
const OWN = /\b(remind me|my (calendar|files?|notes?|e-?mails?|inbox|meetings?|tasks?|reminders?|day|schedule|agenda|library|projects?))\b|ذكرني|ذكّرني|تقويمي|ملفاتي|بريدي|ملاحظاتي|اجتماعاتي|مهامي/i;

/** True when a request plainly asks about something current that only the web can answer. */
export function needsWeb(prompt: string): boolean {
  const p = prompt.trim();
  if (p.length < 8 || p.length > 1500 || OWN.test(p)) return false;
  return CURRENT_EN.test(p) || CURRENT_AR.test(p);
}

export const feature: Feature = {
  id: 'web',
  register(api) {
    registerWebTools();
    api.route('/web', webRouter);
    setFirstStep(({ user, prompt, web, tools }) => {
      if (!tools.includes('web_search') || !webSettings().enabled) return null;
      // The person can turn the search Sullam makes by itself off (Settings → General); "Web" on a message still asks for one.
      const auto = getSetting<Record<string, any>>(`prefs:${user.id}`, {}).searchFirst !== false;
      if (!web && !(auto && needsWeb(prompt) && fastSearch(user))) return null;
      const query = prompt.replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!query) return null;
      // The words are set apart (first-strong isolate) so a question in the other language keeps its own order.
      const words = `\u2068${query}\u2069`;
      return { name: 'web_search', arguments: { query }, title: { en: `Searched the web before answering: “${words}”`, ar: `بحث في الويب قبل الإجابة: «${words}»` } };
    });
  },
};
