// What Sullam is, in one sentence: the words beside first run and sign-in.
// On this computer it speaks to one person; on a server it speaks to an organisation.
// A client product built on Sullam (branding.tagline / branding.lead) replaces the headline and lead.
import type { ReactNode } from 'react';
import { useI18n } from '../lib/i18n.tsx';

export function Hero({ local, tagline, lead }: { local: boolean; tagline?: ReactNode; lead?: ReactNode }) {
  const { t, lang } = useI18n();
  const ar = lang === 'ar';
  const facts: [string, string][] = local
    ? [
        [t('On your computer', 'على حاسوبك'), t('Your chats and files stay here', 'محادثاتك وملفاتك تبقى هنا')],
        [t('The AI you already have', 'الذكاء الاصطناعي الذي لديك'), t('A plan you pay for, a key or a local model', 'اشتراك تدفعه أو مفتاح أو نموذج محلي')],
        [t('Asks before it acts', 'يستأذن قبل أن يتصرّف'), t('Nothing is sent or changed without your OK', 'لا يُرسَل شيء ولا يتغيّر دون موافقتك')],
      ]
    : [
        [t('Runs where you install it', 'يعمل حيث تثبّتونه'), t('Your data stays with you', 'بياناتكم تبقى لديكم')],
        [t('Any model', 'أي نموذج'), t('A subscription, an API key or a local model', 'اشتراك أو مفتاح واجهة أو نموذج محلي')],
        [t('Every step recorded', 'كل خطوة مسجّلة'), t('Tamper-evident ledger', 'سجل مقاوم للتلاعب')],
      ];
  return (
    <>
      <div style={{ marginTop: '12vh', position: 'relative' }}>
        <h1>
          {tagline ||
            (local ? (
              ar ? (
                <>
                  مساعدك الخاص، <em>يستأذن</em> قبل أن يتصرّف
                </>
              ) : (
                <>
                  Your own assistant, and it <em>asks</em> before it acts
                </>
              )
            ) : ar ? (
              <>
                مساعد جهتكم، <em>يستأذن</em> قبل أن يتصرّف
              </>
            ) : (
              <>
                Your organisation’s assistant, and it <em>asks</em> before it acts
              </>
            ))}
        </h1>
        <p className="lead">
          {lead ||
            (local
              ? t('It lives on your computer, uses the AI you already have, and remembers what matters to you.', 'يعمل على حاسوبك، ويستخدم الذكاء الاصطناعي الذي لديك، ويتذكّر ما يهمّك.')
              : t(
                  'Ask anything, draft work and hand over routine tasks. It uses the documents and systems your organisation connects, and records every step.',
                  'اسألوا عن أي شيء وصوغوا العمل وسلّموا المهام المتكررة. يستخدم ما تربطه جهتكم من مستندات وأنظمة، ويسجّل كل خطوة.',
                ))}
        </p>
      </div>
      <div className="ladder" aria-hidden>
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="facts">
        {facts.map(([b, s]) => (
          <span key={b}>
            <b>{b}</b>
            {s}
          </span>
        ))}
      </div>
    </>
  );
}
