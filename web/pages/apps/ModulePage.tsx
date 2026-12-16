// One app: entity tabs, Table | Board, search, status chips and choice filters, and the "New"
// form. Filters live in the URL so a view can be shared. The board moves records between states
// by drag and drop or with the "Move to" menu (keyboard and touch).
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { askNow, Link, navigate, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Avatar, Badge, Cls, Dropdown, Empty, ErrorNote, Icon, Loading, PageHead, RelTime, Seg, Tabs, closeSheet, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { installApp } from './AppsHome.tsx';
import { openChange } from './Change.tsx';
import { FieldValue, RecordForm, RefTitlesProvider } from './fields.tsx';
import { DashboardView } from './Dashboard.tsx';
import { openImport, useImports } from './Import.tsx';
import { field, shownLabel, subtitleFor, toneFor, usePeople, type EntityDef, type FieldDef, type Manifest, type ModuleSummary, type RecordSlim } from './shared.tsx';
import { isFinalStatus } from '../../../server/modules/tone.ts';

interface ModuleDetail {
  module: ModuleSummary;
  manifest: Manifest;
  entities: { id: string; canWrite: boolean; statusCounts: Record<string, number> }[];
}

export function openNewRecord(module: { id: string; name: { en: string; ar?: string } }, ent: EntityDef, t: (en: string, ar?: string) => string, tx: (v: any) => string, after?: () => void) {
  openSheet({
    width: 680,
    title: (
      <div>
        <div className="caps">{tx(module.name)}</div>
        <h3 className="apps-sheet-title">{t(`New ${ent.label.en.toLowerCase()}`, `${ent.label.ar || ent.label.en} جديد`)}</h3>
      </div>
    ),
    render: () => (
      <RecordForm
        module={module.id}
        entity={ent}
        onSaved={(r) => {
          closeSheet();
          toast(t(`${r.title} added.`, `أُضيف ${r.title}.`), { tone: 'ok' });
          after?.();
          navigate(`/record/${r.id}`);
        }}
      />
    ),
  });
}

/** The list's person field ("Assigned to"): its first field that names someone in the organisation. */
const personField = (ent: EntityDef | undefined): FieldDef | undefined => ent?.fields.find((f) => f.type === 'user' && f.id !== ent.statusField);

function Filters({ ent, route }: { ent: EntityDef; route: Route }) {
  const { t, tx } = useI18n();
  const table = ent.views.find((v) => v.type === 'table');
  const cols = new Set(table?.columns || []);
  // The person field comes first and always (#579): "Assigned to" is rarely a table column, and the three
  // choices after it are the list's other choice fields, its table columns first.
  const person = personField(ent);
  const selects = [
    ...(person ? [person] : []),
    ...ent.fields
      .filter((f) => (f.type === 'select' || f.type === 'user') && f.id !== ent.statusField && f !== person)
      .sort((a, b) => Number(cols.has(b.id)) - Number(cols.has(a.id)))
      .slice(0, 3),
  ];
  const people = usePeople();
  return (
    <>
      {selects.map((f) => {
        const v = route.query.get(`f.${f.id}`) || '';
        return (
          <select key={f.id} className={cx('select apps-filter', v && 'on')} value={v} onChange={(e) => setQuery(`f.${f.id}`, e.target.value || null)} aria-label={tx(f.label)}>
            <option value="">{`${tx(f.label)}: ${t('all', 'الكل')}`}</option>
            {f.type === 'user'
              ? people.list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {people.label(p.id)}
                  </option>
                ))
              : (f.options || []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {tx(o)}
                  </option>
                ))}
          </select>
        );
      })}
    </>
  );
}

function SearchBox({ value }: { value: string }) {
  const { t } = useI18n();
  const [v, setV] = useState(value);
  const timer = useRef<any>(null);
  useEffect(() => setV(value), [value]);
  return (
    <label className="apps-search">
      <Icon name="search" size={15} />
      <input
        value={v}
        dir="auto"
        placeholder={t('Search this list', 'ابحث في هذه القائمة')}
        onChange={(e) => {
          setV(e.target.value);
          clearTimeout(timer.current);
          const next = e.target.value;
          timer.current = setTimeout(() => setQuery('q', next.trim() || null), 250);
        }}
      />
      {v && (
        <button type="button" className="btn icon sm ghost" onClick={() => (setV(''), setQuery('q', null))} aria-label={t('Clear search', 'مسح البحث')}>
          <Icon name="x" />
        </button>
      )}
    </label>
  );
}

/** A record's name beside its reference, in the reader's language when it has one (issue 588). */
function SubtitleValue({ ent, r, lang }: { ent: EntityDef; r: RecordSlim; lang: string }) {
  const f = subtitleFor(ent, r, lang);
  return f ? <FieldValue f={f} v={r.data[f.id]} compact /> : null;
}

// ---- table -----------------------------------------------------------------------------------------
// Columns a list can be sorted by (#756): a value that reads in an order. A link, a person, a file or several
// choices does not.
const SORTABLE = new Set(['text', 'number', 'money', 'date', 'datetime', 'select', 'status', 'email', 'phone', 'url', 'autonumber', 'boolean']);
/** The list's order from the address: "submitted_at:asc", or none for the newest change first. */
export const sortOf = (v: string | null) => (v && /^[a-z0-9_]+:(asc|desc)$/.test(v) ? v : '');

function TableView({ ent, records, sort }: { ent: EntityDef; records: RecordSlim[]; sort: string }) {
  const { t, tx, lang } = useI18n();
  const view = ent.views.find((v) => v.type === 'table');
  const cols = [ent.titleField, ...(view?.columns || []).filter((c) => c !== ent.titleField)].map((id) => field(ent, id)).filter(Boolean) as EntityDef['fields'];
  const sub = field(ent, ent.subtitleField);
  const sf = field(ent, ent.statusField);
  const meta = cols.filter((f) => f.id !== ent.titleField && f.id !== ent.statusField && f.id !== ent.subtitleField).slice(0, 2);
  const [by, dir] = sort.split(':');
  // A header pressed once sorts up, twice down, and a third time goes back to the newest change first.
  const next = (id: string) => (by !== id ? `${id}:asc` : dir === 'asc' ? `${id}:desc` : null);
  // The phone's menu offers the columns, and the field the address sorts by when it is not one of them.
  const current = field(ent, by);
  const sortable = [...cols, ...(current && !cols.includes(current) ? [current] : [])].filter((f) => SORTABLE.has(f.type));
  return (
    <>
      <div className="table-wrap apps-table">
        <table className="table">
          <thead>
            <tr>
              {cols.map((f) => (
                <th key={f.id} className={cx((f.type === 'money' || f.type === 'number') && 'num')} aria-sort={by === f.id ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {SORTABLE.has(f.type) ? (
                    <button type="button" className={cx('apps-th-sort', by === f.id && 'on')} onClick={() => setQuery('sort', next(f.id))}>
                      {tx(shownLabel(ent, f))}
                      <Icon name={by !== f.id ? 'chevrons-up-down' : dir === 'asc' ? 'arrow-up' : 'arrow-down'} size={12} />
                    </button>
                  ) : (
                    tx(shownLabel(ent, f))
                  )}
                </th>
              ))}
              <th className="apps-col-upd">{/* updated */}</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => navigate(`/record/${r.id}`)}>
                {cols.map((f) => (
                  <td key={f.id} className={cx((f.type === 'money' || f.type === 'number') && 'num', f.id === ent.titleField && 'apps-title-cell')}>
                    {f.id === ent.titleField ? (
                      <Link to={`/record/${r.id}`} className="apps-rec-link" onClick={(e) => e.stopPropagation()}>
                        <bdi>{r.title}</bdi>
                      </Link>
                    ) : f.id === ent.subtitleField ? (
                      <SubtitleValue ent={ent} r={r} lang={lang} />
                    ) : (
                      <FieldValue f={f} v={r.data[f.id]} compact badge={f.id === ent.statusField} />
                    )}
                  </td>
                ))}
                <td className="apps-col-upd tiny muted nowrap">
                  <RelTime at={r.updated_at} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sortable.length > 0 && (
        <label className="apps-sort-m">
          <span className="small subtle">{t('Sort by', 'الترتيب حسب')}</span>
          <select className="select" value={sort} onChange={(e) => setQuery('sort', e.target.value || null)}>
            <option value="">{t('Last changed', 'آخر تعديل')}</option>
            {sortable.flatMap((f) => [
              <option key={`${f.id}:asc`} value={`${f.id}:asc`}>{`${tx(shownLabel(ent, f))} (${t('ascending', 'تصاعدي')})`}</option>,
              <option key={`${f.id}:desc`} value={`${f.id}:desc`}>{`${tx(shownLabel(ent, f))} (${t('descending', 'تنازلي')})`}</option>,
            ])}
          </select>
        </label>
      )}
      <ul className="apps-mlist">
        {records.map((r) => (
          <li key={r.id}>
            <Link to={`/record/${r.id}`} className="apps-mcard">
              <div className="row">
                <b className="grow ellipsis">
                  <bdi>{r.title}</bdi>
                </b>
                {sf && <FieldValue f={sf} v={r.data[sf.id]} badge compact />}
              </div>
              {sub && (
                <div className="small subtle ellipsis">
                  <SubtitleValue ent={ent} r={r} lang={lang} />
                </div>
              )}
              <div className="row wrap tiny muted" style={{ gap: 10 }}>
                {meta.map((f) => (
                  <span key={f.id} className="row gap-4">
                    {tx(f.label)}: <FieldValue f={f} v={r.data[f.id]} compact />
                  </span>
                ))}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- board -----------------------------------------------------------------------------------------
function BoardCard({ ent, r, canWrite, onMove, onDragStart }: { ent: EntityDef; r: RecordSlim; canWrite: boolean; onMove: (r: RecordSlim, to: string) => void; onDragStart?: (e: DragEvent) => void }) {
  const { t, tx, lang } = useI18n();
  const sf = field(ent, ent.statusField)!;
  const sub = field(ent, ent.subtitleField);
  const dateF = ent.fields.find((f) => f.type === 'date');
  const moneyF = ent.fields.find((f) => f.type === 'money');
  const userF = ent.fields.find((f) => f.type === 'user' || f.type === 'person');
  const people = usePeople();
  const at = r.data[sf.id];
  return (
    <article className="apps-bcard" draggable={!!onDragStart && canWrite} onDragStart={onDragStart} onClick={() => navigate(`/record/${r.id}`)}>
      <div className="row top">
        <Link to={`/record/${r.id}`} className="apps-rec-link grow ellipsis" onClick={(e) => e.stopPropagation()}>
          <bdi>{r.title}</bdi>
        </Link>
        {canWrite && (
          <span onClick={(e) => e.stopPropagation()}>
            <Dropdown
              trigger={(_, toggle) => (
                <button className="btn icon sm ghost apps-move" onClick={toggle} aria-label={t('Move to…', 'نقل إلى…')}>
                  <Icon name="arrow-right-left" />
                </button>
              )}
              items={[
                { heading: t('Move to', 'نقل إلى') },
                ...(sf.options || [])
                  .filter((x) => x.id !== at)
                  .map((x) => ({ label: tx(x), icon: <span className={cx('dot', toneFor(sf, x.id) !== 'neutral' && toneFor(sf, x.id))} />, onClick: () => onMove(r, x.id) })),
              ]}
            />
          </span>
        )}
      </div>
      {sub && (
        <div className="small subtle apps-clip2">
          <SubtitleValue ent={ent} r={r} lang={lang} />
        </div>
      )}
      <div className="apps-bcard-meta">
        {dateF && r.data[dateF.id] && (
          <span title={tx(dateF.label)}>
            <Icon name="calendar" size={12} />
            <FieldValue f={dateF} v={r.data[dateF.id]} compact />
          </span>
        )}
        {moneyF && r.data[moneyF.id] != null && (
          <span title={tx(moneyF.label)}>
            <FieldValue f={moneyF} v={r.data[moneyF.id]} compact />
          </span>
        )}
        <span className="grow" />
        {userF && r.data[userF.id] && <Avatar name={people.name(r.data[userF.id])} id={r.data[userF.id]} size="sm" />}
      </div>
    </article>
  );
}

/** The board by person (#579): a column for each person who has records in the list, then those with nobody. */
function PersonBoard({ ent, person, records, canWrite, onMove }: { ent: EntityDef; person: FieldDef; records: RecordSlim[]; canWrite: boolean; onMove: (r: RecordSlim, to: string) => void }) {
  const { t, lang } = useI18n();
  const people = usePeople();
  const ids = [...new Set(records.map((r) => r.data[person.id]).filter(Boolean))].map(String).sort((a, b) => people.name(a).localeCompare(people.name(b), lang));
  const cols = [...ids.map((id) => ({ id, name: people.name(id), items: records.filter((r) => r.data[person.id] === id) })), { id: '', name: t('Nobody yet', 'لم يُسنَد بعد'), items: records.filter((r) => !r.data[person.id]) }].filter((c) => c.id || c.items.length);
  return (
    <div className="apps-board" role="list">
      {cols.map((c) => (
        <section key={c.id || 'none'} className="apps-col" role="listitem" aria-label={c.name}>
          <header>
            {c.id ? <Avatar name={c.name} id={c.id} size="sm" /> : <Icon name="user-x" size={14} />}
            <b className="grow ellipsis">{c.name}</b>
            <span className="apps-col-n">{c.items.length}</span>
          </header>
          <div className="apps-col-body">
            {c.items.map((r) => (
              <BoardCard key={r.id} ent={ent} r={r} canWrite={canWrite} onMove={onMove} />
            ))}
          </div>
        </section>
      ))}
      {!cols.length && <div className="apps-col-empty">{t('Nothing here', 'لا شيء هنا')}</div>}
    </div>
  );
}

function BoardView({ ent, records, canWrite, onMove }: { ent: EntityDef; records: RecordSlim[]; canWrite: boolean; onMove: (r: RecordSlim, to: string) => void }) {
  const { t, tx } = useI18n();
  const sf = field(ent, ent.statusField)!;
  const [over, setOver] = useState<string | null>(null);
  const dragId = useRef<string | null>(null);
  const drop = (e: DragEvent, to: string) => {
    e.preventDefault();
    setOver(null);
    const r = records.find((x) => x.id === (dragId.current || e.dataTransfer.getData('text/plain')));
    dragId.current = null;
    if (r && r.data[sf.id] !== to) onMove(r, to);
  };
  return (
    <div className="apps-board" role="list">
      {(sf.options || []).map((o) => {
        const items = records.filter((r) => r.data[sf.id] === o.id);
        const tone = toneFor(sf, o.id);
        return (
          <section
            key={o.id}
            className={cx('apps-col', over === o.id && 'over', `t-${tone}`)}
            role="listitem"
            aria-label={tx(o)}
            onDragOver={(e) => {
              if (!canWrite) return;
              e.preventDefault();
              if (over !== o.id) setOver(o.id);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
            }}
            onDrop={(e) => drop(e, o.id)}
          >
            <header>
              <span className={cx('dot', tone !== 'neutral' && tone)} />
              <b className="grow ellipsis">{tx(o)}</b>
              <span className="apps-col-n">{items.length}</span>
            </header>
            <div className="apps-col-body">
              {items.map((r) => (
                <BoardCard
                  key={r.id}
                  ent={ent}
                  r={r}
                  canWrite={canWrite}
                  onMove={onMove}
                  onDragStart={(e) => {
                    dragId.current = r.id;
                    e.dataTransfer.setData('text/plain', r.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                />
              ))}
              {!items.length && <div className="apps-col-empty">{canWrite ? t('Drop here', 'أفلِت هنا') : t('Nothing here', 'لا شيء هنا')}</div>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---- page ------------------------------------------------------------------------------------------
export function ModulePage({ moduleId, entityId, route }: { moduleId: string; entityId?: string; route: Route }) {
  const { t, tx, num } = useI18n();
  const { can, me } = useSession();
  const s = useApi<ModuleDetail>(`modules/${moduleId}`);
  const d = s.data;
  const visible = d ? d.manifest.entities.filter((e) => d.module.entities.find((x) => x.id === e.id)?.visible) : [];
  const ent = visible.find((e) => e.id === entityId) || visible[0];
  const info = d?.entities.find((x) => x.id === ent?.id);

  const q = route.query.get('q') || '';
  const status = route.query.get('status') || '';
  // Views: overviews (dashboards) first, then Table and Board. A dashboard marked default opens first.
  const boards = ent?.views.filter((v) => v.type === 'dashboard') || [];
  const asked = route.query.get('view');
  const board = boards.find((v) => v.id === asked) || (!asked ? boards.find((v) => v.default) : undefined);
  const view: 'table' | 'board' | 'dashboard' = board ? 'dashboard' : asked === 'board' && ent?.statusField ? 'board' : 'table';
  // The person field (#579): "Mine" is its filter set to the reader, and the board can be grouped by it. Grouped
  // by person, the board follows the status chips as the table does.
  const person = personField(ent);
  const meId = me?.user?.id;
  const mine = !!person && !!meId && route.query.get(`f.${person.id}`) === meId;
  const byPerson = view === 'board' && !!person && route.query.get('group') === 'person';
  const statusApplies = view === 'table' || byPerson;
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status && statusApplies) params.set('status', status);
  const sort = sortOf(route.query.get('sort'));
  if (sort) params.set('order', sort);
  for (const [k, v] of route.query) if (k.startsWith('f.') && v) params.set(k, v);
  const filtered = params.toString();
  const rs = useApi<{ records: RecordSlim[]; total: number; more?: boolean; canWrite: boolean; refs?: Record<string, string> }>(d?.module.installed && ent && view !== 'dashboard' ? `modules/${moduleId}/${ent.id}/records?${filtered}` : null);

  const imp = useImports(moduleId, d?.module.installed ? ent?.id : undefined);
  const imports = imp.data?.imports || [];

  // Live: any change to this app's records refreshes the list and the counts (debounced). The reload is the one
  // for the list on screen when the timer fires: a filter chosen meanwhile is not overwritten by the list before it.
  const timer = useRef<any>(null);
  const latest = useRef({ rs, s });
  latest.current = { rs, s };
  useEvents(['records'], (ev) => {
    const m = ev.data?.record?.module;
    if (m && m !== moduleId) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      latest.current.rs.reload(true);
      latest.current.s.reload(true);
    }, 300);
  });
  useEvents(['global'], (ev) => ev.type === 'modules.changed' && ev.data?.id === moduleId && s.reload(true));

  const sf = field(ent, ent?.statusField);
  const counts = info?.statusCounts || {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const attention = useMemo(() => (sf?.options || []).filter((o) => toneFor(sf, o.id) === 'attention').reduce((n, o) => n + (counts[o.id] || 0), 0), [sf, counts]);
  const filtering = !!(q || (status && statusApplies) || [...route.query.keys()].some((k) => k.startsWith('f.')));
  // "Open": every status that is not an end state (approved, rejected, closed…), with how many are in them.
  const openIds = (sf?.options || []).filter((o) => !isFinalStatus(o.id)).map((o) => o.id);
  const showOpen = openIds.length > 0 && openIds.length < (sf?.options?.length || 0);
  const openOn = showOpen && status === openIds.join(',');
  const openCount = openIds.reduce((n, id) => n + (counts[id] || 0), 0);

  const move = async (r: RecordSlim, to: string) => {
    if (!sf) return;
    const prev = rs.data;
    rs.setData((cur) => (cur ? { ...cur, records: cur.records.map((x) => (x.id === r.id ? { ...x, status: to, data: { ...x.data, [sf.id]: to } } : x)) } : cur!));
    try {
      await api(`records/${r.id}`, { method: 'PATCH', body: { patch: { [sf.id]: to } } });
      toast(t(`${r.title} moved to ${sf.options?.find((o) => o.id === to)?.en}.`, `نُقل ${r.title} إلى «${tx(sf.options?.find((o) => o.id === to))}».`));
      s.reload(true);
    } catch (e) {
      if (prev) rs.setData(prev);
      toastError(e);
    }
  };

  if (s.error && !d) return <div className="page"><ErrorNote error={s.error} onRetry={() => s.reload()} /></div>;
  if (!d)
    return (
      <div className="page">
        <Loading lines={6} />
      </div>
    );
  const m = d.module;
  if (!m.installed)
    return (
      <div className="page narrow">
        <Empty
          icon="archive"
          title={t(`${m.name.en} is not installed`, `«${m.name.ar || m.name.en}» غير مثبّت`)}
          action={
            can('modules.install') ? (
              <button className="btn primary" onClick={async () => (await installApp(m, t, tx)) && s.reload()}>
                <Icon name="download" />
                {m.archived ? t('Reinstall and restore records', 'إعادة التثبيت واستعادة السجلات') : t('Install', 'تثبيت')}
              </button>
            ) : (
              <Link to="/apps" className="btn">
                {t('Back to apps', 'العودة إلى التطبيقات')}
              </Link>
            )
          }
        >
          {m.archived ? t(`${m.archived} records are archived and come back when it is installed again.`, `${m.archived} سجلًا مؤرشفًا تعود عند إعادة التثبيت.`) : tx(m.description)}
        </Empty>
      </div>
    );
  if (!ent)
    return (
      <div className="page narrow">
        <Empty icon="lock" title={t('Your access does not include this app', 'صلاحياتك لا تشمل هذا التطبيق')} action={<Link to="/apps" className="btn">{t('Back to apps', 'العودة إلى التطبيقات')}</Link>} />
      </div>
    );

  const canWrite = !!info?.canWrite;
  const records = rs.data?.records || [];
  const askPrompt = t(
    `Give me an overview of the ${ent.plural.en.toLowerCase()} in ${m.name.en}: how many are in each state, which need attention and why.`,
    `أعطني نظرة عامة على ${ent.plural.ar || ent.plural.en} في «${m.name.ar || m.name.en}»: كم عددها في كل حالة، وأيها يحتاج إلى متابعة ولماذا.`,
  );
  return (
    <div className="page wide apps-module">
      <PageHead
        eyebrow={
          <span className="row gap-4">
            <Link to="/apps" className="apps-crumb">
              {t('Apps', 'التطبيقات')}
            </Link>
            <Icon name="chevron-right" size={12} />
            <span>{tx(m.name)}</span>
          </span>
        }
        title={tx(ent.plural)}
        sub={
          <span className="row wrap" style={{ gap: 10 }}>
            <span>{t(`${num(total)} ${ent.plural.en.toLowerCase()}`, `${num(total)} من ${ent.plural.ar || ent.plural.en}`)}</span>
            {attention > 0 && (
              <Badge tone="attention" icon="circle-alert">
                {t(`${attention} waiting on someone`, `${attention} بانتظار إجراء`)}
              </Badge>
            )}
            <Cls c={ent.classification} />
          </span>
        }
        actions={
          <>
            <button className="btn ghost" onClick={() => askNow(askPrompt)}>
              <Icon name="sparkles" />
              {t('Ask Sullam', 'اسأل سُلّم')}
            </button>
            {(ent.statusField || boards.length > 0) && (
              <Seg
                value={board ? board.id : view}
                onChange={(v) => setQuery('view', v === 'table' && !boards.some((b) => b.default) ? null : v)}
                options={[
                  ...boards.map((b) => ({ id: b.id, label: tx(b.label), icon: 'layout-dashboard' })),
                  { id: 'table', label: t('Table', 'جدول'), icon: 'table-2' },
                  ...(ent.statusField ? [{ id: 'board', label: t('Board', 'لوحة'), icon: 'square-kanban' }] : []),
                ]}
              />
            )}
            {canWrite &&
              imports.map((d) => (
                <button key={d.id} className="btn" onClick={() => openImport(d, ent, tx, t, () => (rs.reload(true), imp.reload(true)))}>
                  <Icon name="file-up" />
                  {tx(d.name)}
                </button>
              ))}
            {m.installed && can('modules.install') && (
              <button className="btn" onClick={() => openChange(m, d.manifest, ent?.id, () => (s.reload(), rs.reload(true)))}>
                <Icon name="pencil" />
                {t('Change this app', 'تغيير هذا التطبيق')}
              </button>
            )}
            {canWrite && (
              <button className="btn primary" onClick={() => openNewRecord(m, ent, t, tx, () => rs.reload(true))}>
                <Icon name="plus" />
                {t(`New ${ent.label.en.toLowerCase()}`, `${ent.label.ar || ent.label.en} جديد`)}
              </button>
            )}
          </>
        }
      />

      {visible.length > 1 && (
        <Tabs
          className="apps-tabs"
          value={ent.id}
          onChange={(id) => navigate(`/apps/${m.id}/${id}`)}
          tabs={visible.map((e) => ({ id: e.id, label: tx(e.plural), icon: e.icon || undefined, count: m.entities.find((x) => x.id === e.id)?.count ?? undefined }))}
        />
      )}

      {board ? (
        <DashboardView key={`${ent.id}.${board.id}`} module={m.id} entity={ent.id} view={board} />
      ) : (
      <>
      <div className="apps-toolbar">
        <SearchBox value={q} />
        <Filters ent={ent} route={route} />
        {view === 'board' && person && sf && (
          <Seg
            label={t('Group by', 'تجميع حسب')}
            value={byPerson ? 'person' : 'status'}
            onChange={(v) => setQuery('group', v === 'person' ? 'person' : null)}
            options={[
              { id: 'status', label: tx(sf.label), icon: 'square-kanban' },
              { id: 'person', label: tx(person.label), icon: 'users' },
            ]}
          />
        )}
        {filtering && (
          <button
            className="btn sm ghost"
            onClick={() => {
              const keep = new URLSearchParams();
              // The view, its grouping and its order are not filters, so they stay.
              for (const k of ['view', 'group', 'sort']) if (route.query.get(k)) keep.set(k, route.query.get(k)!);
              navigate(`${route.path}${keep.toString() ? `?${keep}` : ''}`, { replace: true });
            }}
          >
            <Icon name="x" />
            {t('Clear filters', 'مسح عوامل التصفية')}
          </button>
        )}
      </div>

      {sf && (statusApplies || (person && meId)) && (
        <div className="apps-chips">
          {person && meId && (
            <button type="button" aria-pressed={mine} className={cx('apps-chip', mine && 'on')} onClick={() => setQuery(`f.${person.id}`, mine ? null : meId)}>
              <Icon name="user-round" size={14} />
              {t('Mine', 'المسندة إليّ')}
            </button>
          )}
          {person && meId && statusApplies && <span className="apps-chips-sep" aria-hidden="true" />}
          {statusApplies && (
            <div className="apps-chips-set" role="radiogroup" aria-label={tx(sf.label)}>
              <button role="radio" aria-checked={!status} className={cx('apps-chip', !status && 'on')} onClick={() => setQuery('status', null)}>
                {t('All', 'الكل')}
                <span className="apps-chip-n">{num(total)}</span>
              </button>
              {showOpen && (
                <button role="radio" aria-checked={openOn} className={cx('apps-chip', openOn && 'on')} onClick={() => setQuery('status', openOn ? null : openIds.join(','))}>
                  {t('Open', 'المفتوحة')}
                  <span className="apps-chip-n">{num(openCount)}</span>
                </button>
              )}
              {(sf.options || []).map((o) => {
                const tone = toneFor(sf, o.id);
                return (
                  <button key={o.id} role="radio" aria-checked={status === o.id} className={cx('apps-chip', status === o.id && 'on')} onClick={() => setQuery('status', status === o.id ? null : o.id)}>
                    <span className={cx('dot', tone !== 'neutral' && tone)} />
                    {tx(o)}
                    <span className="apps-chip-n">{num(counts[o.id] || 0)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ErrorNote error={rs.error} onRetry={() => rs.reload()} />
      {!rs.data && rs.loading ? (
        <div className="card pad">
          <Loading lines={6} />
        </div>
      ) : rs.error && !rs.data ? null : byPerson && person ? (
        <RefTitlesProvider value={rs.data?.refs || {}}>
          <PersonBoard ent={ent} person={person} records={records} canWrite={canWrite} onMove={move} />
        </RefTitlesProvider>
      ) : view === 'board' && sf ? (
        <RefTitlesProvider value={rs.data?.refs || {}}>
          <BoardView ent={ent} records={records} canWrite={canWrite} onMove={move} />
        </RefTitlesProvider>
      ) : records.length ? (
        <RefTitlesProvider value={rs.data?.refs || {}}>
          <TableView ent={ent} records={records} sort={sort} />
        </RefTitlesProvider>
      ) : (
        <div className="card">
          <Empty
            icon={filtering ? 'search-x' : ent.icon || m.icon}
            title={filtering ? t('Nothing matches these filters', 'لا توجد نتائج مطابقة لعوامل التصفية') : t(`No ${ent.plural.en.toLowerCase()} yet`, `لا توجد ${ent.plural.ar || ent.plural.en} بعد`)}
            action={
              !filtering && canWrite ? (
                <button className="btn primary" onClick={() => openNewRecord(m, ent, t, tx, () => rs.reload(true))}>
                  <Icon name="plus" />
                  {t(`Add the first ${ent.label.en.toLowerCase()}`, `أضف أول ${ent.label.ar || ent.label.en}`)}
                </button>
              ) : undefined
            }
          />
        </div>
      )}
      {view === 'table' && records.length > 0 && (
        <p className="tiny muted apps-foot-note">
          {t(`Showing ${records.length} of ${total}.`, `يُعرض ${records.length} من ${total}.`)} {rs.data?.more && t('There are more than fit on one page: search or filter to narrow the list.', 'هناك أكثر مما تتسع له صفحة واحدة: ابحثوا أو صفّوا لتضييق القائمة.')}{' '}
          {t('Sullam sees the same list through its tools, limited to what you may see.', 'يرى سُلّم القائمة نفسها عبر أدواته، في حدود ما يحق لك الاطلاع عليه.')}
        </p>
      )}
      </>
      )}
    </div>
  );
}


