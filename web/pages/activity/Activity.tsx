import { useEffect, useMemo, useState } from 'react';
import { useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { useSummary } from '../../lib/summary.ts';
import type { Rung } from '../../lib/types.ts';
import { openJob, useOpenJob } from '../../shell/panel.ts';
import { cx, Icon, Avatar, Badge, RungBadge, RelTime, Elapsed, Empty, Loading, LoadError, PageHead, Tabs, Stat, CountUp, Cls } from '../../ui/index.tsx';
import { StatusIcon, JobStatusBadge } from '../../agent/parts.tsx';
import { OneAtATime } from '../../agent/OneAtATime.tsx';
import { needIcon } from '../../agent/needs.ts';
import type { JobBrief } from '../../agent/useJob.ts';
import { Briefing } from '../home/Briefing.tsx';
import { localDay } from '../../lib/local-day.ts';

type Job = JobBrief & { user_name?: string; user_name_ar?: string; steps: number; live: boolean };

const ORIGIN: Record<string, { icon: string; en: string; ar: string }> = {
  chat: { icon: 'message-square', en: 'Conversation', ar: 'محادثة' },
  desk: { icon: 'briefcase-business', en: 'Desk run', ar: 'تشغيل مكتب' },
  routine: { icon: 'workflow', en: 'Workflow', ar: 'سير عمل' },
  mcp: { icon: 'plug', en: 'Connected tool (MCP)', ar: 'أداة متصلة (MCP)' },
  a2a: { icon: 'bot', en: 'Another agent (A2A)', ar: 'وكيل آخر (A2A)' },
  api: { icon: 'code', en: 'API', ar: 'واجهة برمجية' },
};

export function ActivityPage({ route }: { route: Route }) {
  const { t, tx, num, lang, date } = useI18n();
  const { me } = useSession();
  const summary = useSummary();
  // With something waiting on this person, that list is what opens; otherwise what is running.
  const tab = route.query.get('tab') || (summary.counts.needsYou ? 'needs' : 'running');
  const jobParam = route.query.get('job');
  const openId = useOpenJob();
  const [origin, setOrigin] = useState('all');
  const [oneByOne, setOneByOne] = useState(false);
  const [desk, setDesk] = useState('');
  const running = useApi<{ jobs: Job[] }>('jobs?scope=running');
  const history = useApi<{ jobs: Job[] }>('jobs?scope=history&limit=150');
  const desks = useApi<{ desks: { id: string; name: any }[] }>('desks');

  useEffect(() => {
    if (jobParam) openJob(jobParam);
  }, [jobParam]);

  useEvents([`user:${me!.user!.id}`, 'global'], (ev) => {
    if (ev.type.startsWith('job.') || ev.type === 'desk.changed' || ev.type.startsWith('routine')) {
      running.reload(true);
      history.reload(true);
    }
  });
  useEffect(() => {
    running.reload(true);
    history.reload(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.counts.running, summary.counts.needsYou]);

  const deskName = (id: string | null) => (id ? tx(desks.data?.desks.find((d) => d.id === id)?.name, id) : null);
  const filter = (list: Job[]) => list.filter((j) => (origin === 'all' || (origin === 'connected' ? j.origin === 'mcp' || j.origin === 'a2a' : j.origin === origin)) && (!desk || j.desk_id === desk));
  const runningList = filter(running.data?.jobs || []);
  const historyList = filter(history.data?.jobs || []);
  const needs = summary.needsYou || [];
  const today = localDay(new Date().toISOString());
  const doneToday = (history.data?.jobs || []).filter((j) => j.status === 'done' && !!j.ended_at && localDay(j.ended_at) === today).length;
  const waiting = (running.data?.jobs || []).filter((j) => j.status === 'waiting').length;

  const groups = useMemo(() => {
    const g = new Map<string, Job[]>();
    for (const j of historyList) {
      const k = localDay(j.ended_at || j.created_at);
      g.set(k, [...(g.get(k) || []), j]);
    }
    return [...g.entries()];
  }, [historyList]);

  const row = (j: Job) => {
    const o = ORIGIN[j.origin] || { icon: 'circle', en: j.origin, ar: j.origin };
    const who = lang === 'ar' ? j.user_name_ar || j.user_name : j.user_name;
    const ms = j.started_at && j.ended_at ? new Date(j.ended_at).getTime() - new Date(j.started_at).getTime() : 0;
    return (
      <button key={j.id} className={cx('act-row', openId === j.id && 'on', j.status)} onClick={() => openJob(openId === j.id ? null : j.id)}>
        <span className="act-ico">
          <StatusIcon status={j.status} size={15} />
        </span>
        <span className="act-main">
          <span className="act-title" dir="auto">
            {j.title}
          </span>
          <span className="act-meta">
            <span>
              <Icon name={o.icon} size={12} /> {t(o.en, o.ar)}
            </span>
            {j.desk_id && (
              <span>
                <Icon name="briefcase-business" size={12} /> {deskName(j.desk_id)}
              </span>
            )}
            {who && (
              <span>
                <Avatar name={j.user_name || who} id={j.user_id} size="sm" /> {who}
              </span>
            )}
            {j.alias && (
              <span title={j.alias.reason}>
                <Icon name="cpu" size={12} /> {j.alias.name === 'Auto' ? t('Auto', 'تلقائي') : j.alias.name}
              </span>
            )}
          </span>
        </span>
        <span className="act-side">
          <span className="row gap-4" style={{ gap: 6, justifyContent: 'flex-end' }}>
            {j.rung && <RungBadge rung={j.rung as Rung} />}
            <Cls c={j.data_class} />
          </span>
          <span className="tiny muted act-when">
            {j.status === 'running' || j.status === 'queued' || j.status === 'waiting' ? (
              j.started_at ? <Elapsed from={j.started_at} /> : <RelTime at={j.created_at} />
            ) : (
              <>
                {t(`${num(j.steps)} steps`, `${num(j.steps)} خطوات`)}
                {ms > 0 && ` · ${Math.max(1, Math.round(ms / 1000))}${t('s', ' ث')}`} · <RelTime at={j.ended_at || j.created_at} />
              </>
            )}
          </span>
        </span>
      </button>
    );
  };

  return (
    <div className="page act">
      <PageHead
        title={t('Activity', 'النشاط')}
        sub={t('What Sullam is doing, what it has done and what is waiting on a person.', 'ما يفعله سُلّم الآن، وما أنجزه، وما ينتظر قرار شخص.')}
      />

      <Briefing compact />

      <div className="act-stats">
        <Stat value={<CountUp value={running.data?.jobs.length || 0} />} label={t('Running now', 'قيد التشغيل')} />
        <Stat value={<CountUp value={waiting} />} label={t('Paused for a person', 'متوقفة بانتظار شخص')} tone={waiting ? 'attention' : undefined} />
        <Stat value={<CountUp value={summary.counts.needsYou || 0} />} label={t('Need you', 'بانتظارك')} tone={summary.counts.needsYou ? 'attention' : undefined} />
        <Stat value={<CountUp value={doneToday} />} label={t('Finished today', 'اكتملت اليوم')} tone="ok" />
      </div>

      <div className="act-bar">
        <Tabs
          value={tab}
          onChange={(v) => setQuery('tab', v)}
          tabs={[
            { id: 'running', label: t('Running', 'قيد التشغيل'), count: running.data?.jobs.length },
            { id: 'needs', label: t('Needs you', 'بانتظارك'), count: summary.counts.needsYou, attention: true },
            { id: 'history', label: t('History', 'السجل السابق') },
          ]}
        />
        {tab === 'needs' && needs.length > 1 && (
          <button type="button" className="btn act-one" onClick={() => setOneByOne(true)}>
            <Icon name="layers" size={15} />
            {t('One at a time', 'واحدًا تلو الآخر')}
          </button>
        )}
        {tab !== 'needs' && (
          <div className="row act-filters">
            <select className="select" value={origin} onChange={(e) => setOrigin(e.target.value)} aria-label={t('Started by', 'بدأ من')}>
              <option value="all">{t('All sources', 'كل المصادر')}</option>
              <option value="chat">{t('Conversations', 'المحادثات')}</option>
              <option value="desk">{t('Desk runs', 'تشغيلات المكاتب')}</option>
              <option value="routine">{t('Workflows', 'مسارات العمل')}</option>
              <option value="connected">{t('Connected tools and agents', 'الأدوات والوكلاء المتصلون')}</option>
            </select>
            {(desks.data?.desks.length || 0) > 0 && (
              <select className="select" value={desk} onChange={(e) => setDesk(e.target.value)} aria-label={t('Desk', 'المكتب')}>
                <option value="">{t('All desks', 'كل المكاتب')}</option>
                {desks.data!.desks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {tx(d.name)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {tab === 'running' &&
        (running.error && !running.data ? (
          <LoadError error={running.error} onRetry={running.reload} />
        ) : running.loading && !running.data ? (
          <Loading lines={4} />
        ) : runningList.length ? (
          <div className="act-list stagger">{runningList.map(row)}</div>
        ) : (
          <div className="card">
            <Empty icon="moon-star" title={t('Nothing is running', 'لا شيء قيد التشغيل')} action={<Link to="/agent" className="btn primary">{t('Hand Sullam some work', 'أسند عملًا إلى سُلّم')}</Link>} />
          </div>
        ))}

      {oneByOne && <OneAtATime items={needs} onClose={() => setOneByOne(false)} />}
      {tab === 'needs' &&
        (needs.length ? (
          <div className="act-list stagger">
            {needs.map((n: any) => (
              <Link key={n.id} to={n.href.replace(/^#/, '')} className="act-row need">
                <span className="act-ico attention">
                  <Icon name={needIcon(n.kind)} size={15} />
                </span>
                <span className="act-main">
                  <span className="act-title" dir="auto">
                    {lang === 'ar' ? n.titleAr || n.title : n.title}
                    {n.count > 1 && <span className="muted"> ×{num(n.count)}</span>}
                  </span>
                  <span className="act-meta">
                    {(n.detail || n.detailAr) && <span dir="auto">{lang === 'ar' ? n.detailAr || n.detail : n.detail}</span>}
                    {n.from && <span>{t(`from ${n.from}`, `من ${n.fromAr || n.from}`)}</span>}
                  </span>
                </span>
                <span className="act-side">
                  <RelTime at={n.at} className="tiny muted" />
                  <Icon name="chevron-right" size={15} className="muted" />
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="card">
            <Empty icon="circle-check-big" title={t('Nothing needs you', 'لا شيء بانتظارك')} />
          </div>
        ))}

      {tab === 'history' &&
        (history.error && !history.data ? (
          <LoadError error={history.error} onRetry={history.reload} />
        ) : history.loading && !history.data ? (
          <Loading lines={6} />
        ) : groups.length ? (
          groups.map(([day, list]) => (
            <section key={day} className="act-day">
              <div className="caps act-day-head">
                {day === today ? t('Today', 'اليوم') : date(day, { weekday: 'long', day: 'numeric', month: 'long' })}
                <span className="muted"> · {num(list.length)}</span>
              </div>
              <div className="act-list">{list.map(row)}</div>
            </section>
          ))
        ) : (
          <div className="card">
            <Empty icon="history" title={t('No finished jobs yet', 'لا توجد مهام مكتملة بعد')} />
          </div>
        ))}
      {tab === 'history' && historyList.some((j) => j.status !== 'done') && (
        <div className="tiny muted act-legend">
          <JobStatusBadge status="stopped" /> {t('Stopped jobs did nothing after the stop. Everything before it is in the ledger.', 'لم تفعل المهام الموقوفة شيئًا بعد الإيقاف. وكل ما سبقه مسجل في السجل.')}
        </div>
      )}
    </div>
  );
}
