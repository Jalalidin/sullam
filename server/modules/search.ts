// ⌘K providers for the Apps area: records of installed apps and the apps themselves.
import { all } from '../db.ts';
import { canSee, type User } from '../policy.ts';
import { listRecords, getRecord } from '../records.ts';
import { registerSearchProvider, type SearchHit } from '../search.ts';
import { pick, toneOf, getField } from './manifest.ts';
import { installedModules, listModules, subtitleOf, statusLabel, entityFor, manifestFor } from './registry.ts';

const langOf = (u: User): 'en' | 'ar' => (u.locale === 'ar' ? 'ar' : 'en');

function hit(u: User, recId: string, score: number): SearchHit | null {
  const r = getRecord(recId);
  if (!r || !canSee(u, r.classification, r.acl)) return null;
  const m = manifestFor(r.module);
  const e = entityFor(r.module, r.entity);
  if (!m || !e) return null;
  const lang = langOf(u);
  const sub = subtitleOf(e, r, lang);
  const st = statusLabel(e, r, lang);
  return {
    kind: 'record',
    id: r.id,
    title: r.title,
    subtitle: [pick(e.label, lang), sub !== st ? sub : '', st].filter(Boolean).join(' · '),
    href: `#/record/${r.id}`,
    icon: e.icon || m.icon,
    ...(st ? { badge: st } : {}),
    score,
  };
}

export function registerModuleSearch() {
  registerSearchProvider('records', (user, q, limit) => {
    const query = q.trim();
    const out: SearchHit[] = [];
    if (!query) {
      // Nothing typed: the person's own open records that are waiting on someone.
      const rows = all<any>(
        "SELECT id, module, entity, status FROM records WHERE json_extract(data_json, '$.assigned_to') = ? OR json_extract(data_json, '$.owner') = ? ORDER BY updated_at DESC LIMIT 40",
        user.id,
        user.id,
      );
      for (const r of rows) {
        if (!installedModules().some((m) => m.id === r.module)) continue;
        const e = entityFor(r.module, r.entity);
        const tone = e?.statusField ? toneOf(r.status || '', getField(e, e.statusField)?.options?.find((o) => o.id === r.status)?.tone) : 'neutral';
        if (tone !== 'attention' && tone !== 'info') continue;
        const h = hit(user, r.id, 1);
        if (h) out.push({ ...h, attention: tone === 'attention' });
        if (out.length >= 3) break;
      }
      return out;
    }
    const lower = query.toLowerCase();
    for (const mod of installedModules()) {
      for (const e of mod.manifest.entities) {
        for (const r of listRecords(user, { module: mod.id, entity: e.id, q: query, limit: limit * 2 })) {
          const t = (r.title || '').toLowerCase();
          const score = t === lower ? 3 : t.startsWith(lower) ? 2 : t.includes(lower) ? 1.5 : 1;
          const h = hit(user, r.id, score);
          if (h) out.push(h);
        }
      }
    }
    return out.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit);
  }, ['record']);

  registerSearchProvider('modules', (user, q, limit) => {
    const query = q.trim().toLowerCase();
    if (!query) return [];
    const lang = langOf(user);
    return listModules()
      .filter((m) => [m.id, m.manifest.name.en, m.manifest.name.ar || '', ...m.manifest.entities.flatMap((e) => [e.plural.en, e.plural.ar || ''])].some((s) => s.toLowerCase().includes(query)))
      .slice(0, limit)
      .map((m) => ({
        kind: 'module' as const,
        id: m.id,
        title: pick(m.manifest.name, lang),
        subtitle: m.installed ? m.manifest.entities.map((e) => pick(e.plural, lang)).join(' · ') : lang === 'ar' ? 'متاح للتثبيت' : 'Available to install',
        href: m.installed ? `#/apps/${m.id}` : `#/apps?install=${m.id}`,
        icon: m.manifest.icon,
        ...(m.installed ? {} : { badge: lang === 'ar' ? 'متاح' : 'Available' }),
      }));
  }, ['module']);
}
