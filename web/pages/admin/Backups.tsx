// Settings → Backups (stage 6D): copies of Sullam's data made every day and before an update, the last
// seven kept on this computer. Make one now, save a copy elsewhere, or put one back: a restore is checked
// first, then Sullam restarts and applies it, keeping what it replaced as a backup of its own.
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Empty, ErrorNote, Icon, Loading, Modal, RelTime, Spinner, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, useLive } from './shared.tsx';

type Reason = 'daily' | 'update' | 'manual' | 'before-restore';
interface Backup {
  name: string;
  at: string;
  reason: Reason;
  bytes: number;
  files: number;
}
interface View {
  backups: Backup[];
  on: boolean;
  keep: number;
  last: string | null;
  folder: string;
  dataBytes: number;
  free: number | null;
  restartsItself: boolean;
}

const REASON: Record<Reason, { en: string; ar: string; icon: string }> = {
  daily: { en: 'Daily', ar: 'يومية', icon: 'calendar-clock' },
  update: { en: 'Before an update', ar: 'قبل تحديث', icon: 'refresh-cw' },
  manual: { en: 'Made by you', ar: 'أنشأتها أنت', icon: 'user-round' },
  'before-restore': { en: 'Before a restore', ar: 'قبل استعادة', icon: 'history' },
};

export function Backups() {
  const { t, tx, num, lang } = useI18n();
  const { can } = useSession();
  const v = useApi<View>('admin/backups');
  const [busy, setBusy] = useState<string | null>(null);
  const [restarting, setRestarting] = useState<null | { itself: boolean }>(null);
  useLive(['backup.changed'], () => v.reload(true));
  // Arabic names for the units, so a size reads the same way round as the sentence it is in.
  const mb = (n: number) => (n >= 1024 ** 3 ? `${num(Math.round((n / 1024 ** 3) * 10) / 10)} ${t('GB', 'غيغابايت')}` : `${num(Math.max(0.1, Math.round((n / 1024 / 1024) * 10) / 10))} ${t('MB', 'ميغابايت')}`);
  const when = (iso: string) => new Date(iso).toLocaleString(lang === 'ar' ? 'ar-AE' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const make = async () => {
    setBusy('make');
    try {
      await api('admin/backups', { body: {} });
      toast(t('Backup made.', 'تم إنشاء النسخة الاحتياطية.'), { tone: 'ok' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const restore = async (b: Backup) => {
    const ok = await confirmDialog({
      title: t(`Put back the backup of ${when(b.at)}?`, `استعادة نسخة ${when(b.at)}؟`),
      body: t(
        'Sullam restarts and puts this copy in place. Everything since then is set aside as a backup of its own, so you can go back to it.',
        'يُعيد سُلّم التشغيل ويضع هذه النسخة مكان الحالية. ويُحفظ كل ما جرى بعدها في نسخة احتياطية مستقلة، فيمكنك الرجوع إليه.',
      ),
      confirm: t('Restore', 'استعادة'),
      danger: true,
    });
    if (!ok) return;
    setBusy(b.name);
    try {
      const r = await api<{ ok: boolean; restartsItself: boolean }>(`admin/backups/${encodeURIComponent(b.name)}/restore`, { body: {} });
      setRestarting({ itself: r.restartsItself });
      // On a server the page waits for Sullam to come back, then reloads; the Mac app reloads the window itself.
      if (!r.restartsItself) waitForServer();
    } catch (e) {
      toastError(e);
      setBusy(null);
    }
  };

  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  const d = v.data;
  return (
    <div className="admin-stack">
      <Head id="backups" />
      <section className="card">
        <CardHead
          icon="archive"
          tone={d?.on ? 'info' : undefined}
          title={d?.last ? t('Your data is backed up', 'بياناتك محفوظة احتياطيًا') : t('No backup yet', 'لا توجد نسخة احتياطية بعد')}
          sub={
            d?.on
              ? t(
                  `A copy is made every day and before each update. The last ${num(d.keep)} are kept on this computer. Keys and passwords stay locked in a copy: they open only here.`,
                  `تُنشأ نسخة كل يوم وقبل كل تحديث، وتُحفظ آخر ${num(d.keep)} نسخ على هذا الجهاز. وتبقى المفاتيح وكلمات المرور مقفلة في النسخة، فلا تُفتح إلا هنا.`,
                )
              : t('Automatic backups are switched off here. You can still make one now.', 'النسخ التلقائي متوقف هنا، ويمكنك مع ذلك إنشاء نسخة الآن.')
          }
          extra={
            can('admin') && d ? (
              <button className="btn sm" onClick={() => void make()} disabled={!!busy}>
                {busy === 'make' ? <Spinner /> : <Icon name="archive" />}
                {t('Back up now', 'نسخ احتياطي الآن')}
              </button>
            ) : undefined
          }
        />
        {!d ? (
          <div className="card-body">
            <Loading />
          </div>
        ) : d.backups.length ? (
          <ul className="backup-list">
            {d.backups.map((b) => (
              <li key={b.name}>
                <span className="backup-ico">
                  <Icon name={REASON[b.reason].icon} size={15} />
                </span>
                <div className="grow">
                  <b>{when(b.at)}</b> <span className="small muted">· {tx(REASON[b.reason])}</span>
                  <div className="tiny muted">
                    {mb(b.bytes)}
                    {b.files ? t(` · ${num(b.files)} stored files`, ` · ${num(b.files)} ملفًا محفوظًا`) : ''} · <RelTime at={b.at} />
                  </div>
                </div>
                <a className="btn ghost sm" href={`/api/admin/backups/${encodeURIComponent(b.name)}/download`} download={b.name}>
                  <Icon name="download" />
                  <span className="admin-hide-sm">{t('Save a copy', 'حفظ نسخة')}</span>
                </a>
                {can('admin') && (
                  <button className="btn sm" onClick={() => void restore(b)} disabled={!!busy}>
                    {busy === b.name ? <Spinner /> : <Icon name="history" />}
                    {t('Restore', 'استعادة')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="card-body">
            <Empty icon="archive" title={t('The first backup is made within a day', 'تُنشأ أول نسخة خلال يوم')}>
              {t('Or make one now.', 'أو أنشئ واحدة الآن.')}
            </Empty>
          </div>
        )}
        {d && (
          <div className="card-body tiny muted backup-foot" dir="auto">
            {t('Kept in', 'محفوظة في')} <span className="mono" dir="ltr">{d.folder}</span>
            {d.free !== null && <> · {t(`${mb(d.free)} free on this disk`, `${mb(d.free)} متاحة على هذا القرص`)}</>}
          </div>
        )}
      </section>
      {restarting && (
        <Modal open onClose={() => {}} title={t('Restoring', 'جارٍ الاستعادة')}>
          <div className="col gap-12 backup-restarting">
            <Spinner />
            <p className="small">
              {restarting.itself
                ? t('Sullam is restarting with the backup in place. This window reloads by itself in a few seconds.', 'يُعيد سُلّم التشغيل والنسخة في مكانها. ستُعاد هذه النافذة تلقائيًا خلال ثوانٍ.')
                : t('Sullam has stopped to put the backup in place. This page reloads when it is running again.', 'توقف سُلّم ليضع النسخة في مكانها. ستُعاد هذه الصفحة حين يعمل من جديد.')}
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** After a restore on a server: wait until Sullam answers again, then reload. */
function waitForServer() {
  let gone = false;
  const tick = async () => {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (r.ok && gone) return location.reload();
      if (!r.ok) gone = true;
    } catch {
      gone = true;
    }
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 1500);
}
