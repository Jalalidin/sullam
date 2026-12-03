// Dashboard view of an app (manifest views[].type = dashboard): figure tiles and simple charts,
// all computed on the server from records the viewer may see. Tiles and bars open the matching list.
import { useEffect, useRef } from 'react';
import { useApi, useEvents } from '../../lib/api.ts';
import { useI18n, currencyLabel, type Bi } from '../../lib/i18n.tsx';
import { Link, navigate } from '../../lib/router.tsx';
import { Badge, ErrorNote, Icon, Loading, RelTime, cx } from '../../ui/index.tsx';
import { FieldValue } from './fields.tsx';
import type { FieldDef } from './shared.tsx';

interface Card {
  id: string;
  label: Bi;
  hint: Bi | null;
  format: 'number' | 'money' | 'percent';
  value: number | null;
  count?: number;
  tone: string | null;
  link: string | null;
  currency: string | null;
}
interface Point {
  key: string;
  label: Bi;
  value: number;
  count: number;
  tone?: string;
  link?: string | null;
}
interface Chart {
  id: string;
  label: Bi;
  type: 'bars' | 'months' | 'buckets' | 'top';
  format: 'number' | 'money' | 'percent';
  currency: string | null;
  unit?: string | null;
  series: Point[];
  columns?: { id: string; label: Bi; type: string; currency: string | null }[];
  rows?: { id: string; title: string; data: Record<string, any>; status: string | null }[];
}
interface Data {
  cards: Card[];
  charts: Chart[];
  at: string;
}

function useFormat() {
  const { num, lang } = useI18n();
  const locale = lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB';
  /** Short figures for tiles and bars: AED 1.42M (1.42 مليون درهم), 87.3%. */
  return (v: number | null | undefined, format: string, currency?: string | null, short = true) => {
    if (v == null || !Number.isFinite(v)) return '—';
    if (format === 'percent') return `${(v * 100).toFixed(1)}%`;
    const n = short && Math.abs(v) >= 10_000 ? new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: Math.abs(v) >= 1e6 ? 2 : 1 }).format(v) : num(Math.round(v * 100) / 100);
    if (format !== 'money') return n;
    return lang === 'ar' ? `${n} ${currencyLabel(currency || 'AED', lang)}` : `${currency || 'AED'} ${n}`;
  };
}

function Tile({ c, i }: { c: Card; i: number }) {
  const { tx } = useI18n();
  const fmt = useFormat();
  const body = (
    <>
      <span className="dash-tile-label">
        {c.tone && <span className={cx('dot', c.tone)} />}
        {tx(c.label)}
      </span>
      <span className="dash-tile-value" title={c.format === 'money' ? fmt(c.value, c.format, c.currency, false) : undefined}>
        {fmt(c.value, c.format, c.currency)}
      </span>
      {(c.hint || (c.count != null && c.format !== 'number')) && (
        <span className="dash-tile-hint">
          {c.hint ? tx(c.hint) : null}
          {c.hint && c.count != null && c.format !== 'number' ? ' · ' : ''}
          {c.count != null && c.format !== 'number' ? `${c.count}` : ''}
        </span>
      )}
    </>
  );
  const style = { animationDelay: `${i * 40}ms` };
  return c.link ? (
    <Link to={c.link} className={cx('dash-tile', c.tone && `tone-${c.tone}`)} style={style}>
      {body}
      <Icon name="arrow-up-right" size={14} className="dash-tile-go flip-rtl" />
    </Link>
  ) : (
    <div className={cx('dash-tile', c.tone && `tone-${c.tone}`)} style={style}>
      {body}
    </div>
  );
}

function Bars({ c }: { c: Chart }) {
  const { tx } = useI18n();
  const fmt = useFormat();
  const max = Math.max(1, ...c.series.map((p) => Math.abs(p.value)));
  if (!c.series.length) return <p className="small muted dash-empty">—</p>;
  return (
    <ul className="dash-bars">
      {c.series.map((p) => {
        const row = (
          <>
            <span className="dash-bar-label ellipsis">{tx(p.label)}</span>
            <span className="dash-bar-track">
              <span className={cx('dash-bar-fill', p.tone && `tone-${p.tone}`)} style={{ inlineSize: `${Math.max(2, (Math.abs(p.value) / max) * 100)}%` }} />
            </span>
            <span className="dash-bar-value">{fmt(p.value, c.format, c.currency)}</span>
          </>
        );
        return <li key={p.key}>{p.link ? <Link to={p.link} className="dash-bar-row">{row}</Link> : <div className="dash-bar-row">{row}</div>}</li>;
      })}
    </ul>
  );
}

function Months({ c }: { c: Chart }) {
  const { tx } = useI18n();
  const fmt = useFormat();
  const max = Math.max(1, ...c.series.map((p) => p.value));
  return (
    <div className="dash-cols" role="list">
      {c.series.map((p, i) => (
        <div key={p.key} className="dash-col" role="listitem" title={`${tx(p.label)}: ${fmt(p.value, c.format, c.currency, false)}`}>
          <span className="dash-col-value">{p.value ? fmt(p.value, c.format, c.currency) : ''}</span>
          <span className="dash-col-track">
            <span className={cx('dash-col-fill', i === c.series.length - 1 && 'now')} style={{ blockSize: `${p.value ? Math.max(3, (p.value / max) * 100) : 0}%` }} />
          </span>
          <span className="dash-col-label">{tx(p.label)}</span>
        </div>
      ))}
    </div>
  );
}

function Buckets({ c }: { c: Chart }) {
  const { t, tx } = useI18n();
  const fmt = useFormat();
  const total = c.series.reduce((a, p) => a + Math.abs(p.value), 0);
  return (
    <div className="dash-buckets">
      <div className="dash-stack" aria-hidden>
        {c.series.map((p) => (p.value ? <span key={p.key} className={cx('dash-stack-part', p.tone && `tone-${p.tone}`)} style={{ flexGrow: Math.abs(p.value) }} /> : null))}
        {!total && <span className="dash-stack-part" style={{ flexGrow: 1 }} />}
      </div>
      <ul className="dash-legend">
        {c.series.map((p) => (
          <li key={p.key}>
            <span className={cx('dot', p.tone)} />
            <span className="grow">
              {tx(p.label)}
              {c.unit === 'days' && p.key !== 'b0' ? ` ${t('days', 'يومًا')}` : ''}
            </span>
            <span className="dash-legend-n">{p.count}</span>
            <b className="dash-legend-v">{fmt(p.value, c.format, c.currency)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Top({ c }: { c: Chart }) {
  const { tx } = useI18n();
  if (!c.rows?.length) return <p className="small muted dash-empty">—</p>;
  return (
    <div className="table-wrap">
      <table className="table dash-top">
        <tbody>
          {c.rows.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => navigate(`/record/${r.id}`)}>
              <td className="apps-title-cell">
                <Link to={`/record/${r.id}`} className="apps-rec-link" onClick={(e) => e.stopPropagation()}>
                  <bdi>{r.title}</bdi>
                </Link>
              </td>
              {(c.columns || []).map((col) => (
                <td key={col.id} className={cx((col.type === 'money' || col.type === 'number') && 'num')} title={tx(col.label)}>
                  <FieldValue f={col as unknown as FieldDef} v={r.data[col.id]} compact badge={col.type === 'status' || col.type === 'select'} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DashboardView({ module, entity, view }: { module: string; entity: string; view: { id: string; label: Bi } }) {
  const { t, tx } = useI18n();
  const s = useApi<Data>(`modules/${module}/${entity}/dashboard/${view.id}`);
  const timer = useRef<any>(null);
  useEvents(['records'], () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => s.reload(true), 600);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  if (s.error && !s.data) return <ErrorNote error={s.error} onRetry={() => s.reload()} />;
  if (!s.data)
    return (
      <div className="card pad">
        <Loading lines={5} />
      </div>
    );
  const d = s.data;
  const wide = (c: Chart) => c.type === 'months' || c.type === 'top';
  return (
    <div className="dash">
      {d.cards.length > 0 && (
        <div className="dash-tiles">
          {d.cards.map((c, i) => (
            <Tile key={c.id} c={c} i={i} />
          ))}
        </div>
      )}
      <div className="dash-grid">
        {d.charts.map((c) => (
          <section key={c.id} className={cx('card dash-chart', wide(c) && 'wide')}>
            <div className="card-head">
              <Icon name={c.type === 'months' ? 'chart-column' : c.type === 'buckets' ? 'hourglass' : c.type === 'top' ? 'list-ordered' : 'chart-pie'} size={16} />
              <h3 className="grow">{tx(c.label)}</h3>
              {c.type === 'buckets' && <Badge tone="outline">{t('by age', 'حسب العمر')}</Badge>}
            </div>
            <div className="dash-chart-body">{c.type === 'months' ? <Months c={c} /> : c.type === 'buckets' ? <Buckets c={c} /> : c.type === 'top' ? <Top c={c} /> : <Bars c={c} />}</div>
          </section>
        ))}
      </div>
      <p className="tiny muted dash-foot">
        <Icon name="shield-check" size={12} /> {t('Figures come from the records you may see, updated', 'الأرقام من السجلات التي يحق لك الاطلاع عليها، محدّثة')} <RelTime at={d.at} />. {t('Sullam reads the same figures when you ask it.', 'يقرأ سُلّم الأرقام نفسها عندما تسأله.')}
      </p>
    </div>
  );
}
