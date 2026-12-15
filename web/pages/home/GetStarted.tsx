// The short "get started" list an administrator sees on Home in a new installation, until a real
// model, some documents and other people are in place. A demonstration never shows it.
import './getstarted.css';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { cx, Icon } from '../../ui/index.tsx';

interface Status {
  show: boolean;
  personal?: boolean;
  steps: { model: boolean; documents: boolean; people: boolean };
  counts: { documents: number; people: number };
  /** One person's own steps (stage 8D), for Home. */
  mine?: { model: boolean; about: boolean; goal: boolean; phone: boolean; documents: boolean };
  showMine?: boolean;
}

export function GetStarted() {
  const { t, num } = useI18n();
  const { me, can } = useSession();
  // Asked only where it can appear, so everyone else's Home makes no extra request.
  const wanted = !!me?.user && !me.demo && can('admin');
  const s = useApi<Status>(wanted ? 'setup/status' : null);
  const d = s.data;
  if (!wanted || !d?.show) return null;

  const steps = [
    {
      id: 'model',
      done: d.steps.model,
      icon: 'cpu',
      title: t('Connect a model', 'اربط نموذجًا'),
      text: d.personal
        ? t(
            'Until then Sullam only quotes passages from your documents. Use an AI plan you already pay for, an API key, or a model running on this computer.',
            'إلى ذلك الحين يكتفي سُلّم باقتباس مقاطع من مستنداتك. استخدم اشتراك ذكاء اصطناعي تدفعه أصلًا، أو مفتاح API، أو نموذجًا يعمل على هذا الجهاز.',
          )
        : t(
            'Until then Sullam only quotes passages from your documents. Use an API key or a cloud account for everyone, or your own Claude, ChatGPT or Grok plan for yourself.',
            'إلى ذلك الحين يكتفي سُلّم باقتباس مقاطع من مستنداتك. استخدم مفتاح API أو حسابًا سحابيًا للجميع، أو اشتراكك الشخصي في Claude أو ChatGPT أو Grok لنفسك.',
          ),
      links: d.personal
        ? [
            { to: '/settings/me', label: t('My own plan', 'اشتراكي الشخصي') },
            { to: '/settings/models', label: t('API key or local model', 'مفتاح API أو نموذج محلي') },
          ]
        : [
            { to: '/settings/models', label: t('For everyone', 'للجميع') },
            { to: '/settings/me', label: t('My own plan', 'اشتراكي الشخصي') },
          ],
    },
    {
      id: 'documents',
      done: d.steps.documents,
      icon: 'library',
      title: t('Add your documents', 'أضف مستنداتك'),
      text: d.steps.documents
        ? t(`${d.counts.documents} in the library.`, `${num(d.counts.documents)} في المكتبة.`)
        : t(d.personal ? 'Notes, contracts, manuals, anything you keep looking things up in. Answers quote them with the page.' : 'Policies, procedures, contracts, templates. Answers quote them with the page.', d.personal ? 'ملاحظات وعقود وأدلة وكل ما تعودون إليه للبحث. تقتبس الإجابات منها مع رقم الصفحة.' : 'السياسات والإجراءات والعقود والنماذج. تقتبس الإجابات منها مع رقم الصفحة.'),
      links: [{ to: '/library', label: t('Open the library', 'افتح المكتبة') }],
    },
    {
      id: 'people',
      done: d.steps.people,
      icon: 'users',
      title: t('Add your colleagues', 'أضف زملاءك'),
      text: t('Each person gets a role and the most sensitive data they may see.', 'لكل شخص دور وأعلى فئة بيانات يجوز له الاطلاع عليها.'),
      links: [{ to: '/settings/users', label: t('Add people', 'إضافة أشخاص') }],
    },
  ].filter((x) => !(d.personal && x.id === 'people'));
  const left = steps.filter((x) => !x.done).length;
  const next = steps.find((x) => !x.done);

  const hide = async () => {
    s.setData({ ...d, show: false });
    try {
      await api('setup/status/dismiss', { body: {} });
    } catch {
      s.reload(true);
    }
  };

  return (
    <section className="getstarted" aria-label={t('Get started', 'ابدأ')}>
      <div className="getstarted-head">
        <div className="grow">
          <h2>{t('Get started', 'ابدأ')}</h2>
          <p>{t(`${left} of ${steps.length} left. About 5 minutes.`, `بقي ${num(left)} من ${num(steps.length)}. نحو 5 دقائق.`)}</p>
        </div>
        <button className="btn sm ghost" onClick={hide}>
          {t('Hide', 'إخفاء')}
        </button>
      </div>
      <ol className="getstarted-steps">
        {steps.map((x) => (
          <li key={x.id} className={cx('getstarted-step', x.done && 'done', x === next && 'next')}>
            <span className="getstarted-mark" aria-hidden>
              <Icon name={x.done ? 'check' : x.icon} size={15} strokeWidth={x.done ? 3 : 2} />
            </span>
            <div className="grow">
              <b>{x.title}</b>
              <span className="getstarted-text">{x.done && x.id !== 'documents' ? t('Done', 'تم') : x.text}</span>
            </div>
            {!x.done && (
              <div className="getstarted-links">
                {x.links.map((l, i) => (
                  <Link key={l.to} to={l.to} className={cx('btn sm', x === next && i === 0 ? 'primary' : '')}>
                    {l.label}
                  </Link>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Home, on one person's own Sullam (stage 8D): five steps that make it theirs (an AI to answer, a few lines
 * about them, something it does by itself, the phone, their documents), each checked off as it happens, until
 * all are done or the list is hidden.
 */
export function GetStartedMine() {
  const { t, num } = useI18n();
  const { me } = useSession();
  const wanted = !!me?.user && !me.demo && me.workspace?.kind === 'personal';
  const s = useApi<Status>(wanted ? 'setup/status' : null);
  const d = s.data;
  if (!wanted || !d?.mine || !d.showMine) return null;
  const m = d.mine;
  const steps = [
    { id: 'model', done: m.model, icon: 'cpu', title: t('Connect your AI', 'اربط الذكاء الاصطناعي'), text: t('Use a Claude, ChatGPT or Grok plan you already pay for, or a key.', 'استخدم اشتراكًا تدفعه أصلًا في Claude أو ChatGPT أو Grok، أو مفتاحًا.'), to: '/settings/me', go: t('Connect', 'اربط') },
    { id: 'about', done: m.about, icon: 'brain', title: t('Tell Sullam about you', 'عرّف سُلّم بنفسك'), text: t('A few lines on who you are and how you like answers. You can change them any time.', 'بضعة أسطر عمّن أنت وكيف تحب الإجابات، ويمكنك تغييرها متى شئت.'), to: '/memory', go: t('Write it', 'اكتبها') },
    { id: 'goal', done: m.goal, icon: 'sunrise', title: t('Give it something to do by itself', 'كلّفه بشيء يفعله وحده'), text: t('A brief every morning, a look at your mail, news on a topic.', 'موجز كل صباح، أو نظرة على بريدك، أو أخبار عن موضوع.'), to: '/agent?tab=goals', go: t('Pick one', 'اختر واحدًا') },
    { id: 'phone', done: m.phone, icon: 'smartphone', title: t('Put it on your phone', 'ضعه على هاتفك'), text: t('Ask, and say yes or no to what it wants to do, from anywhere.', 'اسأل، ووافق أو ارفض ما يريد فعله، من أي مكان.'), to: '/settings/phone', go: t('Pair', 'اربط الهاتف') },
    { id: 'documents', done: m.documents, icon: 'library', title: t('Add what you look things up in', 'أضف ما تبحث فيه عادةً'), text: t('Notes, contracts, manuals. Answers quote them with the page.', 'ملاحظات وعقود وأدلة، تقتبس الإجابات منها مع رقم الصفحة.'), to: '/library', go: t('Add', 'أضف') },
  ];
  const left = steps.filter((x) => !x.done).length;
  const next = steps.find((x) => !x.done);
  const hide = async () => {
    s.setData({ ...d, showMine: false });
    try {
      await api('setup/status/mine/dismiss', { body: {} });
    } catch {
      s.reload(true);
    }
  };
  return (
    <section className="getstarted mine" aria-label={t('Make Sullam yours', 'اجعل سُلّم لك')}>
      <div className="getstarted-head">
        <div className="grow">
          <h2>{t('Make Sullam yours', 'اجعل سُلّم لك')}</h2>
          <p>{t(`${left} of ${steps.length} left, a minute or two each.`, `بقي ${num(left)} من ${num(steps.length)}، دقيقة أو دقيقتان لكل منها.`)}</p>
        </div>
        <button className="btn sm ghost" onClick={hide}>
          {t('Hide', 'إخفاء')}
        </button>
      </div>
      <ol className="getstarted-steps">
        {steps.map((x) => (
          <li key={x.id} className={cx('getstarted-step', x.done && 'done', x === next && 'next')}>
            <span className="getstarted-mark" aria-hidden>
              <Icon name={x.done ? 'check' : x.icon} size={15} strokeWidth={x.done ? 3 : 2} />
            </span>
            <div className="grow">
              <b>{x.title}</b>
              <span className="getstarted-text">{x.done ? t('Done', 'تم') : x.text}</span>
            </div>
            {!x.done && (
              <Link to={x.to} className={cx('btn sm', x === next && 'primary')}>
                {x.go}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
