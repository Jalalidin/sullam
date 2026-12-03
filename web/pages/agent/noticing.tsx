// What the agent picks up from what the person writes, where meetings go, and when it may reach them.
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { Icon, Loading, LoadError, Switch, toastError } from '../../ui/index.tsx';
import { aliasName, type AliasOpt } from '../../agent/composer-menus.tsx';

interface Prefs {
  noticing: boolean;
  backgroundAlias: string | null;
  calendar: string;
  always: { event?: boolean; goal?: boolean };
  quiet: { on: boolean; from: string; to: string };
  dailyCap: number;
  brief: { on: boolean; at: string };
}
interface PrefsData {
  prefs: Prefs;
  target: string;
  targets: { id: string; label: string; labelAr: string }[];
  background: { auto: string | null; picker: boolean };
  alwaysAfter: number;
}

export function NoticingCard() {
  const { t, lang } = useI18n();
  const q = useApi<PrefsData>('resident/prefs');
  const models = useApi<{ aliases: AliasOpt[]; picker: boolean }>('models/available');
  const [busy, setBusy] = useState(false);
  const d = q.data;
  if (!d)
    return (
      <section className="ag2-section">
        <div className="ag2-section-head">
          <h2>{t('Noticing and reminders', 'الملاحظة والتذكير')}</h2>
        </div>
        <div className="card pad">{q.error ? <LoadError compact error={q.error} onRetry={q.reload} /> : <Loading lines={3} />}</div>
      </section>
    );
  const p = d.prefs;
  const save = async (patch: Partial<Prefs>) => {
    setBusy(true);
    try {
      q.setData(await api<PrefsData>('resident/prefs', { method: 'PATCH', body: patch }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const label = (id: string) => {
    const x = d.targets.find((o) => o.id === id);
    return x ? (lang === 'ar' ? x.labelAr : x.label) : id;
  };
  const choosable = (models.data?.aliases || []).filter((a) => models.data?.picker || a.personal || a.isDefault);
  const autoModel = choosable.find((a) => a.id === d.background.auto);
  const modelName = (a: AliasOpt) => (a.personal ? `${a.connectionName || a.name} · ${a.label || a.name.split(' · ').pop()}` : aliasName(a, lang));

  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{t('Noticing and reminders', 'الملاحظة والتذكير')}</h2>
      </div>
      <div className="card pad ag2-notice">
        <label className="ag2-check">
          <Switch on={p.noticing} onChange={(v) => save({ noticing: v })} disabled={busy} label={t('Notice what I write', 'لاحظ ما أكتبه')} />
          <span>
            <b>{t('Notice meetings, things to do and routines in what I write', 'لاحظ الاجتماعات والمهام والأعمال المتكررة فيما أكتبه')}</b>
            <span className="tiny muted">{t('Reminders are set at once, with Undo. Meetings and routines wait for your tap. Only your own messages are read for this.', 'تُضبط التذكيرات فورًا مع زر التراجع، وتنتظر الاجتماعات والأعمال المتكررة لمستك. ولا يُقرأ لهذا إلا رسائلك أنت.')}</span>
          </span>
        </label>
        {p.noticing && (
          <>
            <div className="ag2-notice-row">
              <span className="grow">
                <b>{t('Meetings go to', 'تذهب الاجتماعات إلى')}</b>
              </span>
              <select className="select" value={p.calendar} disabled={busy} onChange={(e) => save({ calendar: e.target.value })} aria-label={t('Meetings go to', 'تذهب الاجتماعات إلى')}>
                <option value="auto">{t(`Automatic: ${label(d.target)}`, `تلقائي: ${label(d.target)}`)}</option>
                {d.targets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {lang === 'ar' ? o.labelAr : o.label}
                  </option>
                ))}
              </select>
            </div>
            <label className="ag2-check">
              <Switch on={!!p.always.event} onChange={(v) => save({ always: { event: v } })} disabled={busy} label={t('Add meetings without asking', 'أضف الاجتماعات دون سؤال')} />
              <span>
                <b>{t('Add meetings without asking', 'أضف الاجتماعات دون سؤال')}</b>
                <span className="tiny muted">{t(`Offered after you add ${d.alwaysAfter}. Each card keeps Undo.`, `يُعرض بعد أن تضيف ${d.alwaysAfter}. وتبقى في كل بطاقة زر التراجع.`)}</span>
              </span>
            </label>
            <label className="ag2-check">
              <Switch on={!!p.always.goal} onChange={(v) => save({ always: { goal: v } })} disabled={busy} label={t('Set up routines without asking', 'أعدّ الأعمال المتكررة دون سؤال')} />
              <span>
                <b>{t('Set up routines without asking', 'أعدّ الأعمال المتكررة دون سؤال')}</b>
                <span className="tiny muted">{t('"Every morning send me…" becomes a goal straight away.', '«كل صباح أرسل لي…» يصبح هدفًا فورًا.')}</span>
              </span>
            </label>
            <div className="ag2-notice-row">
              <span className="grow">
                <b>{t('Model for noticing and checks', 'نموذج الملاحظة والتحقق')}</b>
                <span className="tiny muted">{t('A small, quick one is enough and costs less.', 'يكفي نموذج صغير وسريع، وتكلفته أقل.')}</span>
              </span>
              <select className="select" value={p.backgroundAlias || ''} disabled={busy || !models.data} onChange={(e) => save({ backgroundAlias: e.target.value || null })} aria-label={t('Model for noticing and checks', 'نموذج الملاحظة والتحقق')}>
                <option value="">{autoModel ? t(`Automatic: ${modelName(autoModel)}`, `تلقائي: ${modelName(autoModel)}`) : t('Automatic: your usual model', 'تلقائي: نموذجك المعتاد')}</option>
                {choosable
                  .filter((a) => !a.isDefault)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {modelName(a)}
                    </option>
                  ))}
              </select>
            </div>
          </>
        )}
        <label className="ag2-check">
          <Switch on={p.brief.on} onChange={(v) => save({ brief: { ...p.brief, on: v } })} disabled={busy} label={t('Your day, each morning', 'يومك، كل صباح')} />
          <span>
            <b>{t('Your day, each morning', 'يومك، كل صباح')}</b>
            <span className="tiny muted">{t("Today's meetings and reminders, replies you still owe, and what waits for your OK. Five lines; nothing on a quiet day.", 'اجتماعات اليوم وتذكيراته، والردود التي ما زلت مدينًا بها، وما ينتظر موافقتك. خمسة أسطر، ولا شيء في يوم هادئ.')}</span>
          </span>
          {p.brief.on && <input className="input ag2-brief-time" type="time" value={p.brief.at} disabled={busy} onChange={(e) => e.target.value && save({ brief: { ...p.brief, at: e.target.value } })} aria-label={t('Brief time', 'وقت الموجز')} />}
        </label>
        <div className="ag2-notice-row">
          <Icon name="bell-ring" size={14} className="muted" />
          <span className="grow tiny muted">{t('Quiet hours, the most a day and how long requests wait are in Settings → Reaching you.', 'ساعات الهدوء والحد اليومي ومدة انتظار الطلبات في الإعدادات ← طرق الوصول إليك.')}</span>
          <Link to="/settings/reach" className="btn sm ghost">
            {t('Open', 'فتح')}
          </Link>
        </div>
      </div>
    </section>
  );
}
