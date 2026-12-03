// All desks (/desks): one card per desk with its owner, tasks and their Trust Ladder rungs, the
// drafts waiting for review and what needs the signed-in person first.
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Avatar, Badge, CountUp, Empty, ErrorNote, Icon, PageHead, RungBadge, cx } from '../../ui/index.tsx';
import { StarterButton, deskIcon, useDeskList, type DeskBrief } from './shared.tsx';

export function DesksList() {
  const { t, tx, num } = useI18n();
  const { me } = useSession();
  const s = useDeskList();
  const desks = s.data?.desks || [];
  const forMe = desks.reduce((a, d) => a + d.forMe, 0);
  const pending = desks.reduce((a, d) => a + d.pending, 0);
  const lessons = desks.reduce((a, d) => a + d.lessons, 0);
  const needs = desks.filter((d) => d.forMe > 0);
  // The person's own desks first, then the ones they can only read.
  const ordered = [...desks].sort((a, b) => Number(b.member) - Number(a.member) || b.forMe - a.forMe);

  return (
    <div className="page desks-page">
      <PageHead
        title={t('Desks', 'المكاتب')}
        sub={t('Each desk is one team working with Sullam, and how far its tasks are trusted.', 'كل مكتب فريق يعمل مع سُلّم، ومدى الثقة الممنوحة لمهامه.')}
      >
        {s.data && desks.length > 0 && (
          <div className="desks-head-stats">
            <span>
              <b>
                <CountUp value={desks.length} format={(n) => num(n)} />
              </b>
              {desks.length === 1 ? t('desk', 'مكتب') : t('desks', 'مكاتب')}
            </span>
            <span className={cx(forMe > 0 && 'attention')}>
              <b>
                <CountUp value={forMe} format={(n) => num(n)} />
              </b>
              {t('waiting for you', 'بانتظارك')}
            </span>
            <span>
              <b>
                <CountUp value={pending} format={(n) => num(n)} />
              </b>
              {t('drafts in review', 'مسودات قيد المراجعة')}
            </span>
            <span>
              <b>
                <CountUp value={lessons} format={(n) => num(n)} />
              </b>
              {t('lessons in progress', 'دروس قيد الإعداد')}
            </span>
          </div>
        )}
      </PageHead>

      <ErrorNote error={s.error} onRetry={() => s.reload()} />

      {needs.length > 0 && (
        <div className="desks-needs stagger">
          {needs.map((d) => (
            <Link key={d.id} to={`/desk/${d.id}/reviews`} className="desks-need">
              <span className="desks-need-n">{num(d.forMe)}</span>
              <span className="grow">
                <b>{t(`${d.forMe === 1 ? 'draft waits' : 'drafts wait'} for your decision`, 'مسودات بانتظار قرارك')}</b>
                <span className="small muted">{tx(d.name)}</span>
              </span>
              <Icon name="arrow-right" className="flip-rtl" />
            </Link>
          ))}
        </div>
      )}

      {!s.data && !s.error && (
        <div className="desks-grid">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card pad desks-card-skel">
              <div className="skeleton" style={{ height: 22, width: '60%' }} />
              <div className="skeleton" style={{ height: 12, width: '90%' }} />
              <div className="skeleton" style={{ height: 12, width: '70%' }} />
            </div>
          ))}
        </div>
      )}

      {s.data && !desks.length && (
        <Empty
          icon="briefcase-business"
          title={t('You are not on any desk yet.', 'لست عضوًا في أي مكتب بعد.')}
          action={
            <Link className="btn" to="/">
              {t('Back to Home', 'العودة إلى الرئيسية')}
            </Link>
          }
        >
          {t('A desk is a shared place for one kind of work. One appears here when a pack that has desks is installed, or when someone adds you to theirs.', 'المكتب مكان مشترك لنوع واحد من العمل. يظهر هنا عند تثبيت حزمة فيها مكاتب، أو عندما يضيفك أحد إلى مكتبه.')}
        </Empty>
      )}

      {desks.length > 0 && (
        <div className="desks-grid stagger">
          {ordered.map((d) => (
            <DeskCard key={d.id} d={d} meId={me?.user?.id} />
          ))}
        </div>
      )}
    </div>
  );
}

function DeskCard({ d, meId }: { d: DeskBrief; meId?: string }) {
  const { t, tx, num } = useI18n();
  const admin = useSession().hasRole('admin');
  const owner = d.owner === meId;
  return (
    <article className={cx('card desks-card', d.forMe > 0 && 'attention')}>
      <div className="desks-card-top">
        <span className="desks-card-ico">
          <Icon name={deskIcon(d)} size={20} />
        </span>
        <div className="grow">
          <Link to={`/desk/${d.id}`} className="desks-card-name">
            {tx(d.name)}
          </Link>
        </div>
        {d.forMe > 0 ? (
          <Badge tone="attention" icon="hand">
            {t('Needs you', 'بانتظارك')}
          </Badge>
        ) : owner ? (
          <Badge tone="accent">{t('Your desk', 'مكتبك')}</Badge>
        ) : d.member ? (
          <Badge>{t('Member', 'عضو')}</Badge>
        ) : admin ? (
          <Badge tone="outline" icon="shield">
            {t('Admin access', 'صلاحية مسؤول')}
          </Badge>
        ) : (
          <Badge tone="outline" icon="eye">
            {t('Read only', 'للاطلاع')}
          </Badge>
        )}
      </div>

      <div className="row gap-4 desks-card-owner">
        <Avatar name={d.ownerName.en} id={d.owner} size="sm" />
        <span className="small muted ellipsis">{t(`Owner · ${d.ownerName.en}`, `المالك · ${d.ownerName.ar}`)}</span>
      </div>

      <p className="desks-card-desc small">{tx(d.description)}</p>

      <ul className="desks-card-tasks">
        {d.tasks.map((tk) => (
          <li key={tk.id}>
            <span className="grow">
              <span className="desks-task-name">{tx(tk.name)}</span>
              {tk.inbox > 0 && <span className="tiny muted">{t(`${num(tk.inbox)} new in the inbox`, `${num(tk.inbox)} جديدة في صندوق الوارد`)}</span>}
            </span>
            <RungBadge rung={tk.rung} />
          </li>
        ))}
      </ul>

      <div className="desks-card-stats">
        <div className={cx(d.forMe > 0 && 'attention')}>
          <b>{num(d.forMe)}</b>
          <span>{t('for you', 'لك')}</span>
        </div>
        <div>
          <b>{num(d.pending)}</b>
          <span>{t('in review', 'قيد المراجعة')}</span>
        </div>
        <div>
          <b>{num(d.lessons)}</b>
          <span>{t('lessons', 'دروس')}</span>
        </div>
      </div>

      {d.starters.length > 0 && (
        <div className="desks-card-starters">
          {d.starters.slice(0, 2).map((s, i) => (
            <StarterButton key={i} s={s} deskId={d.id} />
          ))}
        </div>
      )}

      <div className="desks-card-foot">
        <Link to={`/desk/${d.id}`} className="btn sm ghost">
          {t('Open desk', 'فتح المكتب')}
          <Icon name="arrow-right" className="flip-rtl" />
        </Link>
      </div>
    </article>
  );
}
