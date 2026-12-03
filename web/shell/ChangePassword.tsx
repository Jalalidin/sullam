// "Change password" from the account menu, for people who sign in with an email and password.
import { errorText } from '../lib/errors.ts';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { ErrorNote, Spinner, closeSheet, toast } from '../ui/index.tsx';
import { PasswordInput } from './Setup.tsx';

/** `has` is false for someone who has never had a password here (the owner of a desktop installation). */
export function ChangePassword({ has, onDone }: { has: boolean; onDone?: () => void }) {
  const { t } = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < 10) return setErr(t('Use at least 10 characters.', 'استخدموا 10 أحرف على الأقل.'));
    setBusy(true);
    setErr('');
    try {
      await api('me/password', { body: { current, next } });
      toast(has ? t('Password changed.', 'تم تغيير كلمة المرور.') : t('Password set.', 'تم تعيين كلمة المرور.'), { tone: 'ok' });
      onDone?.();
      closeSheet();
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <form className="col gap-16" onSubmit={submit}>
      {has && (
        <div className="field">
          <label className="label" htmlFor="cp-current">
            {t('Current password', 'كلمة المرور الحالية')}
          </label>
          <PasswordInput id="cp-current" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor="cp-next">
          {t('New password', 'كلمة المرور الجديدة')}
        </label>
        <PasswordInput id="cp-next" value={next} onChange={setNext} autoComplete="new-password" />
        <span className="hint">{t('At least 10 characters. Other devices are signed out.', '10 أحرف على الأقل. يُسجَّل الخروج من الأجهزة الأخرى.')}</span>
      </div>
      <ErrorNote error={err} />
      <div className="row wrap">
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={closeSheet} disabled={busy}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="submit" className="btn primary" disabled={busy || (has && !current) || !next}>
          {busy ? <Spinner /> : null}
          {has ? t('Change password', 'تغيير كلمة المرور') : t('Set password', 'تعيين كلمة المرور')}
        </button>
      </div>
    </form>
  );
}
