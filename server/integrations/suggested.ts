// Suggested connectors (stage 12): outside services with their own connector (an MCP server on the web), shown
// in Settings → Connections so adding one is a click. The click fills the usual form; the person saves it
// and signs in themselves, and nothing connects by itself. An entry is listed only when Sullam's own sign-in
// can work with it: on 29 Nov 2026 each address answered as a connector that needs a sign-in, and each
// sign-in offers self-registration with PKCE (what Sullam uses, mcpAuth.ts), or takes a token the person
// makes. Asana, Stripe and Box offered no self-registration that day and are left out until they do.
import { egressCheck } from './egress.ts';

export interface Suggested {
  id: string;
  name: string;
  what: { en: string; ar: string };
  url: string;
  auth: 'signin' | 'token';
  tokenHelp?: { en: string; ar: string; link: string };
  /** The vendor's own page about its connector. */
  docs: string;
  /** When Sullam's sign-in was last checked against it (see the header). */
  checked: string;
}

export const SUGGESTED: Suggested[] = [
  { id: 'linear', name: 'Linear', what: { en: 'Issues and projects: find, create and update them.', ar: 'المهام والمشاريع: إيجادها وإنشاؤها وتحديثها.' }, url: 'https://mcp.linear.app/mcp', auth: 'signin', docs: 'https://linear.app/docs/mcp', checked: '2026-11-29' },
  { id: 'notion', name: 'Notion', what: { en: 'Your pages and databases: search, read and write.', ar: 'صفحاتك وقواعد بياناتك: البحث والقراءة والكتابة.' }, url: 'https://mcp.notion.com/mcp', auth: 'signin', docs: 'https://developers.notion.com/docs/get-started-with-mcp', checked: '2026-11-29' },
  { id: 'todoist', name: 'Todoist', what: { en: 'Tasks and projects: what is due, add and complete.', ar: 'المهام والمشاريع: ما هو مستحق، والإضافة والإنجاز.' }, url: 'https://ai.todoist.net/mcp', auth: 'signin', docs: 'https://developer.todoist.com/api/v1/', checked: '2026-11-29' },
  { id: 'atlassian', name: 'Jira and Confluence', what: { en: 'Atlassian: Jira issues and Confluence pages.', ar: 'أتلاسيان: مهام Jira وصفحات Confluence.' }, url: 'https://mcp.atlassian.com/v2/mcp', auth: 'signin', docs: 'https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/', checked: '2026-11-29' },
  { id: 'github', name: 'GitHub', what: { en: 'Repositories, issues and pull requests.', ar: 'المستودعات والمهام وطلبات الدمج.' }, url: 'https://api.githubcopilot.com/mcp/', auth: 'token', tokenHelp: { en: 'Make a personal access token on GitHub (Settings → Developer settings) and paste it here.', ar: 'أنشئ رمز وصول شخصيًا على GitHub (الإعدادات ← إعدادات المطورين) والصقه هنا.', link: 'https://github.com/settings/personal-access-tokens' }, docs: 'https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp/set-up-the-github-mcp-server', checked: '2026-11-29' },
  { id: 'sentry', name: 'Sentry', what: { en: 'Errors and issues in your apps.', ar: 'الأخطاء والمشكلات في تطبيقاتك.' }, url: 'https://mcp.sentry.dev/mcp', auth: 'signin', docs: 'https://docs.sentry.io/product/sentry-mcp/', checked: '2026-11-29' },
  { id: 'canva', name: 'Canva', what: { en: 'Your designs: find, create and export.', ar: 'تصاميمك: إيجادها وإنشاؤها وتصديرها.' }, url: 'https://mcp.canva.com/mcp', auth: 'signin', docs: 'https://www.canva.dev/docs/mcp/', checked: '2026-11-29' },
];

/** The suggestions this installation can use: not already added, and allowed by the outgoing-traffic rule. */
export function suggestionsFor(added: string[]): Suggested[] {
  const have = new Set(added.map((u) => u.replace(/\/+$/, '').toLowerCase()));
  return SUGGESTED.filter((s) => !have.has(s.url.replace(/\/+$/, '').toLowerCase()) && egressCheck(s.url).ok);
}
