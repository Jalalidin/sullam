// What needs you, one at a time (from the design-award picks: Crouton keeps a cook on one step). A sheet that holds
// one thing: an approval or a question as the same card the conversation shows, with its draft or change in view
// and its answers; anything answered on its own page (a desk's review, a sign-off, a lesson, a draft from the
// morning brief) as a card with Open. Answering moves on to the next; Later leaves it waiting in Needs you. The
// sheet keeps the list it opened with, so nothing moves while the person reads.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { api } from '../lib/api.ts';
import { errorText } from '../lib/errors.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { refreshSummary } from '../lib/summary.ts';
import { cx, Icon, Loading, Modal, RelTime } from '../ui/index.tsx';
import { ApprovalCard, QuestionCard } from './parts.tsx';
import type { Approval, Question } from './useJob.ts';
import { needIcon, nextWaiting, type NeedItem } from './needs.ts';
import './one-at-a-time.css';

type Job = { approvals: Approval[]; questions: Question[] };
type Loaded = Job | { error: string };

export function OneAtATime({ items, onClose }: { items: NeedItem[]; onClose: () => void }) {
  const { t, num, lang } = useI18n();
  const [list] = useState(items);
  const [at, setAt] = useState(0);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [end, setEnd] = useState(false);
  const [jobs, setJobs] = useState<Record<string, Loaded>>({});
  const asked = useRef(new Set<string>());
  const n = list.length;
  const ids = list.map((x) => x.id);
  const left = list.filter((x) => !answered.has(x.id)).length;
  const showEnd = end || left === 0;
  const item = list[at];

  // The card's job, and the next one's, so moving on does not wait.
  useEffect(() => {
    for (const x of [list[at], list[at + 1]]) {
      const id = x?.jobId;
      if (!id || (x.kind !== 'approval' && x.kind !== 'question') || asked.current.has(id)) continue;
      asked.current.add(id);
      api<Job>(`jobs/${id}`).then(
        (d) => setJobs((j) => ({ ...j, [id]: d })),
        (e) => setJobs((j) => ({ ...j, [id]: { error: errorText(e) } })),
      );
    }
  }, [at, list]);

  const move = (i: number) => {
    setEnd(false);
    setAt(i);
  };
  const back = () => at > 0 && move(at - 1);
  const later = () => (at < n - 1 ? move(at + 1) : setEnd(true));
  const answer = (id: string) => {
    const done = new Set(answered).add(id);
    setAnswered(done);
    refreshSummary(0);
    const next = nextWaiting(ids, at, done);
    if (next !== null) setAt(next);
  };

  // Something answered elsewhere in the meantime (another tab, the phone) counts as answered here.
  const asCard = !!item && (item.kind === 'approval' || item.kind === 'question');
  const card = asCard && item.jobId ? jobs[item.jobId] : undefined;
  const a = card && !('error' in card) && item.kind === 'approval' ? card.approvals.find((x) => x.id === item.id) : undefined;
  const q = card && !('error' in card) && item.kind === 'question' ? card.questions.find((x) => x.id === item.id) : undefined;
  const gone = !!card && !('error' in card) && (item.kind === 'approval' ? a?.status !== 'pending' : q?.status !== 'pending');
  useEffect(() => {
    if (gone && item && !answered.has(item.id)) setAnswered((s) => new Set(s).add(item.id));
  }, [gone, item, answered]);

  // The arrow keys move along the line (in Arabic, left is onwards), unless a field has the keys.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const onwards = lang === 'ar' ? 'ArrowLeft' : 'ArrowRight';
      const backwards = lang === 'ar' ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === onwards) later();
      else if (e.key === backwards) back();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  // A sideways swipe on the card does the same: towards the start of the line for the next one.
  // Focus follows the card, so a screen reader and the keyboard are on the new one, not left on a button that went.
  const stage = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    stage.current?.focus({ preventScroll: true });
  }, [at, showEnd]);

  const start = useRef<{ x: number; y: number } | null>(null);
  const swipe = {
    onPointerDown: (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      start.current = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: PointerEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dx = e.clientX - s.x;
      if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(e.clientY - s.y) * 1.5) return;
      if ((dx < 0) === (lang !== 'ar')) later();
      else back();
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };

  const open = (href: string) => {
    onClose();
    navigate(href.replace(/^#/, ''));
  };
  const title = (x: NeedItem) => (lang === 'ar' ? x.titleAr || x.title : x.title);
  const detail = (x: NeedItem) => (lang === 'ar' ? x.detailAr || x.detail : x.detail);

  let body;
  if (showEnd)
    body = (
      <div className="oat-end">
        <Icon name="circle-check-big" size={28} />
        <b>{left ? t(left === 1 ? 'One thing still needs you' : `${num(left)} things still need you`, left === 1 ? 'أمر واحد ما زال بانتظارك' : `${num(left)} أمور ما زالت بانتظارك`) : t('Nothing else needs you', 'لا شيء آخر بانتظارك')}</b>
        {left > 0 && <span className="muted">{t('They stay in Needs you for later.', 'تبقى في «بانتظارك» لوقت لاحق.')}</span>}
        <div className="oat-end-acts">
          {left > 0 && (
            <button type="button" className="btn" onClick={() => move(nextWaiting(ids, -1, answered) ?? 0)}>
              {t('Go through them again', 'المرور عليها مرة أخرى')}
            </button>
          )}
          <button type="button" className="btn primary" onClick={onClose}>
            {t('Close', 'إغلاق')}
          </button>
        </div>
      </div>
    );
  else if (answered.has(item.id))
    body = (
      <div className="oat-done">
        <Icon name="check" size={16} />
        {gone ? t('Already answered', 'تمّت الإجابة عنه من قبل') : t('Answered', 'تمّت الإجابة')}
      </div>
    );
  else if (asCard && item.jobId && !card) body = <Loading lines={4} />;
  else if (a) body = <ApprovalCard key={a.id} a={a} onDone={() => answer(item.id)} />;
  else if (q) body = <QuestionCard key={q.id} q={q} onDone={() => answer(item.id)} />;
  else
    body = (
      <div className="ag-card" key={item.id}>
        <div className="ag-card-head">
          <Icon name={needIcon(item.kind)} size={16} />
          <span dir="auto">
            {title(item)}
            {(item.count || 0) > 1 && <span className="muted"> ×{num(item.count!)}</span>}
          </span>
        </div>
        {detail(item) && (
          <div className="small muted" dir="auto">
            {detail(item)}
          </div>
        )}
        {card && 'error' in card && <div className="small muted">{card.error}</div>}
        <div className="ag-decide">
          <button type="button" className="btn primary" onClick={() => open(item.href)}>
            {t('Open', 'فتح')}
          </button>
        </div>
      </div>
    );

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <>
          {t('Needs you', 'بانتظارك')}
          {!showEnd && n > 1 && <span className="oat-count">{t(`${num(at + 1)} of ${num(n)}`, `${num(at + 1)} من ${num(n)}`)}</span>}
        </>
      }
      footer={
        !showEnd && n > 1 ? (
          <div className="oat-foot">
            <button type="button" className="btn" onClick={back} disabled={at === 0}>
              <Icon name="chevron-left" size={15} />
              {t('Back', 'السابق')}
            </button>
            {n <= 12 && (
              <span className="oat-dots" aria-hidden>
                {list.map((x, i) => (
                  <i key={x.id} className={cx(i === at && 'on', answered.has(x.id) && 'done')} />
                ))}
              </span>
            )}
            <button type="button" className="btn" onClick={later}>
              {t('Later', 'لاحقًا')}
              <Icon name="chevron-right" size={15} />
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="oat-stage" ref={stage} tabIndex={-1} role="group" aria-label={showEnd ? undefined : t(`${num(at + 1)} of ${num(n)}`, `${num(at + 1)} من ${num(n)}`)} {...swipe}>
        {!showEnd && (
          <div className="oat-from">
            {item.from && <span>{t(`From ${item.from}`, `من ${item.fromAr || item.from}`)}</span>}
            <RelTime at={item.at} />
            {(item.kind === 'approval' || item.kind === 'question') && (
              <button type="button" className="oat-link" onClick={() => open(item.href)}>
                {item.href.startsWith('#/chat/') ? t('Open the conversation', 'فتح المحادثة') : t('Open the work', 'فتح العمل')}
              </button>
            )}
          </div>
        )}
        {body}
      </div>
    </Modal>
  );
}
