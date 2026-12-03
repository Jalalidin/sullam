// Settings → Phone (the Mac app only): use Sullam from your own phone, anywhere.
// Sullam keeps running on this Mac; the phone reaches it through Tailscale, a private link between a
// person's own devices. This page has the switch (kept by the desktop app, which drives Tailscale),
// the address and its QR code, the six-digit code that pairs a phone, and the phones already paired.
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { api, useApi } from '../../lib/api.ts';
import { desktop, openOutside, type PhoneAccess } from '../../lib/desktop.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { CopyButton, Empty, ErrorNote, Icon, Loading, RelTime, Spinner, Switch, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { Callout, Head, useLive } from './shared.tsx';

interface Device {
  id: string;
  name: string;
  kind: 'browser' | 'homescreen' | 'native';
  account: string | null;
  pairedAt: string;
  lastSeen: string | null;
  owner: string;
}
interface PhoneInfo {
  on: boolean;
  host: string | null;
  url: string | null;
  pairing: { code: string; until: string } | null;
  devices: Device[];
  stopped: boolean;
}

/** The address as a QR code: dark squares on white in both themes, so a camera reads it either way. */
function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { d, n };
  }, [text]);
  return (
    <svg className="phone-qr" width={size} height={size} viewBox={`-2 -2 ${path.n + 4} ${path.n + 4}`} role="img" aria-label={text} shapeRendering="crispEdges">
      <rect x={-2} y={-2} width={path.n + 4} height={path.n + 4} rx={1.5} className="phone-qr-bg" />
      <path d={path.d} className="phone-qr-ink" />
    </svg>
  );
}

/** Minutes and seconds left on the code, counting down. */
function Countdown({ until, onEnd }: { until: string; onEnd: () => void }) {
  const [left, setLeft] = useState(() => Math.max(0, Date.parse(until) - Date.now()));
  useEffect(() => {
    const tick = setInterval(() => {
      const ms = Math.max(0, Date.parse(until) - Date.now());
      setLeft(ms);
      if (!ms) onEnd();
    }, 1000);
    return () => clearInterval(tick);
  }, [until]);
  const s = Math.ceil(left / 1000);
  return (
    <span className="tabular">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  );
}

export function Phone() {
  const { t } = useI18n();
  const { me } = useSession();
  const v = useApi<PhoneInfo>('phone');
  const [access, setAccess] = useState<PhoneAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const bridge = desktop?.phone;
  useLive(['phone.changed'], () => v.reload(true));
  useLive(['phone.changed'], () => v.reload(true), `user:${me?.user?.id}`);

  // The desktop app owns the switch and knows what Tailscale says; without it (a browser pointed at
  // this computer while developing) the page shows what the server reports and has no switch.
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.get().then((s) => live && s && setAccess(s));
    const off = bridge.onChange((s) => {
      setAccess(s);
      v.reload(true);
    });
    return () => {
      live = false;
      off();
    };
  }, [bridge]);

  const state: PhoneAccess['state'] = access ? access.state : v.data?.on ? 'on' : 'off';
  const on = state === 'on' && !!v.data?.on;
  const url = v.data?.url || access?.url || '';

  const flip = async (enabled: boolean) => {
    if (!bridge) return;
    setBusy(true);
    try {
      const s = await bridge.set({ enabled });
      if (s) setAccess(s);
      v.reload(true);
    } finally {
      setBusy(false);
    }
  };
  const look = async () => {
    if (!bridge) return v.reload();
    setBusy(true);
    try {
      const s = await bridge.get();
      if (s) setAccess(s);
      v.reload(true);
    } finally {
      setBusy(false);
    }
  };
  const showCode = async () => {
    try {
      const r = await api<{ code: string; until: string }>('phone/pair-code', { method: 'POST' });
      v.setData((p) => ({ ...(p as PhoneInfo), pairing: r }));
    } catch (e) {
      toastError(e);
    }
  };
  const hideCode = async () => {
    v.setData((p) => ({ ...(p as PhoneInfo), pairing: null }));
    await api('phone/pair-code', { method: 'DELETE' }).catch(() => {});
  };
  const remove = async (d: Device) => {
    const ok = await confirmDialog({
      title: t(`Remove “${d.name}”?`, `إزالة «${d.name}»؟`),
      body: t('It stops working at once. To use Sullam on it again, pair it again from here.', 'يتوقف عن العمل فورًا. لاستخدام سُلّم عليه مجددًا، اربطوه من هنا مرة أخرى.'),
      confirm: t('Remove', 'إزالة'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`phone/devices/${d.id}`, { method: 'DELETE' });
      v.reload(true);
      toast(t('Phone removed.', 'أُزيل الهاتف.'));
    } catch (e) {
      toastError(e);
    }
  };

  const why: Partial<Record<PhoneAccess['state'], { title: string; body: string; action?: { label: string; href: string } }>> = {
    'no-tailscale': {
      title: t('Tailscale is not on this Mac yet', 'Tailscale غير مثبّت على هذا الماك بعد'),
      body: t('Tailscale is the private link between your own devices. Install it here and on your phone, sign in to the same account on both, then look again.', 'Tailscale هو الرابط الخاص بين أجهزتكم. ثبّتوه هنا وعلى هاتفكم، وسجّلوا الدخول بالحساب نفسه على الجهازين، ثم أعيدوا المحاولة.'),
      action: { label: t('Get Tailscale', 'الحصول على Tailscale'), href: 'https://tailscale.com/download' },
    },
    stopped: { title: t('Tailscale is switched off on this Mac', 'Tailscale متوقف على هذا الماك'), body: t('Turn it on from its icon in the menu bar, then look again.', 'شغّلوه من أيقونته في شريط القوائم ثم أعيدوا المحاولة.') },
    'signed-out': { title: t('Sign in to Tailscale on this Mac', 'سجّلوا الدخول إلى Tailscale على هذا الماك'), body: t('Open Tailscale from the menu bar and sign in, then look again.', 'افتحوا Tailscale من شريط القوائم وسجّلوا الدخول ثم أعيدوا المحاولة.') },
    'no-https': {
      title: t('One switch to turn on in Tailscale', 'مفتاح واحد يجب تشغيله في Tailscale'),
      body: t('Your phone needs a secure address for this Mac. Tailscale provides one once HTTPS is turned on for your account. The name of this Mac on Tailscale then appears in public certificate records; nothing on it does.', 'يحتاج هاتفكم إلى عنوان آمن لهذا الماك. يوفّره Tailscale عند تشغيل HTTPS لحسابكم. عندها يظهر اسم هذا الماك على Tailscale في سجلات الشهادات العامة، ولا يظهر شيء من محتواه.'),
      action: { label: t('Turn on HTTPS', 'تشغيل HTTPS'), href: access?.link || 'https://login.tailscale.com/admin/dns' },
    },
    'port-busy': { title: t('Something else on this Mac already uses that address', 'شيء آخر على هذا الماك يستخدم هذا العنوان'), body: t('Another program is being shared through Tailscale from this Mac. Sullam leaves it alone. Stop sharing it, then look again.', 'برنامج آخر يُشارك عبر Tailscale من هذا الماك، وسُلّم لا يمسّه. أوقفوا مشاركته ثم أعيدوا المحاولة.') },
    remote: { title: t('This window shows a Sullam on another computer', 'هذه النافذة تعرض سُلّم على حاسوب آخر'), body: t('Phone access is for the Sullam that runs on this Mac.', 'الوصول من الهاتف خاص بسُلّم الذي يعمل على هذا الماك.') },
    error: { title: t('Tailscale could not turn this on', 'تعذّر على Tailscale تشغيل ذلك'), body: access?.message || t('Look again in a moment.', 'أعيدوا المحاولة بعد قليل.') },
  };
  const reason = !on && access?.enabled ? why[state] : undefined;
  const devices = v.data?.devices || [];
  const kind = (d: Device) => (d.kind === 'homescreen' ? t('Home Screen app', 'تطبيق الشاشة الرئيسية') : d.kind === 'native' ? t('iPhone app', 'تطبيق آيفون') : t('In the browser', 'في المتصفح'));

  return (
    <div className="admin-stack">
      <Head id="phone" />
      <ErrorNote error={v.data ? v.error : undefined} onRetry={() => v.reload()} />

      <section className="card">
        <div className="card-body phone-switch">
          <span className="phone-switch-ico">
            <Icon name="smartphone" size={20} />
          </span>
          <div className="grow">
            <b>{t('Use Sullam from your phone', 'استخدام سُلّم من هاتفكم')}</b>
            <div className="small muted">
              {on
                ? t('On. Sullam stays on this Mac; your phone reaches it privately through Tailscale, wherever you are.', 'مُفعّل. يبقى سُلّم على هذا الماك، ويصل إليه هاتفكم بشكل خاص عبر Tailscale أينما كنتم.')
                : t('Off. Only this Mac can open Sullam.', 'متوقف. هذا الماك وحده يستطيع فتح سُلّم.')}
            </div>
          </div>
          {busy && <Spinner />}
          {bridge ? <Switch on={!!access?.enabled} onChange={flip} disabled={busy || !access} label={t('Phone access', 'الوصول من الهاتف')} /> : null}
        </div>
        {!bridge && (
          <div className="card-body phone-note small muted">
            <Icon name="monitor" size={15} />
            {t('The switch is in the Sullam app on your Mac.', 'المفتاح موجود في تطبيق سُلّم على الماك.')}
          </div>
        )}
      </section>

      {reason && (
        <Callout
          tone="attention"
          title={reason.title}
          action={
            <div className="row gap-8">
              {reason.action && (
                <button className="btn primary sm" onClick={() => openOutside(reason.action!.href)}>
                  {reason.action.label}
                  <Icon name="external-link" size={13} />
                </button>
              )}
              <button className="btn sm" onClick={look} disabled={busy}>
                <Icon name="refresh-cw" size={13} />
                {t('Look again', 'إعادة المحاولة')}
              </button>
            </div>
          }
        >
          {reason.body}
        </Callout>
      )}

      {!v.data && !v.error ? (
        <section className="card">
          <div className="card-body">
            <Loading />
          </div>
        </section>
      ) : on ? (
        <>
          <section className="card">
            <div className="card-head">
              <b>{t('Pair a phone', 'ربط هاتف')}</b>
            </div>
            <div className="card-body phone-pair">
              <Qr text={`${url}/`} />
              <ol className="phone-steps">
                <li>
                  <b>{t('Tailscale on the phone', 'Tailscale على الهاتف')}</b>
                  <span>{t('Install Tailscale on your iPhone and sign in to the same account as this Mac.', 'ثبّتوا Tailscale على الآيفون وسجّلوا الدخول بالحساب نفسه المستخدم على هذا الماك.')}</span>
                </li>
                <li>
                  <b>{t('Scan, then add to the Home Screen', 'امسحوا الرمز ثم أضيفوه إلى الشاشة الرئيسية')}</b>
                  <span>{t('Point the camera at the square. Sullam opens in Safari: tap Share, then “Add to Home Screen”.', 'وجّهوا الكاميرا نحو المربع. يُفتح سُلّم في Safari: اضغطوا «مشاركة» ثم «إضافة إلى الشاشة الرئيسية».')}</span>
                  <span className="phone-url">
                    <code dir="ltr">{url}</code>
                    <CopyButton text={url} />
                  </span>
                </li>
                <li>
                  <b>{t('Type the code', 'أدخلوا الرمز')}</b>
                  <span>{t('Open Sullam from the Home Screen and type the six digits shown here.', 'افتحوا سُلّم من الشاشة الرئيسية وأدخلوا الأرقام الستة المعروضة هنا.')}</span>
                  {v.data?.stopped ? (
                    <span className="small muted">{t('The emergency stop is on. Release it before pairing a phone.', 'الإيقاف الطارئ مفعّل. أوقفوه قبل ربط هاتف.')}</span>
                  ) : v.data?.pairing ? (
                    <span className="phone-code">
                      <span className="phone-digits" dir="ltr" aria-label={v.data.pairing.code.split('').join(' ')}>
                        {v.data.pairing.code.slice(0, 3)}
                        <i />
                        {v.data.pairing.code.slice(3)}
                      </span>
                      <span className="small muted">
                        {t('Good for', 'صالح لمدة')} <Countdown until={v.data.pairing.until} onEnd={() => v.reload(true)} />
                      </span>
                      <button className="btn ghost sm" onClick={hideCode}>
                        {t('Hide', 'إخفاء')}
                      </button>
                    </span>
                  ) : (
                    <button className="btn primary sm phone-code-btn" onClick={showCode}>
                      {t('Show a code', 'عرض رمز')}
                    </button>
                  )}
                </li>
              </ol>
            </div>
          </section>

          <Callout tone="info" icon="shield-check">
            {t(
              'A paired phone can chat, dictate and approve. Sharing folders, connecting accounts and “Always allow” stay on this Mac. Your Mac has to be awake with Sullam open.',
              'يستطيع الهاتف المرتبط المحادثة والإملاء والموافقة. أما مشاركة المجلدات وربط الحسابات و«السماح دائمًا» فتبقى على هذا الماك. يجب أن يكون الماك مستيقظًا وسُلّم مفتوحًا.',
            )}
          </Callout>
        </>
      ) : null}

      {v.data && (on || devices.length > 0) && (
        <section className="card">
          <div className="card-head">
            <b>{t('Paired phones', 'الهواتف المرتبطة')}</b>
          </div>
          {devices.length ? (
            <ul className="phone-devices">
              {devices.map((d) => (
                <li key={d.id}>
                  <span className="phone-device-ico">
                    <Icon name="smartphone" size={16} />
                  </span>
                  <div className="grow">
                    <b className="ellipsis">{d.name}</b>
                    <div className="small muted ellipsis">
                      {kind(d)}
                      {d.account ? ` · ${d.account}` : ''}
                    </div>
                  </div>
                  <div className="small muted phone-device-when">
                    {d.lastSeen ? (
                      <>
                        {t('Used', 'استُخدم')} <RelTime at={d.lastSeen} />
                      </>
                    ) : (
                      <>
                        {t('Paired', 'رُبط')} <RelTime at={d.pairedAt} />
                      </>
                    )}
                  </div>
                  <button className="btn ghost sm" onClick={() => remove(d)}>
                    {t('Remove', 'إزالة')}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon="smartphone" title={t('No phone paired yet', 'لا يوجد هاتف مرتبط بعد')}>
              {t('Follow the three steps above.', 'اتبعوا الخطوات الثلاث أعلاه.')}
            </Empty>
          )}
        </section>
      )}
    </div>
  );
}
