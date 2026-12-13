import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { setQuery, type Route } from '../../lib/router.tsx';
import { openJob } from '../../shell/panel.ts';
import { cx, Cls, Icon, Avatar, Badge, Empty, Loading, LoadError, PageHead, Spinner, Mark, CopyButton, toast } from '../../ui/index.tsx';
import { useSession } from '../../lib/session.tsx';
import { actionLabel } from '../../lib/ledger-labels.ts';
import { showHidden } from '../../../server/invisible.ts';

interface Entry {
  seq: number;
  at: string;
  actor: string;
  actor_type: 'user' | 'agent' | 'system' | string;
  actor_name: string | null;
  actor_name_ar: string | null;
  action: string;
  subject: string | null;
  desk_id: string | null;
  job_id: string | null;
  summary: string;
  /** A job line's work, while it is still there (job lines name the work by its kind). */
  job_title?: string | null;
  /** About something above the reader's clearance: shown as a plain line with its class (data.dataClass). */
  withheld?: boolean;
  data: any;
  prev_hash: string;
  hash: string;
}
interface Verify {
  ok: boolean;
  checked: number;
  brokenAt?: number;
  head?: string;
}

// team: only a team has these. solo: what one person reads instead (stage 8C).
const TYPES: { id: string; en: string; ar: string; team?: boolean; solo?: [string, string] }[] = [
  { id: '', en: 'All actions', ar: 'كل الإجراءات', solo: ['Everything', 'كل شيء'] },
  { id: 'job.', en: 'Agent jobs', ar: 'مهام الوكلاء', solo: ['Work', 'العمل'] },
  { id: 'tool.', en: 'Agent actions', ar: 'إجراءات الوكلاء', solo: ['Steps Sullam took', 'خطوات سُلّم'] },
  { id: 'approval.', en: 'Approvals', ar: 'الموافقات', solo: ['Your decisions', 'قراراتك'] },
  { id: 'memory.', en: 'Memory', ar: 'الذاكرة' },
  { id: 'agent.', en: 'Assistants and goals', ar: 'المساعدون والأهداف' },
  { id: 'review.', en: 'Reviews', ar: 'المراجعات', team: true },
  { id: 'lesson.', en: 'Lessons', ar: 'الدروس', team: true },
  { id: 'rung.', en: 'Trust Ladder', ar: 'سلّم الثقة', team: true },
  { id: 'desk.', en: 'Desk setup', ar: 'إعداد المكاتب', team: true },
  { id: 'record.', en: 'Records', ar: 'السجلات', team: true },
  { id: 'outbox.', en: 'Letters and messages', ar: 'الرسائل والخطابات', team: true },
  { id: 'proactive.', en: 'Proactive Sullam', ar: 'سُلّم الاستباقي', team: true },
  { id: 'library.', en: 'Library', ar: 'المكتبة' },
  { id: 'routine.', en: 'Workflows', ar: 'مسارات العمل' },
  { id: 'models.', en: 'Models', ar: 'النماذج', solo: ['AI models', 'نماذج الذكاء الاصطناعي'] },
  { id: 'identity.', en: 'Sign-in and roles', ar: 'الدخول والأدوار', team: true },
  { id: 'session.', en: 'Sessions', ar: 'الجلسات', solo: ['Signing in', 'تسجيل الدخول'] },
  { id: 'backup.', en: 'Backups', ar: 'النسخ الاحتياطية' },
  { id: 'ledger.', en: 'Audit exports', ar: 'تصدير التدقيق', team: true },
  { id: 'admin.', en: 'Administration', ar: 'الإدارة', team: true },
];

const TONE: [RegExp, string][] = [
  [/reject|fail|denied|stop|emergency|broken/, 'danger'],
  [/edited|discard/, 'attention'],
  [/approv|accept|activ|verified|sent|queued/, 'ok'],
  [/^(job|tool)\./, 'accent'],
  [/^(lesson|rung|review)\./, 'attention'],
];
const toneOf = (a: string) => TONE.find(([re]) => re.test(a))?.[1] || 'outline';
// Entries are stored in UTC; group them by the reader's own calendar day.
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function LedgerPage({ route }: { route: Route }) {
  const { t, tx, num, lang, date, dateTime } = useI18n();
  // One person's own Sullam calls it the activity record and words it for them (stage 8C).
  const personal = useSession().me?.workspace?.kind === 'personal';
  const action = route.query.get('type') || '';
  const deskId = route.query.get('desk') || '';
  const [q, setQ] = useState(route.query.get('q') || '');
  const [term, setTerm] = useState(q);
  const [older, setOlder] = useState<Entry[]>([]);
  const [more, setMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const [verifying, setVerifying] = useState(false);

  // Debounce typing into the search box.
  useEffect(() => {
    const id = setTimeout(() => setTerm(q.trim()), 280);
    return () => clearTimeout(id);
  }, [q]);

  const params = new URLSearchParams({ limit: '100' });
  if (action) params.set('action', action);
  if (deskId) params.set('desk', deskId);
  if (term) params.set('q', term);
  const list = useApi<{ entries: Entry[]; scope: 'all' | 'mine'; canExport: boolean }>(`ledger?${params}`, [action, deskId, term]);
  // The chain is checked for those who read the whole record (auditors and administrators).
  const wholeRecord = list.data?.scope === 'all';
  const verify = useApi<Verify>(wholeRecord ? 'ledger/verify' : null, [wholeRecord]);
  const desks = useApi<{ desks: { id: string; name: any }[] }>('desks');
  useEffect(() => {
    setOlder([]);
    setMore(true);
  }, [action, deskId, term]);

  // New entries slide in at the top; the chain check follows.
  const timer = useRef<any>(null);
  // Readers of the whole record hear every entry; everyone else, the entries about them.
  const meId = useSession().me?.user?.id;
  useEvents(['ledger', `user:${meId}`], (ev) => {
    if (ev.type !== 'ledger.appended') return;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const before = new Set((list.data?.entries || []).map((e) => e.seq));
      await list.reload(true);
      if (wholeRecord) verify.reload(true);
      setFresh((f) => new Set([...f, ...(ev.data?.seq && !before.has(ev.data.seq) ? [ev.data.seq] : [])]));
    }, 400);
  });

  const entries = [...(list.data?.entries || []), ...older];
  const loadOlder = async () => {
    const last = entries[entries.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const p = new URLSearchParams(params);
      p.set('before', String(last.seq));
      const r = await api<{ entries: Entry[] }>(`ledger?${p}`);
      setOlder((o) => [...o, ...r.entries]);
      if (r.entries.length < 100) setMore(false);
    } finally {
      setLoadingMore(false);
    }
  };

  // Again from the first entry: the server checks it a part at a time, one check at a time.
  const recheck = async () => {
    setVerifying(true);
    try {
      verify.setData(await api<Verify>('ledger/verify?full=1'));
    } catch {
      await verify.reload(true);
    }
    setTimeout(() => setVerifying(false), 500);
  };

  const exportCsv = () => {
    const head = ['seq', 'at', 'actor', 'actor_type', 'action', 'subject', 'desk', 'job', 'summary', 'prev_hash', 'hash'];
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = entries.map((e) => [e.seq, e.at, e.actor, e.actor_type, e.action, e.subject, e.desk_id, e.job_id, e.summary, e.prev_hash, e.hash].map(esc).join(','));
    const blob = new Blob(['\ufeff' + [head.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sullam-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(t(`Exported ${entries.length} entries`, `تم تصدير ${entries.length} قيدًا`));
  };

  const groups = useMemo(() => {
    const g: [string, Entry[]][] = [];
    for (const e of entries) {
      const d = localDay(e.at);
      if (!g.length || g[g.length - 1][0] !== d) g.push([d, []]);
      g[g.length - 1][1].push(e);
    }
    return g;
  }, [entries]);

  const v = verify.data;
  const deskName = (id: string | null) => (id ? tx(desks.data?.desks.find((d) => d.id === id)?.name, id) : null);

  return (
    <div className="page ledger">
      <PageHead
        title={personal ? t('Activity record', 'سجل النشاط') : t('Ledger', 'السجل')}
        sub={personal ? t('Everything Sullam and you did here, in order. Nothing in it can be changed afterwards.', 'كل ما فعلته أنت وسُلّم هنا بالترتيب، ولا يمكن تغيير شيء منه بعد ذلك.') : t('Every action by people and agents, in order, and who approved it.', 'كل إجراء قام به الأشخاص والوكلاء بالترتيب، ومن وافق عليه.')}
        actions={
          list.data?.canExport && (
            <button className="btn" onClick={exportCsv} disabled={!entries.length}>
              <Icon name="download" />
              {t('Export CSV', 'تصدير CSV')}
            </button>
          )
        }
      />

      {wholeRecord && (
      <div className={cx('ledger-chain', v && (v.ok ? 'ok' : 'broken'))}>
        <div className="ledger-chain-links" aria-hidden>
          {Array.from({ length: 5 }).map((_, i) => (
            <i key={i} style={{ animationDelay: `${i * 90}ms` }} />
          ))}
        </div>
        <div className="grow">
          <b>
            {personal
              ? !v
                ? t('Checking the record…', 'جارٍ التحقق من السجل…')
                : v.ok
                  ? t('Nothing has been changed', 'لم يتغيّر شيء فيه')
                  : t(`Changed after it was written, at entry #${v.brokenAt}`, `تغيّر بعد كتابته، عند القيد رقم ${v.brokenAt}`)
              : !v
                ? t('Checking the chain…', 'جارٍ التحقق من السلسلة…')
                : v.ok
                  ? t('Chain intact', 'السلسلة سليمة')
                  : t(`Chain broken at entry #${v.brokenAt}`, `السلسلة مكسورة عند القيد رقم ${v.brokenAt}`)}
          </b>
          {v && (
            <div className="tiny muted">
              {t(`${num(v.checked)} entries checked`, `تم التحقق من ${num(v.checked)} قيدًا`)}
              {v.head && (
                <>
                  {' · '}
                  {t('latest fingerprint', 'أحدث بصمة')} <span className="mono">{v.head.slice(0, 16)}…</span>
                </>
              )}
            </div>
          )}
        </div>
        <button className="btn sm" onClick={recheck} disabled={verifying}>
          {verifying ? <Spinner /> : <Icon name="shield-check" />}
          {t('Check again', 'تحقق مجددًا')}
        </button>
      </div>
      )}

      {list.data?.scope === 'mine' && (
        <div className="ledger-scope small">
          <Icon name="eye" size={14} />
          {t('You see your own actions and the work done for you. Auditors and admins see the whole ledger.', 'ترى إجراءاتك والعمل المنجز لصالحك فقط. يطّلع المدققون والمسؤولون على السجل كاملًا.')}
        </div>
      )}

      <div className="ledger-filters">
        <div className="ledger-search">
          <Icon name="search" size={15} />
          <input
            className="input"
            value={q}
            aria-label={personal ? t('Search the record', 'البحث في السجل') : t('Search the ledger', 'البحث في السجل')}
            placeholder={t('Search summaries and subjects', 'ابحث في الملخصات والموضوعات')}
            onChange={(e) => setQ(e.target.value)}
            onBlur={() => setQuery('q', q.trim() || null)}
          />
        </div>
        <select className="select" value={action} onChange={(e) => setQuery('type', e.target.value || null)} aria-label={t('Type', 'النوع')}>
          {TYPES.filter((x) => !personal || !x.team).map((x) => (
            <option key={x.id} value={x.id}>
              {personal && x.solo ? t(x.solo[0], x.solo[1]) : t(x.en, x.ar)}
            </option>
          ))}
        </select>
        {(desks.data?.desks.length || 0) > 0 && (
          <select className="select" value={deskId} onChange={(e) => setQuery('desk', e.target.value || null)} aria-label={t('Desk', 'المكتب')}>
            <option value="">{t('All desks', 'كل المكاتب')}</option>
            {desks.data!.desks.map((d) => (
              <option key={d.id} value={d.id}>
                {tx(d.name)}
              </option>
            ))}
          </select>
        )}
      </div>

      {list.error && !list.data ? (
        <LoadError error={list.error} onRetry={list.reload} />
      ) : list.loading && !list.data ? (
        <Loading lines={8} />
      ) : !entries.length ? (
        <div className="card">
          <Empty icon="scroll-text" title={t('No entries match this search', 'لا توجد قيود تطابق هذا البحث')} />
        </div>
      ) : (
        groups.map(([day, rows]) => (
          <section key={day} className="ledger-day">
            <div className="caps ledger-day-head">{date(`${day}T12:00:00`, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
            <ol className="ledger-list">
              {rows.map((e) => {
                const who = lang === 'ar' ? e.actor_name_ar || e.actor_name : e.actor_name;
                const isOpen = open === e.seq;
                return (
                  <li key={e.seq} className={cx('ledger-row', isOpen && 'open', fresh.has(e.seq) && 'fresh')}>
                    <button className="ledger-line" onClick={() => setOpen(isOpen ? null : e.seq)} aria-expanded={isOpen}>
                      <span className="ledger-seq mono">#{e.seq}</span>
                      <span className="ledger-actor" title={who || e.actor}>
                        {e.actor_type === 'agent' ? (
                          <span className="ledger-agent">
                            <Mark size={12} />
                          </span>
                        ) : e.actor_type === 'system' ? (
                          <span className="ledger-system">
                            <Icon name="server" size={12} />
                          </span>
                        ) : (
                          <Avatar name={e.actor_name || e.actor} id={e.actor} size="sm" />
                        )}
                      </span>
                      <span className="ledger-main">
                        <span className="ledger-summary" dir="auto">
                          {showHidden(e.summary)}
                          {e.withheld && (
                            <>
                              {' '}
                              <Cls c={e.data?.dataClass} always />
                            </>
                          )}
                          {e.job_title && (
                            <>
                              {' · '}
                              <bdi className="ledger-job">{showHidden(e.job_title)}</bdi>
                            </>
                          )}
                        </span>
                        <span className="ledger-meta">
                          <Badge tone={toneOf(e.action) as any} className="ledger-action" title={e.action}>
                            {tx(actionLabel(e.action))}
                          </Badge>
                          {e.actor_type === 'agent' && <span>{who ? t(`Sullam for ${who}`, `سُلّم لصالح ${who}`) : t('Sullam', 'سُلّم')}</span>}
                          {e.actor_type === 'user' && who && <span>{who}</span>}
                          {e.desk_id && (
                            <span>
                              <Icon name="briefcase-business" size={11} /> {deskName(e.desk_id)}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="ledger-time tiny muted">{date(e.at, { hour: '2-digit', minute: '2-digit' })}</span>
                      <Icon name={isOpen ? 'chevron-up' : 'chevron-down'} size={14} className="muted" />
                    </button>
                    {isOpen && (
                      <div className="ledger-detail">
                        <dl className="kv">
                          <dt>{t('When', 'الوقت')}</dt>
                          <dd className="mono">{e.at}</dd>
                          <dt>{t('Action', 'الإجراء')}</dt>
                          <dd className="mono">{e.action}</dd>
                          <dt>{t('Actor', 'المنفّذ')}</dt>
                          <dd>
                            {who || e.actor} <span className="muted">({e.actor_type})</span>
                          </dd>
                          {e.subject && (
                            <>
                              <dt>{t('Subject', 'الموضوع')}</dt>
                              <dd className="mono">{e.subject}</dd>
                            </>
                          )}
                          <dt>{t('Fingerprint', 'البصمة')}</dt>
                          <dd className="mono ledger-hash">{e.hash}</dd>
                          <dt>{t('Previous', 'السابقة')}</dt>
                          <dd className="mono ledger-hash muted">{e.prev_hash}</dd>
                        </dl>
                        {e.withheld && (
                          <p className="muted small">
                            {t(
                              'What this entry names is above your clearance, so only its kind and class are shown. Someone cleared to it sees it in full.',
                              'ما يذكره هذا القيد فوق مستوى اطلاعك، فلا يظهر إلا نوعه وتصنيفه. ويراه كاملًا من يغطي اطلاعه تصنيفه.',
                            )}
                          </p>
                        )}
                        {e.data && Object.keys(e.data).length > 0 && !e.withheld && (
                          <Details data={e.data} />
                        )}
                        <div className="row wrap">
                          {e.job_id && (
                            <button className="btn sm" onClick={() => openJob(e.job_id)}>
                              <Icon name="activity" />
                              {t('Open the job', 'فتح المهمة')}
                            </button>
                          )}
                          <CopyButton icon text={JSON.stringify(e, null, 2)} label={t('Copy entry', 'نسخ القيد')} />
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))
      )}
      {entries.length >= 100 && more && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="btn" onClick={loadOlder} disabled={loadingMore}>
            {loadingMore ? <Spinner /> : <Icon name="arrow-down" />}
            {t('Load older entries', 'تحميل قيود أقدم')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * What an entry recorded, as plain rows instead of raw JSON. The names come from the code, so they are
 * spaced into words; a value that is itself a list or a group stays as written. "Copy entry" still
 * gives the exact record.
 */
function Details({ data }: { data: Record<string, unknown> }) {
  const { t } = useI18n();
  const label = (k: string) => {
    const s = k
      .replace(/_/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase();
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  const nested = (v: unknown) => typeof v === 'object' && v !== null;
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'boolean' ? (v ? t('Yes', 'نعم') : t('No', 'لا')) : nested(v) ? JSON.stringify(v) : String(v));
  return (
    <dl className="kv ledger-details">
      {Object.entries(data).map(([k, v]) => (
        <Fragment key={k}>
          <dt>{label(k)}</dt>
          <dd className={nested(v) ? 'mono small' : undefined} dir="auto">
            {show(v)}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
