// The organisation's "How we use AI" notice (issue 291), shown once for each version an administrator publishes:
// at the next sign-in, or at once in a window that is open when it is published. "I have read it" keeps the
// acknowledgement in the activity record; "Later" puts it off until Sullam is next opened. Settings → General
// keeps a copy to read again. Both languages are one press apart, each in its own direction.
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import type { AiNotice as Notice } from '../lib/types.ts';
import { Icon, Markdown, Modal, Seg, Spinner, toastError } from '../ui/index.tsx';

/** Versions put off in this window. */
const later = new Set<number>();

/** The notice in one language, in that language's direction. */
export function NoticeText({ notice, lang }: { notice: Pick<Notice, 'en' | 'ar'>; lang: 'en' | 'ar' }) {
  return (
    <div className="ai-notice-text" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      <Markdown text={lang === 'ar' ? notice.ar : notice.en} autoDir={false} />
    </div>
  );
}

/** English or Arabic, for reading the notice in the other language. */
export function NoticeLang({ value, onChange }: { value: 'en' | 'ar'; onChange: (v: 'en' | 'ar') => void }) {
  return (
    <Seg
      value={value}
      onChange={onChange}
      options={[
        { id: 'en', label: 'English' },
        { id: 'ar', label: 'العربية' },
      ]}
    />
  );
}

export function AiNotice() {
  const { t, lang, num } = useI18n();
  const { me, reload } = useSession();
  const n = me?.aiNotice;
  const [shown, setShown] = useState<'en' | 'ar'>(lang);
  const [busy, setBusy] = useState(false);
  const [, setPutOff] = useState(0);
  if (!n || n.accepted || later.has(n.version)) return null;

  const putOff = () => {
    later.add(n.version);
    setPutOff((x) => x + 1);
  };
  const accept = async () => {
    setBusy(true);
    try {
      await api('notice/accept', { body: { version: n.version } });
    } catch (e) {
      // A newer version may have been published meanwhile: reloading shows it.
      toastError(e);
    } finally {
      setBusy(false);
      await reload();
    }
  };

  return (
    <Modal
      open
      wide
      onClose={putOff}
      icon={<Icon name="info" />}
      title={t('How this organisation uses AI', 'كيف تستخدم هذه الجهة الذكاء الاصطناعي')}
      footer={
        <>
          <span className="grow small muted">{t(`Version ${n.version}`, `الإصدار ${num(n.version)}`)}</span>
          <button className="btn ghost" onClick={putOff} disabled={busy}>
            {t('Later', 'لاحقًا')}
          </button>
          <button className="btn primary" onClick={accept} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {t('I have read it', 'قرأته')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <p className="small muted">{t('Please read this before you carry on. You can find it again in Settings, under General.', 'يُرجى قراءة هذا قبل المتابعة. تجده مرة أخرى في الإعدادات، ضمن «عام».')}</p>
        <NoticeLang value={shown} onChange={setShown} />
        <NoticeText notice={n} lang={shown} />
      </div>
    </Modal>
  );
}
