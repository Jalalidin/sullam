// Watching Sullam's browser (stage 9A): what the work's page shows now, refreshed at each step and every few
// seconds while the work runs. Only the person whose work it is gets the picture, and it is never kept
// (server/browser/index.ts /view). Shown in the work panel and on a browser approval card.
import { useEffect, useState } from 'react';
import { useEvents } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { cx, Icon } from '../ui/index.tsx';

interface Shot {
  src: string;
  url: string;
  title: string;
}

export function BrowserView({ jobId, live, compact }: { jobId: string; live: boolean; compact?: boolean }) {
  const { t } = useI18n();
  const [shot, setShot] = useState<Shot | null>(null);
  const [tick, setTick] = useState(0);
  useEvents([`job:${jobId}`], (ev) => {
    if (ev.type === 'job.step' || ev.type.startsWith('approval.') || ev.type.startsWith('question.')) setTick((n) => n + 1);
  });
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => document.visibilityState === 'visible' && setTick((n) => n + 1), 3000);
    return () => clearInterval(id);
  }, [live]);
  useEffect(() => {
    let gone = false;
    fetch(`/api/browser/view/${encodeURIComponent(jobId)}`, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (gone) return;
        if (!r.ok) return setShot((prev) => (prev && !live ? prev : null));
        const src = URL.createObjectURL(await r.blob());
        if (gone) return URL.revokeObjectURL(src);
        const url = decodeURIComponent(r.headers.get('x-page-url') || '');
        const title = decodeURIComponent(r.headers.get('x-page-title') || '');
        setShot((prev) => {
          if (prev) setTimeout(() => URL.revokeObjectURL(prev.src), 1000);
          return { src, url, title };
        });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [jobId, tick, live]);
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.src)), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shot) return null;
  let host = '';
  try {
    host = new URL(shot.url).hostname.replace(/^www\./, '');
  } catch {
    host = '';
  }
  return (
    <figure className={cx('bview', compact && 'compact')}>
      <img src={shot.src} alt={t(`What Sullam’s browser shows now${host ? ` on ${host}` : ''}`, `ما يعرضه متصفح سُلّم الآن${host ? ` على ${host}` : ''}`)} />
      <figcaption>
        {live && <span className="dot live" aria-hidden />}
        <Icon name="globe" size={12} />
        <span className="ellipsis" dir="ltr" title={shot.url}>
          {host || shot.title}
        </span>
        <span className="grow" />
        <span className="tiny">{live ? t('Sullam’s browser, now', 'متصفح سُلّم، الآن') : t('Sullam’s browser', 'متصفح سُلّم')}</span>
      </figcaption>
    </figure>
  );
}
