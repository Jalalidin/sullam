// Two simple ways to reach an agent over HTTP:
//   http          a workflow webhook with a JSON body template; values are JSON-escaped into it.
//   openai-agent  an agent gateway with an OpenAI-style /chat/completions endpoint (stream off).
import { jsonSpot } from '../errors.ts';
import { FriendlyError, trimSlash } from '../providers/http.ts';
import { agentFetch, httpFail, pick } from './net.ts';

export const DEFAULT_TEMPLATE = '{"task": "{{task}}", "context": "{{context}}", "user": "{{user}}", "job": "{{job}}"}';
export const TEMPLATE_VARS = ['task', 'context', 'user', 'job'] as const;
export type TemplateVars = Record<(typeof TEMPLATE_VARS)[number], string>;

/** Escapes each value for a JSON string, so a task cannot break out of its quotes. */
export function fillTemplate(template: string, vars: TemplateVars) {
  return template.replace(/\{\{\s*(task|context|user|job)\s*\}\}/g, (_, k: keyof TemplateVars) => JSON.stringify(String(vars[k] ?? '')).slice(1, -1));
}

/** Null when the template gives valid JSON for any input; otherwise a plain reason. */
export function checkTemplate(template: string): string | null {
  try {
    JSON.parse(fillTemplate(template, { task: 'a "quoted" task\nwith a new line', context: '', user: 'Test', job: 'job_1' }));
  } catch (e) {
    return `The body template is not valid JSON once filled in${jsonSpot(e)}. Put each {{placeholder}} inside double quotes.`;
  }
  if (!/\{\{\s*task\s*\}\}/.test(template)) return 'The body template must include {{task}}.';
  return null;
}

const COMMON = ['output', 'answer', 'text', 'result', 'response', 'message', 'content', 'data.output', 'data.answer', 'data.outputs.text'];

function answerOf(json: any, path?: string): string | undefined {
  let v = json;
  if (Array.isArray(v) && v.length === 1) v = v[0]; // n8n returns one item in an array
  const found = path ? pick(v, path) ?? pick(json, path) : COMMON.map((p) => pick(v, p)).find((x) => typeof x === 'string' && x.trim());
  if (typeof found === 'string') return found;
  if (found !== undefined && found !== null) return JSON.stringify(found, null, 2);
  return undefined;
}

export async function callWebhook(
  label: string,
  o: { url: string; method?: 'POST' | 'PUT'; template?: string; responsePath?: string; token: string | null; headers: Record<string, string>; vars: TemplateVars; timeoutMs: number; signal?: AbortSignal },
) {
  const body = fillTemplate(o.template || DEFAULT_TEMPLATE, o.vars);
  const auth: Record<string, string> = o.token && !Object.keys(o.headers).some((h) => h.toLowerCase() === 'authorization') ? { authorization: `Bearer ${o.token}` } : {};
  const r = await agentFetch(label, o.url, { method: o.method || 'POST', headers: { ...o.headers, ...auth }, body, timeoutMs: o.timeoutMs, signal: o.signal });
  if (!r.ok) httpFail(label, r);
  if (r.json === undefined) return r.text.trim();
  const text = answerOf(r.json, o.responsePath);
  if (text === undefined) throw new FriendlyError(`${label} answered, but Sullam found no answer${o.responsePath ? ` at "${o.responsePath}"` : ''}. Set the answer path to where the reply is, e.g. "output".`);
  return text;
}

export const chatUrl = (base: string) => (/\/chat\/completions\/?$/.test(base) ? base : `${trimSlash(base)}/chat/completions`);
export const modelsUrl = (base: string) => `${trimSlash(base.replace(/\/chat\/completions\/?$/, ''))}/models`;

export async function callOpenAiAgent(
  label: string,
  o: { url: string; model?: string; token: string | null; headers: Record<string, string>; task: string; context?: string; user: string; timeoutMs: number; signal?: AbortSignal },
) {
  const auth: Record<string, string> = o.token ? { authorization: `Bearer ${o.token}` } : {};
  const messages = [
    { role: 'system', content: `You are helping ${o.user} through Sullam, their organisation's agent workspace. Answer the task directly and say plainly what you could not do.` },
    { role: 'user', content: o.context ? `${o.task}\n\nContext:\n${o.context}` : o.task },
  ];
  const r = await agentFetch(label, chatUrl(o.url), { headers: { ...o.headers, ...auth }, body: { model: o.model || 'default', messages, stream: false }, timeoutMs: o.timeoutMs, signal: o.signal });
  if (!r.ok) httpFail(label, r);
  const text = pick(r.json, 'choices.0.message.content');
  if (typeof text !== 'string') throw new FriendlyError(`${label} answered without a chat reply (choices[0].message.content).`);
  return { text, usage: r.json?.usage || null };
}
