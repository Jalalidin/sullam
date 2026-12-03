// Sullam inside another system's page: a slim bar (what is on screen, a new question, close) and a
// start view with one composer. Conversations use the same page as everywhere else.
import { useI18n } from '../lib/i18n.tsx';
import { navigate, useRoute } from '../lib/router.tsx';
import { closeEmbed, useEmbedContext } from '../lib/embed.ts';
import { Icon, Mark } from '../ui/index.tsx';
import { Composer } from '../agent/Composer.tsx';

export function EmbedBar() {
  const { t } = useI18n();
  const route = useRoute();
  const ctx = useEmbedContext();
  return (
    <header className="embed-bar">
      <span className="embed-mark">
        <Mark size={20} />
      </span>
      <div className="embed-title">
        <b>{t('Sullam', 'سُلّم')}</b>
        <span className="ellipsis">{ctx.label ? ctx.label : ctx.system ? t(`in ${ctx.system}`, `في ${ctx.system}`) : ''}</span>
      </div>
      {route.path !== '/' && (
        <button className="btn sm ghost" onClick={() => navigate('/')}>
          <Icon name="message-square-plus" />
          {t('New', 'جديد')}
        </button>
      )}
      <button className="btn icon ghost embed-x" onClick={closeEmbed} aria-label={t('Close', 'إغلاق')}>
        <Icon name="x" />
      </button>
    </header>
  );
}

export function EmbedHome() {
  const { t } = useI18n();
  const ctx = useEmbedContext();
  const ideas = ctx.label
    ? [t('What needs attention here?', 'ما الذي يحتاج إلى انتباه هنا؟'), t('Summarise what is on screen', 'لخّص ما على الشاشة')]
    : [t('What can you do here?', 'ماذا تستطيع أن تفعل هنا؟')];
  return (
    <div className="embed-home">
      <h1>{t('What should I do?', 'ما الذي تريدني أن أفعله؟')}</h1>
      <p className="muted">
        {ctx.system
          ? t(`I can read ${ctx.system} for you and prepare changes. Anything that changes it waits for your approval.`, `أستطيع قراءة ${ctx.system} لك وتجهيز التغييرات، وكل ما يغيّره ينتظر موافقتك.`)
          : t('Ask a question or hand over a task. Anything that changes a system waits for your approval.', 'اطرح سؤالًا أو أسند مهمة. كل ما يغيّر نظامًا ينتظر موافقتك.')}
      </p>
      {ctx.label && (
        <div className="embed-ctx">
          <Icon name="scan-eye" />
          <span>
            {t('On screen', 'على الشاشة')}: <b>{ctx.label}</b>
          </span>
        </div>
      )}
      <EmbedComposer ideas={ideas} />
    </div>
  );
}

function EmbedComposer({ ideas }: { ideas: string[] }) {
  const route = useRoute();
  const prompt = route.query.get('prompt');
  return (
    <>
      <Composer key={prompt || 'embed'} talk={false} autoFocus initial={prompt || undefined} autoSend={route.query.get('send') === '1'} compact onSent={(r) => navigate(`/chat/${r.threadId}`, { replace: !!prompt })} />
      <div className="embed-ideas">
        {ideas.map((s) => (
          <button key={s} className="home-pill" onClick={() => navigate(`/?prompt=${encodeURIComponent(s)}&send=1`)}>
            {s}
          </button>
        ))}
      </div>
    </>
  );
}
