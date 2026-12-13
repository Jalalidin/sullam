// Searching a record list and the command palette in Arabic (server/fold.ts, records.search_text, issue 395).
// A name typed without hamza, with ه for ة, with ي for ى, without tashkeel, or a number in Latin digits for one
// stored in Arabic-Indic, finds its record, through the list's search box and the palette alike. English still
// matches without regard to case, a field's name is no longer a match for every record, and records written
// before the search text existed are folded once. The library's normaliser is the same fold. Offline.
// Usage: node --import tsx scripts/record-search-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { createRecord, listRecords, foldMissing } = await import('../server/records.ts');
const { fold, foldValues } = await import('../server/fold.ts');
const { normalizeText } = await import('../server/kb/text.ts');
const { run, get } = await import('../server/db.ts');

const app = (ref: string, en: string, ar: string, extra: Record<string, any> = {}) =>
  createRecord({ module: 'licensing', entity: 'application', data: { ref, kind: 'new', business_name: en, business_name_ar: ar, activity: 'restaurant', applicant_name: 'Check Applicant', status: 'submitted', ...extra } }, { by: 'u_khalid', silent: true });
const made = [
  app('TL-2026-9101', 'Al Asala Restaurant', 'مطعم الأصالة'),
  app('TL-2026-9102', 'Palm Tree Bakery', 'مخبز النخلة'),
  app('TL-2026-9103', 'Oasis Cafe', 'مَقْهَى الوَاحَة'),
  app('TL-2026-9104', 'Plot Office', 'مكتب القطعة ٤٤٧١٢'),
  app('TL-2026-9105', 'Al Huda Hospital Pharmacy', 'صيدلية مستشفى الهدى'),
];
const list = async (q: string) => ((await k.raw('u_khalid', 'GET', `/api/modules/licensing/application/records?q=${encodeURIComponent(q)}`)).body?.records || []).map((r: any) => r.title);
const palette = async (q: string) => (await k.raw('u_khalid', 'GET', `/api/search?q=${encodeURIComponent(q)}&limit=20`)).body?.hits || [];
const inPalette = (res: any, title: string) => JSON.stringify(res).includes(title);

const variants: [string, string][] = [
  ['مطعم الاصالة', 'TL-2026-9101'],
  ['النخله', 'TL-2026-9102'],
  ['مقهى الواحة', 'TL-2026-9103'],
  ['مكتب القطعة 44712', 'TL-2026-9104'],
  ['مستشفي الهدي', 'TL-2026-9105'],
];
for (const [q, ref] of variants) {
  const l = await list(q);
  const p = await palette(q);
  k.check(`“${q}” finds ${ref} in the list and in the palette`, l.includes(ref) && inPalette(p, ref), { list: l, palette: JSON.stringify(p).slice(0, 300) });
}
k.check('the stored spelling still finds it', (await list('مطعم الأصالة')).includes('TL-2026-9101') && (await list('مَقْهَى')).includes('TL-2026-9103'));
k.check('English matches without regard to case', (await list('oasis CAFE')).includes('TL-2026-9103'));
k.check('a field’s name is not a match for every record', (await list('business_name_ar')).length === 0, (await list('business_name_ar')).length);

// The palette and the list read the same folded text the library's normaliser makes.
k.check('the library’s normaliser is the shared fold', normalizeText('مستشفى الهُدى ٤٤') === fold('مستشفى الهُدى ٤٤') && fold('مستشفى الهُدى ٤٤') === 'مستشفي الهدي 44', fold('مستشفى الهُدى ٤٤'));
k.check('the search text holds values, not field names', !foldValues('X', { business_name: 'Oasis', tags: ['a'], table: [{ item: 'Ovens' }] }).includes('business_name') && foldValues('X', { table: [{ item: 'Ovens' }] }).includes('ovens'));

// A record written before the search text existed: found by its exact text, then by every variant once folded.
run('UPDATE records SET search_text = NULL WHERE id = ?', made[1].id);
k.check('before folding, the exact spelling still finds it', (await list('النخلة')).includes('TL-2026-9102'));
const n = foldMissing();
k.check('folding the missing ones finds the variant again', n >= 1 && (await list('النخله')).includes('TL-2026-9102') && !!get<any>('SELECT search_text FROM records WHERE id = ?', made[1].id)?.search_text, n);

// An edit refolds: the old name stops matching, the new one matches in any spelling.
await k.raw('u_khalid', 'PATCH', `/api/records/${made[0].id}`, { patch: { business_name_ar: 'مطعم الوفاء' } });
k.check('after an edit the new name matches and the old one does not', (await list('الوفاء')).includes('TL-2026-9101') && !(await list('الاصالة')).includes('TL-2026-9101'));

// Speed over a long list: 50,000 applications, searched for a name that is not there and for one that is.
run('BEGIN');
for (let i = 0; i < 50_000; i++) {
  const data = { ref: `TL-2025-${String(i).padStart(5, '0')}`, business_name: `Trading Company ${i}`, business_name_ar: `شركة التجارة رقم ${i}`, activity: 'retail', applicant_name: `Applicant ${i}`, status: 'approved' };
  run("INSERT INTO records (id, module, entity, title, status, data_json, search_text, classification, version, created_at, updated_at) VALUES (?, 'licensing', 'application', ?, 'approved', ?, ?, 'confidential', 1, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')", `vol_${i}`, data.ref, JSON.stringify(data), foldValues(data.ref, data));
}
run('COMMIT');
const khalid = (await import('../server/auth.ts')).getUserById('u_khalid')!;
const time = (q: string) => {
  const ms: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    listRecords(khalid, { module: 'licensing', entity: 'application', q, limit: 201 });
    ms.push(performance.now() - t0);
  }
  return ms.sort((a, b) => a - b)[2];
};
const miss = time('مستشفي الشفاء');
const hit = time('النخله');
console.log(`  50,000 records: a name that is not there ${miss.toFixed(1)} ms, one that is ${hit.toFixed(1)} ms (median of 5)`);
k.check('a search over 50,000 records answers in under 100 ms', miss < 100 && hit < 100, { miss, hit });

k.done('record-search-check');
