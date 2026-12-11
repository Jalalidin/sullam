// Settings → Incidents (issue 287): when personal data may have leaked, or something else went wrong that a regulator
// or the organisation must hear about. An incident holds the time the organisation became aware, the rule its
// notice is made under and the deadline that follows, an owner and a second person who may read incidents (both reminded at 50, 80 and
// 100 percent of the clock), SDAIA's three stages as a checklist, the facts for the notice and a template filled
// from them in both languages, a scoping helper (counts and ids, never what anyone wrote), and the evidence file.
// Every step is kept in the activity record; this page shows those lines as the incident's timeline.
// Administrators and security administrators act here; auditors read. Sullam files nothing with a regulator.
import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { actionLabel } from '../../lib/ledger-labels.ts';
import { Link, navigate, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Badge, CopyButton, Empty, ErrorNote, Icon, Loading, Meter, RelTime, Seg, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { CLASS_TEXT, Callout, CardHead, Head, personName, useLive } from './shared.tsx';

type Bi = { en: string; ar: string };
type Person = { id: string; name: string; name_ar?: string };
type ClockState = 'running' | 'half' | 'late' | 'overdue' | 'closed';
interface Clock {
  deadlineAt: string;
  hours: number;
  pct: number;
  leftMs: number;
  overdue: boolean;
  state: ClockState;
  closedLate: boolean;
}
interface Regime {
  id: string;
  hours: number;
  name?: string;
}
interface Check {
  done: boolean;
  by: string;
  byName: string;
  at: string;
}
interface Scope {
  at: string;
  by: string;
  filter: { connectionId: string | null; connection: string | null; connectorId: string | null; connector: string | null; userId: string | null; from: string; to: string };
  counts: { people: number; conversations: number; jobs: number; answers: number; records: number; calls: number };
  people: { id: string; name: string | null; name_ar: string | null; from: string[] }[];
  conversations: { id: string; userId: string | null; jobs: number; answers: number; first: string; last: string }[];
  dataClasses: Record<string, number>;
  models: { model: string; kind: string; jobs: number; answers: number }[];
  usage: { day: string; userId: string; model: string; requests: number }[];
  records: string[];
  truncated: boolean;
  notes: Bi[];
}
interface Incident {
  id: string;
  ref: string;
  title: string;
  kind: string;
  status: 'open' | 'closed';
  awareAt: string;
  regime: Regime;
  deadlineAt: string;
  owner: Person | null;
  second: Person | null;
  /** Whether the owner may still act on incidents, and the second person still read them. */
  access: { ownerCanAct: boolean; secondCanRead: boolean };
  supplier: { who: string; when: string; what: string } | null;
  notice: Record<string, string>;
  checklist: Record<string, Check>;
  reminders: { id: string; userId: string; pct: number; dueAt: string; status: string; failed?: 'full' | 'error'; person: Person | null }[];
  scoping: Scope[];
  createdBy: Person | null;
  createdAt: string;
  closedAt: string | null;
  closedBy: Person | null;
  clock: Clock;
}
interface Meta {
  kinds: Record<string, Bi>;
  regimes: Record<string, { name: Bi; rule: Bi; hours: number | null; ask: Bi | null }>;
  counsel: Bi;
  stages: { id: string; name: Bi; items: { id: string; text: Bi }[] }[];
  closeNeeds: string;
  noticeFields: { id: string; label: Bi }[];
  remindAt: number[];
  people: { id: string; name: string; name_ar: string | null; canOwn: boolean; canRead: boolean }[];
  connections: { id: string; name: string; kind: string; personal: boolean; enabled: boolean }[];
  connectors: { id: string; name: Bi }[];
  canManage: boolean;
}
interface ListView {
  incidents: Incident[];
  meta: Meta;
}
interface Detail {
  incident: Incident;
  timeline: { seq: number; at: string; actor: string; actorName: string | null; action: string; summary: string; data: any }[];
  template: Bi;
  meta: Meta;
}
interface EvidenceCheck {
  ok: boolean;
  incident: string | null;
  head: { seq: number; hash: string } | null;
  lines: number;
  problems: Bi[];
}

const LIVE = ['incidents.changed'];

/** A time for a datetime-local box, in this computer's clock, and back. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : '');
const dayOfIso = (iso: string) => toLocal(iso).slice(0, 10);

function useClockText() {
  const { t, duration } = useI18n();
  return (c: Clock) =>
    c.state === 'closed'
      ? c.closedLate
        ? t('Closed after the deadline', 'أُغلقت بعد انتهاء المهلة')
        : t('Closed', 'مغلقة')
      : c.overdue
        ? t(`Overdue by ${duration(-c.leftMs)}`, `متأخرة ${duration(-c.leftMs)}`)
        : t(`${duration(c.leftMs)} left`, `بقي ${duration(c.leftMs)}`);
}
const clockTone = (c: Clock): 'danger' | 'attention' | 'outline' | 'info' => (c.state === 'overdue' ? 'danger' : c.state === 'late' || c.state === 'half' ? 'attention' : c.state === 'closed' ? 'outline' : 'info');

export function Incidents({ route }: { route: Route }) {
  const id = route.query.get('id');
  return id ? <IncidentPage id={id} /> : <IncidentList />;
}

// ---- the list --------------------------------------------------------------------------------------------------------

function IncidentList() {
  const { t, tx, lang, dateTime } = useI18n();
  const v = useApi<ListView>('admin/incidents');
  useLive(LIVE, () => v.reload(true));
  const [opening, setOpening] = useState(false);
  const clockText = useClockText();
  const d = v.data;
  return (
    <div className="admin-stack">
      <Head
        id="incidents"
        actions={
          d?.meta.canManage && !opening ? (
            <button className="btn primary" onClick={() => setOpening(true)}>
              <Icon name="plus" />
              {t('Open an incident', 'فتح حادثة')}
            </button>
          ) : undefined
        }
      />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={4} />
          </div>
        )
      ) : (
        <>
          {!d.meta.canManage && (
            <Callout icon="eye">{t('You can read incidents here. Administrators and security administrators open and handle them.', 'يمكنكم الاطلاع على الحوادث هنا. ويفتحها ويعالجها مسؤولو المنصة ومسؤولو الأمن.')}</Callout>
          )}
          {opening && <OpenForm meta={d.meta} onCancel={() => setOpening(false)} />}
          <section className="card">
            <CardHead icon="siren" title={t('Incidents', 'الحوادث')} sub={t('Open ones first. Sullam files nothing with a regulator: it keeps the clock and the record.', 'المفتوحة أولًا. لا يرفع سُلّم شيئًا إلى أي جهة رقابية: بل يحسب المهلة ويحفظ السجل.')} />
            {d.incidents.length === 0 ? (
              <Empty icon="shield-check" title={t('No incidents', 'لا توجد حوادث')}>
                {t('When something may have leaked, open an incident here as soon as you know. The clock starts from the time you became aware.', 'إذا احتمل تسرّب شيء، افتحوا حادثة هنا فور علمكم. تبدأ المهلة من وقت العلم.')}
              </Empty>
            ) : (
              <div className="scroll-x">
                <table className="table admin-table">
                  <thead>
                    <tr>
                      <th>{t('Incident', 'الحادثة')}</th>
                      <th>{t('Deadline', 'المهلة')}</th>
                      <th>{t('Owner', 'المسؤول')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.incidents.map((i) => (
                      <tr key={i.id} className={cx('clickable', i.status === 'closed' && 'off')} onClick={() => navigate(`/settings/incidents?id=${encodeURIComponent(i.id)}`)}>
                        <td>
                          <div className="col gap-4">
                            <Link to={`/settings/incidents?id=${encodeURIComponent(i.id)}`} onClick={(e) => e.stopPropagation()}>
                              <b>
                                <bdi>{i.title}</bdi>
                              </b>
                            </Link>
                            <span className="small muted">
                              <bdi className="mono">{i.ref}</bdi> · {tx(d.meta.kinds[i.kind] || { en: i.kind, ar: i.kind })}
                            </span>
                          </div>
                        </td>
                        <td className="small">
                          <div className="col gap-4">
                            <Badge tone={clockTone(i.clock)}>{clockText(i.clock)}</Badge>
                            <span className="muted">{dateTime(i.deadlineAt)}</span>
                          </div>
                        </td>
                        <td className="small">
                          <bdi>{personName(lang, i.owner || undefined)}</bdi>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function OpenForm({ meta, onCancel }: { meta: Meta; onCancel: () => void }) {
  const { t, tx, lang, num } = useI18n();
  const owners = meta.people.filter((p) => p.canOwn);
  const [form, setForm] = useState({
    title: '',
    kind: 'personal_data',
    awareAt: toLocal(new Date().toISOString()),
    regime: 'sa_pdpl',
    hours: '72',
    regimeName: '',
    owner: owners[0]?.id || '',
    second: '',
    who: '',
    when: '',
    what: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const reg = meta.regimes[form.regime];
  const supplier = form.kind === 'supplier';

  const open = async () => {
    setBusy(true);
    try {
      const r = await api<Detail>('admin/incidents', {
        body: {
          title: form.title,
          kind: form.kind,
          awareAt: fromLocal(form.awareAt) || undefined,
          regime: { id: form.regime, hours: form.hours, name: form.regimeName },
          owner: form.owner,
          second: form.second,
          supplier: supplier ? { who: form.who, when: fromLocal(form.when), what: form.what } : undefined,
        },
      });
      toast(t(`Incident ${r.incident.ref} opened. The owner and the second person have been told.`, `فُتحت الحادثة ${r.incident.ref}. وأُبلغ المسؤول عنها والشخص الثاني.`), { tone: 'ok' });
      navigate(`/settings/incidents?id=${encodeURIComponent(r.incident.id)}`);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <CardHead icon="siren" tone="attention" title={t('Open an incident', 'فتح حادثة')} sub={t('The clock starts from the time the organisation became aware, not from now.', 'تبدأ المهلة من وقت علم الجهة، لا من الآن.')} />
      <div className="card-body col gap-16">
        <div className="admin-form">
          <label className="field span2">
            <span className="label">{t('What happened, in a few words', 'ما حدث، في كلمات قليلة')}</span>
            <input className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} />
          </label>
          <label className="field">
            <span className="label">{t('Kind', 'النوع')}</span>
            <select
              className="select"
              value={form.kind}
              onChange={(e) => {
                const v = e.target.value;
                // A supplier's notice starts the clock when it arrived, so the awareness time starts empty; any other
                // kind needs one, so it comes back as now if it was emptied.
                set({ kind: v, ...(v === 'supplier' ? { awareAt: '' } : form.awareAt ? {} : { awareAt: toLocal(new Date().toISOString()) }) });
              }}
            >
              {Object.entries(meta.kinds).map(([id, k]) => (
                <option key={id} value={id}>
                  {tx(k)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">{t('When the organisation became aware', 'وقت علم الجهة')}</span>
            <input className="input" type="datetime-local" value={form.awareAt} onChange={(e) => set({ awareAt: e.target.value })} />
            {supplier && <span className="hint">{t('Leave it empty to start the clock when the supplier told you.', 'اتركوه فارغًا لتبدأ المهلة من وقت إبلاغ المورّد.')}</span>}
          </label>
          {supplier && (
            <>
              <label className="field">
                <span className="label">{t('Who told you', 'من أبلغكم')}</span>
                <input className="input" value={form.who} onChange={(e) => set({ who: e.target.value })} maxLength={200} />
              </label>
              <label className="field">
                <span className="label">{t('When they told you', 'متى أبلغوكم')}</span>
                <input className="input" type="datetime-local" value={form.when} onChange={(e) => set({ when: e.target.value })} />
              </label>
              <label className="field span2">
                <span className="label">{t('What they said', 'ماذا قالوا')}</span>
                <textarea className="textarea" value={form.what} onChange={(e) => set({ what: e.target.value })} maxLength={4000} />
              </label>
            </>
          )}
          <label className="field">
            <span className="label">{t('The rule the notice is made under', 'القاعدة التي يُقدَّم الإشعار بموجبها')}</span>
            <select className="select" value={form.regime} onChange={(e) => set({ regime: e.target.value, hours: meta.regimes[e.target.value]?.hours ? String(meta.regimes[e.target.value].hours) : '' })}>
              {Object.entries(meta.regimes).map(([id, r]) => (
                <option key={id} value={id}>
                  {tx(r.name)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">{reg?.ask ? tx(reg.ask) : t('Deadline, in hours', 'المهلة، بالساعات')}</span>
            <input className="input" type="number" min={1} max={8784} inputMode="decimal" value={form.hours} onChange={(e) => set({ hours: e.target.value })} />
          </label>
          {form.regime === 'other' && (
            <label className="field span2">
              <span className="label">{t('Name of the rule', 'اسم القاعدة')}</span>
              <input className="input" value={form.regimeName} onChange={(e) => set({ regimeName: e.target.value })} maxLength={120} />
            </label>
          )}
          {reg && <p className="small muted span2">{tx(reg.rule)}</p>}
          <label className="field">
            <span className="label">{t('Owner', 'المسؤول عن الحادثة')}</span>
            <select className="select" value={form.owner} onChange={(e) => set({ owner: e.target.value })}>
              {owners.map((p) => (
                <option key={p.id} value={p.id}>
                  {personName(lang, p as any)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">{t('Second person', 'الشخص الثاني')}</span>
            <select className="select" value={form.second} onChange={(e) => set({ second: e.target.value })}>
              <option value="">{t('Choose someone', 'اختاروا شخصًا')}</option>
              {meta.people
                .filter((p) => p.id !== form.owner && p.canRead)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(lang, p as any)}
                  </option>
                ))}
            </select>
            <span className="hint">
              {t(
                `Someone who may read incidents. Both are reminded at ${meta.remindAt.join(', ')} percent of the clock.`,
                `شخص يجوز له الاطلاع على الحوادث. يُذكَّر كلاهما عند ${meta.remindAt.map((n) => num(n)).join('، ')} بالمئة من المهلة.`,
              )}
            </span>
          </label>
        </div>
        <Callout tone="attention" icon="scale">
          {tx(meta.counsel)}
        </Callout>
      </div>
      <div className="card-foot">
        <span className="grow" />
        <button className="btn ghost" onClick={onCancel} disabled={busy}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={open} disabled={busy || !form.owner || !form.second}>
          {busy ? <Spinner /> : <Icon name="siren" />}
          {t('Open the incident', 'فتح الحادثة')}
        </button>
      </div>
    </section>
  );
}

// ---- one incident ----------------------------------------------------------------------------------------------------

function IncidentPage({ id }: { id: string }) {
  const { t } = useI18n();
  const v = useApi<Detail>(`admin/incidents/${encodeURIComponent(id)}`, [id]);
  useLive(LIVE, () => v.reload(true));
  const d = v.data;
  const manage = !!d?.meta.canManage && d.incident.status === 'open';
  const send = async (path: string, body: any, method = 'POST') => {
    const r = await api<Detail>(`admin/incidents/${encodeURIComponent(id)}${path}`, { method, body });
    v.setData(r);
    return r;
  };
  return (
    <div className="admin-stack">
      <Head
        id="incidents"
        actions={
          <Link to="/settings/incidents" className="btn ghost">
            <Icon name="arrow-left" />
            {t('All incidents', 'كل الحوادث')}
          </Link>
        }
      />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={6} />
          </div>
        )
      ) : (
        <>
          <ClockCard d={d} manage={manage} send={send} />
          {d.incident.status === 'open' && <Controls />}
          <Checklist d={d} manage={manage} send={send} />
          <NoticeCard d={d} manage={manage} send={send} />
          <Scoping d={d} manage={manage} onDone={(r) => v.setData(r)} />
          <Timeline d={d} manage={manage} send={send} />
          <Evidence d={d} />
          {d.incident.status === 'open' && d.meta.canManage && <CloseCard d={d} send={send} />}
        </>
      )}
    </div>
  );
}

type Send = (path: string, body: any, method?: string) => Promise<Detail>;

function ClockCard({ d, manage, send }: { d: Detail; manage: boolean; send: Send }) {
  const { t, tx, lang, num, dateTime } = useI18n();
  const inc = d.incident;
  const c = inc.clock;
  const clockText = useClockText();
  const reg = d.meta.regimes[inc.regime.id];
  const [edit, setEdit] = useState<null | 'aware' | 'details'>(null);
  const [busy, setBusy] = useState(false);
  const isOpen = inc.status === 'open';
  // One line for each person whose reminders could not all be set.
  const failed = [...new Map(inc.reminders.filter((r) => r.status === 'failed').map((r) => [r.userId, r])).values()];
  const remindAgain = async () => {
    setBusy(true);
    try {
      const r = await send('/reminders', {});
      if (r.incident.reminders.some((x) => x.status === 'failed')) toast(t('Some reminders still could not be set.', 'ما زالت بعض التذكيرات لم تُضبط.'), { tone: 'danger' });
      else toast(t('The reminders are set.', 'ضُبطت التذكيرات.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead
        icon={c.overdue ? 'clock-alert' : 'timer'}
        tone={c.state === 'overdue' ? 'danger' : c.state === 'late' || c.state === 'half' ? 'attention' : undefined}
        title={<bdi>{inc.title}</bdi>}
        sub={
          <>
            <bdi className="mono">{inc.ref}</bdi> · {tx(d.meta.kinds[inc.kind] || { en: inc.kind, ar: inc.kind })} ·{' '}
            {inc.status === 'closed' ? t(`closed ${dateTime(inc.closedAt)}`, `أُغلقت ${dateTime(inc.closedAt)}`) : t('open', 'مفتوحة')}
          </>
        }
        extra={<Badge tone={clockTone(c)}>{clockText(c)}</Badge>}
      />
      <div className="card-body col gap-12">
        <Meter value={Math.min(c.pct, 100)} max={100} tone={c.pct >= 50 ? 'attention' : undefined} label={t(`${c.pct} percent of the clock has passed`, `مضى ${num(c.pct)} بالمئة من المهلة`)} />
        <dl className="admin-incident-facts">
          <dt>{t('Became aware', 'وقت العلم')}</dt>
          <dd>{dateTime(inc.awareAt)}</dd>
          <dt>{t('Notice due', 'آخر موعد للإشعار')}</dt>
          <dd>
            {dateTime(inc.deadlineAt)} ({t(`${inc.regime.hours} hours`, `${num(inc.regime.hours)} ساعة`)})
          </dd>
          <dt>{t('Rule', 'القاعدة')}</dt>
          <dd>
            {reg ? tx(reg.name) : inc.regime.id}
            {inc.regime.name && (
              <>
                {' '}
                (<bdi>{inc.regime.name}</bdi>)
              </>
            )}
          </dd>
          <dt>{t('Owner', 'المسؤول')}</dt>
          <dd>
            <bdi>{personName(lang, inc.owner || undefined)}</bdi>
          </dd>
          <dt>{t('Second person', 'الشخص الثاني')}</dt>
          <dd>
            <bdi>{personName(lang, inc.second || undefined)}</bdi>
          </dd>
          {inc.supplier && (
            <>
              <dt>{t('Supplier’s notice', 'إشعار المورّد')}</dt>
              <dd>
                <bdi>{inc.supplier.who}</bdi>, {dateTime(inc.supplier.when)}: <bdi>{inc.supplier.what}</bdi>
              </dd>
            </>
          )}
        </dl>
        {isOpen && !inc.access.ownerCanAct && (
          <Callout tone="attention" icon="user-round">
            {t('The owner, ', 'المسؤول عن الحادثة، ')}
            <bdi>{personName(lang, inc.owner || undefined)}</bdi>
            {t(', can no longer act on incidents. Choose another owner under Change details.', '، لم يعد يستطيع التصرف في الحوادث. اختاروا مسؤولًا آخر من «تعديل التفاصيل».')}
          </Callout>
        )}
        {isOpen && !inc.access.secondCanRead && (
          <Callout tone="attention" icon="bell-off">
            {t('The second person, ', 'الشخص الثاني، ')}
            <bdi>{personName(lang, inc.second || undefined)}</bdi>
            {t(
              ', can no longer read incidents, so they are sent no more reminders about this one. Choose another second person under Change details.',
              '، لم يعد يستطيع الاطلاع على الحوادث، لذلك لن تصله تذكيرات أخرى بشأن هذه الحادثة. اختاروا شخصًا ثانيًا آخر من «تعديل التفاصيل».',
            )}
          </Callout>
        )}
        {isOpen && failed.length > 0 && (
          <Callout
            tone="danger"
            title={t('Some reminders could not be set', 'تعذّر ضبط بعض التذكيرات')}
            action={
              manage && (
                <button className="btn sm" onClick={remindAgain} disabled={busy}>
                  {busy ? <Spinner /> : <Icon name="refresh-cw" />}
                  {t('Set them again', 'ضبطها من جديد')}
                </button>
              )
            }
          >
            <ul className="admin-incident-list">
              {failed.map((r) => (
                <li key={r.userId}>
                  {t('The reminder for ', 'تعذّر ضبط التذكير لـ')}
                  <bdi>{personName(lang, r.person || undefined)}</bdi>
                  {t(' could not be set. ', '. ')}
                  {r.failed === 'full'
                    ? t('They already have the most reminders waiting; once they mark some done, set them again.', 'لديه العدد الأقصى من التذكيرات المنتظرة؛ وبعد أن يعلّم بعضها منجزًا، اضبطوها من جديد.')
                    : t('Set them again, or choose another person.', 'اضبطوها من جديد، أو اختاروا شخصًا آخر.')}
                </li>
              ))}
            </ul>
          </Callout>
        )}
        {reg && <p className="small muted">{tx(reg.rule)}</p>}
        <p className="small muted">{tx(d.meta.counsel)}</p>
        {inc.reminders.length > 0 && (
          <div className="col gap-4">
            <span className="caps">{t('Reminders', 'التذكيرات')}</span>
            <ul className="admin-incident-list small">
              {inc.reminders.map((r) => (
                <li key={r.id || `${r.userId}:${r.pct}`}>
                  <Icon name={r.status === 'sent' || r.status === 'done' ? 'circle-check' : r.status === 'cancelled' ? 'circle-x' : r.status === 'failed' ? 'circle-alert' : 'clock'} size={13} />{' '}
                  <bdi>{personName(lang, r.person || undefined)}</bdi> · {r.pct >= 100 ? t('when overdue', 'عند التأخر') : t(`at ${r.pct} percent`, `عند ${num(r.pct)} بالمئة`)} · {dateTime(r.dueAt)} ·{' '}
                  {r.status === 'sent' || r.status === 'done'
                    ? t('sent', 'أُرسل')
                    : r.status === 'cancelled'
                      ? t('not sent', 'لم يُرسل')
                      : r.status === 'failed'
                        ? t('could not be set', 'تعذّر ضبطه')
                        : t('waiting', 'بالانتظار')}
                </li>
              ))}
            </ul>
            <span className="hint">{t('A reminder waits for the person’s quiet hours to end, as their other reminders do.', 'ينتظر التذكير انتهاء ساعات الهدوء لدى الشخص، كسائر تذكيراته.')}</span>
          </div>
        )}
        {edit === 'aware' && <AwareForm inc={inc} onDone={() => setEdit(null)} send={send} />}
        {edit === 'details' && <DetailsForm d={d} onDone={() => setEdit(null)} send={send} />}
      </div>
      {manage && !edit && (
        <div className="card-foot">
          <button className="btn ghost" onClick={() => setEdit('aware')}>
            <Icon name="history" />
            {t('Change the time you became aware', 'تغيير وقت العلم')}
          </button>
          <button className="btn ghost" onClick={() => setEdit('details')}>
            <Icon name="pencil" />
            {t('Change details', 'تعديل التفاصيل')}
          </button>
        </div>
      )}
    </section>
  );
}

function AwareForm({ inc, onDone, send }: { inc: Incident; onDone: () => void; send: Send }) {
  const { t } = useI18n();
  const [awareAt, setAwareAt] = useState(toLocal(inc.awareAt));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await send('/aware', { awareAt: fromLocal(awareAt), reason });
      toast(t('Changed. The deadline and the reminders follow it.', 'تم التغيير. وتتبعه المهلة والتذكيرات.'), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-form">
      <label className="field">
        <span className="label">{t('When the organisation became aware', 'وقت علم الجهة')}</span>
        <input className="input" type="datetime-local" value={awareAt} onChange={(e) => setAwareAt(e.target.value)} />
      </label>
      <label className="field">
        <span className="label">{t('Why it changes', 'سبب التغيير')}</span>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <span className="hint">{t('Needed. It moves the deadline, so the reason is kept in the timeline.', 'مطلوب. فهو يغيّر المهلة، لذلك يُحفظ السبب في التسلسل الزمني.')}</span>
      </label>
      <div className="row span2">
        <span className="grow" />
        <button className="btn ghost" onClick={onDone} disabled={busy}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={busy || !reason.trim() || !awareAt}>
          {busy && <Spinner />}
          {t('Change it', 'تغييره')}
        </button>
      </div>
    </div>
  );
}

function DetailsForm({ d, onDone, send }: { d: Detail; onDone: () => void; send: Send }) {
  const { t, tx, lang } = useI18n();
  const inc = d.incident;
  // Someone who may no longer be owner or second person is not offered again: the box asks for someone else.
  const [form, setForm] = useState({ title: inc.title, owner: inc.access.ownerCanAct ? inc.owner?.id || '' : '', second: inc.access.secondCanRead ? inc.second?.id || '' : '', regime: inc.regime.id, hours: String(inc.regime.hours), name: inc.regime.name || '' });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const reg = d.meta.regimes[form.regime];
  const save = async () => {
    setBusy(true);
    try {
      // With no second person chosen yet, the current one stays, so the other details can still be saved.
      await send('', { title: form.title, owner: form.owner, second: form.second || undefined, regime: { id: form.regime, hours: form.hours, name: form.name } }, 'PATCH');
      toast(t('Saved.', 'حُفظ.'), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-form">
      <label className="field span2">
        <span className="label">{t('Title', 'العنوان')}</span>
        <input className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} />
      </label>
      <label className="field">
        <span className="label">{t('Rule', 'القاعدة')}</span>
        <select className="select" value={form.regime} onChange={(e) => set({ regime: e.target.value, hours: d.meta.regimes[e.target.value]?.hours ? String(d.meta.regimes[e.target.value].hours) : '' })}>
          {Object.entries(d.meta.regimes).map(([id, r]) => (
            <option key={id} value={id}>
              {tx(r.name)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="label">{reg?.ask ? tx(reg.ask) : t('Deadline, in hours', 'المهلة، بالساعات')}</span>
        <input className="input" type="number" min={1} max={8784} inputMode="decimal" value={form.hours} onChange={(e) => set({ hours: e.target.value })} />
      </label>
      {form.regime === 'other' && (
        <label className="field span2">
          <span className="label">{t('Name of the rule', 'اسم القاعدة')}</span>
          <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} />
        </label>
      )}
      <label className="field">
        <span className="label">{t('Owner', 'المسؤول عن الحادثة')}</span>
        <select className="select" value={form.owner} onChange={(e) => set({ owner: e.target.value })}>
          {!form.owner && <option value="">{t('Choose someone', 'اختاروا شخصًا')}</option>}
          {d.meta.people
            .filter((p) => p.canOwn)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {personName(lang, p as any)}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        <span className="label">{t('Second person', 'الشخص الثاني')}</span>
        <select className="select" value={form.second} onChange={(e) => set({ second: e.target.value })}>
          {!form.second && <option value="">{t('Choose someone', 'اختاروا شخصًا')}</option>}
          {d.meta.people
            .filter((p) => p.id !== form.owner && p.canRead)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {personName(lang, p as any)}
              </option>
            ))}
        </select>
      </label>
      <div className="row span2">
        <span className="grow" />
        <button className="btn ghost" onClick={onDone} disabled={busy}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={busy || !form.title.trim() || !form.owner}>
          {busy && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}

/**
 * The existing controls, one click away: only those this person may open (the emergency stop needs its own
 * permission, models theirs, connected systems an administrator), and none at all for a reader such as an auditor.
 * What the evidence file takes from them is listed in CONTROL_ACTIONS (server/admin/incidents.ts).
 */
function Controls() {
  const { t } = useI18n();
  const { can } = useSession();
  const links = [
    can('emergency') && (
      <Link key="emergency" to="/settings/emergency" className="btn">
        <Icon name="octagon-x" />
        {t('Emergency stop', 'الإيقاف الطارئ')}
      </Link>
    ),
    can('models') && (
      <Link key="models" to="/settings/models" className="btn">
        <Icon name="plug-zap" />
        {t('Turn a model connection off', 'إيقاف ارتباط نموذج')}
      </Link>
    ),
    can('admin') && (
      <Link key="systems" to="/settings/systems" className="btn">
        <Icon name="cable" />
        {t('Remove a connected system', 'إزالة نظام مرتبط')}
      </Link>
    ),
  ].filter(Boolean);
  if (!links.length) return null;
  return (
    <section className="card">
      <CardHead
        icon="shield-alert"
        title={t('Contain it', 'احتواء الحادثة')}
        sub={t(
          'These open the controls Sullam already has. Using the emergency stop, and changes there to model connections, model names, what people can choose and connected systems from the time you became aware, are kept in the activity record and go into the evidence file.',
          'تفتح هذه الروابط الضوابط الموجودة في سُلّم. واستخدام الإيقاف الطارئ، وما يُغيَّر هناك في ارتباطات النماذج وأسماء النماذج وما يمكن للأشخاص اختياره والأنظمة المرتبطة منذ وقت العلم، يُحفظ في سجل النشاط ويدخل في ملف الأدلة.',
        )}
      />
      <div className="card-body row wrap gap-12">{links}</div>
    </section>
  );
}

function Checklist({ d, manage, send }: { d: Detail; manage: boolean; send: Send }) {
  const { t, tx, dateTime } = useI18n();
  const [busy, setBusy] = useState('');
  const flip = async (item: string, done: boolean) => {
    setBusy(item);
    try {
      await send('/checklist', { item, done });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="card">
      <CardHead icon="list-checks" title={t('Checklist', 'قائمة التحقق')} sub={t('SDAIA’s three stages: notice, containment and documentation. Closing needs the documentation step.', 'مراحل سدايا الثلاث: الإبلاغ والاحتواء والتوثيق. ويتطلب الإغلاق خطوة التوثيق.')} />
      <div className="card-body col gap-16">
        {d.meta.stages.map((s) => (
          <fieldset key={s.id} className="admin-incident-stage">
            <legend className="caps">{tx(s.name)}</legend>
            {s.items.map((i) => {
              const c = d.incident.checklist[i.id];
              return (
                <label key={i.id} className="row top gap-12">
                  <input type="checkbox" checked={!!c?.done} disabled={!manage || busy === i.id} onChange={(e) => flip(i.id, e.target.checked)} />
                  <span className="col gap-4 grow">
                    <span>
                      {tx(i.text)}
                      {i.id === d.meta.closeNeeds && <Badge tone="outline">{t('Needed to close', 'لازمة للإغلاق')}</Badge>}
                    </span>
                    {c?.done && (
                      <span className="small muted">
                        <bdi>{c.byName}</bdi> · {dateTime(c.at)}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
    </section>
  );
}

function NoticeCard({ d, manage, send }: { d: Detail; manage: boolean; send: Send }) {
  const { t, tx } = useI18n();
  const [form, setForm] = useState<Record<string, string>>(d.incident.notice);
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<'en' | 'ar'>('en');
  useEffect(() => setForm(d.incident.notice), [d.incident.notice]);
  const dirty = d.meta.noticeFields.some((f) => (form[f.id] || '') !== (d.incident.notice[f.id] || ''));
  const save = async () => {
    setBusy(true);
    try {
      await send('', { notice: form }, 'PATCH');
      toast(t('Saved. The template below follows it.', 'حُفظ. ويتبعه النموذج أدناه.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead icon="file-text" title={t('The notice', 'الإشعار')} sub={t('The facts the notice is written from. The template fills itself from them; send it yourselves if it must go.', 'الوقائع التي يُكتب منها الإشعار. ويمتلئ النموذج منها تلقائيًا، وأرسلوه بأنفسكم إن لزم.')} />
      <div className="card-body col gap-12">
        <div className="admin-form">
          {d.meta.noticeFields.map((f) => (
            <label key={f.id} className="field">
              <span className="label">{tx(f.label)}</span>
              <textarea className="textarea" value={form[f.id] || ''} readOnly={!manage} onChange={(e) => setForm({ ...form, [f.id]: e.target.value })} maxLength={4000} />
            </label>
          ))}
        </div>
        <div className="row between wrap">
          <Seg
            value={lang}
            onChange={setLang}
            options={[
              { id: 'en', label: 'English' },
              { id: 'ar', label: 'العربية' },
            ]}
          />
          <CopyButton text={d.template[lang]} label={t('Copy the template', 'نسخ النموذج')} />
        </div>
        <pre className="admin-incident-template" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
          {d.template[lang]}
        </pre>
      </div>
      {manage && dirty && (
        <div className="card-foot">
          <span className="grow" />
          <button className="btn ghost" onClick={() => setForm(d.incident.notice)} disabled={busy}>
            {t('Discard', 'تجاهل')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            {busy && <Spinner />}
            {t('Save the facts', 'حفظ الوقائع')}
          </button>
        </div>
      )}
    </section>
  );
}

function Scoping({ d, manage, onDone }: { d: Detail; manage: boolean; onDone: (r: Detail) => void }) {
  const { t, tx, lang } = useI18n();
  const inc = d.incident;
  const [form, setForm] = useState({
    connectionId: '',
    connectorId: '',
    userId: '',
    from: dayOfIso(new Date(Date.parse(inc.awareAt) - 7 * 86_400_000).toISOString()),
    to: dayOfIso(inc.closedAt || new Date().toISOString()),
  });
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(0);
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const run = async () => {
    setBusy(true);
    try {
      const r = await api<Detail & { result: Scope }>(`admin/incidents/${encodeURIComponent(inc.id)}/scope`, { body: form });
      onDone(r);
      setShown(0);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const s = inc.scoping[shown];
  return (
    <section className="card">
      <CardHead icon="scan-search" title={t('Who was affected', 'من تأثّر')} sub={t('People, conversations, kinds of data and models a connection, a connected system or a person touched in a date range. Counts and ids only: never what anyone wrote.', 'الأشخاص والمحادثات وأنواع البيانات والنماذج التي تناولها ارتباط أو نظام مرتبط أو شخص خلال مدة. أعداد ومعرّفات فقط، دون أي نص كتبه أحد.')} />
      <div className="card-body col gap-16">
        {manage && (
          <div className="admin-form">
            <label className="field">
              <span className="label">{t('Model connection', 'ارتباط النموذج')}</span>
              <select className="select" value={form.connectionId} onChange={(e) => set({ connectionId: e.target.value })}>
                <option value="">{t('Any', 'أي ارتباط')}</option>
                {d.meta.connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.personal ? ` (${t('personal', 'شخصي')})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">{t('Connected system', 'النظام المرتبط')}</span>
              <select className="select" value={form.connectorId} onChange={(e) => set({ connectorId: e.target.value })}>
                <option value="">{t('Any', 'أي نظام')}</option>
                {d.meta.connectors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {tx(c.name)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">{t('Person', 'الشخص')}</span>
              <select className="select" value={form.userId} onChange={(e) => set({ userId: e.target.value })}>
                <option value="">{t('Anyone', 'أي شخص')}</option>
                {d.meta.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(lang, p as any)}
                  </option>
                ))}
              </select>
            </label>
            <div className="row gap-12">
              <label className="field grow">
                <span className="label">{t('From', 'من')}</span>
                <input className="input" type="date" value={form.from} onChange={(e) => set({ from: e.target.value })} />
              </label>
              <label className="field grow">
                <span className="label">{t('To', 'إلى')}</span>
                <input className="input" type="date" value={form.to} onChange={(e) => set({ to: e.target.value })} />
              </label>
            </div>
            <div className="row span2">
              <span className="grow" />
              <button className="btn primary" onClick={run} disabled={busy || !form.from || !form.to}>
                {busy ? <Spinner /> : <Icon name="scan-search" />}
                {t('Look', 'ابحث')}
              </button>
            </div>
          </div>
        )}
        {!s ? (
          <p className="small muted">{t('Nothing looked at yet.', 'لم يُبحث في شيء بعد.')}</p>
        ) : (
          <ScopeResult s={s} />
        )}
        {inc.scoping.length > 1 && (
          <div className="row wrap gap-4">
            <span className="small muted">{t('Earlier looks:', 'عمليات بحث سابقة:')}</span>
            {inc.scoping.map((x, i) => (
              <button key={x.at} className={cx('btn sm', i === shown ? 'primary' : 'ghost')} aria-pressed={i === shown} onClick={() => setShown(i)}>
                <RelTime at={x.at} />
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function ScopeResult({ s }: { s: Scope }) {
  const { t, tx, lang, num, date, dateTime } = useI18n();
  const f = s.filter;
  const what = [f.connection, f.connector].filter(Boolean).join(' · ');
  const classes = Object.entries(s.dataClasses);
  return (
    <div className="col gap-12">
      <p className="small">
        {what ? <bdi>{what}</bdi> : t('Everything', 'كل شيء')} · {date(f.from)} – {date(f.to)}
      </p>
      <div className="admin-incident-counts">
        <span>
          <b>{num(s.counts.people)}</b> {t('people', 'شخصًا')}
        </span>
        <span>
          <b>{num(s.counts.conversations)}</b> {t('conversations', 'محادثة')}
        </span>
        <span>
          <b>{num(s.counts.jobs)}</b> {t('pieces of work', 'عملًا')}
        </span>
        {s.counts.records > 0 && (
          <span>
            <b>{num(s.counts.records)}</b> {t('records in the connected system', 'سجلًا في النظام المرتبط')}
          </span>
        )}
      </div>
      {classes.length > 0 && (
        <div className="row wrap gap-4">
          <span className="small muted">{t('Kinds of data:', 'أنواع البيانات:')}</span>
          {classes.map(([c, n]) => (
            <Badge key={c} tone="outline">
              {`${(CLASS_TEXT as any)[c] ? tx((CLASS_TEXT as any)[c].label) : c} · ${num(n)}`}
            </Badge>
          ))}
        </div>
      )}
      {s.models.length > 0 && (
        <p className="small muted">
          {t('Models:', 'النماذج:')}{' '}
          {s.models.map((m, i) => (
            <span key={`${m.kind}:${m.model}`}>
              {i > 0 && ' · '}
              <bdi className="mono">{m.model}</bdi>
            </span>
          ))}
        </p>
      )}
      {s.people.length > 0 && (
        <div className="col gap-4">
          <span className="caps">{t('People', 'الأشخاص')}</span>
          <ul className="admin-incident-list small">
            {s.people.map((p) => (
              <li key={p.id}>
                <bdi>{personName(lang, p as any) || p.id}</bdi>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.conversations.length > 0 && (
        <div className="scroll-x">
          <table className="table admin-table">
            <thead>
              <tr>
                <th>{t('Conversation', 'المحادثة')}</th>
                <th>{t('Person', 'الشخص')}</th>
                <th>{t('Between', 'بين')}</th>
              </tr>
            </thead>
            <tbody>
              {s.conversations.map((c) => {
                const p = s.people.find((x) => x.id === c.userId);
                return (
                  <tr key={c.id}>
                    <td>
                      <bdi className="mono small">{c.id}</bdi>
                    </td>
                    <td className="small">
                      <bdi>{p ? personName(lang, p as any) : c.userId}</bdi>
                    </td>
                    <td className="small">
                      {dateTime(c.first)} – {dateTime(c.last)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {s.records.length > 0 && (
        <p className="small">
          {t('Records:', 'السجلات:')} <bdi className="mono">{s.records.join(', ')}</bdi>
        </p>
      )}
      {s.notes.map((n) => (
        <p key={n.en} className="hint">
          {tx(n)}
        </p>
      ))}
    </div>
  );
}

function Timeline({ d, manage, send }: { d: Detail; manage: boolean; send: Send }) {
  const { t, tx, dateTime } = useI18n();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await send('/notes', { text });
      setText('');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const rows = useMemo(() => [...d.timeline].reverse(), [d.timeline]);
  return (
    <section className="card">
      <CardHead icon="history" title={t('Timeline', 'التسلسل الزمني')} sub={t('Every step, newest first, as the activity record keeps it.', 'كل خطوة، الأحدث أولًا، كما يحفظها سجل النشاط.')} />
      <div className="card-body col gap-12">
        {manage && (
          <div className="row top gap-12">
            <label className="field grow">
              <span className="label">{t('Add what was done or learned', 'أضيفوا ما تم أو ما عُرف')}</span>
              <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
            </label>
            <button className="btn" onClick={add} disabled={busy || !text.trim()}>
              {busy ? <Spinner /> : <Icon name="plus" />}
              {t('Add', 'إضافة')}
            </button>
          </div>
        )}
        <ol className="admin-incident-timeline">
          {rows.map((r) => (
            <li key={r.seq}>
              <span className="small muted">
                {dateTime(r.at)} · <bdi>{r.actorName || r.actor}</bdi> · {tx(actionLabel(r.action))}
              </span>
              <bdi className="small">{r.summary}</bdi>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Evidence({ d }: { d: Detail }) {
  const { t, tx, num } = useI18n();
  const [busy, setBusy] = useState<'' | 'export' | 'verify'>('');
  const [check, setCheck] = useState<EvidenceCheck | null>(null);
  const inc = d.incident;
  const exportIt = async () => {
    setBusy('export');
    try {
      const file = await api<any>(`admin/incidents/${encodeURIComponent(inc.id)}/evidence`, { method: 'POST' });
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `sullam-incident-${inc.ref}-evidence.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      const entries: number = file.ledger.lines.length;
      toast(t(`Exported, with ${entries} entries from the activity record.`, `صُدّر، ومعه ${num(entries)} قيدًا من سجل النشاط.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  const verify = async (f: File | undefined) => {
    if (!f) return;
    setBusy('verify');
    setCheck(null);
    try {
      let body: any;
      try {
        body = JSON.parse(await f.text());
      } catch {
        body = {};
      }
      setCheck(await api<EvidenceCheck>('admin/incidents/verify', { body }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="card">
      <CardHead icon="file-check" title={t('Evidence', 'الأدلة')} sub={t('A file with the timeline, the checklist, who was affected and the entries behind them. It names the last entry in the activity record when it was made, so it can be checked later.', 'ملف فيه التسلسل الزمني وقائمة التحقق ومن تأثّر والقيود التي تستند إليها. ويسمّي آخر قيد في سجل النشاط وقت إعداده، ليمكن التحقق منه لاحقًا.')} />
      <div className="card-body col gap-12">
        <div className="row wrap gap-12">
          <button className="btn" onClick={exportIt} disabled={!!busy}>
            {busy === 'export' ? <Spinner /> : <Icon name="download" />}
            {t('Export the evidence', 'تصدير الأدلة')}
          </button>
          <label className="btn ghost">
            {busy === 'verify' ? <Spinner /> : <Icon name="shield-check" />}
            {t('Check a file', 'التحقق من ملف')}
            <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => verify(e.target.files?.[0])} disabled={!!busy} />
          </label>
        </div>
        {check && (
          <Callout tone={check.ok ? 'ok' : 'danger'} title={check.ok ? t('The file matches the activity record.', 'الملف مطابق لسجل النشاط.') : t('The file does not match the activity record.', 'الملف غير مطابق لسجل النشاط.')}>
            {check.ok
              ? t(`${check.lines} entries checked, up to entry ${check.head?.seq}.`, `فُحص ${num(check.lines)} قيدًا، حتى القيد ${num(check.head?.seq || 0)}.`)
              : check.problems.slice(0, 5).map((p) => <div key={p.en}>{tx(p)}</div>)}
          </Callout>
        )}
      </div>
    </section>
  );
}

function CloseCard({ d, send }: { d: Detail; send: Send }) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = !!d.incident.checklist[d.meta.closeNeeds]?.done;
  const close = async () => {
    const ok = await confirmDialog({
      title: t(`Close ${d.incident.ref}?`, `إغلاق ${d.incident.ref}؟`),
      body: t('Its reminders stop. It can still be read and its evidence exported.', 'تتوقف تذكيراتها. ويبقى الاطلاع عليها وتصدير أدلتها ممكنًا.'),
      confirm: t('Close it', 'إغلاقها'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await send('/close', { note });
      toast(t('Closed.', 'أُغلقت.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead icon="circle-check" title={t('Close the incident', 'إغلاق الحادثة')} sub={ready ? t('The documentation step is ticked.', 'خطوة التوثيق مُعلَّمة.') : t('Tick the documentation step on the checklist first.', 'علّموا خطوة التوثيق في قائمة التحقق أولًا.')} />
      <div className="card-body">
        <label className="field">
          <span className="label">{t('A closing note', 'ملاحظة الإغلاق')}</span>
          <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
        </label>
      </div>
      <div className="card-foot">
        <span className="grow" />
        <button className="btn primary" onClick={close} disabled={busy || !ready}>
          {busy ? <Spinner /> : <Icon name="circle-check" />}
          {t('Close it', 'إغلاقها')}
        </button>
      </div>
    </section>
  );
}
