// Settings → Rule settings: the figures the client's rules depend on (a maximum term, a rate). Everyone can
// read them and see where they are used; only each setting's named editors change it, with a basis.
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Badge, Empty, ErrorNote, Icon, Loading, RelTime, Spinner, toast, toastError } from '../../ui/index.tsx';
import { Callout, Head, useLive, type Bi2 } from './shared.tsx';

type Bi = { en: string; ar?: string };
interface Param {
  id: string;
  label: Bi;
  help: Bi | null;
  type: 'number' | 'text' | 'boolean';
  unit: Bi | null;
  min: number | null;
  max: number | null;
  value: any;
  default: any;
  canEdit: boolean;
  editors: Bi2;
  lastChange: { value: any; from: any; at: string; basis: string; byName: Bi2 } | null;
  usedBy: { module: string; entity: string; field: string; label: Bi; entityLabel: Bi }[];
}

function Row({ p, onSaved }: { p: Param; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string>(String(p.value ?? ''));
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = (v: any) => (p.type === 'boolean' ? (v ? t('Yes', 'نعم') : t('No', 'لا')) : `${v}${p.unit ? ` ${tx(p.unit)}` : ''}`);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ recalculated: number }>(`parameters/${p.id}`, { method: 'PATCH', body: { value: p.type === 'number' ? Number(value) : p.type === 'boolean' ? value === 'true' : value, basis } });
      toast(t(`Saved. ${r.recalculated} open record(s) were worked out again.`, `حُفظ التغيير وأُعيد حساب ${r.recalculated} من السجلات المفتوحة.`), { tone: 'ok' });
      setEditing(false);
      setBasis('');
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="admin-card-head">
        <span className="admin-tile">
          <Icon name="sliders-horizontal" />
        </span>
        <div className="grow">
          <h3>{tx(p.label)}</h3>
          {p.help && <p className="small subtle">{tx(p.help)}</p>}
        </div>
        <div className="col gap-4 items-end">
          <b className="admin-param-value">{shown(p.value)}</b>
          {p.value !== p.default && <span className="tiny muted">{t('Pack default', 'القيمة الأصلية')}: {shown(p.default)}</span>}
        </div>
      </div>
      <div className="card-body col gap-12">
        <div className="small row wrap gap-8">
          <span className="muted">{t('Used by', 'يُستخدم في')}:</span>
          {p.usedBy.length ? p.usedBy.map((u) => <Badge key={`${u.module}.${u.entity}.${u.field}`} tone="outline">{`${tx(u.entityLabel)} · ${tx(u.label)}`}</Badge>) : <span className="muted">{t('No rule reads it yet.', 'لا تقرؤه أي قاعدة بعد.')}</span>}
        </div>
        <div className="small row wrap gap-8">
          <span className="muted">{t('Changed by', 'يغيّره')}:</span>
          <span>{tx(p.editors)}</span>
        </div>
        {p.lastChange && (
          <div className="small admin-param-change">
            <Icon name="history" size={14} />
            <span>
              {tx(p.lastChange.byName)} {t('changed it from', 'غيّره من')} {shown(p.lastChange.from)} {t('to', 'إلى')} {shown(p.lastChange.value)} · <RelTime at={p.lastChange.at} />
              <div className="tiny muted">{p.lastChange.basis}</div>
            </span>
          </div>
        )}
        {p.canEdit && !editing && (
          <div>
            <button className="btn sm" onClick={() => setEditing(true)}>
              <Icon name="pencil" />
              {t('Change', 'تغيير')}
            </button>
          </div>
        )}
        {editing && (
          <div className="admin-param-form">
            <label className="field">
              <span className="label">{t('New value', 'القيمة الجديدة')}</span>
              {p.type === 'boolean' ? (
                <select className="select" value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="true">{t('Yes', 'نعم')}</option>
                  <option value="false">{t('No', 'لا')}</option>
                </select>
              ) : (
                <input className="input" type={p.type === 'number' ? 'number' : 'text'} min={p.min ?? undefined} max={p.max ?? undefined} value={value} onChange={(e) => setValue(e.target.value)} />
              )}
              {(p.min != null || p.max != null) && <span className="hint">{t(`Between ${p.min ?? '…'} and ${p.max ?? '…'}`, `بين ${p.min ?? '…'} و${p.max ?? '…'}`)}</span>}
            </label>
            <label className="field grow">
              <span className="label">{t('Basis for the change', 'سند التغيير')}</span>
              <input className="input" value={basis} onChange={(e) => setBasis(e.target.value)} placeholder={t('e.g. Committee decision 14/2026', 'مثال: قرار اللجنة 14/2026')} />
              <span className="hint">{t('Kept in the ledger with the old and new values.', 'يُحفظ في السجل مع القيمتين القديمة والجديدة.')}</span>
            </label>
            <div className="row gap-8">
              <button className="btn" onClick={() => setEditing(false)} disabled={busy}>
                {t('Cancel', 'إلغاء')}
              </button>
              <button className="btn primary" onClick={save} disabled={busy || basis.trim().length < 5 || value === ''}>
                {busy ? <Spinner /> : <Icon name="check" />}
                {t('Save', 'حفظ')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function Parameters() {
  const { t } = useI18n();
  const v = useApi<{ parameters: Param[] }>('parameters');
  useLive(['parameter.changed'], () => v.reload(true));
  const list = v.data?.parameters || [];
  return (
    <div className="admin-stack">
      <Head id="parameters" />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      <Callout tone="info" icon="scale">
        {t(
          'These figures come with your setup and are read by your rules. Changing one needs a basis; open cases are worked out again, closed ones keep what they had.',
          'تأتي هذه القيم مع إعدادكم وتقرؤها قواعدكم. يتطلب تغييرها ذكر السند؛ وتُحسب المعاملات المفتوحة من جديد، وتبقى المغلقة كما هي.',
        )}
      </Callout>
      {!v.data ? !v.error && <Loading /> : list.length ? list.map((p) => <Row key={p.id} p={p} onSaved={() => v.reload(true)} />) : <Empty icon="sliders-horizontal" title={t('No rule settings in this setup', 'لا توجد إعدادات قواعد في هذا الإعداد')} />}
    </div>
  );
}
