// Document checks from the pack's reviews/ folder: people upload scans (cheques, IDs, permits) on a
// record, Sullam reads each one, pairs it with the right item (an instalment, say), runs the listed
// checks with their policy citation, and a person accepts or rejects each document before any record
// is created. See docs/PACK_FORMAT.md ("Document checks").
import type { Bi } from '../modules/manifest.ts';
import { toConds, type Cond } from '../modules/dashboard-def.ts';

export const CHECK_TYPES = ['exists', 'unique', 'within_days', 'similar', 'truthy', 'falsy', 'equals', 'one_of'] as const;
export type CheckType = (typeof CHECK_TYPES)[number];
export const READ_TYPES = ['text', 'number', 'date', 'boolean'] as const;

export interface ReadField {
  id: string;
  label: Bi;
  type: (typeof READ_TYPES)[number];
  patterns: RegExp[];
  sources: string[];
  date_format?: string;
}
export interface CheckDef {
  id: string;
  label: Bi;
  type: CheckType;
  field?: string; // value read from the document (or "child.x", "parent.x")
  of?: string; // what it is compared with
  fields?: string[]; // unique: fields on the record created
  days?: number;
  min?: number;
  values?: string[];
  severity: 'block' | 'warn';
  cite?: Bi & { doc?: string; section?: string };
}
export interface ReviewDef {
  id: string;
  name: Bi;
  description?: Bi;
  button?: Bi;
  parent: { module: string; entity: string };
  children?: { module: string; entity: string; link: string; date?: string; amount?: string; where: Cond[] };
  creates: { module: string; entity: string; file?: string; parent?: string; child?: string; set: Record<string, any>; fields: Record<string, string>; active: Cond[] };
  read: ReadField[];
  matchChild?: { date?: string; amount?: string; days: number };
  checks: CheckDef[];
  accept: string[]; // file extensions
  maxFiles: number;
  desk?: string;
  task?: string;
  samples?: string[]; // files in the pack (demo/files/…) offered as "Use the sample files"
}

const bi = (v: any, fb = ''): Bi => (v == null ? { en: fb } : typeof v === 'string' ? { en: v } : { en: String(v.en ?? fb), ...(v.ar ? { ar: String(v.ar) } : {}) });
const biOpt = (v: any): Bi | undefined => (v == null ? undefined : bi(v));
const target = (s: any, fb: string) => {
  const p = String(s || '').split('.');
  return p.length > 1 ? { module: p[0], entity: p.slice(1).join('.') } : { module: fb, entity: p[0] };
};
const re = (src: any, where: string) => {
  try {
    return new RegExp(String(src), 'im');
  } catch (e) {
    throw new Error(`${where}: the pattern does not work (${(e as Error).message}).`);
  }
};

export function normalizeReview(raw: any): ReviewDef {
  if (!raw?.id) throw new Error('a document check needs an id');
  const id = String(raw.id);
  if (!raw.parent || !raw.creates?.entity) throw new Error(`document check “${id}” needs parent and creates.entity`);
  const parent = target(raw.parent, '');
  if (!parent.module) throw new Error(`document check “${id}”: parent must be <app>.<list>`);
  const read: ReadField[] = Object.entries<any>(raw.read?.fields || raw.read || {}).map(([fid, f]) => {
    const list = Array.isArray(f?.patterns) ? f.patterns : f?.pattern != null ? [f.pattern] : [];
    return {
      id: fid,
      label: bi(f?.label, fid.replace(/_/g, ' ')),
      type: READ_TYPES.includes(f?.type) ? f.type : 'text',
      patterns: list.map((p: any, i: number) => re(p, `document check “${id}” read ${fid} ${i + 1}`)),
      sources: list.map(String),
      ...(f?.date_format ? { date_format: String(f.date_format) } : {}),
    };
  });
  const c = raw.creates;
  const ch = raw.children;
  return {
    id,
    name: bi(raw.name, id),
    description: biOpt(raw.description),
    button: biOpt(raw.button),
    parent,
    ...(ch?.entity ? { children: { ...target(ch.entity, parent.module), link: String(ch.link || parent.entity), ...(ch.date ? { date: String(ch.date) } : {}), ...(ch.amount ? { amount: String(ch.amount) } : {}), where: toConds(ch.where) } } : {}),
    creates: {
      ...target(c.entity, parent.module),
      ...(c.file ? { file: String(c.file) } : {}),
      ...(c.parent ? { parent: String(c.parent) } : {}),
      ...(c.child ? { child: String(c.child) } : {}),
      set: { ...(c.set || {}) },
      fields: Object.fromEntries(Object.entries(c.fields || Object.fromEntries(read.map((r) => [r.id, r.id]))).map(([k, v]) => [k, String(v)])),
      active: toConds(c.active),
    },
    read,
    ...(raw.match_child ? { matchChild: { ...(raw.match_child.date ? { date: String(raw.match_child.date) } : {}), ...(raw.match_child.amount ? { amount: String(raw.match_child.amount) } : {}), days: Number(raw.match_child.within_days ?? 15) } } : {}),
    checks: (raw.checks || []).map((k: any, i: number) => {
      if (!CHECK_TYPES.includes(k?.type)) throw new Error(`document check “${id}”: unknown check type “${k?.type}”`);
      return {
        id: String(k.id || `check_${i + 1}`),
        label: bi(k.label, k.id || k.type),
        type: k.type,
        ...(k.field ? { field: String(k.field) } : {}),
        ...(k.of != null ? { of: String(k.of) } : {}),
        ...(Array.isArray(k.fields) ? { fields: k.fields.map(String) } : {}),
        ...(k.days != null ? { days: Number(k.days) } : {}),
        ...(k.min != null ? { min: Number(k.min) } : {}),
        ...(Array.isArray(k.values) ? { values: k.values.map(String) } : {}),
        severity: k.severity === 'warn' ? 'warn' : 'block',
        ...(k.cite ? { cite: { ...bi(k.cite), ...(k.cite.doc ? { doc: String(k.cite.doc) } : {}), ...(k.cite.section != null ? { section: String(k.cite.section) } : {}) } } : {}),
      };
    }),
    accept: Array.isArray(raw.accept) ? raw.accept.map((x: any) => String(x).toLowerCase()) : ['.png', '.jpg', '.jpeg', '.pdf'],
    maxFiles: Math.max(1, Math.min(40, Number(raw.max_files) || 12)),
    ...(raw.desk ? { desk: String(raw.desk) } : {}),
    ...(raw.task ? { task: String(raw.task) } : {}),
    ...(Array.isArray(raw.samples) && raw.samples.length ? { samples: raw.samples.slice(0, 40).map(String) } : {}),
  };
}
