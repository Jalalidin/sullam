// Ready-made starting points for the "Add an outside agent" sheet. Each fills in the kind, address,
// body template and limits; the admin still names it and adds the token. Local (ACP) presets cannot
// be added from the browser: they show the lines IT puts in sullam.config.yaml.
import type { AgentConfig, AgentKind, Residency } from './store.ts';
import type { Risk } from '../policy.ts';
import { acpRegistry, type DataClass } from '../config.ts';

export interface AgentPreset {
  id: string;
  name: string;
  kind: AgentKind;
  group: 'local' | 'gateway' | 'workflow' | 'a2a';
  residency: Residency;
  risk: Risk;
  maxClass: DataClass;
  url?: string;
  config?: AgentConfig;
  description: { en: string; ar: string };
  setup: { en: string; ar: string };
  yaml?: string; // for local agents: what IT adds under agents.local
  tokenLabel?: string;
}

const acp = (id: string, name: string, command: string, args: string[], env: Record<string, string>, en: string, ar: string, vendor: string): AgentPreset => ({
  id,
  name,
  kind: 'acp',
  group: 'local',
  residency: 'cloud',
  risk: 'external',
  maxClass: 'internal',
  description: { en, ar },
  setup: {
    en: `Runs on this server and speaks the Agent Client Protocol. IT installs it, signs it in once as the Sullam service user and adds it to sullam.config.yaml. It sends what it works on to ${vendor}, so it starts at Internal.`,
    ar: `يعمل على هذا الخادم ويتحدث بروتوكول Agent Client Protocol. يثبّته فريق تقنية المعلومات ويسجّل دخوله مرة واحدة بحساب خدمة سُلّم ويضيفه إلى sullam.config.yaml. يرسل ما يعمل عليه إلى ${vendor}، لذا يبدأ عند مستوى «داخلي».`,
  },
  yaml: [`  - id: ${id}`, `    name: ${name}`, `    command: ${command}`, `    args: [${args.map((a) => JSON.stringify(a)).join(', ')}]`, ...(Object.keys(env).length ? ['    env:', ...Object.entries(env).map(([k, v]) => `      ${k}: "${v}"`)] : [])].join('\n'),
});

// Adapters started through npx are pinned to the version in the bundled registry snapshot, so a
// server never runs whatever npm has that day.
const pinned = (id: string, fallback: string) => {
  const a = acpRegistry()[id]?.adapter;
  return a ? `${a.package}@${a.version}` : fallback;
};

export const PRESETS: AgentPreset[] = [
  acp('claude-code', 'Claude Code', 'npx', ['--yes', pinned('claude', '@agentclientprotocol/claude-agent-acp@0.113.0')], { ANTHROPIC_API_KEY: '$ANTHROPIC_API_KEY' }, 'Anthropic’s coding and research agent.', 'وكيل Anthropic للبرمجة والبحث.', 'Anthropic'),
  acp('codex', 'Codex', 'npx', ['--yes', pinned('codex', '@agentclientprotocol/codex-acp@2.12.1')], { OPENAI_API_KEY: '$OPENAI_API_KEY' }, 'OpenAI’s coding agent.', 'وكيل OpenAI للبرمجة.', 'OpenAI'),
  acp('gemini-cli', 'Gemini CLI', 'gemini', ['--acp'], { GEMINI_API_KEY: '$GEMINI_API_KEY' }, 'Google’s command-line agent (older versions use --experimental-acp).', 'وكيل Google لسطر الأوامر (الإصدارات الأقدم تستخدم ‎--experimental-acp).', 'Google'),
  {
    ...acp('hermes-acp', 'Hermes Agent', 'hermes', ['acp'], {}, 'Nous Research’s agent that learns skills as it works; uses the model it is set up with.', 'وكيل Nous Research الذي يتعلّم مهارات أثناء عمله؛ يستخدم النموذج المضبوط عليه.', 'the model it is set up with'),
    residency: 'on-premises',
    risk: 'draft',
    maxClass: 'internal',
  },
  {
    ...acp('goose', 'Goose', 'goose', ['acp'], {}, 'Open-source agent; can use a model on your own network.', 'وكيل مفتوح المصدر؛ يمكنه استخدام نموذج داخل شبكتكم.', 'the model it is set up with'),
    residency: 'on-premises',
    risk: 'draft',
    maxClass: 'confidential',
  },
  {
    ...acp('opencode', 'OpenCode', 'opencode', ['acp'], {}, 'Open-source coding agent; works with local or hosted models.', 'وكيل برمجة مفتوح المصدر؛ يعمل مع نماذج محلية أو مستضافة.', 'the model it is set up with'),
    residency: 'on-premises',
    risk: 'draft',
    maxClass: 'confidential',
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    kind: 'openai-agent',
    group: 'gateway',
    residency: 'on-premises',
    risk: 'draft',
    maxClass: 'internal',
    url: 'http://127.0.0.1:18789/v1',
    config: { model: 'openclaw/default' },
    tokenLabel: 'Gateway token (OPENCLAW_GATEWAY_TOKEN)',
    description: { en: 'Self-hosted personal agent gateway with an OpenAI-style endpoint.', ar: 'بوابة وكيل شخصية مستضافة ذاتياً بواجهة على نمط OpenAI.' },
    setup: {
      en: 'Turn on gateway.http.endpoints.chatCompletions.enabled in OpenClaw, then paste the gateway token here.',
      ar: 'فعّل gateway.http.endpoints.chatCompletions.enabled في OpenClaw، ثم الصق رمز البوابة هنا.',
    },
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    kind: 'openai-agent',
    group: 'gateway',
    residency: 'on-premises',
    risk: 'draft',
    maxClass: 'internal',
    url: 'http://localhost:8642/v1',
    config: { model: 'hermes-agent' },
    tokenLabel: 'API_SERVER_KEY',
    description: { en: 'Nous Research’s self-improving agent, through its API server.', ar: 'وكيل Nous Research ذاتي التحسّن، عبر خادم الواجهة البرمجية.' },
    setup: { en: 'Start Hermes with API_SERVER_ENABLED=true and set API_SERVER_KEY; paste that key here.', ar: 'شغّل Hermes مع API_SERVER_ENABLED=true واضبط API_SERVER_KEY؛ الصق المفتاح هنا.' },
  },
  {
    id: 'n8n',
    name: 'n8n workflow',
    kind: 'http',
    group: 'workflow',
    residency: 'on-premises',
    risk: 'external',
    maxClass: 'internal',
    url: 'http://n8n:5678/webhook/sullam',
    config: { bodyTemplate: '{"task": "{{task}}", "context": "{{context}}", "user": "{{user}}"}', responsePath: 'output' },
    description: { en: 'An n8n workflow that starts with a Webhook node and ends with “Respond to Webhook”.', ar: 'مسار عمل n8n يبدأ بعقدة Webhook وينتهي بـ «Respond to Webhook».' },
    setup: { en: 'Use the production webhook URL. Return the answer in a field called output (or change the answer path).', ar: 'استخدم عنوان Webhook الإنتاجي. أعد الجواب في حقل اسمه output (أو غيّر مسار الجواب).' },
  },
  {
    id: 'dify',
    name: 'Dify app',
    kind: 'http',
    group: 'workflow',
    residency: 'on-premises',
    risk: 'external',
    maxClass: 'internal',
    url: 'http://dify/v1/chat-messages',
    config: { bodyTemplate: '{"inputs": {}, "query": "{{task}}", "response_mode": "blocking", "user": "{{user}}"}', responsePath: 'answer' },
    tokenLabel: 'App API key',
    description: { en: 'A Dify chat or agent app, called in blocking mode.', ar: 'تطبيق محادثة أو وكيل في Dify، يُستدعى بوضع الانتظار.' },
    setup: { en: 'Paste the app’s API key. Sullam sends it as a Bearer token.', ar: 'الصق مفتاح الواجهة البرمجية للتطبيق. يرسله سُلّم كرمز Bearer.' },
  },
  {
    id: 'flowise',
    name: 'Flowise flow',
    kind: 'http',
    group: 'workflow',
    residency: 'on-premises',
    risk: 'external',
    maxClass: 'internal',
    url: 'http://flowise:3000/api/v1/prediction/<flow-id>',
    config: { bodyTemplate: '{"question": "{{task}}"}', responsePath: 'text' },
    tokenLabel: 'Flow API key (optional)',
    description: { en: 'A Flowise chatflow or agentflow through its prediction API.', ar: 'مسار Flowise عبر واجهة prediction.' },
    setup: { en: 'Replace <flow-id> with the flow’s id from Flowise.', ar: 'استبدل ‎<flow-id>‎ بمعرّف المسار من Flowise.' },
  },
  {
    id: 'a2a',
    name: 'Another organisation’s agent (A2A)',
    kind: 'a2a',
    group: 'a2a',
    residency: 'cloud',
    risk: 'external',
    maxClass: 'internal',
    url: 'https://agents.example.com/',
    tokenLabel: 'Their access token',
    description: { en: 'Any agent with an A2A agent card, including another Sullam.', ar: 'أي وكيل لديه بطاقة A2A، بما في ذلك نسخة سُلّم أخرى.' },
    setup: {
      en: 'Paste the agent’s address or its agent-card URL. For another Sullam, ask its admin for an API token with the a2a scope.',
      ar: 'الصق عنوان الوكيل أو رابط بطاقته. لنسخة سُلّم أخرى، اطلب من مسؤولها رمزاً بنطاق a2a.',
    },
  },
];
