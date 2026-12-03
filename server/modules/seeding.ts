// Sample data for apps: pack records for the client's own apps, bundled samples for catalogue and
// builder apps. Seeding is silent (no per-record events); one "records.seeded" event follows.
import { getUserById, listPeople } from '../auth.ts';
import { config } from '../config.ts';
import { publish } from '../events.ts';
import { createRecord, getRecord } from '../records.ts';
import { loadPack, type Pack } from '../seed/pack.ts';
import { getEntity, type Manifest } from './manifest.ts';
import { getSamples } from './store.ts';

/** Bundled samples name people from the sample organisation. Where such a person does not exist here, the record goes to someone who does. */
function localPeople(installer?: string) {
  const ids = listPeople().map((u: any) => String(u.id));
  const pool = installer && ids.includes(installer) ? [installer, ...ids.filter((x) => x !== installer)] : ids;
  const seen = new Map<string, string>();
  return (raw: string) => {
    if (!pool.length || getUserById(raw)) return raw;
    if (!seen.has(raw)) seen.set(raw, pool[seen.size % pool.length]);
    return seen.get(raw)!;
  };
}

function insertRows(m: Manifest, entity: string, rows: any[], idFor: (raw: string) => string, refMap?: Map<string, string>, personFor?: (raw: string) => string) {
  const e = getEntity(m, entity);
  if (!e) return 0;
  let n = 0;
  for (const raw of rows) {
    const { _id, _classification, _created_at, ...data } = raw || {};
    const id = _id ? idFor(String(_id)) : undefined;
    if (id && getRecord(id)) continue;
    if (refMap) for (const f of e.fields) if (f.type === 'ref' && data[f.id] && refMap.has(data[f.id])) data[f.id] = refMap.get(data[f.id]);
    if (personFor) for (const f of e.fields) if ((f.type === 'user' || f.type === 'person') && typeof data[f.id] === 'string' && /^u_/.test(data[f.id])) data[f.id] = personFor(data[f.id]);
    const at = _created_at && Date.parse(_created_at) < Date.now() ? new Date(_created_at).toISOString() : undefined;
    createRecord({ module: m.id, entity, data, id, classification: _classification }, { by: 'system', byType: 'system', note: 'Sample data', silent: true, at });
    n++;
  }
  return n;
}

/** Pack records for one module (records/<module>.<entity>.json), keeping the pack's stable ids. */
export function seedPackRecords(pack: Pack, m: Manifest) {
  let n = 0;
  for (const e of m.entities) n += insertRows(m, e.id, pack.records[`${m.id}.${e.id}`] || [], (id) => id);
  return n;
}

/** Called on first install: pack records if the pack has them, otherwise the app's bundled samples. */
export function seedInstall(m: Manifest, installer?: string) {
  let n = 0;
  try {
    const pack = loadPack(config.packDir);
    if (m.entities.some((e) => pack.records[`${m.id}.${e.id}`]?.length)) n = seedPackRecords(pack, m);
  } catch (e) {
    console.warn('[modules] pack records', (e as Error).message);
  }
  if (!n) {
    const samples = getSamples(m.id) || {};
    // Sample ids are local to the sample file; prefix them so two copies of an app never collide.
    const refMap = new Map<string, string>();
    for (const rows of Object.values(samples)) for (const r of rows) if (r?._id) refMap.set(r._id, `rec_${m.id}_${r._id}`);
    const personFor = localPeople(installer);
    for (const e of m.entities) n += insertRows(m, e.id, samples[e.id] || [], (id) => refMap.get(id) || id, refMap, personFor);
  }
  if (n) publish('records', 'records.seeded', { module: m.id, count: n });
  return n;
}
