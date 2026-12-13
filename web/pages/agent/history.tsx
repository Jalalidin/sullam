// What Sullam told you, and what it kept (round 19): the decision log with its reasons. Each line is one
// look at what a goal watches, one item sorted, one thing told, held or not sent, a brief, a follow-up, a
// rule offered or applied, or an outcome the person marked. Shown on Settings → Reaching you.
import { useState } from 'react';
import { useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Empty, Loading, LoadError, RelTime, Seg } from '../../ui/index.tsx';

interface Line {
  id: string;
  at: string;
  kind: 'look' | 'sort' | 'route' | 'reach' | 'brief' | 'follow' | 'rule' | 'review' | 'outcome' | 'told';
  decision: string;
  reason: string | null;
  what: string | null;
  goal: string | null;
}
type Filter = 'all' | 'told' | 'kept' | 'looks';

const LEVEL: Record<string, [string, string]> = {
  now: ['Can’t wait', 'لا يحتمل الانتظار'],
  today: ['Today', 'اليوم'],
  later: ['Can wait', 'يحتمل الانتظار'],
  nothing: ['Set aside', 'جانبًا'],
};
const REACH: Record<string, [string, string]> = {
  quiet: ['waited for quiet hours to end', 'انتظر انتهاء ساعات الهدوء'],
  cap: ['not sent: the day’s number was reached', 'لم يُرسل: بلغ العدد اليومي'],
  read: ['not sent: you had already read it', 'لم يُرسل: كنت قد قرأته'],
  asked: ['sent: you had just asked', 'أُرسل: كنت قد طلبته للتو'],
  needs: ['sent: it needs your answer', 'أُرسل: يحتاج إجابتك'],
  level: ['sent: it could not wait', 'أُرسل: لا يحتمل الانتظار'],
  night: ['sent in quiet hours: a rule of yours says even at night', 'أُرسل في ساعات الهدوء: قاعدة لك تقول حتى ليلًا'],
  within: ['sent', 'أُرسل'],
  summary: ['sent in a summary after quiet hours', 'أُرسل في ملخص بعد ساعات الهدوء'],
  after_quiet: ['sent after quiet hours', 'أُرسل بعد ساعات الهدوء'],
  unwanted: ['kept in Updates', 'بقي في التنبيهات'],
};

export function History() {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(40);
  const q = useApi<{ lines: Line[]; more: boolean }>(`resident/decisions?filter=${filter}&limit=${limit}`);
  const tr = (p?: [string, string]) => (p ? t(p[0], p[1]) : '');
  const say = (l: Line) => {
    const level = l.decision.replace(/^would be /, '');
    switch (l.kind) {
      case 'sort':
        return l.decision.startsWith('would be ') ? t(`Would be: ${tr(LEVEL[level])}`, `كان سيكون: ${tr(LEVEL[level])}`) : tr(LEVEL[level]) || l.decision;
      case 'told':
        return tr(REACH[l.decision]) || l.decision;
      case 'look':
        return l.decision === 'found' ? t('Found something new', 'وجد جديدًا') : l.decision === 'failed' ? t('Could not read it', 'تعذّرت القراءة') : t('Waiting', 'بالانتظار');
      case 'reach':
        return t('Not sent: the day’s number was reached', 'لم يُرسل: بلغ العدد اليومي');
      case 'brief':
        return l.decision === 'sent' ? t('Morning brief', 'موجز الصباح') : t('Morning brief, in Updates only', 'موجز الصباح، في التنبيهات فقط');
      case 'follow':
        return t('Reminded you once', 'ذكّرك مرة واحدة');
      case 'rule':
        return l.decision === 'proposed' ? t('A rule offered', 'قاعدة مقترحة') : t('A rule', 'قاعدة');
      case 'review':
        return t('Weekly review', 'المراجعة الأسبوعية');
      case 'outcome':
        return l.decision === 'useful' ? t('You marked it useful', 'علّمته مفيدًا') : l.decision === 'not_useful' ? t('You marked it not useful', 'علّمته غير مفيد') : l.decision === 'ignored' ? t('Left unread for a day', 'بقي دون قراءة يومًا') : t('You opened it', 'فتحته');
      default:
        return l.decision;
    }
  };
  return (
    <section className="card set-card" id="history">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('What Sullam told you, and what it kept', 'ما أبلغك به سُلّم، وما احتفظ به')}</b>
          <span>{t('Every look, every thing sorted, every thing sent or held, with the reason. Ask an assistant “why didn’t you tell me about …?” and it reads the same list.', 'كل نظرة، وكل ما فُرز، وكل ما أُرسل أو أُمسك، مع السبب. اسأل مساعدًا «لماذا لم تخبرني عن …؟» فيقرأ القائمة نفسها.')}</span>
        </div>
      </div>
      <Seg<Filter>
        options={[
          { id: 'all', label: t('All', 'الكل') },
          { id: 'told', label: t('Told you', 'أبلغك') },
          { id: 'kept', label: t('Kept back', 'احتفظ به') },
          { id: 'looks', label: t('Looks', 'النظرات') },
        ]}
        value={filter}
        onChange={(v) => {
          setFilter(v);
          setLimit(40);
        }}
      />
      {q.error ? (
        <LoadError error={q.error} onRetry={q.reload} />
      ) : !q.data ? (
        <Loading lines={4} />
      ) : !q.data.lines.length ? (
        <Empty icon="history" title={t('Nothing yet', 'لا شيء بعد')}>
          {t('Lines appear here once a goal watches something.', 'تظهر الأسطر هنا حين يراقب هدف شيئًا.')}
        </Empty>
      ) : (
        <>
          {q.data.lines.map((l) => (
            <div className="set-row" key={l.id}>
              <div className="set-txt">
                <b dir="auto">
                  {say(l)}
                  {l.what ? `: ${l.what}` : ''}
                </b>
                <span dir="auto">
                  <RelTime at={l.at} />
                  {l.goal ? ` · ${l.goal}` : ''}
                  {l.reason ? ` · ${l.reason}` : ''}
                </span>
              </div>
            </div>
          ))}
          {q.data.more && (
            <button className="btn sm ghost" onClick={() => setLimit(limit + 40)}>
              {t('Show more', 'عرض المزيد')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
