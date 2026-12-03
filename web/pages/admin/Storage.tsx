// Storage on this computer: how big the database is, how much memory Sullam uses, and the switch that
// trims old step details (tool arguments and results) after 30 days. Answers, reports and the activity
// record are always kept.
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Loading, LoadError, Switch, toast, toastError } from '../../ui/index.tsx';
import { CardHead } from './shared.tsx';

interface StorageData {
  dbBytes: number;
  freeBytes: number;
  warnBytes: number;
  growthBytes: number | null;
  rssBytes: number;
  rssLimitBytes: number;
  pressure: boolean;
  trimDays: number;
  prefs: { trimSteps: boolean };
  lastTrim: { at: string; steps: number; jobs: number } | null;
  waiting: number;
}

export function StorageCard() {
  const { t, num, rel } = useI18n();
  const q = useApi<StorageData>('resident/upkeep');
  const [busy, setBusy] = useState(false);
  const d = q.data;
  // Never an empty space: while it loads the card is there, and a failure says so with a way to try again.
  if (!d)
    return (
      <section className="card">
        <CardHead icon="database" title={t('Storage', 'التخزين')} sub={t('What Sullam keeps on this computer.', 'ما يحفظه سُلّم على هذا الحاسوب.')} />
        <div className="card-body">{q.error ? <LoadError compact error={q.error} onRetry={q.reload} /> : <Loading lines={3} />}</div>
      </section>
    );
  const mb = (b: number) => (b < 1024 * 1024 ? t(`${num(Math.max(1, Math.round(b / 1024)))} KB`, `${num(Math.max(1, Math.round(b / 1024)))} ك.ب`) : t(`${num(Math.round(b / 1024 / 1024))} MB`, `${num(Math.round(b / 1024 / 1024))} م.ب`));
  const act = async (fn: () => Promise<StorageData>, done?: string) => {
    setBusy(true);
    try {
      q.setData(await fn());
      if (done) toast(done, { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead icon="database" title={t('Storage', 'التخزين')} sub={t('What Sullam keeps on this computer.', 'ما يحفظه سُلّم على هذا الحاسوب.')} />
      <dl className="kv card-body m-0">
        <dt>{t('Database', 'قاعدة البيانات')}</dt>
        <dd>
          {mb(d.dbBytes)}
          {d.growthBytes != null && d.growthBytes > 0 && <span className="muted"> · {t(`+${mb(d.growthBytes)} in the last day`, `+${mb(d.growthBytes)} في آخر يوم`)}</span>}
        </dd>
        <dt>{t('Memory', 'الذاكرة')}</dt>
        <dd>
          {mb(d.rssBytes)} <span className="muted">{t(`of ${mb(d.rssLimitBytes)} before background work waits`, `من ${mb(d.rssLimitBytes)} قبل أن ينتظر العمل في الخلفية`)}</span>
        </dd>
      </dl>
      <div className="card-body col gap-12">
        <label className="row gap-12 items-start">
          <Switch on={d.prefs.trimSteps} disabled={busy} onChange={(v) => act(() => api<StorageData>('resident/upkeep', { method: 'PATCH', body: { trimSteps: v } }))} label={t('Trim old step details', 'تقليم تفاصيل الخطوات القديمة')} />
          <span className="col gap-4">
            <b className="small">{t(`Trim step details after ${d.trimDays} days`, `تقليم تفاصيل الخطوات بعد ${num(d.trimDays)} يومًا`)}</b>
            <span className="tiny muted">{t('What each tool was given and returned is cleared. Answers, reports, sources, Undo for file changes and the activity record are kept.', 'تُمسح مدخلات كل أداة ومخرجاتها. وتبقى الإجابات والتقارير والمصادر والتراجع عن تغييرات الملفات وسجل النشاط.')}</span>
            <span className="tiny muted">
              {d.lastTrim ? t(`Last checked ${rel(d.lastTrim.at)}: ${d.lastTrim.steps} steps trimmed.`, `آخر فحص ${rel(d.lastTrim.at)}: قُلّمت ${num(d.lastTrim.steps)} خطوة.`) : t('Checked every six hours.', 'يُفحص كل ست ساعات.')}
              {d.waiting > 0 && ` ${t(`${d.waiting} older steps still hold details.`, `ما زالت ${num(d.waiting)} خطوة أقدم تحمل تفاصيل.`)}`}
            </span>
          </span>
        </label>
        {d.waiting > 0 && (
          <div>
            <button className="btn sm" disabled={busy} onClick={() => act(() => api<StorageData>('resident/upkeep/trim', { body: {} }), t('Trimmed.', 'تم التقليم.'))}>
              {t('Trim now', 'قلّم الآن')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
