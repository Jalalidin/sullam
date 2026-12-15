// Amazon Bedrock with a Bedrock API key (Bearer). Default: the OpenAI-compatible Chat Completions
// endpoint on bedrock-runtime. extra.api = 'anthropic' uses Claude in Amazon Bedrock: the Messages API
// on bedrock-mantle, with model ids like anthropic.claude-sonnet-5-5. In the UAE region (me-central-1)
// Claude is offered on the global endpoint only, so requests may be served in another region.
import type { ProviderAdapter } from './types.ts';
import { guardStream, joinUrl } from './http.ts';
import { resolveBaseUrl } from './catalog.ts';
import { chatCompletionsStream } from './openai.ts';
import { anthropicHeaders, anthropicRoot, keepsThinking, messagesStream } from './anthropic.ts';

export const bedrockAdapter: ProviderAdapter = {
  kind: 'bedrock',
  label: 'Amazon Bedrock',
  chat(conn, req) {
    const label = conn.name || 'Amazon Bedrock';
    const base = resolveBaseUrl(conn)!;
    if (conn.extra?.api === 'anthropic')
      return guardStream(label, req.signal, () => messagesStream(req, { url: joinUrl(anthropicRoot(base), 'v1/messages'), headers: anthropicHeaders(conn, true), label, connId: conn.id, cache: conn.extra?.promptCache !== false, keepThinking: keepsThinking(conn) }));
    const headers = { ...(conn.apiKey ? { authorization: `Bearer ${conn.apiKey}` } : {}), ...(conn.headers || {}) };
    return guardStream(label, req.signal, () => chatCompletionsStream(req, { url: joinUrl(base, 'chat/completions'), headers, label, connId: conn.id, flavor: 'compat', streamUsage: conn.extra?.streamUsage !== false }));
  },
  async listModels(conn) {
    // bedrock-runtime has no model list; the Bedrock console or the AWS CLI shows what the account can call.
    const typed = [conn.extra?.model, ...(conn.extra?.models || [])].filter(Boolean) as string[];
    if (typed.length) return typed.map((id) => ({ id }));
    throw new Error('Bedrock does not list models on this endpoint. Type the model id (for example anthropic.claude-sonnet-5-5).');
  },
};
