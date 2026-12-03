// One desk (/desk/:id/:tab?): header with the people on the desk and the tasks Sullam can run,
// then four tabs. Reviews is where drafts are decided; Train shows how edits become lessons; Test
// shows the sealed and safety sets; Deploy is the Trust Ladder and the outbox.
import { useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, type Route } from '../../lib/router.tsx';
import { Avatar, Badge, Empty, Icon, Loading, PageHead, Spinner, Tabs, cx } from '../../ui/index.tsx';
import { DeployTab } from './Deploy.tsx';
import { ReviewsTab } from './Reviews.tsx';
import { TestTab } from './Test.tsx';
import { TrainTab } from './Train.tsx';
import { deskIcon, runTask, useDesk, type DeskView, type Task } from './shared.tsx';

export const TABS = [
  { id: 'reviews', en: 'Reviews', ar: 'المراجعات', icon: 'inbox' },
  { id: 'train', en: 'Train', ar: 'التدريب', icon: 'lightbulb' },
  { id: 'test', en: 'Test', ar: 'الاختبار', icon: 'flask-conical' },
  { id: 'deploy', en: 'Deploy', ar: 'النشر', icon: 'chevrons-up' },
] as const;

export function DeskPage({ id, tab, route }: { id: string; tab?: string; route: Route }) {
  const { t, tx } = useI18n();
  const s = useDesk(id);
  const v = s.data;
  const cur = TABS.some((x) => x.id === tab) ? (tab as (typeof TABS)[number]['id']) : 'reviews';

  if (!v) {
    if (s.error) {
      const missing = /not found/i.test(s.error);
      const denied = /member/i.test(s.error);
      return (
        <div className="page narrow">
          <Empty
            icon={denied ? 'lock' : 'triangle-alert'}
            title={missing ? t('This desk does not exist', 'هذا المكتب غير موجود') : denied ? t('You cannot open this desk', 'لا يمكنك فتح هذا المكتب') : t('The desk could not be loaded', 'تعذّر تحميل المكتب')}
            action={
              <span className="row wrap" style={{ justifyContent: 'center' }}>
                {!missing && !denied && (
                  <button type="button" className="btn primary" onClick={() => s.reload()}>
                    <Icon name="refresh-cw" />
                    {t('Retry', 'إعادة المحاولة')}
                  </button>
                )}
                <Link to="/desks" className="btn">
                  {t('All desks', 'كل المكاتب')}
                </Link>
              </span>
            }
          >
            {s.error}
          </Empty>
        </div>
      );
    }
    return (
      <div className="page">
        <div className="skeleton" style={{ height: 14, width: 120, marginBottom: 14 }} />
        <div className="skeleton" style={{ height: 34, width: '40%', marginBottom: 18 }} />
        <Loading lines={4} />
      </div>
    );
  }

  const d = v.desk;
  const decidable = v.reviews.filter((r) => r.canDecide).length;
  const lessonsForMe = v.lessons.filter((l) => l.can.approve || (l.can.test && l.status === 'proposed') || l.can.canary).length;
  const lessonsOpen = v.lessons.filter((l) => ['proposed', 'testing', 'approving', 'shadow', 'paused'].includes(l.status)).length;
  const ready = v.tasks.filter((tk) => tk.ladder.ready && tk.ladder.next).length;
  const runnable = v.tasks.filter((tk) => tk.hasSkill && tk.rung !== 'watch');

  return (
    <div className="page desk-page">
      <PageHead
        eyebrow={
          <Link to="/desks" className="desk-crumb">
            <Icon name="arrow-left" size={13} className="flip-rtl" />
            {t('All desks', 'كل المكاتب')}
          </Link>
        }
        title={
          <span className="desk-title">
            <span className="desk-title-ico">
              <Icon name={deskIcon(d)} size={20} />
            </span>
            {tx(d.name)}
          </span>
        }
        sub={tx(d.description)}
        actions={v.me.canRun && runnable.map((tk, i) => <RunButton key={tk.id} deskId={d.id} task={tk} primary={i === 0} />)}
      >
        <div className="desk-people">
          {d.memberNames.map((m) => (
            <span key={m.id} className="desk-person">
              <Avatar name={m.name.en} id={m.id} size="sm" />
              <span className="small">{tx(m.name)}</span>
              {m.id === d.owner && <span className="tiny muted">{t('owner', 'المالك')}</span>}
            </span>
          ))}
          {!v.me.member && (
            <Badge tone="outline" icon="eye">
              {v.me.canRun ? t('Not a member · admin access', 'لست عضوًا · صلاحية مسؤول') : t('Read only', 'للاطلاع فقط')}
            </Badge>
          )}
        </div>
      </PageHead>

      <Tabs
        className="desk-tabs"
        value={cur}
        onChange={(x) => navigate(`/desk/${d.id}/${x}`)}
        tabs={TABS.map((x) => ({
          id: x.id,
          icon: x.icon,
          label: t(x.en, x.ar),
          count: x.id === 'reviews' ? v.reviews.length : x.id === 'train' ? lessonsOpen : x.id === 'deploy' ? (v.me.canRaise ? ready : 0) : undefined,
          attention: x.id === 'reviews' ? decidable > 0 : x.id === 'train' ? lessonsForMe > 0 : x.id === 'deploy' ? ready > 0 : false,
        }))}
      />

      <div className="desk-tab-body" key={cur}>
        <TabBody cur={cur} v={v} route={route} reload={() => s.reload(true)} />
      </div>
    </div>
  );
}

function TabBody({ cur, v, route, reload }: { cur: string; v: DeskView; route: Route; reload: () => void }) {
  if (cur === 'train') return <TrainTab view={v} route={route} reload={reload} />;
  if (cur === 'test') return <TestTab view={v} reload={reload} />;
  if (cur === 'deploy') return <DeployTab view={v} reload={reload} />;
  return <ReviewsTab view={v} route={route} reload={reload} />;
}

function RunButton({ deskId, task, primary }: { deskId: string; task: Task; primary: boolean }) {
  const i18n = useI18n();
  const { tx, num, t } = i18n;
  const [busy, setBusy] = useState(false);
  return (
    <button
      className={cx('btn', primary && 'primary')}
      disabled={busy}
      title={tx(task.description)}
      onClick={async () => {
        setBusy(true);
        await runTask(deskId, task.id, i18n);
        setBusy(false);
      }}
    >
      {busy ? <Spinner /> : <Icon name="play" />}
      {tx(task.name)}
      {task.inbox > 0 && (
        <span className="desk-run-n" title={t(`${task.inbox} new in the inbox`, `${task.inbox} جديدة في صندوق الوارد`)}>
          {num(task.inbox)}
        </span>
      )}
    </button>
  );
}
