// The name a record shows beside its reference, per language (server/modules/manifest.ts subtitleFieldAr, issue
// 588). A record type names it with `subtitleField: { en, ar }`, or the field named like the English one with `_ar`
// after is taken as its Arabic. Arabic readers see the Arabic name wherever it is stored (search results, the
// assistant's record summaries, letters), English readers the English one, and either stands in when the other is
// empty. The table, board and record page use the same rule (web/pages/apps/shared.tsx subtitleFor). Offline.
// Usage: node --import tsx scripts/subtitle-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { normalizeManifest } = await import('../server/modules/manifest.ts');
const { entityFor, subtitleOf } = await import('../server/modules/registry.ts');
const { listRecords } = await import('../server/records.ts');

const text = (id: string, en: string, ar: string) => ({ id, type: 'text', label: { en, ar } });
const make = (sub: any, fields = [text('ref', 'Reference', 'المرجع'), text('shop', 'Shop (English)', 'المتجر (بالإنجليزية)'), text('shop_ar', 'Shop (Arabic)', 'المتجر (بالعربية)'), text('alt', 'Other name', 'اسم آخر')]) =>
  normalizeManifest({ id: 'chk_names', name: { en: 'Names', ar: 'الأسماء' }, entities: [{ id: 'shop', label: { en: 'Shop', ar: 'متجر' }, titleField: 'ref', subtitleField: sub, fields }] }).entities[0];

k.check('a subtitle field with an _ar twin shows that twin in Arabic', make('shop').subtitleFieldAr === 'shop_ar', make('shop'));
k.check('{ en, ar } names the two fields', make({ en: 'shop', ar: 'alt' }).subtitleField === 'shop' && make({ en: 'shop', ar: 'alt' }).subtitleFieldAr === 'alt', make({ en: 'shop', ar: 'alt' }));
k.check('with no Arabic twin there is none', make('alt').subtitleFieldAr === undefined && make({ en: 'shop', ar: 'nope' }).subtitleFieldAr === undefined, [make('alt').subtitleFieldAr, make({ en: 'shop', ar: 'nope' }).subtitleFieldAr]);

const e = make('shop');
const rec = (data: Record<string, any>) => ({ data }) as any;
k.check('in Arabic the Arabic name, in English the English one', subtitleOf(e, rec({ shop: 'Cedar Bakery', shop_ar: 'مخبز الأرز' }), 'ar') === 'مخبز الأرز' && subtitleOf(e, rec({ shop: 'Cedar Bakery', shop_ar: 'مخبز الأرز' }), 'en') === 'Cedar Bakery');
k.check('either stands in when the other is empty', subtitleOf(e, rec({ shop: 'Cedar Bakery', shop_ar: '' }), 'ar') === 'Cedar Bakery' && subtitleOf(e, rec({ shop: ' ', shop_ar: 'مخبز الأرز' }), 'en') === 'مخبز الأرز');

const app = entityFor('licensing', 'application')!;
k.check('the demo applications show business_name_ar in Arabic', app.subtitleField === 'business_name' && app.subtitleFieldAr === 'business_name_ar', [app.subtitleField, app.subtitleFieldAr]);
const r = listRecords(null, { module: 'licensing', entity: 'application', limit: 100 }).find((x) => x.data.business_name_ar && x.data.business_name)!;
const ar = await k.raw('u_noura', 'GET', `/api/search?q=${encodeURIComponent(r.title)}&limit=10`);
const en = await k.raw('u_khalid', 'GET', `/api/search?q=${encodeURIComponent(r.title)}&limit=10`);
const hit = (res: any) => JSON.stringify(res.body || '').includes(r.data.business_name_ar) ? 'ar' : JSON.stringify(res.body || '').includes(r.data.business_name) ? 'en' : '';
k.check('search results show the Arabic business name to an Arabic reader', hit(ar) === 'ar', { status: ar.status, title: r.title });
k.check('…and the English one to an English reader', hit(en) === 'en', { status: en.status });

k.done('subtitle-check');
