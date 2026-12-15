// Field renderers and inputs for every manifest field type, and the generated record form
// (used for "New" and "Edit"). Validation messages come back from the server in both languages.
import { errorText } from '../../lib/errors.ts';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../lib/api.ts';
import { useI18n, textLang, currencyLabel } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
// Also shown outside Apps (the source reader), so it brings its own styles.
import './apps.css';
import { Avatar, Badge, Icon, Spinner, Switch, closeSheet, cx, toastError } from '../../ui/index.tsx';
import { badgeTone, isAutomatic, mayEdit, option, toneFor, TYPE_TEXT, usePeople, type EntityDef, type FieldDef } from './shared.tsx';
import { useSession } from '../../lib/session.tsx';

const empty = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length);

/** Titles of linked records for a list (record id → title), so link fields read as references. */
const RefTitles = createContext<Record<string, string>>({});
export const RefTitlesProvider = RefTitles.Provider;

/** A field value for reading. `compact` keeps it to one line (tables and cards). */
export function FieldValue({ f, v, compact, badge, refTitle }: { f: FieldDef | undefined; v: any; compact?: boolean; badge?: boolean; refTitle?: string | null }) {
  const { t, tx, num, money, date, dateTime } = useI18n();
  const people = usePeople();
  const titles = useContext(RefTitles);
  if (empty(v)) return <span className="muted">—</span>;
  if (!f) return <>{String(v)}</>;
  switch (f.type) {
    case 'boolean':
      return (
        <span className={cx('apps-bool', v ? 'yes' : 'no')}>
          <Icon name={v ? 'check' : 'minus'} size={14} />
          {v ? t('Yes', 'نعم') : t('No', 'لا')}
        </span>
      );
    case 'select':
    case 'status': {
      const o = option(f, v);
      const text = o ? tx(o) : String(v);
      return badge ? <Badge tone={badgeTone(toneFor(f, v))}>{text}</Badge> : <>{text}</>;
    }
    case 'multiselect':
      return (
        <span className="row wrap gap-4">
          {(Array.isArray(v) ? v : [v]).map((x) => (
            <Badge key={x} tone="outline">
              {tx(option(f, x)) || x}
            </Badge>
          ))}
        </span>
      );
    case 'money':
      return <span className="apps-num">{money(Number(v), f.currency || 'AED')}</span>;
    case 'number':
      return <span className="apps-num">{num(Number(v))}</span>;
    case 'date':
      return <span className="nowrap">{date(v)}</span>;
    case 'datetime':
      return <span className="nowrap">{dateTime(v)}</span>;
    case 'email':
      return (
        <a href={`mailto:${v}`} dir="ltr" className="apps-ltr" onClick={(e) => e.stopPropagation()}>
          {v}
        </a>
      );
    case 'phone':
      return (
        <a href={`tel:${v}`} dir="ltr" className="apps-ltr" onClick={(e) => e.stopPropagation()}>
          {v}
        </a>
      );
    case 'url':
      return (
        <a href={String(v)} target="_blank" rel="noreferrer" dir="ltr" className="apps-ltr ellipsis" onClick={(e) => e.stopPropagation()}>
          {String(v).replace(/^https?:\/\//, '')}
        </a>
      );
    case 'user':
    case 'person': {
      const n = people.name(String(v));
      // Someone whose name reads the same as another person's is shown with their email; a long one wraps.
      const mail = people.email(String(v));
      return (
        <span className={cx('row gap-4', !mail && 'nowrap')} style={{ gap: 6, minWidth: 0 }}>
          <Avatar name={n} id={String(v)} size="sm" />
          <span className={compact ? 'ellipsis' : undefined} style={mail && !compact ? { overflowWrap: 'anywhere', minWidth: 0 } : undefined}>
            <bdi>{n}</bdi>
            {mail && (
              <span className="subtle">
                {' · '}
                <bdi>{mail}</bdi>
              </span>
            )}
          </span>
        </span>
      );
    }
    case 'ref':
      return (
        <Link to={`/record/${v}`} onClick={(e) => e.stopPropagation()} className="row gap-4" style={{ display: 'inline-flex' }}>
          <Icon name="link-2" size={13} />
          <bdi>{refTitle || titles[String(v)] || String(v)}</bdi>
        </Link>
      );
    case 'file': {
      const file = typeof v === 'object' ? v : { id: String(v), name: String(v) };
      return (
        <a href={`/api/records/files/${file.id}`} target="_blank" rel="noreferrer" className="apps-file" onClick={(e) => e.stopPropagation()}>
          <Icon name="paperclip" size={13} />
          <span className="ellipsis">{file.name}</span>
        </a>
      );
    }
    case 'autonumber':
      return <bdi className="mono">{String(v)}</bdi>;
    case 'longtext':
      if (compact) return <span className="apps-clip1">{String(v)}</span>;
      return (
        <div className="apps-longtext" {...textLang(String(v))}>
          {String(v)}
        </div>
      );
    default:
      return <bdi>{String(v)}</bdi>;
  }
}

// ---- inputs ---------------------------------------------------------------------------------------
function RefInput({ module, f, value, onChange, id }: { module: string; f: FieldDef; value: any; onChange: (v: any) => void; id: string }) {
  const { t } = useI18n();
  const [opts, setOpts] = useState<{ id: string; title: string }[] | null>(null);
  useEffect(() => {
    if (!f.entity) return;
    api<{ records: { id: string; title: string }[] }>(`modules/${f.module || module}/${f.entity}/records?limit=300&order=title`)
      .then((r) => setOpts(r.records.map((x) => ({ id: x.id, title: x.title }))))
      .catch(() => setOpts([]));
  }, [module, f.module, f.entity]);
  return (
    <select id={id} className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={!opts}>
      <option value="">{opts ? t('Not linked', 'غير مرتبط') : t('Loading…', 'جارٍ التحميل…')}</option>
      {opts?.map((o) => (
        <option key={o.id} value={o.id}>
          {o.title}
        </option>
      ))}
    </select>
  );
}

function FileInput({ value, onChange, id }: { value: any; onChange: (v: any) => void; id: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const file = value && typeof value === 'object' ? value : null;
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', f);
      const r = await api<{ file: any }>('records/files', { body });
      onChange(r.file);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <div className="apps-filepick">
      <input ref={ref} id={id} type="file" hidden onChange={(e) => pick(e.target.files?.[0])} />
      {file ? (
        <span className="apps-file">
          <Icon name="paperclip" size={13} />
          <span className="ellipsis">{file.name}</span>
        </span>
      ) : (
        <span className="muted small">{t('No file yet', 'لا يوجد ملف بعد')}</span>
      )}
      <span className="grow" />
      {file && (
        <button type="button" className="btn sm ghost" onClick={() => onChange(null)}>
          {t('Remove', 'إزالة')}
        </button>
      )}
      <button type="button" className="btn sm" onClick={() => ref.current?.click()} disabled={busy}>
        {busy ? <Spinner /> : <Icon name="upload" />}
        {file ? t('Replace', 'استبدال') : t('Upload', 'رفع')}
      </button>
    </div>
  );
}

export function FieldInput({ f, value, onChange, module, id }: { f: FieldDef; value: any; onChange: (v: any) => void; module: string; id: string }) {
  const { t, tx, lang } = useI18n();
  const people = usePeople();
  const str = value == null ? '' : String(value);
  switch (f.type) {
    case 'longtext':
      return <textarea id={id} className="textarea" rows={4} value={str} dir="auto" maxLength={f.maxLength ?? 50_000} onChange={(e) => onChange(e.target.value)} />;
    case 'number':
      return <input id={id} className="input" type="number" inputMode="decimal" value={str} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />;
    case 'money':
      return (
        <div className="apps-affix">
          <span>{currencyLabel(f.currency || 'AED', lang)}</span>
          <input id={id} className="input" type="number" inputMode="decimal" min={0} step="any" value={str} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
        </div>
      );
    case 'date':
      return <input id={id} className="input" type="date" value={str.slice(0, 10)} onChange={(e) => onChange(e.target.value || null)} />;
    case 'datetime':
      return <input id={id} className="input" type="datetime-local" value={str ? str.slice(0, 16) : ''} onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />;
    case 'boolean':
      return (
        <span className="row" style={{ minHeight: 36 }}>
          <Switch on={!!value} onChange={(v) => onChange(v)} label={tx(f.label)} />
          <span className="small subtle">{value ? t('Yes', 'نعم') : t('No', 'لا')}</span>
        </span>
      );
    case 'select':
    case 'status':
      return (
        <select id={id} className="select" value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">{t('Choose…', 'اختر…')}</option>
          {(f.options || []).map((o) => (
            <option key={o.id} value={o.id}>
              {tx(o)}
            </option>
          ))}
        </select>
      );
    case 'multiselect': {
      const list: string[] = Array.isArray(value) ? value : [];
      return (
        <div className="row wrap gap-4">
          {(f.options || []).map((o) => {
            const on = list.includes(o.id);
            return (
              <button key={o.id} type="button" className={cx('apps-chip', on && 'on')} aria-pressed={on} onClick={() => onChange(on ? list.filter((x) => x !== o.id) : [...list, o.id])}>
                {on && <Icon name="check" size={13} />}
                {tx(o)}
              </button>
            );
          })}
        </div>
      );
    }
    case 'user':
    case 'person':
      return (
        <select id={id} className="select" value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">{t('Nobody', 'لا أحد')}</option>
          {people.list.map((p) => (
            <option key={p.id} value={p.id}>
              {people.label(p.id)}
            </option>
          ))}
        </select>
      );
    case 'ref':
      return <RefInput module={module} f={f} value={value} onChange={onChange} id={id} />;
    case 'file':
      return <FileInput value={value} onChange={onChange} id={id} />;
    case 'email':
      return <input id={id} className="input" type="email" dir="ltr" value={str} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />;
    case 'phone':
      return <input id={id} className="input" type="tel" dir="ltr" value={str} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />;
    case 'url':
      return <input id={id} className="input" type="url" dir="ltr" placeholder="https://" value={str} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <input id={id} className="input" value={str} dir="auto" maxLength={f.maxLength ?? 500} onChange={(e) => onChange(e.target.value)} />;
  }
}

// ---- the generated form ----------------------------------------------------------------------------
const WIDE = new Set(['longtext', 'multiselect', 'file']);

/** New or edit form generated from the entity's fields. Lives inside a side sheet. */
/** A field someone else changed after this form was opened (#536): their value, who and when. */
type Conflict = { value: any; by: { en: string; ar: string }; at: string };

export function RecordForm({
  module,
  entity,
  record,
  onSaved,
}: {
  module: string;
  entity: EntityDef;
  record?: { id: string; data: Record<string, any>; version?: number };
  onSaved: (rec: { id: string; title: string }) => void;
}) {
  const { t, tx } = useI18n();
  const { me } = useSession();
  const [data, setData] = useState<Record<string, any>>(() => ({ ...(record?.data || defaults(entity)) }));
  const [errors, setErrors] = useState<Record<string, ReactNode>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The version this form's save is based on. A field someone changed since comes back as a conflict, and once
  // the person has chosen for each one, the save is based on the version they have now seen.
  const [base, setBase] = useState(record?.version);
  const [latest, setLatest] = useState<number | undefined>();
  const [conflicts, setConflicts] = useState<Record<string, Conflict>>({});
  const resolve = (k: string, theirs: boolean) => {
    if (theirs) setData((d) => ({ ...d, [k]: conflicts[k].value }));
    const next = { ...conflicts };
    delete next[k];
    setConflicts(next);
    setErrors((x) => {
      const y = { ...x };
      delete y[k];
      return y;
    });
    if (!Object.keys(next).length) {
      if (latest != null) setBase(latest);
      setSummary(null);
    }
  };
  // Calculated fields and reference numbers are Sullam's to fill: hidden when adding, read-only when editing.
  const fields = entity.fields.filter((f) => !isAutomatic(f) || (record && !empty(record.data[f.id])));
  const changed = useMemo(() => (record ? Object.keys(data).filter((k) => JSON.stringify(data[k] ?? null) !== JSON.stringify(record.data[k] ?? null)) : Object.keys(data)), [data, record]);

  // One key for this form's new record (issue 732): a save sent twice makes it once.
  const createKey = useRef(`form-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const save = async () => {
    setBusy(true);
    setErrors({});
    setSummary(null);
    try {
      const payload = Object.fromEntries(changed.map((k) => [k, data[k] === '' ? null : data[k]]));
      const r = record
        ? await api<{ record: { id: string; title: string } }>(`records/${record.id}`, { method: 'PATCH', body: { patch: payload, ...(base != null ? { version: base } : {}) } })
        : await api<{ record: { id: string; title: string } }>(`modules/${module}/${entity.id}/records`, { body: { data: payload }, headers: { 'Idempotency-Key': createKey.current } });
      onSaved(r.record);
    } catch (e) {
      const d = e instanceof ApiError ? e.data : null;
      const stale = (d?.errors || []).filter((x: any) => x.conflict);
      if (stale.length) {
        setConflicts(Object.fromEntries(stale.map((x: any) => [x.field, { value: x.value, by: x.by, at: x.at }])));
        setLatest(d.version);
        setErrors(Object.fromEntries(stale.map((x: any) => [x.field, t(x.en, x.ar)])));
        setSummary(t('Someone changed this record while you were editing. Choose what to keep, then save.', 'غيّر أحدهم هذا السجل أثناء تعديلك. اختر ما تحتفظ به ثم احفظ.'));
      } else if (d?.errors?.length) {
        const map: Record<string, ReactNode> = {};
        // A value another record already holds links to that record, so the person can open it (issue 732).
        for (const x of d.errors)
          map[x.field] = x.record ? (
            <>
              {t(x.en, x.ar)}{' '}
              <Link to={`/record/${x.record.id}`} onClick={() => closeSheet()}>
                {t(`Open ${x.record.title}`, `افتح ${x.record.title}`)}
              </Link>
            </>
          ) : (
            t(x.en, x.ar)
          );
        setErrors(map);
        setSummary(t('Some fields need attention.', 'بعض الحقول تحتاج إلى مراجعة.'));
      } else setSummary(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="apps-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="apps-form-grid">
        {fields.map((f) => {
          const id = `fld-${f.id}`;
          if (isAutomatic(f))
            return (
              <div key={f.id} className="field apps-auto">
                <span className="label">{tx(f.label)}</span>
                <div className="apps-auto-val">
                  <FieldValue f={f} v={record?.data[f.id]} />
                </div>
                <span className="hint">{f.compute ? t('Calculated by Sullam from other fields.', 'يحسبه سُلّم من الحقول الأخرى.') : f.rollup ? t('Summed by Sullam from linked records.', 'يجمعه سُلّم من السجلات المرتبطة.') : t('Numbered by Sullam.', 'يرقّمه سُلّم تلقائيًا.')}</span>
              </div>
            );
          // A protected field (an archive correction): shown read-only to everyone its editors do not include.
          if (!mayEdit(f, me?.user))
            return (
              <div key={f.id} className={cx('field apps-auto', WIDE.has(f.type) && 'wide')}>
                <span className="label row gap-4">
                  <Icon name="lock" size={12} />
                  {tx(f.label)}
                </span>
                <div className="apps-auto-val">
                  <FieldValue f={f} v={record?.data[f.id]} />
                </div>
                <span className="hint">{t('Only its named editors change this field; every change is recorded.', 'لا يغيّر هذا الحقل إلا محرروه المعيّنون، وكل تغيير مسجّل.')}</span>
              </div>
            );
          return (
            <div key={f.id} className={cx('field', WIDE.has(f.type) && 'wide', errors[f.id] && 'apps-invalid')}>
              <label className="label" htmlFor={id}>
                {tx(f.label)}
                {f.required && (
                  <span className="apps-req" aria-label={t('required', 'مطلوب')}>
                    *
                  </span>
                )}
              </label>
              <FieldInput f={f} value={data[f.id]} onChange={(v) => setData((d) => ({ ...d, [f.id]: v }))} module={module} id={id} />
              {errors[f.id] ? <span className="apps-err">{errors[f.id]}</span> : f.help ? <span className="hint">{tx(f.help)}</span> : null}
              {conflicts[f.id] && (
                <div className="apps-conflict">
                  <span className="small">
                    {t('Theirs:', 'قيمتهم:')} <FieldValue f={f} v={conflicts[f.id].value} />
                  </span>
                  <span className="row gap-4">
                    <button type="button" className="btn sm" onClick={() => resolve(f.id, false)}>
                      {t('Keep mine', 'أبقِ قيمتي')}
                    </button>
                    <button type="button" className="btn sm" onClick={() => resolve(f.id, true)}>
                      {t('Take theirs', 'خذ قيمتهم')}
                    </button>
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="apps-form-foot">
        {summary && (
          <span className="apps-err row gap-4">
            <Icon name="circle-alert" size={14} />
            {summary}
          </span>
        )}
        <span className="grow" />
        <button type="button" className="btn" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="submit" className="btn primary" disabled={busy || (!!record && !changed.length) || !!Object.keys(conflicts).length}>
          {busy ? <Spinner /> : <Icon name={record ? 'check' : 'plus'} />}
          {record ? t('Save changes', 'حفظ التغييرات') : t(`Add ${entity.label.en.toLowerCase()}`, `إضافة ${entity.label.ar || entity.label.en}`)}
        </button>
      </div>
    </form>
  );
}

function defaults(e: EntityDef) {
  const d: Record<string, any> = {};
  const sf = e.fields.find((f) => f.id === e.statusField);
  if (sf?.options?.length) d[sf.id] = sf.options[0].id;
  for (const f of e.fields) if (f.type === 'boolean') d[f.id] = false;
  return d;
}

/** Small "type" chip used by the app builder preview. */
export function TypeChip({ type, extra }: { type: string; extra?: ReactNode }) {
  const { t } = useI18n();
  const x = TYPE_TEXT[type] || TYPE_TEXT.text;
  return (
    <span className="apps-type">
      <Icon name={x.icon} size={12} />
      {t(x.en, x.ar)}
      {extra}
    </span>
  );
}
