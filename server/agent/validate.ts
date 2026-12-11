// A small check of a tool call's arguments against the tool's form (its JSON Schema), for each call the
// model makes to a tool it was offered (stage 6F; first only for calls through call_tool, where the model
// sees just a one-line summary of the tool): a mistake is caught here and answered with the form, before the
// tool's fix, its card or the tool itself. One level deep: required fields, types and allowed values. Fields
// the form does not name are left to the tool.

const typeOf = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

function fits(want: string | string[] | undefined, v: unknown): boolean {
  if (!want) return true;
  const ok = (w: string) => {
    const t = typeOf(v);
    if (w === 'integer') return t === 'number' && Number.isInteger(v);
    if (w === 'number') return t === 'number' && Number.isFinite(v as number);
    return w === t;
  };
  return Array.isArray(want) ? want.some(ok) : ok(want);
}

/** Why these arguments do not fit the form, in a few words, or null when they do. */
export function argsProblem(schema: any, args: unknown): string | null {
  if (!schema || schema.type !== 'object') return null;
  if (typeOf(args) !== 'object') return 'the arguments must be an object of named fields';
  const a = args as Record<string, unknown>;
  for (const r of Array.isArray(schema.required) ? schema.required : []) if (a[r] === undefined || a[r] === null || a[r] === '') return `"${r}" is required`;
  for (const [k, v] of Object.entries(a)) {
    const p = schema.properties?.[k];
    if (!p || v === undefined || v === null) continue;
    if (!fits(p.type, v)) return `"${k}" should be ${Array.isArray(p.type) ? p.type.join(' or ') : p.type}, not ${typeOf(v)}`;
    if (Array.isArray(p.enum) && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.map((x: unknown) => JSON.stringify(x)).join(', ')}`;
  }
  return null;
}

/** Arguments as an object: a model sometimes sends them as JSON text. */
export function argsObject(v: unknown): unknown {
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return {};
    try {
      return JSON.parse(s);
    } catch {
      return v;
    }
  }
  return v ?? {};
}
