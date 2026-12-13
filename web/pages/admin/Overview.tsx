// Settings → Overview: the health of this installation in one screen (models, people, sign-in,
// emergency stop), where data is routed, the ledger chain and recent admin changes.
import { useRef } from 'react';
import { useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, CountUp, ErrorNote, Icon, Loading, RelTime, cx } from '../../ui/index.tsx';
import { RoutingLanes, type LaneRow } from './Models.tsx';
import { Callout, CardHead, CodeLine, Head, Tile, enN, modelName, useLive } from './shared.tsx';
import { GetStarted } from '../home/GetStarted.tsx';
import { StorageCard } from './Storage.tsx';

interface OverviewData {
  pack: { id: string; version: string } | null;
  models: {
    connections: number;
    enabled: number;
    failing: { id: string; name: string; message: string }[];
    aliases: number;
    defaultAlias: { id: string; name: string; model: string } | null;
    personal: number;
    routing: LaneRow[];
  };
  users: { total: number; bySource: Record<string, number>; admins: number; activeSessions: number; activeToday: number };
  sso: { mode: 'demo' | 'oidc' | 'both'; enabled: boolean; ready: boolean; issuerHost: string | null; discoveryOk: boolean | null };
  emergency: { active: boolean; byName?: string; at?: string; reason?: string };
  ledger: { ok: boolean; checked: number; brokenAt?: number; head?: string };
  tokens: number;
  integrations: { mcpUrl: string; agentCard: string; mcpServers: number; mcpConnected: number };
  egress: 'open' | 'local-only';
  server: { publicUrl: string; version: string; node: string };
  recent: { seq: number; at: string; action: string; summary: string }[];
}

const ACTION_ICON: [string, string][] = [
  ['models.', 'cpu'],
  ['identity.', 'fingerprint'],
  ['emergency.', 'octagon-x'],
  ['branding.', 'palette'],
  ['integrations.', 'plug-zap'],
  ['admin.', 'settings-2'],
];
const iconFor = (action: string) => ACTION_ICON.find(([p]) => action.startsWith(p))?.[1] || 'circle-dot';

export function Overview() {
  const { t, num } = useI18n();
  // Demo wording only on a demonstration installation.
  const { me } = useSession();
  const demo = !!me?.demo;
  // One person's own assistant: no people, sign-in, emergency stop or data-class lanes to watch here.
  const team = me?.workspace?.kind !== 'personal';
  const o = useApi<OverviewData>('admin/overview');
  // The ledger moves with every job step; refresh at most every few seconds.
  const timer = useRef<any>(null);
  const soon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => o.reload(true), 1500);
  };
  useLive(['models.changed', 'sso.changed', 'integrations.changed', 'branding.changed', 'emergency.changed', 'ledger.appended'], soon);
  // New entries reach those who read the whole record on its own topic.
  useLive(['ledger.appended'], soon, 'ledger');
  const d = o.data;

  return (
    <div className="admin-stack">
      <Head id="overview" />
      <GetStarted />
      <ErrorNote error={o.error} onRetry={() => o.reload()} />
      {!d ? (
        !o.error && (
          <div className="admin-health">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="card pad">
                <Loading lines={3} />
              </div>
            ))}
          </div>
        )
      ) : (
        <>
          {d.emergency.active && (
            <Callout
              tone="danger"
              icon="octagon-x"
              title={t('Emergency stop is on. Agents can only read.', 'الإيقاف الطارئ مفعّل. يمكن للوكلاء القراءة فقط.')}
              action={
                <Link to="/settings/emergency" className="btn sm danger">
                  {t('Open', 'فتح')}
                </Link>
              }
            >
              {d.emergency.byName}
              {d.emergency.reason ? `: ${d.emergency.reason}` : ''} · <RelTime at={d.emergency.at} />
            </Callout>
          )}

          <div className="admin-health stagger">
            <Link to={team ? '/settings/models' : '/settings/me'} className={cx('card admin-hcard clickable', d.models.failing.length ? 'attention' : d.models.enabled ? '' : 'danger')}>
              <div className="row">
                <Tile icon="cpu" tone="accent" size="sm" />
                <span className="caps grow">{t('Models', 'النماذج')}</span>
                {d.models.failing.length > 0 && <Badge tone="attention">{t(`${d.models.failing.length} failing`, `${num(d.models.failing.length)} متعطل`)}</Badge>}
              </div>
              <div>
                <span className="v">
                  <CountUp value={d.models.enabled} />
                </span>
                <span className="small muted"> / {num(d.models.connections)} {t(d.models.connections === 1 ? 'connection on' : 'connections on', 'اتصالات تعمل')}</span>
              </div>
              <div className="foot">
                <Icon name="star" size={12} />
                <span className="ellipsis">
                  {t('Default', 'الافتراضي')}: <b>{modelName(t, d.models.defaultAlias?.name) || '—'}</b>
                  {d.models.personal > 0 && ` · ${t(`${d.models.personal} personal`, `${num(d.models.personal)} شخصي`)}`}
                </span>
              </div>
            </Link>

            {team && (
              <>
            <Link to="/settings/users" className="card admin-hcard clickable">
              <div className="row">
                <Tile icon="users-round" tone="info" size="sm" />
                <span className="caps grow">{t('People', 'الأشخاص')}</span>
              </div>
              <div>
                <span className="v">
                  <CountUp value={d.users.total} />
                </span>
                <span className="small muted"> {t(d.users.total === 1 ? 'person' : 'people', 'شخصًا')}</span>
              </div>
              <div className="foot">
                <span className="ellipsis">
                  {t(`${enN(d.users.admins, 'admin', 'admins')} · ${d.users.activeToday} active today`, `${num(d.users.admins)} مسؤولين · ${num(d.users.activeToday)} نشطون اليوم`)}
                </span>
              </div>
            </Link>

            <Link to="/settings/identity" className={cx('card admin-hcard clickable', !d.sso.enabled ? 'idle' : !d.sso.ready || d.sso.discoveryOk === false ? 'attention' : '')}>
              <div className="row">
                <Tile icon="fingerprint" tone={d.sso.ready ? 'ok' : undefined} size="sm" />
                <span className="caps grow">{t('Sign-in', 'تسجيل الدخول')}</span>
              </div>
              <div>
                <span className="v fs-display">
                  {d.sso.ready ? t('Single sign-on', 'دخول موحّد') : d.sso.enabled ? t('Not ready', 'غير جاهز') : demo ? t('Demo sign-in', 'دخول تجريبي') : t('Email and password', 'البريد وكلمة المرور')}
                </span>
              </div>
              <div className="foot">
                <span className="ellipsis" dir="auto">
                  {d.sso.issuerHost || (demo && d.sso.mode === 'demo' ? t('Persona picker for the demo', 'اختيار شخصية للعرض') : t('Single sign-on is not set up yet', 'لم يُعدّ الدخول الموحّد بعد'))}
                </span>
              </div>
            </Link>

            <Link to="/settings/emergency" className={cx('card admin-hcard clickable', d.emergency.active && 'danger')}>
              <div className="row">
                <Tile icon="octagon-x" tone={d.emergency.active ? 'danger' : 'ok'} size="sm" />
                <span className="caps grow">{t('Emergency stop', 'الإيقاف الطارئ')}</span>
              </div>
              <div>
                <span className={cx('v fs-display', d.emergency.active && 'danger-text')}>
                  {d.emergency.active ? t('On', 'مفعّل') : t('Off', 'غير مفعّل')}
                </span>
              </div>
              <div className="foot">
                <span className="ellipsis">{d.emergency.active ? t('Agents can only read', 'الوكلاء يقرؤون فقط') : t('Agents working normally', 'الوكلاء يعملون كالمعتاد')}</span>
              </div>
            </Link>
              </>
            )}
          </div>

          {d.models.failing.map((f) => (
            <Callout key={f.id} tone="attention" icon="plug-zap" title={t(`${f.name} is not answering`, `${f.name} لا يستجيب`)} action={<Link to="/settings/models" className="btn sm">{t('Check', 'فحص')}</Link>}>
              {f.message}
            </Callout>
          ))}

          <div className={cx(team && 'grid c2', 'admin-split')}>
            {team && (
            <section className="card">
              <CardHead
                icon="route"
                tone="accent"
                title={t('Where each kind of data goes', 'إلى أين تذهب كل فئة من البيانات')}
                extra={
                  <Link to="/settings/models" className="btn sm ghost">
                    {t('Models', 'النماذج')}
                    <Icon name="arrow-right" />
                  </Link>
                }
              />
              <RoutingLanes rows={d.models.routing.map((r) => ({ ...r, dataClass: r.dataClass as DataClass }))} compact />
            </section>
            )}

            <div className="col gap-16">
              <section className="card">
                <CardHead
                  icon={d.ledger.ok ? 'shield-check' : 'shield-alert'}
                  tone={d.ledger.ok ? 'ok' : 'danger'}
                  title={
                    team
                      ? d.ledger.ok
                        ? t('Ledger chain intact', 'سلسلة السجل سليمة')
                        : t('Ledger chain broken', 'سلسلة السجل منقطعة')
                      : d.ledger.ok
                        ? t('Activity record intact', 'سجل النشاط سليم')
                        : t('Activity record broken', 'سجل النشاط منقطع')
                  }
                  sub={
                    !team
                      ? d.ledger.ok
                        ? t('Every entry checks out; none was changed afterwards.', 'كل الإدخالات سليمة؛ لم يُغيَّر أيٌّ منها لاحقًا.')
                        : t(`Entry ${d.ledger.brokenAt} was changed after it was written.`, `الإدخال ${num(d.ledger.brokenAt)} تغيّر بعد كتابته.`)
                      : d.ledger.ok
                      ? t(`All ${d.ledger.checked} entries check out. Each one seals the one before it.`, `تم التحقق من جميع الإدخالات (${num(d.ledger.checked)}). كل إدخال يختم ما قبله.`)
                      : t(`Entry ${d.ledger.brokenAt} does not match the chain. Export the ledger and investigate.`, `الإدخال ${num(d.ledger.brokenAt)} لا يطابق السلسلة. صدّروا السجل وتحقّقوا.`)
                  }
                  extra={
                    <Link to="/ledger" className="btn sm ghost">
                      {team ? t('Ledger', 'السجل') : t('Open', 'فتح')}
                      <Icon name="arrow-right" />
                    </Link>
                  }
                />
                {d.ledger.head && (
                  <div className="card-body tiny muted mono ellipsis" dir="ltr">
                    head {d.ledger.head.slice(0, 24)}…
                  </div>
                )}
              </section>

              <section className="card">
                <CardHead
                  icon="plug-zap"
                  title={t('Other tools and agents', 'الأدوات والوكلاء الآخرون')}
                  sub={t(
                    `${enN(d.tokens, 'API token', 'API tokens')} · ${d.integrations.mcpConnected} of ${enN(d.integrations.mcpServers, 'outside tool server', 'outside tool servers')} connected`,
                    `${num(d.tokens)} رموز وصول · ${num(d.integrations.mcpConnected)} من ${num(d.integrations.mcpServers)} خوادم أدوات خارجية متصلة`,
                  )}
                  extra={
                    <Link to="/settings/integrations" className="btn sm ghost">
                      {t('Integrations', 'التكاملات')}
                      <Icon name="arrow-right" />
                    </Link>
                  }
                />
                <div className="card-body col">
                  <CodeLine label="MCP" text={d.integrations.mcpUrl} />
                </div>
              </section>

              <section className="card">
                <CardHead icon="server" title={team ? t('This installation', 'هذا التثبيت') : t('This computer', 'هذا الحاسوب')} />
                <dl className="kv card-body m-0">
                  <dt>{t('Address', 'العنوان')}</dt>
                  <dd className="mono small" dir="ltr">
                    {d.server.publicUrl}
                  </dd>
                  <dt>{t('Outbound calls', 'الاتصالات الخارجية')}</dt>
                  <dd>{d.egress === 'local-only' ? <Badge tone="ok" icon="shield">{t('Local network only', 'الشبكة المحلية فقط')}</Badge> : <Badge tone="outline" icon="globe">{t('Open to the internet', 'مفتوحة للإنترنت')}</Badge>}</dd>
                  {team && (
                    <>
                      <dt>{t('Pack', 'الحزمة')}</dt>
                      <dd className="mono small" dir="ltr">
                        {d.pack ? `${d.pack.id} ${d.pack.version}` : '—'}
                      </dd>
                    </>
                  )}
                  <dt>{t('Version', 'الإصدار')}</dt>
                  <dd className="mono small" dir="ltr">
                    Sullam {d.server.version} · Node {d.server.node}
                  </dd>
                </dl>
              </section>
            </div>
          </div>

          <StorageCard />

          <section className="card">
            <CardHead icon="history" title={team ? t('Recent admin changes', 'آخر تغييرات الإدارة') : t('Recent settings changes', 'آخر تغييرات الإعدادات')} sub={team ? t('Every change here is written to the ledger.', 'كل تغيير هنا يُسجَّل في السجل.') : t('Every change here is kept in the activity record.', 'كل تغيير هنا يُحفظ في سجل النشاط.')} />
            {d.recent.length ? (
              <div className="admin-feed">
                {d.recent.map((e) => (
                  <div key={e.seq} className="admin-feed-item">
                    <Tile icon={iconFor(e.action)} size="sm" tone={e.action.startsWith('emergency.') ? 'danger' : undefined} />
                    <div className="grow">
                      <div className="small" dir="auto">
                        {e.summary}
                      </div>
                      <div className="tiny muted row gap-4">
                        <span className="mono" dir="ltr">
                          {e.action}
                        </span>
                        · <RelTime at={e.at} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card-body small muted">{t('No admin changes yet.', 'لا توجد تغييرات إدارية بعد.')}</div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
