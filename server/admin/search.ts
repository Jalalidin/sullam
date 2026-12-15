// ⌘K entries for admin actions. Admins also see failing model connections and an active
// emergency stop under "Needs attention", and whoever may read incidents sees overdue ones there.
// "My AI accounts" is offered to everyone.
import { getSetting } from '../db.ts';
import { isDemo } from '../demoFlag.ts';
import { can, type User } from '../policy.ts';
import type { SearchHit } from '../search.ts';
import { listConnections } from '../providers/store.ts';
import { getModelsPolicy } from '../providers/service.ts';
import { overdueCount } from './incidents.ts';

interface Entry {
  id: string;
  perm: string | null;
  en: string;
  ar: string;
  sub: { en: string; ar: string };
  href: string;
  icon: string;
  words: string; // extra search words, both languages
}

const ENTRIES: Entry[] = [
  { id: 'connect-model', perm: 'models', en: 'Connect a model', ar: 'ربط نموذج', sub: { en: 'Settings · Models', ar: 'الإعدادات · النماذج' }, href: '#/settings/models?add=1', icon: 'plug', words: 'model provider llm openai anthropic gemini grok ollama vllm azure bedrock key نموذج مزود مفتاح' },
  { id: 'models', perm: 'models', en: 'Models and routing', ar: 'النماذج والتوجيه', sub: { en: 'Settings · Models', ar: 'الإعدادات · النماذج' }, href: '#/settings/models', icon: 'cpu', words: 'models routing residency data class alias توجيه إقامة البيانات تصنيف' },
  { id: 'incidents', perm: 'incident.read', en: 'Incidents', ar: 'الحوادث', sub: { en: 'Settings · Deadlines for a data breach or other incident', ar: 'الإعدادات · مهل تسرب البيانات وغيره من الحوادث' }, href: '#/settings/incidents', icon: 'siren', words: 'incident breach leak notify regulator sdaia pdpl 72 hours deadline حادثة تسرب اختراق إبلاغ سدايا مهلة' },
  { id: 'emergency', perm: 'emergency', en: 'Emergency stop', ar: 'الإيقاف الطارئ', sub: { en: 'Stop all agent actions at once', ar: 'إيقاف جميع إجراءات الوكلاء فورًا' }, href: '#/settings/emergency', icon: 'octagon-x', words: 'stop halt kill pause إيقاف طوارئ' },
  { id: 'users', perm: 'identity', en: 'People and roles', ar: 'الأشخاص والأدوار', sub: { en: 'Settings · Roles and clearance', ar: 'الإعدادات · الأدوار ومستوى الاطلاع' }, href: '#/settings/users', icon: 'users', words: 'users people roles clearance permissions مستخدمين أدوار صلاحيات' },
  { id: 'identity', perm: 'identity', en: 'Single sign-on', ar: 'تسجيل الدخول الموحّد', sub: { en: 'Settings · Identity (OIDC)', ar: 'الإعدادات · الهوية (OIDC)' }, href: '#/settings/identity', icon: 'key-round', words: 'sso oidc login identity provider groups هوية دخول' },
  { id: 'branding', perm: 'branding', en: 'Branding', ar: 'الهوية البصرية', sub: { en: 'Settings · Name, colour, logo', ar: 'الإعدادات · الاسم واللون والشعار' }, href: '#/settings/branding', icon: 'palette', words: 'brand colour color logo name شعار لون' },
  { id: 'register', perm: 'ledger.read', en: 'AI uses', ar: 'استخدامات الذكاء الاصطناعي', sub: { en: 'Settings · Register of AI uses, owners and risk', ar: 'الإعدادات · سجل استخدامات الذكاء الاصطناعي ومالكيها ومخاطرها' }, href: '#/settings/register', icon: 'clipboard-list', words: 'ai register inventory governance risk tier owner purpose review export سجل جرد حوكمة خطورة مالك غرض مراجعة تصدير' },
  { id: 'privacy', perm: 'ledger.read', en: 'Privacy records', ar: 'سجلات الخصوصية', sub: { en: 'Settings · Records of processing and impact assessments', ar: 'الإعدادات · سجلات المعالجة وتقييمات الأثر' }, href: '#/settings/privacy', icon: 'file-lock-2', words: 'privacy records processing ropa dpia impact assessment dpo lawful basis transfer retention خصوصية سجلات معالجة تقييم أثر مسؤول حماية البيانات نقل احتفاظ' },
  { id: 'notice', perm: 'admin', en: 'AI-use notice', ar: 'إشعار استخدام الذكاء الاصطناعي', sub: { en: 'Settings · Tell people how AI is used', ar: 'الإعدادات · إخبار الناس بكيفية استخدام الذكاء الاصطناعي' }, href: '#/settings/notice', icon: 'megaphone', words: 'ai notice disclosure transparency acknowledge label policy إشعار إفصاح شفافية إقرار وسم سياسة' },
  { id: 'integrations', perm: 'admin', en: 'Integrations (MCP, A2A)', ar: 'التكاملات (MCP وA2A)', sub: { en: 'Settings · Connect other tools', ar: 'الإعدادات · ربط الأدوات الأخرى' }, href: '#/settings/integrations', icon: 'cable', words: 'mcp a2a integration agent card tools تكامل أدوات' },
  { id: 'tokens', perm: 'admin', en: 'API tokens', ar: 'رموز الواجهة البرمجية', sub: { en: 'Settings · Access for other tools', ar: 'الإعدادات · وصول الأدوات الأخرى' }, href: '#/settings/tokens', icon: 'key-square', words: 'token api bearer access رمز' },
  { id: 'reset', perm: 'admin', en: 'Reset demo', ar: 'إعادة ضبط العرض', sub: { en: 'Settings · Load the demo data again', ar: 'الإعدادات · إعادة تحميل بيانات العرض' }, href: '#/settings/reset', icon: 'rotate-ccw', words: 'reset demo wipe إعادة ضبط' },
  { id: 'overview', perm: 'admin', en: 'Workspace overview', ar: 'نظرة عامة على مساحة العمل', sub: { en: 'Health of this installation', ar: 'حالة هذا التثبيت' }, href: '#/settings/overview', icon: 'gauge', words: 'admin settings health status إدارة إعدادات حالة' },
  { id: 'me', perm: null, en: 'My AI accounts', ar: 'حساباتي للذكاء الاصطناعي', sub: { en: 'Use your own API key', ar: 'استخدموا مفتاحكم الخاص' }, href: '#/settings/me', icon: 'user-round-cog', words: 'my account personal key chatgpt claude grok gemini حسابي مفتاح شخصي' },
];

const AR = /[\u0600-\u06FF]/;

export function adminSearch(user: User, q: string, limit: number): SearchHit[] {
  const ar = AR.test(q) || (!q && user.locale === 'ar');
  const pick = (b: { en: string; ar: string }) => (ar ? b.ar : b.en);
  const out: SearchHit[] = [];

  if (!q) {
    // Only things a person must act on appear without a query.
    const stop = getSetting<any>('emergency_stop', { active: false });
    if (stop?.active && can(user, 'emergency'))
      out.push({ kind: 'action', id: 'admin:emergency-active', title: ar ? 'الإيقاف الطارئ مفعّل' : 'Emergency stop is on', subtitle: stop.reason || '', href: '#/settings/emergency', icon: 'octagon-x', attention: true });
    if (can(user, 'incident.read')) {
      const late = overdueCount();
      if (late)
        out.push({ kind: 'action', id: 'admin:incidents-overdue', title: ar ? `حوادث متأخرة: ${late}` : `Incidents overdue: ${late}`, subtitle: ar ? 'انتهت مهلة الإشعار' : 'The notice deadline has passed', href: '#/settings/incidents', icon: 'siren', attention: true });
    }
    if (can(user, 'models'))
      for (const c of listConnections(false, null) as any[])
        if (c.enabled && c.status?.ok === false)
          out.push({ kind: 'action', id: `admin:conn:${c.id}`, title: ar ? `تعذّر الاتصال بالنموذج: ${c.name}` : `Model connection failing: ${c.name}`, subtitle: String(c.status.message || '').slice(0, 120), href: '#/settings/models', icon: 'plug-zap', attention: true });
    return out.slice(0, limit);
  }

  const needle = q.toLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  for (const e of ENTRIES) {
    if (e.perm && !can(user, e.perm)) continue;
    if (e.id === 'me' && !getModelsPolicy().personalKeys) continue;
    if (e.id === 'reset' && !isDemo()) continue;
    const hay = `${e.en} ${e.ar} ${e.words}`.toLowerCase();
    if (!terms.every((t) => hay.includes(t))) continue;
    const title = pick(e);
    const score = title.toLowerCase().startsWith(needle) ? 3 : `${e.en} ${e.ar}`.toLowerCase().includes(needle) ? 2 : 1;
    out.push({ kind: 'action', id: `admin:${e.id}`, title, subtitle: pick(e.sub), href: e.href, icon: e.icon, score });
  }
  return out.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit);
}
