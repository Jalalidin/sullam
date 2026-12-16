// Shapes, small components and helpers shared by the Library pages.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi, useEvents, useOnReconnect } from '../../lib/api.ts';
import { useI18n, type Bi } from '../../lib/i18n.tsx';
import type { DataClass } from '../../lib/types.ts';
import './library.css';
import { KIND_ICON, KIND_TONE } from '../../lib/files.ts';
import { Badge, Icon, Meter, cx } from '../../ui/index.tsx';

// ---- shapes (server/kb/routes.ts) -----------------------------------------------------------

export type DocStatus = 'current' | 'superseded' | 'expired' | 'upcoming';
export interface Person {
  id: string;
  name: string;
  name_ar?: string | null;
  title?: string | null;
  title_ar?: string | null;
}
export interface DocSummary {
  id: string;
  title: string;
  title_ar?: string | null;
  collection: string;
  kind: string;
  lang?: string | null;
  version?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  status: DocStatus;
  classification: DataClass;
  owner?: Person | null;
  desk?: string | null;
  pairId?: string | null;
  supersededBy?: string | null;
  /** The other language has a later version still in force (issue 483). */
  needsMatch?: boolean;
  /** The file and its text were removed. The row stays so a citation can say so (issue 488). */
  withdrawn?: boolean;
  twinNotice?: { en: string; ar: string };
  /** Set when the file is gone: both languages of "this document was withdrawn". */
  notice?: { en: string; ar: string };
  source: 'pack' | 'upload';
  caption?: string | null;
  tags?: string[];
  size?: number | null;
  mime?: string | null;
  fileName?: string | null;
  width?: number | null;
  height?: number | null;
  passages?: number | null;
  updatedAt?: string;
  href: string;
}
export interface Collection {
  id: string;
  name: { en: string; ar: string };
  icon: string;
  count: number;
  current: number;
}
export interface Embedder {
  id: string;
  name: string;
  kind: 'hash' | 'local';
  dims: number;
  status: string;
  note?: string;
}
export interface LibraryMeta {
  collections: Collection[];
  totals: { documents: number; images: number; gaps: number; passages: number };
  index: { active: Embedder; local: Embedder | null; image: Embedder | null };
  today: string;
  canUpload: boolean;
  canManageGaps: boolean;
  suggestions: string[];
}
export interface Seg {
  t: string;
  hit?: boolean;
}
export interface Why {
  bm25: number | null;
  vector: number | null;
  rank: number;
  keywordRank: number | null;
  vectorRank: number | null;
  related: boolean;
  table?: boolean;
  coverage: number | null;
  matched: string[];
}
export interface Result {
  chunkId: string;
  docId: string;
  title: string;
  title_ar?: string | null;
  collection: string;
  kind: string;
  lang?: string | null;
  version?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  status: DocStatus;
  classification: DataClass;
  locator: { label: string; section?: string | null; page?: number | null; t?: number | null };
  heading?: string | null;
  speaker?: string | null;
  snippet: Seg[];
  caption?: string | null;
  width?: number | null;
  height?: number | null;
  score: number;
  why: Why;
  href: string;
}
export interface SearchResponse {
  q: string;
  mode: 'hybrid' | 'keyword' | 'semantic';
  asOf: string;
  took: number;
  model: { id: string; name: string; kind: string };
  considered: number;
  documents: number;
  /** False when no passage covers the question well (the agent would say it cannot answer). */
  answered?: boolean;
  results: Result[];
}

// ---- data ---------------------------------------------------------------------------------

/** Collections, totals and index status; refreshes when the library changes anywhere. */
export function useLibraryMeta() {
  const s = useApi<LibraryMeta>('library/collections');
  useEvents(['global'], (ev) => {
    if (ev.type === 'library.changed' || ev.type === 'library.gap') s.reload(true);
  });
  useOnReconnect(() => s.reload(true));
  return s;
}

const RECENT_KEY = 'sullam.library.recent';
export function recentSearches(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').slice(0, 6);
  } catch {
    return [];
  }
}
export function rememberSearch(q: string) {
  const v = q.trim();
  if (v.length < 3) return;
  const list = [v, ...recentSearches().filter((x) => x.toLowerCase() !== v.toLowerCase())].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

// ---- helpers ------------------------------------------------------------------------------

export { KIND_ICON, KIND_TEXT, KIND_TONE, fileSize } from '../../lib/files.ts';
/** "v3.0" for numbered versions; edition labels such as "07/2026" stay as written. */
export const versionLabel = (v?: string | null) => (!v ? '' : /^\d{1,3}(\.\d+)*$/.test(v) ? `v${v}` : v);

/** Title in the interface language (lists, breadcrumbs). */
export const uiTitle = (d: { title: string; title_ar?: string | null }, lang: string) => (lang === 'ar' ? d.title_ar || d.title : d.title);
/** Title in the document's own language (the viewer heading, citations). */
export const ownTitle = (d: { title: string; title_ar?: string | null; lang?: string | null }) => (d.lang === 'ar' ? d.title_ar || d.title : d.title);
export const docDir = (lang?: string | null) => (lang === 'ar' ? 'rtl' : 'ltr');

export const personName = (p: Person | null | undefined, lang: string) => (!p ? '' : lang === 'ar' ? p.name_ar || p.name : p.name);
export const personTitle = (p: Person | null | undefined, lang: string) => (!p ? '' : lang === 'ar' ? p.title_ar || p.title || '' : p.title || '');

export function useValidity() {
  const { t, date } = useI18n();
  return (from?: string | null, to?: string | null) => {
    if (from && to) return t(`${date(from)} – ${date(to)}`, `من ${date(from)} إلى ${date(to)}`);
    if (from) return t(`In force since ${date(from)}`, `ساري منذ ${date(from)}`);
    if (to) return t(`Until ${date(to)}`, `حتى ${date(to)}`);
    return t('No end date', 'بلا تاريخ انتهاء');
  };
}

export function StatusBadge({ status, from, quiet }: { status: DocStatus; from?: string | null; quiet?: boolean }) {
  const { t, date } = useI18n();
  if (status === 'current') return quiet ? null : <Badge tone="ok">{t('In force', 'ساري')}</Badge>;
  if (status === 'superseded') return <Badge tone="attention" icon="history">{t('Superseded', 'ملغى بإصدار أحدث')}</Badge>;
  if (status === 'expired') return <Badge tone="outline">{t('Expired', 'منتهي')}</Badge>;
  return <Badge tone="info" icon="calendar-days">{from ? t(`Starts ${date(from)}`, `يسري من ${date(from)}`) : t('Upcoming', 'قادم')}</Badge>;
}

export function LangChip({ lang }: { lang?: string | null }) {
  const { t } = useI18n();
  if (!lang) return null;
  return (
    <span className="lib-lang" title={lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')}>
      {lang === 'ar' ? 'ع' : 'EN'}
    </span>
  );
}

export function KindTile({ kind, size = 'md' }: { kind: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={cx('lib-tile', `k-${kind}`, KIND_TONE[kind] && `t-${KIND_TONE[kind]}`, size)} aria-hidden>
      <Icon name={KIND_ICON[kind] || 'file-text'} size={size === 'lg' ? 22 : size === 'sm' ? 14 : 17} />
    </span>
  );
}

/** Highlighted snippet: matched words in <mark>, direction from the passage's language. */
export function Snippet({ segs, lang, className }: { segs: Seg[]; lang?: string | null; className?: string }) {
  return (
    <p className={cx('lib-snippet', className)} dir={docDir(lang)} lang={lang || undefined}>
      {segs.map((s, i) => (s.hit ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
    </p>
  );
}

export const fmtTime = (secs?: number | null) => {
  if (secs == null) return '';
  const s = Math.floor(secs);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};


/** Clicks outside ref close something (popovers, menus). */
export function useOutside<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', on);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', on);
      window.removeEventListener('keydown', key);
    };
  }, [open, close]);
  return ref;
}

/** "Why this result": the two rankings that were fused, and what matched. */
export function WhyPopover({ why, model, mode }: { why: Why; model?: string; mode: SearchResponse['mode'] }) {
  const { t, num } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  const kw = why.bm25 != null ? Math.min(1, why.bm25 / 12) : 0;
  const mean = why.vector != null ? Math.max(0, Math.min(1, why.vector)) : 0;
  const row = (icon: string, label: string, value: ReactNode, meter: number, rank: number | null, off: boolean) => (
    <div className={cx('lib-why-row', off && 'off')}>
      <div className="row">
        <Icon name={icon} size={14} />
        <span className="grow">{label}</span>
        <span className="mono tiny">{value}</span>
      </div>
      <Meter value={meter} />
      <span className="tiny muted">{off ? t('Not used in this mode', 'غير مستخدم في هذا النمط') : rank ? t(`Ranked #${rank} in this list`, `الترتيب ${num(rank)} في هذه القائمة`) : t('No match in this list', 'لا تطابق في هذه القائمة')}</span>
    </div>
  );
  return (
    <div className="lib-why" ref={ref}>
      <button type="button" className={cx('btn sm ghost', open && 'on')} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon name="lightbulb" />
        {t('Why this result', 'لماذا هذه النتيجة')}
      </button>
      {open && (
        <div className="lib-why-pop" role="dialog">
          <div className="row between">
            <b>{t(`Result #${why.rank}`, `النتيجة رقم ${num(why.rank)}`)}</b>
            {why.coverage != null && <Badge tone={why.coverage >= 0.5 ? 'ok' : 'outline'}>{t(`Covers ${Math.round(why.coverage * 100)}% of the question`, `يغطي ${num(Math.round(why.coverage * 100))}٪ من السؤال`)}</Badge>}
          </div>
          {row('text-search', t('Keyword match', 'تطابق الكلمات'), why.bm25 != null ? num(why.bm25, { maximumFractionDigits: 1 }) : '—', kw, why.keywordRank, mode === 'semantic')}
          {row('blend', t('Meaning match', 'تطابق المعنى'), why.vector != null ? num(why.vector, { maximumFractionDigits: 2 }) : '—', mean, why.vectorRank, mode === 'keyword')}
          {why.matched.length > 0 && (
            <div className="row wrap gap-4">
              <span className="tiny muted">{t('Words found:', 'كلمات وُجدت:')}</span>
              {why.matched.map((w) => (
                <span key={w} className="lib-word">
                  {w}
                </span>
              ))}
            </div>
          )}
          {why.table && <p className="tiny muted">{t('Lifted a little: the question asks for a number and this is table data.', 'رُفعت قليلًا: السؤال يطلب رقمًا وهذه بيانات جدول.')}</p>}
          {why.related && <p className="tiny muted">{t('Found through related words (for example "elderly" for "senior").', 'وُجدت عبر كلمات ذات صلة (مثل «المسنين» بدل «كبار السن»).')}</p>}
          <p className="tiny muted">
            {mode === 'hybrid'
              ? t('Both lists are merged by reciprocal rank fusion: passages high in both come first.', 'تُدمج القائمتان بطريقة دمج الترتيب المتبادل، فتتقدّم المقاطع المرتفعة في القائمتين.')
              : mode === 'keyword'
                ? t('Keyword search only (BM25 over Arabic-normalised text).', 'بحث بالكلمات فقط (BM25 على نص عربي موحّد).')
                : t('Meaning search only.', 'بحث بالمعنى فقط.')}
            {model ? ` ${t('Meaning model:', 'نموذج المعنى:')} ${model}.` : ''}
          </p>
        </div>
      )}
    </div>
  );
}

/** Counted nouns in both languages: "1 document" / "3 documents", "مستند واحد" / "3 مستندات" / "25 مستندًا". */
const NOUNS = {
  document: { en: ['document', 'documents'], ar: ['مستند واحد', 'مستندان', 'مستندات', 'مستندًا'] },
  passage: { en: ['passage', 'passages'], ar: ['مقطع واحد', 'مقطعان', 'مقاطع', 'مقطعًا'] },
  image: { en: ['image', 'images'], ar: ['صورة واحدة', 'صورتان', 'صور', 'صورة'] },
  person: { en: ['person', 'people'], ar: ['شخص واحد', 'شخصان', 'أشخاص', 'شخصًا'] },
  row: { en: ['row', 'rows'], ar: ['صف واحد', 'صفان', 'صفوف', 'صفًا'] },
  column: { en: ['column', 'columns'], ar: ['عمود واحد', 'عمودان', 'أعمدة', 'عمودًا'] },
  slide: { en: ['slide', 'slides'], ar: ['شريحة واحدة', 'شريحتان', 'شرائح', 'شريحة'] },
} as const;
export function useCount() {
  const { lang, num } = useI18n();
  return (n: number, noun: keyof typeof NOUNS) => {
    const w = NOUNS[noun];
    if (lang !== 'ar') return `${num(n)} ${n === 1 ? w.en[0] : w.en[1]}`;
    if (n === 1 || n === 2) return w.ar[n - 1];
    const r = n % 100;
    return `${num(n)} ${r >= 3 && r <= 10 ? w.ar[2] : w.ar[3]}`;
  };
}

/** Model names come from the server in English; the built-in one gets an Arabic name here. */
export function useModelName() {
  const { t } = useI18n();
  return (m?: { kind: string; name: string } | null) => {
    if (!m) return '';
    if (m.kind === 'hash') return t('Built-in offline embeddings', 'تضمينات مدمجة تعمل دون اتصال');
    return m.name.replace(/\s*\(local\)$/, '') + t(' (local)', ' (محلي)');
  };
}

/** Bilingual collection name. */
export function useCollectionName(meta?: LibraryMeta) {
  const { tx } = useI18n();
  return (id: string) => {
    const c = meta?.collections.find((x) => x.id === id);
    return c ? tx(c.name as Bi) : id;
  };
}
