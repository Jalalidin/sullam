// What the admin screens show when connecting a model: every provider kind, ready-made presets
// for common local servers and regions, and plain-language wording for residency and data classes.
// Model ids are suggestions only; "List models" asks the provider for the real list.
import type { DataClass } from '../config.ts';
import type { Connection, ProviderKind, Residency } from './types.ts';
import { trimSlash } from './http.ts';

type Bi = { en: string; ar: string };

export interface FieldSpec {
  id: string; // key in connection.extra
  label: Bi;
  placeholder?: string;
  hint?: Bi;
  options?: { id: string; label: Bi }[];
  required?: boolean;
  default?: string;
  multiline?: number; // rows for a text area (request templates)
  showIf?: { field: string; is: string[] }; // only shown when another field has one of these values
}

export interface ProviderInfo {
  kind: ProviderKind;
  label: string;
  /** The same label in Arabic, when the English label is Sullam's own words. */
  label_ar?: string;
  blurb: Bi;
  icon: string;
  group: 'cloud' | 'network' | 'builtin';
  baseUrl?: string;
  baseUrlRequired?: boolean;
  baseUrlHint?: Bi;
  key: 'required' | 'optional' | 'none';
  keyLabel?: Bi;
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
  kind: ProviderKind;
  label: string;
  name: string;
  blurb: Bi;
  icon: string;
  baseUrl?: string;
  residency: Residency;
  maxClass: DataClass;
  extra?: Record<string, any>;
  models: string[];
  key: 'required' | 'optional' | 'none';
}

const API_FIELD: FieldSpec = {
  id: 'api',
  label: { en: 'Interface', ar: 'الواجهة' },
  options: [
    { id: 'responses', label: { en: 'Responses API (recommended for tools)', ar: 'واجهة Responses (موصى بها للأدوات)' } },
    { id: 'chat', label: { en: 'Chat Completions', ar: 'واجهة Chat Completions' } },
  ],
  default: 'responses',
};

const CUSTOM_TEMPLATE = `{
  "model": "{{model}}",
  "messages": {{messages}},
  "max_tokens": {{max_tokens}},
  "temperature": {{temperature}}
}`;

const OLLAMA_NATIVE_TEMPLATE = `{
  "model": "{{model}}",
  "messages": {{messages}},
  "stream": true,
  "options": { "num_predict": {{max_tokens}}, "temperature": {{temperature}}, "num_ctx": {{num_ctx}} }
}`;

const TGI_TEMPLATE = `{
  "inputs": "{{prompt}}",
  "parameters": { "max_new_tokens": {{max_tokens}}, "temperature": {{temperature}}, "return_full_text": false }
}`;

const GATEWAY_TEMPLATE = `{
  "query": "{{last_user}}",
  "history": {{turns}},
  "instructions": "{{system}}",
  "options": { "max_tokens": {{max_tokens}} }
}`;

export const PROVIDERS: ProviderInfo[] = [
  {
    kind: 'demo',
    label: 'Sullam Demo',
    label_ar: 'عرض سُلّم',
    blurb: { en: 'Built-in offline model. Always available, runs on this server, no key.', ar: 'نموذج مدمج يعمل دون اتصال على هذا الخادم، متاح دائمًا ولا يحتاج مفتاحًا.' },
    icon: 'box',
    group: 'builtin',
    key: 'none',
    fields: [],
    residency: 'on-box',
    maxClass: 'secret',
    models: ['sullam-demo'],
    listModels: true,
    embeds: false,
    personal: false,
    addable: false,
  },
  {
    // Added only through "Continue with ChatGPT" in My AI accounts, never with a key.
    kind: 'chatgpt-plan',
    label: 'ChatGPT plan',
    blurb: { en: 'A person’s own ChatGPT plan, through Sign in with ChatGPT. For their own work, up to Internal data.', ar: 'اشتراك ChatGPT الخاص بالشخص، عبر تسجيل الدخول بحساب ChatGPT. لعمله هو فقط، حتى البيانات الداخلية.' },
    icon: 'sparkles',
    group: 'cloud',
    baseUrl: 'https://api.openai.com/v1',
    key: 'none',
    fields: [],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['gpt-6.1-sol'],
    listModels: true,
    embeds: false,
    personal: false,
    addable: false,
  },
  {
    // Added only through "Use my plan" in My AI accounts: the provider's own tool, signed in on this computer.
    kind: 'cli-plan',
    label: 'Subscription on this computer',
    blurb: { en: 'A person’s own Claude, ChatGPT, Grok or Google plan, through the provider’s own tool signed in on this computer. For their own work, up to Internal data.', ar: 'اشتراك الشخص في Claude أو ChatGPT أو Grok أو Google، عبر أداة المزوّد نفسها المسجّلة على هذا الجهاز. لعمله هو فقط، حتى البيانات الداخلية.' },
    icon: 'square-terminal',
    group: 'cloud',
    key: 'none',
    fields: [],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: [],
    listModels: true,
    embeds: false,
    personal: false,
    addable: false,
  },
  {
    kind: 'openai',
    label: 'OpenAI',
    blurb: { en: 'GPT models through the OpenAI API with a project key.', ar: 'نماذج GPT عبر واجهة OpenAI بمفتاح مشروع.' },
    icon: 'sparkles',
    group: 'cloud',
    baseUrl: 'https://api.openai.com/v1',
    key: 'required',
    keyLabel: { en: 'API key', ar: 'مفتاح الواجهة' },
    fields: [API_FIELD],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'gpt-6.1-terra'],
    listModels: true,
    embeds: true,
    personal: true,
    addable: true,
  },
  {
    kind: 'azure-openai',
    label: 'Azure OpenAI',
    blurb: { en: 'OpenAI models deployed in your own Azure subscription and region.', ar: 'نماذج OpenAI منشورة في اشتراك Azure الخاص بكم وفي المنطقة التي تختارونها.' },
    icon: 'cloud',
    group: 'cloud',
    baseUrlRequired: true,
    baseUrlHint: { en: 'Your resource endpoint, e.g. https://<resource>.openai.azure.com', ar: 'عنوان المورد، مثل https://<resource>.openai.azure.com' },
    key: 'required',
    keyLabel: { en: 'API key or Entra access token', ar: 'مفتاح الواجهة أو رمز وصول Entra' },
    fields: [
      { id: 'deployment', label: { en: 'Deployment name', ar: 'اسم النشر' }, placeholder: 'gpt-4-1-uae', required: true },
      { id: 'apiVersion', label: { en: 'API version', ar: 'إصدار الواجهة' }, placeholder: 'v1', default: 'v1', hint: { en: '"v1" uses the /openai/v1 path. Use a dated version (e.g. 2025-04-01-preview) for older resources.', ar: '"v1" يستخدم المسار ‎/openai/v1. استخدموا إصدارًا مؤرّخًا للموارد الأقدم.' } },
      API_FIELD,
      {
        id: 'auth',
        label: { en: 'Sign-in', ar: 'طريقة المصادقة' },
        options: [
          { id: 'key', label: { en: 'API key', ar: 'مفتاح الواجهة' } },
          { id: 'bearer', label: { en: 'Entra ID token (keyless)', ar: 'رمز Entra ID (دون مفتاح)' } },
        ],
        default: 'key',
      },
    ],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: [],
    listModels: true,
    embeds: true,
    personal: false,
    addable: true,
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    blurb: { en: 'Claude models through the Anthropic Messages API.', ar: 'نماذج Claude عبر واجهة Messages من Anthropic.' },
    icon: 'asterisk',
    group: 'cloud',
    baseUrl: 'https://api.anthropic.com',
    key: 'required',
    keyLabel: { en: 'API key', ar: 'مفتاح الواجهة' },
    fields: [
      {
        id: 'refusalFallback',
        label: { en: 'When Claude declines a request', ar: 'عندما يرفض Claude طلبًا' },
        options: [
          { id: 'off', label: { en: 'Stop and say why', ar: 'التوقف وذكر السبب' } },
          { id: 'on', label: { en: 'Let Anthropic answer with another Claude model', ar: 'السماح لـ Anthropic بالإجابة بنموذج Claude آخر' } },
        ],
        default: 'off',
        hint: {
          en: 'With the second choice, the answer can come from a Claude model you did not choose here. Its steps name both models, and its usage is counted against the model that answered. Only for Claude Fable 5.1 and 5.2, Mythos 5.1 and 5.2, Opus 5 and 5.5, and Sonnet 5.5.',
          ar: 'مع الخيار الثاني قد تأتي الإجابة من نموذج Claude لم تختاروه هنا. تذكر خطواتها النموذجين، ويُحسب استهلاكها على النموذج الذي أجاب. لنماذج Claude Fable 5.1 و5.2 وMythos 5.1 و5.2 وOpus 5 و5.5 وSonnet 5.5 فقط.',
        },
      },
    ],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'],
    listModels: true,
    embeds: false,
    personal: true,
    addable: true,
  },
  {
    kind: 'gemini',
    label: 'Google Gemini',
    blurb: { en: 'Gemini models through the Gemini API with a restricted API key.', ar: 'نماذج Gemini عبر واجهة Gemini بمفتاح مقيّد.' },
    icon: 'gem',
    group: 'cloud',
    baseUrl: 'https://generativelanguage.googleapis.com',
    key: 'required',
    keyLabel: { en: 'API key', ar: 'مفتاح الواجهة' },
    fields: [],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-3.5-flash-lite'],
    listModels: true,
    embeds: true,
    personal: true,
    addable: true,
  },
  {
    kind: 'vertex',
    label: 'Google Vertex AI',
    blurb: { en: 'Gemini on your Google Cloud project, with a service-account access token.', ar: 'نماذج Gemini على مشروعكم في Google Cloud برمز وصول لحساب خدمة.' },
    icon: 'triangle',
    group: 'cloud',
    key: 'required',
    keyLabel: { en: 'Access token or API key', ar: 'رمز الوصول أو مفتاح الواجهة' },
    fields: [
      { id: 'project', label: { en: 'Project id', ar: 'معرّف المشروع' }, placeholder: 'my-project', required: true },
      { id: 'location', label: { en: 'Location', ar: 'الموقع' }, placeholder: 'global', default: 'global' },
      {
        id: 'auth',
        label: { en: 'Sign-in', ar: 'طريقة المصادقة' },
        options: [
          { id: 'bearer', label: { en: 'OAuth access token', ar: 'رمز وصول OAuth' } },
          { id: 'key', label: { en: 'API key (express mode)', ar: 'مفتاح الواجهة (الوضع السريع)' } },
        ],
        default: 'bearer',
      },
    ],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['gemini-3.8-flash', 'gemini-3.1-pro-preview'],
    listModels: true,
    embeds: true,
    personal: false,
    addable: true,
  },
  {
    kind: 'xai',
    label: 'xAI Grok',
    blurb: { en: 'Grok models through the xAI API (OpenAI-compatible).', ar: 'نماذج Grok عبر واجهة xAI المتوافقة مع OpenAI.' },
    icon: 'zap',
    group: 'cloud',
    baseUrl: 'https://api.x.ai/v1',
    key: 'required',
    keyLabel: { en: 'API key', ar: 'مفتاح الواجهة' },
    fields: [API_FIELD],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['grok-4.7', 'grok-4.6', 'grok-4.5'],
    listModels: true,
    embeds: false,
    personal: true,
    addable: true,
  },
  {
    kind: 'bedrock',
    label: 'Amazon Bedrock',
    blurb: { en: 'Models in your AWS account, through the Bedrock OpenAI-compatible or Anthropic endpoint.', ar: 'نماذج في حساب AWS الخاص بكم عبر واجهة Bedrock المتوافقة مع OpenAI أو واجهة Anthropic.' },
    icon: 'mountain',
    group: 'cloud',
    key: 'required',
    keyLabel: { en: 'Bedrock API key', ar: 'مفتاح Bedrock' },
    fields: [
      { id: 'region', label: { en: 'Region', ar: 'المنطقة' }, placeholder: 'me-central-1', default: 'me-central-1', required: true },
      {
        id: 'api',
        label: { en: 'Interface', ar: 'الواجهة' },
        options: [
          { id: 'chat', label: { en: 'OpenAI-compatible', ar: 'متوافقة مع OpenAI' } },
          { id: 'anthropic', label: { en: 'Anthropic Messages (Claude)', ar: 'Anthropic Messages (Claude)' } },
        ],
        default: 'chat',
      },
    ],
    residency: 'global-cloud',
    maxClass: 'internal',
    models: ['openai.gpt-oss-120b-1:0', 'anthropic.claude-sonnet-5-5'],
    listModels: false,
    embeds: false,
    personal: false,
    addable: true,
  },
  {
    kind: 'openai-compatible',
    label: 'OpenAI-compatible server',
    blurb: { en: 'Any server that speaks the OpenAI API: local runtimes, gateways, other vendors.', ar: 'أي خادم يتحدث واجهة OpenAI: خوادم محلية أو بوابات أو مزوّدون آخرون.' },
    icon: 'plug',
    group: 'network',
    baseUrlRequired: true,
    baseUrlHint: { en: 'Address ending in /v1, e.g. http://models.internal:8000/v1', ar: 'عنوان ينتهي بـ ‎/v1، مثل http://models.internal:8000/v1' },
    key: 'optional',
    keyLabel: { en: 'API key (if the server needs one)', ar: 'مفتاح الواجهة (إن تطلّب الخادم ذلك)' },
    fields: [{ ...API_FIELD, default: 'chat' }],
    residency: 'client-network',
    maxClass: 'secret',
    models: [],
    listModels: true,
    embeds: true,
    personal: true,
    addable: true,
  },
  {
    kind: 'anthropic-compatible',
    label: 'Anthropic-compatible gateway',
    blurb: { en: 'Gateways and local servers that speak the Anthropic Messages API.', ar: 'بوابات وخوادم محلية تتحدث واجهة Anthropic Messages.' },
    icon: 'waypoints',
    group: 'network',
    baseUrlRequired: true,
    baseUrlHint: { en: 'Base address without /v1, e.g. http://localhost:1234', ar: 'العنوان الأساسي دون ‎/v1، مثل http://localhost:1234' },
    key: 'optional',
    keyLabel: { en: 'API key (if the gateway needs one)', ar: 'مفتاح الواجهة (إن تطلّبت البوابة ذلك)' },
    fields: [
      {
        id: 'auth',
        label: { en: 'Key header', ar: 'ترويسة المفتاح' },
        options: [
          { id: 'key', label: { en: 'x-api-key', ar: 'x-api-key' } },
          { id: 'bearer', label: { en: 'Authorization: Bearer', ar: 'Authorization: Bearer' } },
        ],
        default: 'key',
      },
    ],
    residency: 'client-network',
    maxClass: 'secret',
    models: [],
    listModels: true,
    embeds: false,
    personal: false,
    addable: true,
  },
  {
    kind: 'custom-http',
    label: 'Any HTTP model API',
    blurb: { en: 'A model server with its own request format. Describe the request body and where the answer is.', ar: 'خادم نماذج بصيغة طلب خاصة به. صِفوا جسم الطلب ومكان الإجابة في الرد.' },
    icon: 'braces',
    group: 'network',
    baseUrlRequired: true,
    baseUrlHint: { en: 'The full address Sullam sends the request to, e.g. http://models.internal:8080/generate', ar: 'العنوان الكامل الذي يرسل إليه سُلّم الطلب، مثل http://models.internal:8080/generate' },
    key: 'optional',
    keyLabel: { en: 'API key or token (if the server needs one)', ar: 'مفتاح الواجهة أو الرمز (إن تطلّب الخادم ذلك)' },
    fields: [
      {
        id: 'bodyTemplate',
        label: { en: 'Request body (JSON template)', ar: 'جسم الطلب (قالب JSON)' },
        multiline: 7,
        required: true,
        default: CUSTOM_TEMPLATE,
        hint: {
          en: 'Placeholders: {{messages}} role and text list · {{turns}} the same without instructions · {{system}} · {{prompt}} one text transcript · {{last_user}} · {{model}} · {{max_tokens}} · {{temperature}} · {{num_ctx}} how many tokens this server keeps',
          ar: 'العناصر النائبة: {{messages}} قائمة الأدوار والنصوص · {{turns}} القائمة نفسها دون التعليمات · {{system}} · {{prompt}} نص المحادثة كاملًا · {{last_user}} · {{model}} · {{max_tokens}} · {{temperature}} · {{num_ctx}} عدد الرموز التي يحتفظ بها هذا الخادم',
        },
      },
      {
        id: 'responsePath',
        label: { en: 'Where the answer is', ar: 'مكان الإجابة' },
        placeholder: 'choices.0.message.content',
        hint: { en: 'Leave blank to try the usual places (OpenAI, Ollama, Hugging Face, Gemini shapes).', ar: 'اتركوه فارغًا لتجربة الأماكن المعتادة (صيغ OpenAI وOllama وHugging Face وGemini).' },
      },
      {
        id: 'stream',
        label: { en: 'Streaming', ar: 'البث' },
        options: [
          { id: 'none', label: { en: 'Whole answer at once', ar: 'الإجابة كاملة دفعة واحدة' } },
          { id: 'sse', label: { en: 'Server-sent events', ar: 'أحداث يرسلها الخادم (SSE)' } },
          { id: 'ndjson', label: { en: 'One JSON object per line', ar: 'كائن JSON في كل سطر' } },
        ],
        default: 'none',
      },
      { id: 'streamPath', label: { en: 'Where each streamed piece is', ar: 'مكان كل جزء مبثوث' }, placeholder: 'choices.0.delta.content', showIf: { field: 'stream', is: ['sse', 'ndjson'] } },
      {
        id: 'tools',
        label: { en: 'Tools', ar: 'الأدوات' },
        options: [
          { id: 'prompt', label: { en: 'Through the prompt (tool_call tags)', ar: 'عبر التعليمات (وسوم tool_call)' } },
          { id: 'none', label: { en: 'No tools, answers only', ar: 'دون أدوات، إجابات فقط' } },
        ],
        default: 'prompt',
        hint: { en: 'Sullam describes its tools in the instructions and reads the calls back from the text.', ar: 'يصف سُلّم أدواته في التعليمات ويقرأ الاستدعاءات من نص الإجابة.' },
      },
      {
        id: 'auth',
        label: { en: 'Key goes in', ar: 'مكان المفتاح' },
        options: [
          { id: 'bearer', label: { en: 'Authorization: Bearer', ar: 'Authorization: Bearer' } },
          { id: 'header', label: { en: 'A header of your choice', ar: 'ترويسة تختارونها' } },
          { id: 'none', label: { en: 'Not sent', ar: 'لا يُرسل' } },
        ],
        default: 'bearer',
      },
      { id: 'authHeader', label: { en: 'Header name', ar: 'اسم الترويسة' }, placeholder: 'x-api-key', showIf: { field: 'auth', is: ['header'] } },
    ],
    residency: 'client-network',
    maxClass: 'secret',
    models: ['default'],
    listModels: false,
    embeds: false,
    personal: false,
    addable: true,
  },
];

export const PRESETS: Preset[] = [
  {
    id: 'ollama',
    kind: 'openai-compatible',
    label: 'Ollama',
    name: 'Ollama (this server)',
    blurb: { en: 'Open models on this machine. Tools and streaming supported.', ar: 'نماذج مفتوحة على هذا الجهاز، مع دعم الأدوات والبث.' },
    icon: 'cpu',
    baseUrl: 'http://localhost:11434/v1',
    residency: 'on-box',
    maxClass: 'secret',
    extra: { api: 'chat' },
    models: ['qwen3:8b', 'llama3.1:8b', 'gpt-oss:20b'],
    key: 'none',
  },
  {
    id: 'vllm',
    kind: 'openai-compatible',
    label: 'vLLM',
    name: 'vLLM (data centre)',
    blurb: { en: 'GPU model server in your network. Start it with --enable-auto-tool-choice for tools.', ar: 'خادم نماذج بوحدات GPU داخل شبكتكم. شغّلوه مع ‎--enable-auto-tool-choice لدعم الأدوات.' },
    icon: 'server-cog',
    baseUrl: 'http://localhost:8000/v1',
    residency: 'client-network',
    maxClass: 'secret',
    extra: { api: 'chat' },
    models: [],
    key: 'optional',
  },
  {
    id: 'lmstudio',
    kind: 'openai-compatible',
    label: 'LM Studio',
    name: 'LM Studio (this server)',
    blurb: { en: 'Desktop model server with an OpenAI-compatible API.', ar: 'خادم نماذج مكتبي بواجهة متوافقة مع OpenAI.' },
    icon: 'monitor-cog',
    baseUrl: 'http://localhost:1234/v1',
    residency: 'on-box',
    maxClass: 'secret',
    extra: { api: 'chat' },
    models: [],
    key: 'none',
  },
  {
    id: 'openrouter',
    kind: 'openai-compatible',
    label: 'OpenRouter',
    name: 'OpenRouter',
    blurb: { en: 'One key for many hosted models. Processed outside the UAE.', ar: 'مفتاح واحد لنماذج مستضافة كثيرة. تتم المعالجة خارج الدولة.' },
    icon: 'route',
    baseUrl: 'https://openrouter.ai/api/v1',
    residency: 'global-cloud',
    maxClass: 'internal',
    extra: { api: 'chat' },
    models: ['anthropic/claude-sonnet-5-5', 'openai/gpt-6.1-sol', 'google/gemini-3.8-flash'],
    key: 'required',
  },
  {
    id: 'azure-uaenorth',
    kind: 'azure-openai',
    label: 'Azure OpenAI · UAE North',
    name: 'Azure OpenAI (UAE North)',
    blurb: {
      en: 'Regional (provisioned) deployment in UAE North keeps processing in the country. Get written confirmation.',
      ar: 'النشر الإقليمي المخصّص في منطقة الإمارات الشمالية يبقي المعالجة داخل الدولة. احصلوا على تأكيد مكتوب.',
    },
    icon: 'map-pin',
    residency: 'in-country-cloud',
    maxClass: 'confidential',
    extra: { apiVersion: 'v1', api: 'chat', auth: 'key', region: 'uaenorth' },
    models: [],
    key: 'required',
  },
  {
    id: 'openai-uae',
    kind: 'openai',
    label: 'OpenAI · UAE residency',
    name: 'OpenAI (UAE residency project)',
    blurb: { en: 'In-country inference for an OpenAI project approved for UAE data residency.', ar: 'معالجة داخل الدولة لمشروع OpenAI معتمد لإقامة البيانات في الإمارات.' },
    icon: 'flag',
    baseUrl: 'https://ae.api.openai.com/v1',
    residency: 'in-country-cloud',
    maxClass: 'confidential',
    extra: { api: 'responses' },
    models: [],
    key: 'required',
  },
  {
    id: 'ollama-native',
    kind: 'custom-http',
    label: 'Ollama · native API',
    name: 'Ollama native (this server)',
    blurb: { en: "Ollama's own /api/chat endpoint, streamed line by line. A worked example of a custom API.", ar: 'واجهة ‎/api/chat الخاصة بـ Ollama مع بث سطرًا بسطر. مثال عملي على واجهة مخصّصة.' },
    icon: 'braces',
    baseUrl: 'http://localhost:11434/api/chat',
    residency: 'on-box',
    maxClass: 'secret',
    extra: { bodyTemplate: OLLAMA_NATIVE_TEMPLATE, stream: 'ndjson', streamPath: 'message.content', tools: 'prompt', auth: 'none' },
    models: ['qwen3:8b', 'llama3.1:8b'],
    key: 'none',
  },
  {
    id: 'tgi-generate',
    kind: 'custom-http',
    label: 'Text Generation Inference',
    name: 'TGI /generate',
    blurb: { en: 'Hugging Face TGI raw /generate endpoint: one prompt in, generated_text out.', ar: 'واجهة ‎/generate في خادم TGI من Hugging Face: نص واحد يدخل ونص مولّد يخرج.' },
    icon: 'braces',
    baseUrl: 'http://localhost:8080/generate',
    residency: 'client-network',
    maxClass: 'secret',
    extra: { bodyTemplate: TGI_TEMPLATE, responsePath: 'generated_text', stream: 'none', tools: 'prompt', auth: 'bearer' },
    models: ['default'],
    key: 'optional',
  },
  {
    id: 'inhouse-gateway',
    kind: 'custom-http',
    label: 'In-house AI gateway',
    name: 'In-house AI gateway',
    blurb: { en: "Your organisation's own model service with its own JSON. Edit the template to match its documentation.", ar: 'خدمة النماذج الخاصة بجهتكم بصيغة JSON خاصة بها. عدّلوا القالب ليطابق وثائقها.' },
    icon: 'building-2',
    baseUrl: 'https://ai-gateway.internal/v1/answer',
    residency: 'client-network',
    maxClass: 'secret',
    extra: { bodyTemplate: GATEWAY_TEMPLATE, responsePath: 'data.answer', stream: 'none', tools: 'prompt', auth: 'header', authHeader: 'x-api-key' },
    models: ['default'],
    key: 'optional',
  },
];

export const RESIDENCY_INFO: Record<Residency, { label: Bi; text: Bi; icon: string; ceiling: DataClass }> = {
  'on-box': {
    label: { en: 'On this server', ar: 'على هذا الخادم' },
    text: { en: 'The model runs on the same machine as Sullam. Nothing leaves the box.', ar: 'يعمل النموذج على الجهاز نفسه الذي يعمل عليه سُلّم، ولا يغادر شيء الجهاز.' },
    icon: 'server',
    ceiling: 'secret',
  },
  'client-network': {
    label: { en: 'Inside your network', ar: 'داخل شبكتكم' },
    text: { en: 'A model server in your own data centre or private cloud.', ar: 'خادم نماذج في مركز بياناتكم أو سحابتكم الخاصة.' },
    icon: 'building-2',
    ceiling: 'secret',
  },
  'in-country-cloud': {
    label: { en: 'Cloud in the UAE', ar: 'سحابة داخل الدولة' },
    text: { en: 'A provider region that processes data inside the country. Get this in writing from the provider.', ar: 'منطقة لدى المزوّد تعالج البيانات داخل الدولة. احصلوا على تأكيد مكتوب من المزوّد.' },
    icon: 'map-pin',
    ceiling: 'confidential',
  },
  'global-cloud': {
    label: { en: 'Cloud outside the UAE', ar: 'سحابة خارج الدولة' },
    text: { en: "Processed in the provider's global regions. Keep it to internal or public data.", ar: 'تتم المعالجة في مناطق المزوّد العالمية. اقصروها على البيانات الداخلية أو العامة.' },
    icon: 'globe',
    ceiling: 'internal',
  },
};

export const CLASS_INFO: Record<DataClass, { label: Bi; text: Bi }> = {
  public: { label: { en: 'Public', ar: 'عام' }, text: { en: 'Published or publishable information.', ar: 'معلومات منشورة أو قابلة للنشر.' } },
  internal: { label: { en: 'Internal', ar: 'داخلي' }, text: { en: 'Everyday work that is not for the public.', ar: 'العمل اليومي غير المخصّص للجمهور.' } },
  confidential: { label: { en: 'Confidential', ar: 'سري' }, text: { en: 'Personal data, cases and decisions in progress.', ar: 'البيانات الشخصية والمعاملات والقرارات قيد الإعداد.' } },
  secret: { label: { en: 'Secret', ar: 'سري للغاية' }, text: { en: 'The most sensitive material. Only on-box or in-network models.', ar: 'أكثر المواد حساسية. للنماذج على الخادم أو داخل الشبكة فقط.' } },
};

export const PURPOSE_INFO: Record<string, Bi> = {
  agent: { en: 'Agent work', ar: 'عمل الوكيل' },
  chat: { en: 'Chat', ar: 'محادثة' },
  draft: { en: 'Drafting', ar: 'الصياغة' },
  vision: { en: 'Images', ar: 'الصور' },
  embed: { en: 'Search index', ar: 'فهرس البحث' },
  grader: { en: 'Test grading', ar: 'تقييم الاختبارات' },
  transcribe: { en: 'Speech to text', ar: 'تحويل الكلام إلى نص' },
};

export const providerInfo = (kind: ProviderKind) => PROVIDERS.find((p) => p.kind === kind);

/** The address an adapter will call, including defaults derived from region or project. Null for the built-in model. */
export function resolveBaseUrl(conn: Pick<Connection, 'kind' | 'baseUrl' | 'extra'>): string | null {
  const x = conn.extra || {};
  const base = conn.baseUrl ? trimSlash(conn.baseUrl.trim()) : '';
  switch (conn.kind) {
    case 'demo':
      return null;
    case 'bedrock': {
      if (base) return base;
      const region = x.region || 'me-central-1';
      // Claude in Amazon Bedrock serves the Messages API on bedrock-mantle (platform.claude.com, "Claude in Amazon Bedrock").
      return x.api === 'anthropic' ? `https://bedrock-mantle.${region}.api.aws/anthropic` : `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`;
    }
    case 'vertex': {
      if (base) return base;
      const loc = x.location || 'global';
      // Global, the US or EU multi-region, or one region (Google's three endpoint types).
      return loc === 'global' ? 'https://aiplatform.googleapis.com' : loc === 'us' || loc === 'eu' ? `https://aiplatform.${loc}.rep.googleapis.com` : `https://${loc}-aiplatform.googleapis.com`;
    }
    default:
      return base || providerInfo(conn.kind)?.baseUrl || null;
  }
}

/** Model a test or a new alias should use when none is given. */
export function defaultModelFor(conn: Pick<Connection, 'kind' | 'extra'>): string | undefined {
  const x = conn.extra || {};
  return x.model || x.deployment || providerInfo(conn.kind)?.models[0];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A model id as people read it: claude-opus-5-5 "Opus 5.5", gpt-6.1-sol "GPT-6.1 Sol", gemini-3.1-pro-preview "Gemini 3.1 Pro". null when unknown. */
export function modelLabel(id: string | null | undefined): string | null {
  const m = (id || '').replace(/^.*\//, '').toLowerCase();
  let r: RegExpMatchArray | null;
  if ((r = m.match(/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/))) return `${cap(r[1])} ${r[2]}${r[3] ? `.${r[3]}` : ''}`;
  if ((r = m.match(/^gpt-(\d+(?:\.\d+)?)(?:-([a-z]+))?/))) return `GPT-${r[1]}${r[2] ? ` ${cap(r[2])}` : ''}`;
  if ((r = m.match(/^grok-(\d+(?:\.\d+)?)(?:-build)?(-fast)?/))) return `Grok ${r[1]}${r[2] ? ' Fast' : ''}`;
  if ((r = m.match(/^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)/))) return `Gemini ${r[1]} ${r[2] === 'flash-lite' ? 'Flash-Lite' : cap(r[2])}`;
  return null;
}
