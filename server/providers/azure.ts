// Azure OpenAI / Foundry. Two URL styles:
//   apiVersion 'v1' (default): {endpoint}/openai/v1/responses | chat/completions, model = deployment name
//   dated apiVersion:          {endpoint}/openai/deployments/{deployment}/chat/completions?api-version=...
//                              {endpoint}/openai/responses?api-version=...
// Keyless sign-in: extra.auth = 'bearer' sends the Entra ID token as Authorization: Bearer.
import type { Connection, ProviderAdapter } from './types.ts';
import { guardStream, joinUrl, trimSlash } from './http.ts';
import { chatCompletionsStream, listOpenAIModels, openAIEmbed, openAITranscribe, responsesStream, type WireOpts } from './openai.ts';

function endpoint(conn: Connection) {
  // Accept the bare resource endpoint or one that already ends in /openai or /openai/v1.
  return trimSlash(conn.baseUrl || '').replace(/\/openai(\/v1)?$/i, '');
}

function headers(conn: Connection): Record<string, string> {
  const auth: Record<string, string> = conn.extra?.auth === 'bearer' ? { authorization: `Bearer ${conn.apiKey || ''}` } : { 'api-key': conn.apiKey || '' };
  return { ...auth, ...(conn.headers || {}) };
}

const isV1 = (conn: Connection) => !conn.extra?.apiVersion || conn.extra.apiVersion === 'v1';

function url(conn: Connection, op: 'chat/completions' | 'responses' | 'embeddings' | 'models' | 'audio/transcriptions', deployment: string) {
  const root = endpoint(conn);
  if (isV1(conn)) return joinUrl(root, `openai/v1/${op}`);
  const v = encodeURIComponent(conn.extra!.apiVersion);
  if (op === 'responses' || op === 'models') return joinUrl(root, `openai/${op}?api-version=${v}`);
  return joinUrl(root, `openai/deployments/${encodeURIComponent(deployment)}/${op}?api-version=${v}`);
}

export const azureAdapter: ProviderAdapter = {
  kind: 'azure-openai',
  label: 'Azure OpenAI',
  chat(conn, req) {
    const label = conn.name || 'Azure OpenAI';
    if (!conn.baseUrl) return guardStream(label, req.signal, async function* () {
      yield { type: 'error', message: `${label}: add the resource endpoint first (Settings → Models).` };
    });
    // An alias may name the deployment directly; otherwise use the connection's deployment.
    const deployment = req.model || conn.extra?.deployment;
    const api = conn.extra?.api || 'responses';
    const o: WireOpts = {
      url: url(conn, api === 'chat' ? 'chat/completions' : 'responses', deployment),
      headers: headers(conn),
      label,
      connId: conn.id,
      flavor: 'openai',
      model: deployment,
      streamUsage: conn.extra?.streamUsage !== false,
      cacheKey: conn.extra?.promptCache === true,
    };
    return guardStream(label, req.signal, () => (api === 'chat' ? chatCompletionsStream(req, o) : responsesStream(req, o)));
  },
  async listModels(conn) {
    const dep = conn.extra?.deployment;
    const mine = dep ? [{ id: dep, label: 'Deployment' }] : [];
    try {
      const listed = await listOpenAIModels(url(conn, 'models', ''), headers(conn), conn.name || 'Azure OpenAI');
      return [...mine, ...listed.filter((m) => m.id !== dep)];
    } catch (e) {
      if (mine.length) return mine;
      throw e;
    }
  },
  embed(conn, model, inputs) {
    return openAIEmbed(url(conn, 'embeddings', model), headers(conn), conn.name || 'Azure OpenAI', model, inputs);
  },
  transcribe(conn, model, audio, opts) {
    return openAITranscribe(url(conn, 'audio/transcriptions', model || conn.extra?.deployment), headers(conn), conn.name || 'Azure OpenAI', model || conn.extra?.deployment, audio, opts);
  },
};
