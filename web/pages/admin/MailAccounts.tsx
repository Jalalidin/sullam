// Settings → Connections → Mail accounts (stage 12): Gmail, iCloud or any IMAP account signed in inside Sullam
// with an app password the person makes at their provider. Adds search inside messages and drafts that show
// on the iPhone. Outlook and Microsoft 365 are reached through the Mac's Mail app instead (This Mac above).
// Added on the Mac only; removing works anywhere.
import { useState } from 'react';
import { errorText } from '../../lib/errors.ts';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { openOutside } from '../../lib/desktop.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Icon, Seg, closeSheet, confirmDialog, openSheet, toast, toastError } from '../../ui/index.tsx';
import { SecretInput, type Bi2 } from './shared.tsx';

type Kind = 'gmail' | 'icloud' | 'other';
interface Account {
  id: string;
  kind: Kind;
  name: string;
  address: string;
  imapHost: string;
  smtpHost: string;
}
interface View {
  accounts: Account[];
  presets: Record<'gmail' | 'icloud', Bi2 & { link: string }>;
}

export function MailAccountsCard() {
  const { t } = useI18n();
  const v = useApi<View>('mail/accounts');
  if (!v.data) return null;
  const phone = onPhone();
  const add = () => openSheet({ title: t('Add a mail account', 'إضافة حساب بريد'), width: 520, render: () => <AddForm presets={v.data!.presets} onSaved={() => v.reload(true)} /> });
  const remove = async (a: Account) => {
    if (!(await confirmDialog({ title: t(`Remove ${a.address}?`, `إزالة ${a.address}؟`), body: t('Sullam stops reading and sending through it. Nothing changes at your provider.', 'يتوقف سُلّم عن القراءة والإرسال عبره. لا يتغيّر شيء لدى مزوّدك.'), confirm: t('Remove', 'إزالة'), danger: true }))) return;
    try {
      await api(`mail/accounts/${a.id}`, { method: 'DELETE' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const test = async (a: Account) => {
    try {
      await api(`mail/accounts/${a.id}/test`, { method: 'POST' });
      toast(t(`${a.address} signs in.`, `${a.address} يسجّل الدخول.`));
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Mail accounts', 'حسابات البريد')}</b>
          <span>{t('Gmail, iCloud or any IMAP account, with an app password. Adds search inside messages and drafts that show on your iPhone. Outlook works through Mail on this Mac.', 'Gmail أو iCloud أو أي حساب IMAP، بكلمة مرور للتطبيق. يضيف البحث داخل الرسائل ومسودات تظهر على آيفونك. يعمل Outlook عبر البريد على هذا الماك.')}</span>
        </div>
        {!phone && (
          <div className="row wrap justify-end set-keys">
            <button type="button" className="btn sm" onClick={add}>
              <Icon name="plus" size={14} />
              {t('Add', 'إضافة')}
            </button>
          </div>
        )}
      </div>
      {v.data.accounts.map((a) => (
        <div className="set-row" key={a.id}>
          <div className="set-txt">
            <b className="row gap-4">
              <Icon name="mail" size={15} />
              {a.name}
            </b>
            <span>{a.name !== a.address ? `${a.address} · ` : ''}{a.imapHost}</span>
          </div>
          <div className="row wrap justify-end set-keys">
            {!phone && (
              <button type="button" className="btn sm ghost" onClick={() => void test(a)}>
                {t('Test', 'اختبار')}
              </button>
            )}
            <button type="button" className="btn sm ghost" onClick={() => void remove(a)}>
              {t('Remove', 'إزالة')}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

function AddForm({ presets, onSaved }: { presets: View['presets']; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const [kind, setKind] = useState<Kind>('gmail');
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [imapHost, setImapHost] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('465');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const help = kind === 'other' ? null : presets[kind];
  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      await api('mail/accounts', { method: 'POST', body: { kind, address, password, ...(kind === 'other' ? { imapHost, smtpHost, smtpPort: Number(smtpPort) || 465 } : {}) } });
      toast(t(`${address} is added.`, `أُضيف ${address}.`));
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="col gap-16">
      <Seg<Kind>
        value={kind}
        onChange={setKind}
        options={[
          { id: 'gmail', label: 'Gmail' },
          { id: 'icloud', label: 'iCloud' },
          { id: 'other', label: t('Other IMAP', 'IMAP آخر') },
        ]}
      />
      {help && (
        <span className="small muted">
          {tx(help)}{' '}
          <button type="button" className="link-btn" onClick={() => openOutside(help.link)}>
            {t('Open the page', 'افتح الصفحة')}
          </button>
        </span>
      )}
      <label className="field">
        <span className="label">{t('Email address', 'عنوان البريد')}</span>
        <input className="input" type="email" dir="ltr" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <div className="field">
        <span className="label">{t('App password', 'كلمة مرور التطبيق')}</span>
        <SecretInput label={t('App password', 'كلمة مرور التطبيق')} value={password} onChange={setPassword} placeholder={t('Not your usual password', 'ليست كلمة مرورك المعتادة')} />
      </div>
      {kind === 'other' && (
        <>
          <label className="field">
            <span className="label">{t('Incoming server (IMAP, port 993)', 'خادم الوارد (IMAP، المنفذ 993)')}</span>
            <input className="input" dir="ltr" value={imapHost} onChange={(e) => setImapHost(e.target.value)} placeholder="imap.example.com" />
          </label>
          <div className="row gap-12">
            <label className="field grow">
              <span className="label">{t('Outgoing server (SMTP)', 'خادم الصادر (SMTP)')}</span>
              <input className="input" dir="ltr" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.example.com" />
            </label>
            <label className="field">
              <span className="label">{t('Port', 'المنفذ')}</span>
              <input className="input" dir="ltr" inputMode="numeric" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} />
            </label>
          </div>
        </>
      )}
      {err && <span className="small danger-text">{err}</span>}
      <div className="row justify-end gap-12">
        <button type="button" className="btn ghost" onClick={() => closeSheet()}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="button" className="btn primary" disabled={saving || !address.trim() || !password.trim()} onClick={() => void save()}>
          {saving ? t('Signing in…', 'جارٍ تسجيل الدخول…') : t('Add', 'إضافة')}
        </button>
      </div>
    </div>
  );
}
