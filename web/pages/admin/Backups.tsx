// Settings → Backups (stage 6D): copies of Sullam's data made every day and before an update, the last
// seven kept on this computer. Make one now, save a copy elsewhere, or put one back: a restore is checked
// first, then Sullam restarts and applies it, keeping what it replaced as a backup of its own. Only the Mac
// app starts Sullam again by itself; on a server the page says so before, and says what to do if it stays down.
import { useEffect, useRef, useState } from 'react';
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
  cleared: boolean;
  needs: 'public' | 'internal' | 'confidential' | 'secret';
}

// The clearance a backup needs: it holds everything here, up to the highest class in use.
const CLASS_NAME = {
  public: { en: 'Public', ar: 'عام' },
  internal: { en: 'Internal', ar: 'داخلي' },
  confidential: { en: 'Confidential', ar: 'سري' },
  secret: { en: 'Secret', ar: 'سري للغاية' },
};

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
  const [restarting, setRestarting] = useState<null | { itself: boolean; late: boolean }>(null);
  const stopWaiting = useRef<() => void>(() => {});
  useEffect(() => () => stopWaiting.current(), []);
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
      // Only the Mac app starts Sullam again by itself. A server needs a service manager or Docker's restart setting.
      body: v.data?.restartsItself
        ? t(
            'Sullam restarts and puts this copy in place. Everything since then is set aside as a backup of its own, so you can go back to it.',
            'يُعيد سُلّم التشغيل ويضع هذه النسخة مكان الحالية. ويُحفظ كل ما جرى بعدها في نسخة احتياطية مستقلة، فيمكنك الرجوع إليه.',
          )
        : t(
            'Sullam stops to put this copy in place, and must be started again on the server, unless a service manager or Docker starts it again for you. Until then nobody can use it. Everything since then is set aside as a backup of its own, so you can go back to it.',
            'يتوقف سُلّم ليضع هذه النسخة مكان الحالية، ويجب تشغيله من جديد على الخادم، ما لم يكن مدير خدمات أو Docker يعيد تشغيله لك. ولن يستطيع أحد استخدامه حتى ذلك الحين. ويُحفظ كل ما جرى بعدها في نسخة احتياطية مستقلة، فيمكنك الرجوع إليه.',
          ),
      confirm: t('Restore', 'استعادة'),
      danger: true,
    });
    if (!ok) return;
    setBusy(b.name);
    try {
      const r = await api<{ ok: boolean; restartsItself: boolean }>(`admin/backups/${encodeURIComponent(b.name)}/restore`, { body: {} });
      setRestarting({ itself: r.restartsItself, late: false });
      // On a server the page waits for Sullam to come back, then reloads; the Mac app reloads the window itself.
      // Either way, after two minutes the dialog says what to do.
      stopWaiting.current = waitForRestart(!r.restartsItself, () => setRestarting((x) => x && { ...x, late: true }));
    } catch (e) {
      toastError(e);
      setBusy(null);
    }
  };

  const closeRestoring = () => {
    stopWaiting.current();
    stopWaiting.current = () => {};
    setRestarting(null);
    setBusy(null);
  };

  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  const d = v.data;
  // Making, saving or restoring a whole copy is for an administrator cleared to everything in it.
  const mayCopy = can('admin') && !!d?.cleared;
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
            mayCopy ? (
              <button className="btn sm" onClick={() => void make()} disabled={!!busy}>
                {busy === 'make' ? <Spinner /> : <Icon name="archive" />}
                {t('Back up now', 'نسخ احتياطي الآن')}
              </button>
            ) : undefined
          }
        />
        {d && !d.cleared && (
          <div className="card-body small muted" role="note">
            {t(
              `A backup holds everything here, up to ${CLASS_NAME[d.needs].en}. Only an administrator cleared to ${CLASS_NAME[d.needs].en} can make, save or restore one.`,
              `تحوي النسخة الاحتياطية كل ما هنا حتى تصنيف «${CLASS_NAME[d.needs].ar}». لا ينشئها أو يحفظها أو يستعيدها إلا مسؤول يحمل تصريح «${CLASS_NAME[d.needs].ar}».`,
            )}
          </div>
        )}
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
                {mayCopy && (
                  <a className="btn ghost sm" href={`/api/admin/backups/${encodeURIComponent(b.name)}/download`} download={b.name} aria-label={t('Save a copy', 'حفظ نسخة')}>
                    <Icon name="download" />
                    <span className="admin-hide-sm">{t('Save a copy', 'حفظ نسخة')}</span>
                  </a>
                )}
                {mayCopy && (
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
        <Modal
          open
          onClose={closeRestoring}
          title={t('Restoring', 'جارٍ الاستعادة')}
          footer={
            <button className="btn" onClick={closeRestoring}>
              {t('Close', 'إغلاق')}
            </button>
          }
        >
          <div className="col gap-12 backup-restarting">
            {restarting.late ? <Icon name="triangle-alert" size={20} /> : <Spinner />}
            <p className="small">
              {restarting.itself
                ? t('Sullam is restarting with the backup in place. This window reloads by itself in a few seconds.', 'يُعيد سُلّم التشغيل والنسخة في مكانها. ستُعاد هذه النافذة تلقائيًا خلال ثوانٍ.')
                : t('Sullam has stopped to put the backup in place. This page reloads when it is running again.', 'توقف سُلّم ليضع النسخة في مكانها. ستُعاد هذه الصفحة حين يعمل من جديد.')}
            </p>
            {restarting.late && (
              <p className="small" role="status">
                {restarting.itself
                  ? t(
                      'Sullam has not come back after two minutes. Quit Sullam and open it again: the backup is put in place as it starts, and nothing is lost.',
                      'لم يعد سُلّم بعد دقيقتين. أغلق سُلّم وافتحه من جديد، فتوضع النسخة في مكانها عند بدئه ولا يضيع شيء.',
                    )
                  : t(
                      'Sullam has not come back after two minutes, so nothing on this server started it again. Start it again on the server, for example with npm start or by restarting its container. The backup is put in place as it starts, nothing is lost, and this page reloads when Sullam answers.',
                      'لم يعد سُلّم بعد دقيقتين، فلا شيء على هذا الخادم أعاد تشغيله. شغّله من جديد على الخادم، مثلًا بالأمر npm start أو بإعادة تشغيل حاويته. توضع النسخة في مكانها عند بدئه ولا يضيع شيء، وستُعاد هذه الصفحة حين يستجيب سُلّم.',
                    )}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** How long the restore dialog waits before it says what to do. */
const RESTORE_LATE_MS = 2 * 60_000;

/**
 * After a restore: on a server (`poll`), wait until Sullam answers again, then reload. Either way, call
 * `onLate` once if it has not come back after two minutes; a server is still asked, in case someone starts it.
 * Returns a function that stops waiting, for when the dialog is closed.
 */
function waitForRestart(poll: boolean, onLate: () => void): () => void {
  let stopped = false;
  let gone = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  const late = setTimeout(() => !stopped && onLate(), RESTORE_LATE_MS);
  const tick = async () => {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (stopped) return;
      if (r.ok && gone) return location.reload();
      if (!r.ok) gone = true;
    } catch {
      gone = true;
    }
    if (!stopped) next = setTimeout(tick, 2000);
  };
  if (poll) next = setTimeout(tick, 1500);
  return () => {
    stopped = true;
    clearTimeout(late);
    clearTimeout(next);
  };
}
