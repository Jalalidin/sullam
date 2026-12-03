// Settings → Emergency stop (one press stops every agent from changing anything; reading continues)
// and Reset demo (clears every table and loads the pack again).
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Empty, ErrorNote, Icon, Loading, RelTime, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, Tile, enN, useLive } from './shared.tsx';

interface StopState {
  active: boolean;
  by?: string;
  byName?: string;
  at?: string;
  reason?: string;
}
interface EmergencyView {
  state: StopState;
  history: { seq: number; at: string; action: string; summary: string }[];
  running: number;
}

export function Emergency() {
  const { t, num } = useI18n();
  const v = useApi<EmergencyView>('admin/emergency');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useLive(['emergency.changed'], () => v.reload(true));
  const d = v.data;
  const on = !!d?.state.active;

  const flip = async (active: boolean) => {
    const ok = await confirmDialog(
      active
        ? {
            title: t('Stop all agents now?', 'إيقاف جميع الوكلاء الآن؟'),
            body: (
              <div className="col">
                <p>{t('Agents will keep reading and answering, but nothing will be changed, sent or approved until someone releases the stop.', 'سيواصل الوكلاء القراءة والإجابة، لكن لن يُغيَّر أو يُرسَل أو يُعتمد أي شيء حتى يُرفع الإيقاف.')}</p>
                <p className="small muted">“{reason.trim()}”</p>
              </div>
            ),
            confirm: t('Stop all agents', 'إيقاف جميع الوكلاء'),
            danger: true,
          }
        : {
            title: t('Let agents act again?', 'السماح للوكلاء بالعمل مجددًا؟'),
            body: t('Agents go back to their usual rungs. Anything that needs approval still waits for a person.', 'يعود الوكلاء إلى درجاتهم المعتادة، وما يحتاج موافقة يبقى بانتظار شخص.'),
            confirm: t('Release the stop', 'رفع الإيقاف'),
          },
    );
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ state: StopState }>('admin/emergency', { body: { active, reason: reason.trim() } });
      v.setData((p) => ({ ...(p as EmergencyView), state: r.state }));
      setReason('');
      toast(active ? t('Emergency stop is on. Everyone has been told.', 'الإيقاف الطارئ مفعّل وتم إبلاغ الجميع.') : t('Emergency stop released.', 'رُفع الإيقاف الطارئ.'), { tone: active ? undefined : 'ok' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-stack">
      <Head id="emergency" />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={4} />
          </div>
        )
      ) : (
        <>
          <section className={cx('admin-stop', on && 'active')} aria-live="polite">
            <div className="admin-stop-body">
              <span className="admin-stop-mark">
                <Icon name={on ? 'octagon-x' : 'shield-check'} size={30} />
              </span>
              <div className="col gap-12 min-w0">
                <div>
                  <h2>{on ? t('Emergency stop is on', 'الإيقاف الطارئ مفعّل') : t('Agents are working normally', 'الوكلاء يعملون كالمعتاد')}</h2>
                  {on ? (
                    <p className="mt-8">
                      <b>{d.state.byName || d.state.by}</b> · <RelTime at={d.state.at} />
                      {d.state.reason && (
                        <span className="subtle" dir="auto">
                          {' '}
                          — “{d.state.reason}”
                        </span>
                      )}
                    </p>
                  ) : (
                    <p className="subtle mt-8">
                      {t('If something looks wrong, one press stops every agent from changing anything. Reading and answering carry on.', 'إذا بدا أن شيئًا ما خاطئ، تكفي ضغطة واحدة لمنع كل الوكلاء من تغيير أي شيء، مع استمرار القراءة والإجابة.')}
                    </p>
                  )}
                  <p className="small muted mt-8">
                    <Icon name={d.running ? 'loader' : 'circle-check'} size={12} />{' '}
                    {d.running
                      ? t(`${enN(d.running, 'job is', 'jobs are')} running or waiting right now.`, `${num(d.running)} من المهام قيد التشغيل أو الانتظار الآن.`)
                      : t('No jobs are running or waiting right now.', 'لا توجد مهام قيد التشغيل أو الانتظار الآن.')}
                  </p>
                </div>
                <label className="field">
                  <span className="label">{on ? t('Note for everyone (optional)', 'ملاحظة للجميع (اختياري)') : t('Why? Everyone will see this.', 'لماذا؟ سيرى الجميع هذا.')}</span>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 64 }}
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={on ? t('e.g. Checked the outgoing letters; safe to continue.', 'مثال: تمت مراجعة الخطابات الصادرة ويمكن المتابعة.') : t('e.g. Letters going to the wrong recipients. Checking.', 'مثال: خطابات تُرسل لمتقدمين خطأ. قيد التحقق.')}
                    dir="auto"
                  />
                </label>
                <div className="row wrap">
                  {on ? (
                    <button className="btn primary admin-bigstop" onClick={() => flip(false)} disabled={busy}>
                      {busy ? <Spinner /> : <Icon name="play" />}
                      {t('Release: let agents act again', 'رفع الإيقاف: السماح للوكلاء بالعمل')}
                    </button>
                  ) : (
                    <button className="btn danger solid admin-bigstop" onClick={() => flip(true)} disabled={busy || !reason.trim()} title={reason.trim() ? undefined : t('Write the reason first', 'اكتب السبب أولًا')}>
                      {busy ? <Spinner /> : <Icon name="octagon-x" />}
                      {t('Stop all agents', 'إيقاف جميع الوكلاء')}
                    </button>
                  )}
                  {!on && !reason.trim() && <span className="small muted">{t('Say why first.', 'اذكروا السبب أولًا.')}</span>}
                </div>
              </div>
            </div>
          </section>

          <div className="admin-effects stagger">
            <div className="admin-effect">
              <Tile icon="book-open" tone="ok" size="sm" />
              <div>
                <b>{t('Reading carries on', 'تستمر القراءة')}</b>
                <span className="small muted">{t('Agents can still look things up and answer questions with sources.', 'يمكن للوكلاء البحث والإجابة عن الأسئلة مع ذكر المصادر.')}</span>
              </div>
            </div>
            <div className="admin-effect">
              <Tile icon="lock" tone="danger" size="sm" />
              <div>
                <b>{t('Every change is refused', 'يُرفض كل تغيير')}</b>
                <span className="small muted">{t('Drafting, writing, sending and outside tools are blocked, and the agent says why.', 'تُحجب الصياغة والكتابة والإرسال والأدوات الخارجية، ويوضح الوكيل السبب.')}</span>
              </div>
            </div>
            <div className="admin-effect">
              <Tile icon="megaphone" tone="attention" size="sm" />
              <div>
                <b>{t('Everyone is told', 'يُبلَّغ الجميع')}</b>
                <span className="small muted">{t('A banner on every screen, a notification to every person and an entry in the ledger.', 'شريط على كل شاشة، وإشعار لكل شخص، وإدخال في السجل.')}</span>
              </div>
            </div>
          </div>

          <section className="card">
            <CardHead icon="history" title={t('History', 'السجل')} />
            {d.history.length ? (
              <div className="admin-feed">
                {d.history.map((e) => (
                  <div key={e.seq} className="admin-feed-item">
                    <Tile icon={e.action === 'emergency.stopped' ? 'octagon-x' : 'play'} tone={e.action === 'emergency.stopped' ? 'danger' : 'ok'} size="sm" />
                    <div className="grow">
                      <div className="small" dir="auto">
                        {e.summary}
                      </div>
                      <div className="tiny muted">
                        <RelTime at={e.at} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <Empty icon="shield-check" title={t('The emergency stop has never been used', 'لم يُستخدم الإيقاف الطارئ من قبل')} />
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function Reset() {
  const { t } = useI18n();
  const { me } = useSession();
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = word.trim().toUpperCase() === 'RESET';

  const go = async () => {
    const ok = await confirmDialog({
      title: t('Reset the whole demo?', 'إعادة ضبط العرض بالكامل؟'),
      body: t('This cannot be undone. Everyone else is signed out.', 'لا يمكن التراجع عن ذلك، وسيُسجَّل خروج الجميع.'),
      confirm: t('Reset now', 'إعادة الضبط الآن'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('admin/reset', { body: { confirm: 'RESET' } });
      toast(t('The demo was reset. Reloading…', 'أُعيد ضبط العرض. جارٍ إعادة التحميل…'), { tone: 'ok' });
      setTimeout(() => {
        window.location.hash = '#/';
        window.location.reload();
      }, 700);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };

  // Leave the demonstration: the sample organisation goes, and the first-run setup opens.
  const fresh = async () => {
    const ok = await confirmDialog({
      title: t('Set Sullam up for your organisation?', 'إعداد سُلّم لمؤسستكم؟'),
      body: t(
        'The sample organisation, its people and everything added during the demonstration are removed. You then name your organisation and create the first administrator. This cannot be undone.',
        'تُزال المؤسسة النموذجية وأشخاصها وكل ما أُضيف أثناء العرض. بعدها تسمّون مؤسستكم وتنشئون أول مسؤول. لا يمكن التراجع عن ذلك.',
      ),
      confirm: t('Remove the sample and set up', 'إزالة النموذج وبدء الإعداد'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('admin/reset', { body: { confirm: 'RESET', startFresh: true } });
      toast(t('The sample was removed. Opening setup…', 'أُزيل النموذج. جارٍ فتح الإعداد…'), { tone: 'ok' });
      setTimeout(() => {
        window.location.hash = '#/';
        window.location.reload();
      }, 700);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };

  return (
    <div className="admin-stack">
      <Head id="reset" />
      <section className="card">
        <CardHead icon="building-2" title={t('Ready to use Sullam for real?', 'جاهزون لاستخدام سُلّم فعليًا؟')} sub={t('Remove the sample organisation and set Sullam up for your own. About 2 minutes.', 'أزيلوا المؤسسة النموذجية وأعدّوا سُلّم لمؤسستكم. نحو دقيقتين.')} />
        <div className="card-foot">
          <button className="btn" onClick={fresh} disabled={busy}>
            <Icon name="arrow-right" />
            {t('Set up for my organisation', 'الإعداد لمؤسستي')}
          </button>
        </div>
      </section>
      <section className="card danger">
        <CardHead icon="rotate-ccw" tone="danger" title={t('Start the demo again', 'بدء العرض من جديد')} sub={t('Use this between demonstrations. It does not touch the server settings file or the pack on disk.', 'استخدموه بين العروض. لا يمسّ ملف إعدادات الخادم ولا الحزمة المحفوظة.')} />
        <div className="card-body col gap-16">
          <div className="grid c2">
            <div className="col gap-4">
              <b className="small">{t('Cleared', 'يُمسح')}</b>
              {[
                t('Chats, jobs, approvals and their history', 'المحادثات والمهام والموافقات وسجلها'),
                t('Documents and records added since the start', 'المستندات والسجلات المضافة منذ البداية'),
                t('Connections, model names, tokens and personal AI accounts', 'الاتصالات وأسماء النماذج والرموز والحسابات الشخصية'),
                t('Sign-in settings, branding and the ledger', 'إعدادات الدخول والهوية البصرية والسجل'),
              ].map((x) => (
                <span key={x} className="small row top gap-4">
                  <Icon name="x" size={14} className="danger-text icon-nudge" />
                  {x}
                </span>
              ))}
            </div>
            <div className="col gap-4">
              <b className="small">{t('Loaded again', 'يُحمّل من جديد')}</b>
              {[
                t(`${me?.branding?.orgName || me?.tenant?.name || 'The organisation'} and its people`, `${me?.branding?.orgName_ar || me?.branding?.orgName || 'المؤسسة'} وموظفوها`),
                t('Desks, documents and records from the pack', 'المكاتب والمستندات والسجلات من الحزمة'),
                t('The built-in offline model as "Auto"', 'النموذج المدمج دون اتصال بوصفه "تلقائي"'),
                t('Models from server keys, if the server has them', 'النماذج من مفاتيح الخادم إن وُجدت'),
              ].map((x) => (
                <span key={x} className="small row top gap-4">
                  <Icon name="check" size={14} className="ok-text icon-nudge" />
                  {x}
                </span>
              ))}
            </div>
          </div>
          <label className="field" style={{ maxWidth: 360 }}>
            <span className="label">{t('Type RESET to confirm', 'اكتبوا RESET للتأكيد')}</span>
            <input className="input admin-reset-word" dir="ltr" value={word} onChange={(e) => setWord(e.target.value)} placeholder="RESET" autoComplete="off" spellCheck={false} />
          </label>
        </div>
        <div className="card-foot">
          <button className="btn danger solid" onClick={go} disabled={!ready || busy}>
            {busy ? <Spinner /> : <Icon name="rotate-ccw" />}
            {t('Reset the demo', 'إعادة ضبط العرض')}
          </button>
        </div>
      </section>
    </div>
  );
}
