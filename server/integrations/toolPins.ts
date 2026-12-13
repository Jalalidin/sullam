// A connector's tools as an administrator approved them (#28). What a tool says about itself (its
// title, description, input and marks) reaches the model's instructions and decides how it is treated.
// The tools a server lists when it is first connected are kept as approved. When it later lists them
// again (it said they changed, or Connect was pressed), a tool whose definition is not the one approved,
// and a tool it did not have, are held: not offered to the model until an administrator approves them on
// the Integrations page, which shows what changed. A tool it no longer lists is simply gone.
import crypto from 'node:crypto';
import { instructionMarkers, type Marker } from '../markers.ts';
import type { PinnedTool, RemoteTool, ToolPins } from './store.ts';

/** The parts of a tool that are kept and compared. */
export const pinnedDef = (t: RemoteTool): PinnedTool => ({ title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });

/** JSON with keys in order, so the same definition always gives the same hash. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => (v as any)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

export const toolHash = (t: RemoteTool) => crypto.createHash('sha256').update(canonical({ name: t.name, ...pinnedDef(t) })).digest('hex').slice(0, 32);

/** The approved definitions of these tools, as a server's first connection keeps them. */
export const pinAll = (tools: RemoteTool[], was: ToolPins | null = null): ToolPins => ({
  ...(was || {}),
  tools: { ...(was?.tools || {}), ...Object.fromEntries(tools.map((t) => [t.name, { hash: toolHash(t), def: pinnedDef(t) }])) },
});

/** One held tool, as the Integrations page shows it. */
export interface HeldTool {
  name: string;
  /** new: the server did not have it when approved; changed: its definition is not the one approved. */
  kind: 'new' | 'changed';
  /** An administrator declined this very definition: it stays off until the server changes it again. */
  declined: boolean;
  hash: string;
  before: PinnedTool | null;
  after: PinnedTool;
  /** What differs from the approved definition: title, description, input, marks. */
  changes: ('title' | 'description' | 'input' | 'marks')[];
  /** Input fields added, removed, or changed (type, wording, or whether it is required). */
  input: { added: string[]; removed: string[]; changed: string[] };
  /** Marks whose value changed, such as readOnlyHint true → false. */
  marks: { name: string; before: unknown; after: unknown }[];
  /** Words in its title or description that read as instructions to the model (server/markers.ts). */
  markers: Marker[];
}

const props = (s: any): Record<string, unknown> => (s && typeof s === 'object' && s.properties && typeof s.properties === 'object' ? s.properties : {});
const required = (s: any): string[] => (Array.isArray(s?.required) ? s.required.map(String) : []);

function inputDiff(before: any, after: any): HeldTool['input'] {
  const b = props(before);
  const a = props(after);
  const rb = required(before);
  const ra = required(after);
  const added = Object.keys(a).filter((k) => !(k in b));
  const removed = Object.keys(b).filter((k) => !(k in a));
  const changed = Object.keys(a).filter((k) => k in b && (canonical(a[k]) !== canonical(b[k]) || rb.includes(k) !== ra.includes(k)));
  // Anything else about the input (its type, extra fields allowed) counts as a change too.
  const rest = (s: any) => canonical({ ...(s || {}), properties: undefined, required: undefined });
  if (!added.length && !removed.length && !changed.length && rest(before) !== rest(after)) changed.push('(input)');
  return { added, removed, changed };
}

function marksDiff(before: PinnedTool['annotations'], after: PinnedTool['annotations']): HeldTool['marks'] {
  const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])].sort();
  return keys.filter((k) => canonical((before as any)?.[k]) !== canonical((after as any)?.[k])).map((k) => ({ name: k, before: (before as any)?.[k] ?? null, after: (after as any)?.[k] ?? null }));
}

/**
 * Which of `tools` are offered, and which are held and why. With no approved definitions yet (the server
 * was never connected), every tool is offered: the first connection keeps them as approved.
 */
export function reviewTools(pins: ToolPins | null, tools: RemoteTool[]): { offered: Set<string>; held: HeldTool[] } {
  const offered = new Set<string>();
  const held: HeldTool[] = [];
  if (!pins) {
    for (const t of tools) offered.add(t.name);
    return { offered, held };
  }
  const names = tools.map((t) => t.name);
  for (const t of tools) {
    const hash = toolHash(t);
    const pin = pins.tools[t.name];
    if (pin?.hash === hash) {
      offered.add(t.name);
      continue;
    }
    const after = pinnedDef(t);
    const before = pin?.def || null;
    const input = before ? inputDiff(before.inputSchema, after.inputSchema) : { added: Object.keys(props(after.inputSchema)), removed: [], changed: [] };
    const marks = before ? marksDiff(before.annotations, after.annotations) : marksDiff({}, after.annotations);
    const changes: HeldTool['changes'] = [];
    if (before) {
      if ((before.title || '') !== (after.title || '')) changes.push('title');
      if ((before.description || '') !== (after.description || '')) changes.push('description');
      if (input.added.length || input.removed.length || input.changed.length) changes.push('input');
      if (marks.length) changes.push('marks');
    }
    held.push({
      name: t.name,
      kind: before ? 'changed' : 'new',
      declined: pins.declined?.[t.name] === hash,
      hash,
      before,
      after,
      changes,
      input,
      marks,
      markers: instructionMarkers(
        [after.title, after.description].filter(Boolean).join('\n'),
        names.filter((n) => n !== t.name),
      ),
    });
  }
  return { offered, held };
}
