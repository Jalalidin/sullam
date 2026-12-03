// Settings → Connections → This Mac (stage 11): the person's Calendar, Reminders, Contacts and Notes on this
// Mac, which also hold what the iPhone syncs through iCloud. One row each: what macOS says, Allow (macOS asks
// once, on the Mac), a switch, a try that counts without reading, and the page of System Settings when macOS
// said no. From the phone an app can only be switched off.
import { useState } from 'react';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Badge, Icon, Spinner, Switch, toast, toastError } from '../../ui/index.tsx';
import { useLive } from './shared.tsx';

type Kind = 'calendar' | 'reminders' | 'contacts' | 'notes' | 'mail';
type MacStatus = 'granted' | 'not_determined' | 'denied' | 'restricted' | 'write_only' | 'unknown' | 'unavailable';
interface MacView {
  available: boolean;
  mine: boolean;
  taken: boolean;
  canConnect: boolean;
  kinds: { kind: Kind; available: boolean; on: boolean; macos: MacStatus }[];
}

export function ThisMacCard() {
  const { t } = useI18n();
  const v = useApi<MacView>('mac');
  const [busy, setBusy] = useState<Kind | null>(null);
  useLive(['integrations.changed'], () => v.reload(true));
  if (!v.data?.available) return null;
  const d = v.data;
  const name: Record<Kind, [string, string, string]> = {
    calendar: [t('Calendar', 'التقويم'), 'calendar-days', t('Events in every account on this Mac (iCloud, Exchange, Google): read, add, change.', 'المواعيد في كل حساب على هذا الماك (iCloud وExchange وGoogle): قراءة وإضافة وتغيير.')],
    reminders: [t('Reminders', 'التذكيرات'), 'list-checks', t('Your lists, also on your iPhone through iCloud: what is due, add, tick off.', 'قوائمك، وهي على آيفونك أيضًا عبر iCloud: ما هو مستحق، وإضافة، وإنجاز.')],
    contacts: [t('Contacts', 'جهات الاتصال'), 'contact', t('Find someone’s email or phone number.', 'إيجاد بريد شخص أو رقم هاتفه.')],
    notes: [t('Notes', 'الملاحظات'), 'notebook-pen', t('Search and read your notes; write new ones or add to one.', 'البحث في ملاحظاتك وقراءتها؛ وكتابة جديدة أو الإضافة إلى واحدة.')],
    mail: [t('Mail', 'البريد'), 'mail', t('Every account in the Mail app (Outlook, Gmail, iCloud): read and search recent mail, draft, and send after you approve.', 'كل حساب في تطبيق البريد (Outlook وGmail وiCloud): قراءة البريد الحديث والبحث فيه، والصياغة، والإرسال بعد موافقتك.')],
  };
  const word = (s: MacStatus): [string, 'ok' | 'attention' | 'danger' | 'info'] =>
    s === 'granted'
      ? [t('Allowed', 'مسموح'), 'ok']
      : s === 'not_determined'
        ? [t('Not asked yet', 'لم يُسأل بعد'), 'attention']
        : s === 'denied'
          ? [t('Blocked in System Settings', 'محظور في إعدادات النظام'), 'danger']
          : s === 'write_only'
            ? [t('Can only add', 'يمكنه الإضافة فقط'), 'attention']
            : s === 'restricted'
              ? [t('Limited by this Mac', 'مقيّد على هذا الماك'), 'danger']
              : [t('macOS did not say', 'لم يُخبر macOS'), 'info'];
  const act = async (kind: Kind, fn: () => Promise<any>, done?: (r: any) => void) => {
    setBusy(kind);
    try {
      const r = await fn();
      done?.(r);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      v.reload(true);
    }
  };
  const allow = (kind: Kind) => act(kind, () => api('mac/allow', { method: 'POST', body: { kind } }), () => toast(t(`Sullam can use ${name[kind][0]} now.`, `يستطيع سُلّم استخدام ${name[kind][0]} الآن.`)));
  const turn = (kind: Kind, on: boolean) => act(kind, () => api('mac/access', { method: 'PUT', body: { kind, on } }));
  const tryIt = (kind: Kind) =>
    act(
      kind,
      () => api<{ count: number; accounts: string[] }>('mac/try', { method: 'POST', body: { kind } }),
      (r) => toast(`${kind === 'calendar' ? t(`${r.count} calendars`, `${r.count} تقويم`) : kind === 'reminders' ? t(`${r.count} lists`, `${r.count} قائمة`) : kind === 'contacts' ? t(`${r.count} contacts found`, `عُثر على ${r.count} جهة اتصال`) : kind === 'mail' ? t(`${r.count} accounts`, `${r.count} حساب`) : t(`${r.count} notes`, `${r.count} ملاحظة`)}${r.accounts?.length ? ` · ${r.accounts.join(', ')}` : ''}`),
    );
  const open = (kind: Kind) => act(kind, () => api('mac/open', { method: 'POST', body: { pane: kind } }));
  const phone = onPhone();
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('This Mac', 'هذا الماك')}</b>
          <span>
            {d.taken
              ? t('These apps are connected for another person on this Mac.', 'هذه التطبيقات متصلة لشخص آخر على هذا الماك.')
              : t('Your own apps, with what your iPhone syncs through iCloud. macOS asks once for each. Connectors you add on this Mac run as Sullam and share these permissions; code Sullam runs in its box does not.', 'تطبيقاتك أنت، مع ما يزامنه آيفونك عبر iCloud. يسأل macOS مرة واحدة لكلٍّ منها. الموصلات التي تضيفها على هذا الماك تعمل باسم سُلّم وتشاركه هذه الأذونات؛ أما الشيفرة التي يشغّلها سُلّم في صندوقه فلا.')}
          </span>
        </div>
      </div>
      {d.kinds
        .filter((k) => k.available)
        .map((k) => {
          const [label, icon, about] = name[k.kind];
          const [w, tone] = word(k.macos);
          const canAllow = d.canConnect && !d.taken && !phone;
          return (
            <div className="set-row" key={k.kind}>
              <div className="set-txt">
                <b className="row gap-4">
                  <Icon name={icon} size={15} />
                  {label} <Badge tone={tone}>{w}</Badge>
                </b>
                <span>{about}</span>
              </div>
              <div className="row wrap justify-end set-keys">
                {busy === k.kind && <Spinner />}
                {k.macos === 'granted' && k.on && !phone && (
                  <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => void tryIt(k.kind)}>
                    {t('Try it', 'جرّبه')}
                  </button>
                )}
                {(k.macos === 'denied' || k.macos === 'restricted' || k.macos === 'write_only') && !phone && (
                  <button type="button" className="btn sm" onClick={() => void open(k.kind)}>
                    <Icon name="external-link" size={14} />
                    {t('Open settings', 'فتح الإعدادات')}
                  </button>
                )}
                {!k.on && k.macos !== 'denied' && k.macos !== 'restricted' && canAllow ? (
                  <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => void allow(k.kind)}>
                    {t('Allow', 'سماح')}
                  </button>
                ) : (
                  k.on && <Switch on={k.on} onChange={(on) => void turn(k.kind, on)} disabled={!!busy} label={label} />
                )}
              </div>
            </div>
          );
        })}
    </section>
  );
}
