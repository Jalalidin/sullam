// Reads a system's API description (OpenAPI 3 or Swagger 2, JSON or YAML) and turns it into a
// connected system: one operation per endpoint, with the values each call needs, how risky it is
// (reading is safe; anything that changes the system needs a person's approval under the trust
// rules) and how the system signs its answers. Nothing is called here; this only reads the description.
import YAML from 'yaml';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const MAX_OPS = 80;
const MAX_TOOL_NAME = 60; // "system_<id>_<operation>" must fit a model's tool-name limit

export interface Discovered {
  raw: any; // a connector definition, ready for normalizeConnector / upsertConnector
  skipped: { method: string; path: string; reason: string }[];
  title: string;
  version: string | null;
}

export class SpecError extends Error {}

export function parseSpec(text: string): any {
  const t = String(text || '').trim();
  if (!t) throw new SpecError('The API description is empty.');
  let doc: any;
  try {
    doc = t.startsWith('{') ? JSON.parse(t) : YAML.parse(t);
  } catch (e) {
    throw new SpecError(`The API description could not be read: ${(e as Error).message.split('\n')[0]}`);
  }
  if (!doc || typeof doc !== 'object' || !doc.paths || !(doc.openapi || doc.swagger)) throw new SpecError('This is not an OpenAPI or Swagger description (it has no “openapi” version and “paths”).');
  return doc;
}

const snake = (s: string) =>
  String(s || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
const words = (s: string) => {
  const w = snake(s).replace(/_/g, ' ');
  return w ? w[0].toUpperCase() + w.slice(1) : w;
};
const clip = (s: any, n: number) => {
  const x = String(s ?? '').replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n - 1).trimEnd() + '…' : x;
};

/** Follows local references (#/components/…), a few levels deep. */
function deref(doc: any, node: any, depth = 0): any {
  if (!node || typeof node !== 'object' || depth > 6) return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref
      .slice(2)
      .split('/')
      .reduce((o: any, k: string) => (o == null ? undefined : o[k.replace(/~1/g, '/').replace(/~0/g, '~')]), doc);
    return deref(doc, target, depth + 1);
  }
  return node;
}
/** An object schema's own properties, with allOf parts merged. */
function objectProps(doc: any, schema: any, depth = 0): { props: Record<string, any>; required: string[] } | null {
  const s = deref(doc, schema);
  if (!s || typeof s !== 'object' || depth > 4) return null;
  const out = { props: {} as Record<string, any>, required: [] as string[] };
  for (const part of Array.isArray(s.allOf) ? s.allOf : []) {
    const p = objectProps(doc, part, depth + 1);
    if (p) {
      Object.assign(out.props, p.props);
      out.required.push(...p.required);
    }
  }
  if (s.properties && typeof s.properties === 'object') {
    for (const [k, v] of Object.entries<any>(s.properties)) out.props[k] = deref(doc, v);
    if (Array.isArray(s.required)) out.required.push(...s.required.map(String));
  }
  return Object.keys(out.props).length ? out : null;
}
const typeOf = (s: any) => {
  const t = Array.isArray(s?.type) ? s.type.find((x: string) => x !== 'null') : s?.type;
  return t === 'integer' || t === 'number' ? 'number' : t === 'boolean' ? 'boolean' : t === 'array' ? 'array' : t === 'object' || s?.properties ? 'object' : 'string';
};
const describe = (name: string, s: any, extra?: string) => clip([s?.description || extra || words(name), s?.format ? `(${s.format})` : '', s?.example != null ? `e.g. ${JSON.stringify(s.example)}` : ''].filter(Boolean).join(' '), 200);

function baseUrlOf(doc: any, specUrl?: string): string | undefined {
  let u: string | undefined;
  if (doc.swagger && doc.host) u = `${(doc.schemes || ['https'])[0]}://${doc.host}${doc.basePath || ''}`;
  else u = doc.servers?.[0]?.url;
  if (!u) u = specUrl ? new URL(specUrl).origin : undefined;
  else if (!/^https?:\/\//i.test(u) && specUrl) u = new URL(u, specUrl).toString();
  return u?.replace(/\/+$/, '');
}

function authOf(doc: any) {
  const schemes = Object.values<any>(doc.components?.securitySchemes || doc.securityDefinitions || {}).map((s) => deref(doc, s));
  for (const s of schemes) {
    if (s?.type === 'http' && String(s.scheme).toLowerCase() === 'bearer') return { type: 'bearer' };
    if (s?.type === 'oauth2' || s?.type === 'openIdConnect') return { type: 'bearer' };
    if (s?.type === 'apiKey' && s.in === 'header') return { type: 'header', header: String(s.name) };
    if (s?.type === 'http' && String(s.scheme).toLowerCase() === 'basic') return { type: 'basic' };
    if (s?.type === 'basic') return { type: 'basic' };
  }
  return { type: 'none' };
}

/** Does the answer come wrapped ({ success, data, message })? Read from the first described 2xx answer. */
function envelopeOf(doc: any, op: any) {
  const ok = Object.entries<any>(op.responses || {}).find(([code]) => /^2/.test(code))?.[1];
  const r = deref(doc, ok);
  const schema = r?.content?.['application/json']?.schema || r?.schema;
  const p = objectProps(doc, schema)?.props;
  if (!p) return null;
  const okKey = ['success', 'ok'].find((k) => typeOf(p[k]) === 'boolean' && k in p);
  const dataKey = ['data', 'result', 'payload'].find((k) => k in p);
  return okKey && dataKey ? { ok: okKey, data: dataKey, message: 'message' in p ? 'message' : 'error' in p ? 'error' : 'message' } : null;
}

// What an operation is taken to do, shown to the administrator with the reason and theirs to change. A GET
// reads, unless its name, summary or path says it changes something; any other method changes. The
// description's own x-sullam-risk may always make an operation stricter. A looser one counts only in a
// description the administrator pasted: from a link it is a suggestion, accepted on the page.
const ACTS = /\b(cancel|delete|remove|approve|reject|send|pay|transfer|submit|void|refund|revoke|terminate|disable|reset|purge|suspend|withdraw|execute|trigger)\b/i;
const RANK = { read: 0, write: 1, external: 2 } as const;
type Risk = keyof typeof RANK;
function riskOf(method: string, op: any, path: string, fromLink: boolean): { risk: Risk; riskFrom: 'method' | 'words' | 'file'; suggested: Risk | null } {
  let risk: Risk = 'write';
  let riskFrom: 'method' | 'words' | 'file' = 'method';
  if (method === 'get') {
    const said = `${op.summary || ''} ${words(op.operationId || '')} ${op.description || ''} ${path.replace(/[{}/_-]+/g, ' ')}`;
    risk = ACTS.test(said) ? 'write' : 'read';
    if (risk === 'write') riskFrom = 'words';
  }
  const own = op['x-sullam-risk'];
  if (!(own in RANK) || own === risk) return { risk, riskFrom, suggested: null };
  if (RANK[own as Risk] > RANK[risk] || !fromLink) return { risk: own, riskFrom: 'file', suggested: null };
  return { risk, riskFrom, suggested: own };
}

export function fromOpenApi(doc: any, opts: { id?: string; name?: string; baseUrl?: string; specUrl?: string } = {}): Discovered {
  const title = clip(doc.info?.title || opts.name || 'Connected system', 80);
  const id = (snake(opts.id || title).replace(/^[^a-z]+/, '') || 'system').slice(0, 24).replace(/_+$/, '');
  const skipped: Discovered['skipped'] = [];
  const operations: any[] = [];
  const seen = new Set<string>();
  let wrapped = 0;
  let envelope: any = null;

  for (const [path, item0] of Object.entries<any>(doc.paths || {})) {
    const item = deref(doc, item0);
    if (!item || typeof item !== 'object') continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const where = { method: method.toUpperCase(), path };
      if (op.deprecated) {
        skipped.push({ ...where, reason: 'Marked as deprecated.' });
        continue;
      }
      if (operations.length >= MAX_OPS) {
        skipped.push({ ...where, reason: `Only the first ${MAX_OPS} operations are read.` });
        continue;
      }
      const body = deref(doc, op.requestBody);
      const types = Object.keys(body?.content || {});
      const swaggerBody = [...(item.parameters || []), ...(op.parameters || [])].map((p: any) => deref(doc, p)).find((p: any) => p?.in === 'body');
      if (types.length && !types.some((t) => t.includes('json')) || [...(item.parameters || []), ...(op.parameters || [])].some((p: any) => deref(doc, p)?.in === 'formData')) {
        skipped.push({ ...where, reason: 'Sends a file or a form, not JSON.' });
        continue;
      }
      // A stable id: the operation's own name, or the method and the path.
      let oid = snake(op.operationId || `${method}_${path.replace(/\{([^}]+)\}/g, 'by_$1')}`).replace(/^[^a-z]+/, '') || `${method}_op`;
      oid = oid.slice(0, Math.max(8, MAX_TOOL_NAME - 'system_'.length - id.length - 1)).replace(/_+$/, '');
      for (let n = 2; seen.has(oid); n++) oid = `${oid.replace(/_\d+$/, '')}_${n}`;
      seen.add(oid);

      const params: Record<string, any> = {};
      const request: Record<string, any> = {};
      const headers: Record<string, string> = {};
      let filled = path.replace(/\{([^}]+)\}/g, (_, k) => `{{input.${snake(k)}}}`);
      const query: string[] = [];
      for (const p0 of [...(item.parameters || []), ...(op.parameters || [])]) {
        const p = deref(doc, p0);
        if (!p?.name || p.in === 'body' || p.in === 'cookie') continue;
        const key = snake(p.name);
        const schema = deref(doc, p.schema) || p;
        if (p.in === 'header') {
          // Headers a system asks of every caller are filled by Sullam, never by the model.
          if (/idempot/i.test(p.name)) headers[p.name] = '{{uuid}}';
          else if (/^x-(acting-)?user(-id)?$|^x-actor/i.test(p.name)) headers[p.name] = '{{user.login}}';
          else if (/request-id|correlation|trace/i.test(p.name)) headers[p.name] = '{{uuid}}';
          else if (p.required) {
            params[key] = { type: 'string', description: describe(p.name, { ...schema, description: p.description }), required: true };
            headers[p.name] = `{{input.${key}}}`;
          }
          continue;
        }
        params[key] = { type: typeOf(schema), description: describe(p.name, { ...schema, description: p.description || schema.description }), ...(p.required || p.in === 'path' ? { required: true } : {}), ...(Array.isArray(schema.enum) ? { enum: schema.enum } : {}) };
        if (p.in === 'query') {
          if (method === 'get' || method === 'delete') request[p.name] = `{{input.${key}}}`;
          else if (p.required) query.push(`${encodeURIComponent(p.name)}={{input.${key}}}`);
          else delete params[key];
        }
      }
      if (query.length) filled += (filled.includes('?') ? '&' : '?') + query.join('&');

      let whole: any = null;
      const schema = body?.content ? body.content[types.find((t) => t.includes('json'))!]?.schema : swaggerBody?.schema;
      if (schema) {
        const o = objectProps(doc, schema);
        if (o) {
          for (const [k, v] of Object.entries<any>(o.props)) {
            if (v?.readOnly) continue;
            const key = snake(k);
            if (params[key]) continue; // a path value of the same name wins
            params[key] = { type: typeOf(v), description: describe(k, v), ...(o.required.includes(k) ? { required: true } : {}), ...(Array.isArray(v?.enum) ? { enum: v.enum } : {}) };
            request[k] = `{{input.${key}}}`;
          }
        } else {
          params.body = { type: typeOf(deref(doc, schema)) === 'array' ? 'array' : 'object', description: 'The request body, as the system describes it.', required: true };
          whole = '{{input.body}}';
        }
      }
      const env = envelopeOf(doc, op);
      if (env) {
        wrapped++;
        envelope ||= env;
      }
      const { risk, riskFrom, suggested } = riskOf(method, op, path, !!opts.specUrl);
      operations.push({
        id: oid,
        name: clip(op.summary || words(op.operationId || `${method} ${path}`), 70),
        ...(op.description || op.summary ? { description: clip(op.description || op.summary, 300) } : {}),
        risk,
        risk_from: riskFrom,
        ...(suggested ? { risk_suggested: suggested } : {}),
        agent: true,
        method: method.toUpperCase(),
        path: filled,
        request: whole ?? request,
        params,
        ...(Object.keys(headers).length ? { headers } : {}),
        prune: true,
        tag: Array.isArray(op.tags) && op.tags[0] ? String(op.tags[0]) : null,
      });
    }
  }
  if (!operations.length) throw new SpecError('The description lists no operation Sullam can call (JSON over HTTP).');
  const raw = {
    id,
    name: opts.name || title,
    ...(doc.info?.description ? { description: clip(doc.info.description, 240) } : {}),
    kind: 'rest',
    icon: 'plug-zap',
    mode: 'live',
    source: 'user',
    base_url: opts.baseUrl || baseUrlOf(doc, opts.specUrl),
    auth: authOf(doc),
    ...(envelope && wrapped >= operations.length / 2 ? { envelope } : {}),
    ...(opts.specUrl ? { spec_url: opts.specUrl } : {}),
    operations,
  };
  return { raw, skipped, title, version: doc.info?.version ? String(doc.info.version) : null };
}
