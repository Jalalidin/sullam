// Changing an installed app (issue 696): preview the difference, say where removed statuses go,
// then publish. A newer copy is applied only when someone asks. The earlier version can be put back.
import { useState } from 'react';
import { api, ApiError } from '../../lib/api.ts';
import { textLang, useI18n } from '../../lib/i18n.tsx';
import { closeSheet, Icon, openSheet, toast, toastError } from '../../ui/index.tsx';
import type { Bi, EntityDef, FieldDef, Manifest, ModuleSummary } from './shared.tsx';

interface Choice {
  id: string;
  en: string;
  ar?: string;
}
interface ChangeLine {
  en: string;
  ar: string;
  widening?: boolean;
}
interface StatusRow {
  entity: string;
  id: string;
  label: Bi;
  count: number;
  mapped: boolean;
  choices?: Choice[];
  allowNote?: boolean;
}
interface Preview {
  canPublish: boolean;
  same: boolean;
  lines: ChangeLine[];
  workflows: { id: string; name: Bi }[];
  statuses: StatusRow[];
}

/** A field id from an English label. The server slug is not pulled into this page. */
function fieldSlug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
}

function bumpVersion(v: string) {
  const m = /^(.*?)(\d+)$/.exec(v);
  return m ? m[1] + String(Number(m[2]) + 1) : `${v}.1`;
}

function statusFields(manifest: Manifest): { entity: EntityDef; field: FieldDef }[] {
  const out: { entity: EntityDef; field: FieldDef }[] = [];
  for (const e of manifest.entities) {
    const f = e.fields.find((x) => x.id === e.statusField && x.options?.length);
    if (f) out.push({ entity: e, field: f });
  }
  return out;
}

/** The manifest the page will send: removed statuses gone, and one new text field when one was named. */
function buildNext(manifest: Manifest, entityId: string | undefined, removed: Record<string, boolean>, fieldEn: string, fieldAr: string): Manifest {
  const next = JSON.parse(JSON.stringify(manifest)) as Manifest;
  for (const e of next.entities) {
    const f = e.fields.find((x) => x.id === e.statusField);
    if (!f?.options) continue;
    f.options = f.options.filter((o) => !removed[`${e.id}.${o.id}`]);
  }
  const en = fieldEn.trim();
  if (en) {
    const host = next.entities.find((e) => e.id === entityId && e.fields.length) || next.entities.find((e) => e.fields.length);
    if (host) {
      let id = fieldSlug(en) || 'field';
      const used = new Set(host.fields.map((f) => f.id));
      const base = id;
      let n = 2;
      while (used.has(id)) id = `${base.slice(0, 36)}_${n++}`;
      host.fields.push({ id, type: 'text', label: { en, ...(fieldAr.trim() ? { ar: fieldAr.trim() } : {}) } });
    }
  }
  const strip = (m: Manifest) => JSON.stringify({ ...m, version: '' });
  if (strip(manifest) !== strip(next)) next.version = bumpVersion(manifest.version);
  return next;
}

function ChangeSheet({ module, manifest, entityId, after }: { module: ModuleSummary; manifest: Manifest; entityId?: string; after?: () => void }) {
  const { t, tx, lang } = useI18n();
  const [removed, setRemoved] = useState<Record<string, boolean>>({});
  const [maps, setMaps] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [fieldEn, setFieldEn] = useState('');
  const [fieldAr, setFieldAr] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fromCopy, setFromCopy] = useState(false);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);

  const drop = () => {
    setPreview(null);
    setFromCopy(false);
  };
  const mappings = () => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(maps)) if (v) out[k] = v;
    return out;
  };
  const lineText = (l: ChangeLine) => (lang === 'ar' ? l.ar : l.en);

  const review = async () => {
    setBusy(true);
    try {
      const r = await api<Preview>(`modules/${module.id}/preview`, { method: 'POST', body: { manifest: buildNext(manifest, entityId, removed, fieldEn, fieldAr), mappings: mappings() } });
      setPreview(r);
      setFromCopy(false);
    } catch (e) {
      if (e instanceof ApiError && e.data?.lines) setPreview(e.data);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    setBusy(true);
    try {
      const r = await api<{ same?: boolean }>(`modules/${module.id}/publish`, { method: 'POST', body: { manifest: buildNext(manifest, entityId, removed, fieldEn, fieldAr), mappings: mappings() } });
      toast(r.same ? t('Nothing is different.', 'لا فرق.') : t('The change is published.', 'نُشر التغيير.'), { tone: 'ok' });
      closeSheet();
      after?.();
    } catch (e) {
      if (e instanceof ApiError && e.data?.lines) setPreview(e.data);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const loadCopy = async () => {
    setBusy(true);
    try {
      const r = await api<Preview>(`modules/${module.id}/update-from-pack`, { method: 'POST', body: { mappings: mappings() } });
      setPreview(r);
      setFromCopy(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const applyCopy = async () => {
    setBusy(true);
    try {
      const r = await api<{ same?: boolean }>(`modules/${module.id}/update-from-pack`, { method: 'POST', body: { apply: true, mappings: mappings() } });
      toast(r.same ? t('This copy is already current.', 'هذه النسخة هي الحالية.') : t('The newer copy is in place.', 'أصبحت النسخة الأحدث هي المعتمدة.'), { tone: 'ok' });
      closeSheet();
      after?.();
    } catch (e) {
      if (e instanceof ApiError && e.data?.lines) {
        setPreview(e.data);
        setFromCopy(true);
      }
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const rollback = async () => {
    setBusy(true);
    try {
      await api(`modules/${module.id}/rollback`, { method: 'POST', body: { restore } });
      toast(t('The earlier version is back.', 'عادت النسخة السابقة.'), { tone: 'ok' });
      closeSheet();
      after?.();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const copyReady = !!preview && !preview.same && preview.statuses.every((s) => s.count === 0 || !!maps[`${s.entity}.${s.id}`] || s.mapped);

  return (
    <div className="col gap-16">
      {module.source === 'pack' && (
        <button className="btn" type="button" disabled={busy} onClick={loadCopy}>
          <Icon name="refresh-cw" />
          {t('Load the newer copy', 'تحميل النسخة الأحدث')}
        </button>
      )}

      {statusFields(manifest).map(({ entity, field }) => (
        <div key={entity.id} className="col">
          <span className="label">{tx(field.label)}</span>
          {(field.options || []).map((o) => {
            const key = `${entity.id}.${o.id}`;
            const on = !!removed[key];
            const staying = (field.options || []).filter((x) => x.id !== o.id && !removed[`${entity.id}.${x.id}`]);
            return (
              <div key={o.id} className="col">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={on}
                    aria-label={t(`Remove ${o.en}`, `إزالة ${o.ar || o.en}`)}
                    onChange={(e) => {
                      setRemoved((r) => ({ ...r, [key]: e.target.checked }));
                      drop();
                    }}
                  />
                  <span {...textLang(tx(o))}>{tx(o)}</span>
                </label>
                {on && (
                  <label className="field">
                    <span className="label">{t('Move records to', 'نقل السجلات إلى')}</span>
                    <select
                      className="select"
                      aria-label={t('Move records to', 'نقل السجلات إلى')}
                      value={maps[key] || ''}
                      onChange={(e) => {
                        setMaps((m) => ({ ...m, [key]: e.target.value }));
                        drop();
                      }}
                    >
                      <option value="">{t('Choose', 'اختر')}</option>
                      {staying.map((x) => (
                        <option key={x.id} value={x.id}>
                          {tx(x)}
                        </option>
                      ))}
                      {!field.required && <option value="note">{t('Keep it as a note', 'إبقاؤها كملاحظة')}</option>}
                    </select>
                  </label>
                )}
              </div>
            );
          })}
        </div>
      ))}

      {adding ? (
        <div className="col">
          <label className="field">
            <span className="label">{t('Field name in English', 'اسم الحقل بالإنجليزية')}</span>
            <input className="input" dir="ltr" lang="en" value={fieldEn} onChange={(e) => { setFieldEn(e.target.value); drop(); }} />
          </label>
          <label className="field">
            <span className="label">{t('Field name in Arabic', 'اسم الحقل بالعربية')}</span>
            <input className="input" dir="rtl" lang="ar" value={fieldAr} onChange={(e) => { setFieldAr(e.target.value); drop(); }} />
          </label>
        </div>
      ) : (
        <button className="btn" type="button" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          {t('Add a field', 'إضافة حقل')}
        </button>
      )}

      <div className="row wrap">
        <button className="btn" type="button" disabled={busy} onClick={review}>
          {t('Review the change', 'مراجعة التغيير')}
        </button>
        <button className="btn primary" type="button" disabled={busy || fromCopy || !preview || preview.same || !preview.canPublish} onClick={publish}>
          {t('Publish the change', 'نشر التغيير')}
        </button>
        {fromCopy && (
          <button className="btn primary" type="button" disabled={busy || !copyReady} onClick={applyCopy}>
            {t('Apply this change', 'تطبيق هذا التغيير')}
          </button>
        )}
      </div>

      {preview && (
        <div className="col" aria-live="polite">
          {preview.same && <p>{t('Nothing is different.', 'لا فرق.')}</p>}
          {preview.lines.length > 0 && (
            <ul className="apps-bullets" aria-label={t('What this will do', 'ما الذي سيفعله هذا')}>
              {preview.lines.map((l, i) => {
                const text = lineText(l);
                return (
                  <li key={i} {...textLang(text)}>
                    {text}
                  </li>
                );
              })}
            </ul>
          )}
          {preview.workflows.length > 0 && (
            <div className="col">
              <p className="subtle">{t('These workflows pause.', 'يُوقَف سير العمل هذا.')}</p>
              <ul className="apps-bullets">
                {preview.workflows.map((w) => (
                  <li key={w.id}>
                    <Icon name="workflow" size={15} />
                    <span {...textLang(tx(w.name))}>{tx(w.name)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {fromCopy &&
        preview?.statuses
          .filter((s) => s.count > 0)
          .map((s) => {
            const key = `${s.entity}.${s.id}`;
            return (
              <label className="field" key={key}>
                <span className="label" {...textLang(tx(s.label))}>
                  {tx(s.label)}
                </span>
                <select
                  className="select"
                  aria-label={t('Move records to', 'نقل السجلات إلى')}
                  value={maps[key] || ''}
                  onChange={(e) => setMaps((m) => ({ ...m, [key]: e.target.value }))}
                >
                  <option value="">{t('Choose', 'اختر')}</option>
                  {(s.choices || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {tx(c)}
                    </option>
                  ))}
                  {s.allowNote && <option value="note">{t('Keep it as a note', 'إبقاؤها كملاحظة')}</option>}
                </select>
              </label>
            );
          })}

      <div className="col">
        <label className="check">
          <input type="checkbox" checked={restore} aria-label={t('Also put the moved values back', 'إعادة القيم التي نُقلت أيضًا')} onChange={(e) => setRestore(e.target.checked)} />
          <span>{t('Also put the moved values back', 'إعادة القيم التي نُقلت أيضًا')}</span>
        </label>
        <button className="btn" type="button" disabled={busy} onClick={rollback}>
          <Icon name="history" />
          {t('Put the earlier version back', 'إعادة النسخة السابقة')}
        </button>
      </div>
    </div>
  );
}

function ChangeTitle({ name }: { name: Bi }) {
  const { t, tx } = useI18n();
  return (
    <div>
      <div className="caps">{tx(name)}</div>
      <h3 className="apps-sheet-title">{t('Change this app', 'تغيير هذا التطبيق')}</h3>
    </div>
  );
}

/** Opens the change sheet. Width 560 is one of the four screen widths. */
export function openChange(module: ModuleSummary, manifest: Manifest, entityId: string | undefined, after?: () => void) {
  openSheet({
    width: 560,
    title: <ChangeTitle name={module.name} />,
    render: () => <ChangeSheet module={module} manifest={manifest} entityId={entityId} after={after} />,
  });
}
