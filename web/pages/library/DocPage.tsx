// Document viewer: the text with its locators (§4.2, p. 3, 00:12:31), its versions and who can see
// it. ?chunk=<id> scrolls to the cited passage and highlights it, so citations land on the place.
import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TIMED } from '../../lib/files.ts';
// Also shown outside the Library (the source reader), so it brings its own styles.
import './library.css';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { scrollBehavior } from '../../lib/viewport.ts';
import { Avatar, Badge, Cls, Empty, Icon, Loading, Markdown, RelTime, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { openChangeAccess, openUpload } from './Upload.tsx';
import {
  KIND_TEXT,
  KindTile,
  LangChip,
  StatusBadge,
  docDir,
  fileSize,
  fmtTime,
  ownTitle,
  personName,
  personTitle,
  useCollectionName,
  useCount,
  useLibraryMeta,
  useModelName,
  useValidity,
  versionLabel,
  type DocSummary,
  type Embedder,
  type LibraryMeta,
  type Person,
} from './shared.tsx';

// ---- shapes (GET /api/library/documents/:id) ------------------------------------------------

export interface Passage {
  id: string;
  ord: number;
  section: string | null;
  heading: string | null;
  level: number | null;
  head: boolean;
  label: string;
  page: number | null;
  t: number | null;
  tEnd: number | null;
  speaker: string | null;
  text: string;
}
interface Cue {
  i: number;
  start: number;
  end: number;
  speaker: string | null;
  text: string;
  chunk?: number;
}
interface AccessPerson extends Person {
  clearance: DataClass;
  via?: string;
  reason?: 'clearance' | 'not_listed';
}
interface Access {
  classification: DataClass;
  classLabel: { en: string; ar: string };
  rules: { principal: string; kind: string; label: { en: string; ar: string }; members: number; allowed: number }[];
  people: AccessPerson[];
  blocked: AccessPerson[];
}
export interface DocDetail extends DocSummary {
  meta: {
    columns?: string[];
    rows?: string[][];
    totalRows?: number;
    sheets?: { name: string; columns: string[]; rows: string[][]; totalRows?: number; rowsRead?: number }[];
    /** Sheets the workbook hides, by name: not read (issue 222). */
    hiddenSheets?: string[];
    /** Formula cells, and how many have no value saved in the file. */
    formulas?: { cells: number; notWorkedOut?: number };
    cues?: Cue[];
    notes?: string[];
    duration?: number;
    speakers?: string[];
    pages?: number;
    slides?: number;
    /** What the file hides from its reader: Word's hidden passages, Excel's hidden rows and columns, hidden slides. */
    hidden?: { text?: number; rows?: number; columns?: number; slides?: number };
    mail?: { subject?: string | null; from?: string | null; replyTo?: string | null; to?: string | null; cc?: string | null; date?: string | null; attachments?: string[] };
    pageTitle?: string | null;
    /** Where an imported document was read from (Library "From a link", or a chat attachment). */
    source?: { url?: string; finalUrl?: string; fetchedAt?: string; contentType?: string; attachment?: boolean };
    /** Text recognition: scanned PDF pages, or the text in an image. */
    ocr?: { engine?: string | null; via?: 'builtin' | 'model' | null; note?: string | null; pages?: number[]; confidence?: number | null; lowConfidence?: number[]; notRead?: number[]; failed?: { page: number; reason: string }[] | string; off?: boolean; stamped?: number[]; unsure?: { page?: number; text: string; line: string }[]; unsureCount?: number };
    /** Speech to text for a recording. */
    speech?: { engine: string; via: 'builtin' | 'model'; language?: string | null; note?: string | null; truncated?: boolean };
  };
  fileUrl: string;
  sha256: string | null;
  createdBy: Person | null;
  createdAt: string;
}
export interface DocResponse {
  /** The file and its text are gone. Only the notice comes back (issue 488). */
  withdrawn?: boolean;
  document: DocDetail;
  passages: Passage[];
  versions: (DocSummary & { isThis: boolean })[];
  supersededBy: DocSummary | null;
  pair: DocSummary | null;
  access: Access;
  index: Embedder;
}
export interface OutlineItem {
  id: string;
  ord: number;
  label: string;
  text: string;
  level: number;
}

const MD_KINDS = new Set(['md', 'docx', 'odt', 'html', 'eml']);

// The shared renderer turns every newline into a line break (right for chat). Source files wrap
// long lines by hand, so rejoin a line to a long previous line that stops mid-sentence; short
// lines ("Reference: {{ref}}" / "Date: {{date}}" in letters) keep their breaks.
const BLOCK_START = /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||<|(-{3,}|\*{3,}|_{3,})$)/;
function unwrapSoftBreaks(md: string) {
  const out: string[] = [];
  let fence = false;
  for (const line of md.split('\n')) {
    const s = line.trim();
    if (/^(```|~~~)/.test(s)) fence = !fence;
    if (fence || /^(```|~~~)/.test(s)) {
      out.push(line);
      continue;
    }
    const prev = (out[out.length - 1] ?? '').trimEnd();
    // Quoted lines continue a quote: compare what is inside the ">".
    const quoted = /^>/.test(s) && /^\s*>/.test(prev);
    const text = quoted ? s.replace(/^>\s?/, '') : s;
    const before = quoted ? prev.trim().replace(/^>\s?/, '') : prev.trim();
    const prevOpen = before.length >= 50 && !/^(#{1,6}\s|\|)/.test(before) && (!/[.!?؟]$/.test(before) || /^\p{Ll}/u.test(text));
    if (text && (quoted || !BLOCK_START.test(s)) && prevOpen) out[out.length - 1] = `${prev} ${text}`;
    else out.push(line);
  }
  return out.join('\n');
}
const MAX_ROWS = 500;

/**
 * What picking a passage does (a § in the margin, a contents entry, a transcript time). On the
 * document page it puts ?chunk= in the address; the source reader in a chat keeps it local instead.
 */
const PickCtx = createContext<(id: string) => void>((id) => setQuery('chunk', id));
export const PickProvider = PickCtx.Provider;
const usePick = () => useContext(PickCtx);
const humanise = (h: string) => h.replace(/[_-]+/g, ' ');
const isNumber = (v?: string) => !!v && /^-?[\d,.]+%?$/.test(v.trim());

/** The transcript passage covering a time such as "00:12:31" or "752", else the last one before it. */
export function passageAtTime(passages: Passage[], t: string | null) {
  if (!t || !/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(t)) return null;
  const secs = t.split(':').map(Number).reduce((a, x) => a * 60 + x, 0);
  const timed = passages.filter((p) => p.t != null && p.tEnd != null);
  const at = timed.find((p) => p.t! <= secs && p.tEnd! >= secs) || [...timed].reverse().find((p) => p.t! <= secs);
  return at?.id ?? null;
}

/** Day after a date (a superseded version ends the day before its successor starts). */
const dayAfter = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export function DocPage({ id, route }: { id: string; route: Route }) {
  const { t } = useI18n();
  const s = useApi<DocResponse>(`library/documents/${encodeURIComponent(id)}`, [id]);
  const meta = useLibraryMeta();
  useEvents(['global'], (ev) => ev.type === 'library.changed' && s.reload(true));
  const data = s.data && s.data.document.id === id ? s.data : undefined;
  // ?chunk=<passage id> from citations, or ?t=00:12:31 ("jump to quote") for transcripts.
  const chunk = route.query.get('chunk') || (data ? passageAtTime(data.passages, route.query.get('t')) : null);

  // The cited passage comes into view once the text is on screen; otherwise start at the top.
  useEffect(() => {
    if (!data) return;
    const el = chunk ? document.getElementById(chunk) : null;
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: 'center', behavior: scrollBehavior() }));
    else document.getElementById('main')?.scrollTo({ top: 0 });
  }, [data?.document.id, chunk]);

  if (s.error && !data)
    return (
      <div className="page narrow">
        <div className="card">
          <Empty
            icon="file-lock-2"
            title={t('This document is not available', 'هذا المستند غير متاح')}
            action={
              <div className="row wrap" style={{ justifyContent: 'center' }}>
                <Link to="/library" className="btn primary sm">
                  <Icon name="arrow-left" />
                  {t('Back to the library', 'العودة إلى المكتبة')}
                </Link>
                {/* Retrying cannot help when the answer was "not found or not yours" (our own 404). */}
                {!/does not exist|not have access/i.test(s.error) && (
                  <button className="btn sm" onClick={() => s.reload()}>
                    {t('Try again', 'إعادة المحاولة')}
                  </button>
                )}
              </div>
            }
          >
            {t('It does not exist, or you do not have access to it. Access is checked for every document and every passage.', 'المستند غير موجود أو ليست لديك صلاحية الاطلاع عليه. يُتحقق من الصلاحية لكل مستند وكل مقطع.')}
          </Empty>
        </div>
      </div>
    );
  if (!data) return <DocSkeleton />;
  if (data.withdrawn || data.document.withdrawn) return <WithdrawnDoc document={data.document} meta={meta.data} />;
  return <DocView data={data} chunk={chunk} canUpload={!!meta.data?.canUpload} meta={meta.data} />;
}

/** The row stays so a citation can find it. The file and the text do not (issue 488). */
function WithdrawnDoc({ document: d, meta }: { document: DocDetail; meta?: LibraryMeta }) {
  const { t, tx } = useI18n();
  const collectionName = useCollectionName(meta);
  const notice = d.notice || { en: 'This document was withdrawn.', ar: 'سُحب هذا المستند.' };
  return (
    <div className="page narrow">
      <nav className="lib-crumbs small" aria-label={t('Breadcrumb', 'مسار التنقل')}>
        <Link to="/library">{t('Library', 'المكتبة')}</Link>
        <Icon name="chevron-right" size={13} />
        <Link to={`/library?c=${encodeURIComponent(d.collection)}`}>{collectionName(d.collection)}</Link>
      </nav>
      <header className="lib-dochead">
        <KindTile kind={d.kind} size="lg" />
        <div className="grow">
          <h1 dir="auto">{ownTitle(d)}</h1>
          <div className="lib-doc-badges">
            <Cls c={d.classification} />
          </div>
        </div>
      </header>
      <div className="card attention lib-banner" role="status">
        <Icon name="file-x" size={18} />
        <div className="grow">
          <b>{tx(notice)}</b>
          <p className="small">{t('The file and its text are no longer in the library. A citation that used them says so, and does not repeat the text.', 'لم يعد الملف ونصه في المكتبة. والاستشهاد الذي استخدمهما يذكر ذلك، ولا يعيد النص.')}</p>
        </div>
      </div>
    </div>
  );
}

function DocSkeleton() {
  return (
    <div className="page lib-docpage" aria-busy>
      <div className="lib-dochead">
        <div className="skeleton" style={{ width: 44, height: 44, borderRadius: 12 }} />
        <div className="grow col gap-12">
          <div className="skeleton" style={{ height: 30, width: '55%' }} />
          <div className="skeleton" style={{ height: 14, width: '35%' }} />
        </div>
      </div>
      <div className="lib-docwrap">
        <div className="lib-docgrid">
          <div className="card pad lib-article-skel">
            <Loading lines={10} />
          </div>
        </div>
      </div>
    </div>
  );
}

function DocView({ data, chunk, canUpload, meta }: { data: DocResponse; chunk: string | null; canUpload: boolean; meta?: LibraryMeta }) {
  const { t, tx, lang, date } = useI18n();
  const { me, hasRole } = useSession();
  const collectionName = useCollectionName(meta);
  const validity = useValidity();
  const d = data.document;
  const dir = docDir(d.lang);
  // Images have no language of their own: lead with the reader's language.
  const isImage = d.kind === 'image';
  const leadAr = isImage ? lang === 'ar' && !!d.title_ar : d.lang === 'ar';
  const title = isImage ? (leadAr ? d.title_ar! : d.title) : ownTitle(d);
  const otherTitle = leadAr ? (d.title !== title ? d.title : null) : d.title_ar && d.title_ar !== title ? d.title_ar : null;
  const outline = useMemo(() => buildOutline(data, t), [data, lang]);
  const spy = useScrollSpy(data.passages, outline);
  const chunkOrd = data.passages.find((p) => p.id === chunk)?.ord;
  const activeOutline = itemFor(outline, spy ?? chunkOrd);
  // The person who added an uploaded document, or an administrator (issue 488). A document that came with the organisation stays.
  const canRetire = d.source === 'upload' && (d.createdBy?.id === me?.user?.id || hasRole('admin'));
  const newerTwin = (data.versions || []).find((v) => v.lang && v.lang !== d.lang && v.status === 'current' && (v.validFrom || '') > (d.validFrom || ''));
  const withdraw = async () => {
    const ok = await confirmDialog({
      title: t('Withdraw this document?', 'سحب هذا المستند؟'),
      body: t('The file and its text leave search. A citation that used them will say the document was withdrawn, and will not repeat the text. The title stays.', 'يخرج الملف ونصه من البحث. والاستشهاد الذي استخدمهما سيذكر أن المستند سُحب، ولن يعيد النص. ويبقى العنوان.'),
      confirm: t('Withdraw', 'سحب'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`library/documents/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
      toast(t('This document was withdrawn.', 'سُحب هذا المستند.'));
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="page lib-docpage">
      <nav className="lib-crumbs small" aria-label={t('Breadcrumb', 'مسار التنقل')}>
        <Link to="/library">{t('Library', 'المكتبة')}</Link>
        <Icon name="chevron-right" size={13} />
        <Link to={`/library?c=${encodeURIComponent(d.collection)}`}>{collectionName(d.collection)}</Link>
      </nav>

      <header className="lib-dochead rise">
        <KindTile kind={d.kind} size="lg" />
        <div className="grow lib-dochead-titles">
          <h1 dir={isImage ? (leadAr ? 'rtl' : 'ltr') : dir} lang={isImage ? (leadAr ? 'ar' : 'en') : d.lang || undefined}>
            {title}
          </h1>
          {otherTitle && (
            <div className="lib-doc-alt" dir={leadAr ? 'ltr' : 'rtl'}>
              {otherTitle}
            </div>
          )}
          <div className="lib-doc-badges">
            <Cls c={d.classification} />
            {d.version && <Badge tone="mono">{versionLabel(d.version)}</Badge>}
            <StatusBadge status={d.status} from={d.validFrom} />
            {!isImage && (
              <span className="lib-badge-lang">
                <LangChip lang={d.lang} />
                {d.lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')}
              </span>
            )}
            <span className="tiny muted">{tx(KIND_TEXT[d.kind] || KIND_TEXT.md)}</span>
            <span className="tiny muted">· {validity(d.validFrom, d.validTo)}</span>
          </div>
        </div>
        <div className="lib-dochead-actions">
          {data.pair && (
            <Link to={`/library/doc/${data.pair.id}`} className="btn sm">
              <Icon name="languages" />
              {data.pair.lang === 'ar' ? t('Read in العربية', 'اقرأ بالعربية') : t('Read in English', 'اقرأ بالإنجليزية')}
            </Link>
          )}
          {d.meta.source?.finalUrl && (
            <a className="btn sm" href={d.meta.source.finalUrl} target="_blank" rel="noopener noreferrer">
              <Icon name="globe" />
              {t('Open the page', 'فتح الصفحة')}
            </a>
          )}
          <a className="btn sm" href={d.fileUrl} target="_blank" rel="noreferrer">
            <Icon name="external-link" />
            {d.meta.source?.finalUrl ? t('Saved copy', 'النسخة المحفوظة') : t('Open original', 'فتح الملف الأصلي')}
          </a>
          {canUpload && d.kind !== 'image' && d.status !== 'superseded' && (
            <button className="btn sm" onClick={() => openUpload({ meta, collection: d.collection, replaces: d })}>
              <Icon name="file-plus-2" />
              {t('New version', 'إصدار جديد')}
            </button>
          )}
          {canRetire && (
            <button className="btn sm" onClick={() => openChangeAccess(d, data.access.rules)}>
              <Icon name="shield" />
              {t('Change access', 'تغيير الاطلاع')}
            </button>
          )}
          {canRetire && (
            <button className="btn sm" onClick={withdraw}>
              <Icon name="file-x" />
              {t('Withdraw', 'سحب')}
            </button>
          )}
        </div>
      </header>

      {d.status === 'superseded' && (
        <div className="card attention lib-banner">
          <Icon name="history" size={18} />
          <div className="grow">
            <b>{d.validTo ? t(`Replaced on ${date(dayAfter(d.validTo))}`, `حلّ محله إصدار أحدث في ${date(dayAfter(d.validTo))}`) : t('Replaced by a newer version', 'حلّ محله إصدار أحدث')}</b>
            <p className="small">
              {t(
                'This version stays readable for the record. Search and the agent use the version in force unless someone asks about an earlier date.',
                'يبقى هذا الإصدار متاحًا للرجوع إليه. يعتمد البحث والوكيل على الإصدار الساري ما لم يُسأل عن تاريخ سابق.',
              )}
            </p>
          </div>
          {data.supersededBy && (
            <Link to={`/library/doc/${data.supersededBy.id}`} className="btn sm primary">
              {t(`Open ${versionLabel(data.supersededBy.version) || 'the current version'}`, `فتح ${versionLabel(data.supersededBy.version) || 'الإصدار الساري'}`)}
              <Icon name="arrow-right" />
            </Link>
          )}
        </div>
      )}
      {d.status === 'expired' && (
        <div className="card lib-banner">
          <Icon name="calendar-x-2" size={18} />
          <div className="grow">
            <b>{t(`Expired on ${date(d.validTo)}`, `انتهى العمل به في ${date(d.validTo)}`)}</b>
            <p className="small muted">{t('Kept for the record and left out of default search.', 'محفوظ للرجوع إليه ومستبعد من البحث الافتراضي.')}</p>
          </div>
        </div>
      )}
      {d.status === 'upcoming' && (
        <div className="card lib-banner info">
          <Icon name="calendar-clock" size={18} />
          <div className="grow">
            <b>{t(`Comes into force on ${date(d.validFrom)}`, `يسري اعتبارًا من ${date(d.validFrom)}`)}</b>
            <p className="small muted">{t('Until then, search and the agent use the version in force today.', 'حتى ذلك الحين يعتمد البحث والوكيل على الإصدار الساري اليوم.')}</p>
          </div>
        </div>
      )}
      {d.needsMatch && d.twinNotice && (
        <div className="card attention lib-banner">
          <Icon name="languages" size={18} />
          <div className="grow">
            <b>{tx(d.twinNotice)}</b>
            <p className="small">{t('This language stays in search. It is not closed on its own.', 'تبقى هذه اللغة في البحث. ولا تُغلق من تلقاء نفسها.')}</p>
          </div>
          {newerTwin && (
            <Link to={`/library/doc/${newerTwin.id}`} className="btn sm">
              {t(newerTwin.version ? `Open version ${newerTwin.version}` : 'Open the newer version', newerTwin.version ? `فتح الإصدار ${newerTwin.version}` : 'فتح الإصدار الأحدث')}
              <Icon name="arrow-right" />
            </Link>
          )}
        </div>
      )}

      <MachineRead d={d} />

      <div className="lib-docwrap">
        <div className={cx('lib-docgrid', !outline.length && 'no-outline')}>
          {outline.length > 0 && <Outline items={outline} active={activeOutline} kind={d.kind} />}

          <article className={cx('card lib-article', `k-${d.kind}`)} dir={dir} lang={d.lang || undefined}>
            <DocBody data={data} chunk={chunk} />
          </article>

          <aside className="lib-aside">
            <WhoCanSee access={data.access} />
            <Details data={data} collectionName={collectionName} />
            {data.versions.length > 1 && <Versions versions={data.versions} />}
          </aside>
        </div>
      </div>
    </div>
  );
}

/** The whole document in its own form: text, transcript, table or image, with the cited passage marked. */
export function DocBody({ data, chunk }: { data: DocResponse; chunk: string | null }) {
  const k = data.document.kind;
  if (TIMED.has(k)) return <Transcript data={data} chunk={chunk} />;
  if (k === 'csv' || k === 'xlsx') return <DataTable data={data} chunk={chunk} />;
  if (k === 'image') return <ImageView data={data} chunk={chunk} />;
  return <TextBody data={data} chunk={chunk} />;
}

// ---- outline ------------------------------------------------------------------------------

export function buildOutline(data: DocResponse, t: (en: string, ar?: string) => string): OutlineItem[] {
  const { document: d, passages } = data;
  const clip = (s: string, n = 64) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);
  if (d.kind === 'image') return [];
  if (TIMED.has(d.kind)) {
    const cues = d.meta.cues || [];
    return passages.map((p) => {
      const mine = cues.filter((c) => c.chunk === p.ord);
      if (!mine.length) return { id: p.id, ord: p.ord, label: '', text: t('Meeting notes', 'ملاحظات الاجتماع'), level: 1 };
      const who = [...new Set(mine.map((c) => c.speaker).filter(Boolean))].join(', ');
      return { id: p.id, ord: p.ord, label: fmtTime(p.t), text: clip(who || mine[0].text, 40), level: 1 };
    });
  }
  if (d.kind === 'csv' || d.kind === 'xlsx') {
    const sheets = d.meta.sheets?.length ? d.meta.sheets : [{ name: '', columns: [], rows: d.meta.rows || [] }];
    const many = sheets.length > 1;
    const out: OutlineItem[] = [];
    for (const p of passages) {
      const cols = many && /^\d+:cols$/.test(p.section || '');
      if (cols) {
        out.push({ id: p.id, ord: p.ord, label: '', text: clip(sheets[Number(p.section!.split(':')[0]) - 1]?.name || p.heading || '', 32), level: 1 });
        continue;
      }
      const g = groupOf(p);
      if (!g) continue;
      const first = sheets[g.sheet - 1]?.rows?.[g.a - 1]?.find((c) => c && c.trim()) || '';
      out.push({ id: p.id, ord: p.ord, label: `${g.a}–${g.b}`, text: clip(first, 24), level: many ? 2 : 1 });
    }
    return out;
  }
  if (d.kind === 'pptx') {
    return passages.filter((p) => /^S\d+$/.test(p.section || '')).map((p) => ({ id: p.id, ord: p.ord, label: p.section!.slice(1), text: clip(p.heading || p.text.split('\n')[0], 48), level: 1 }));
  }
  const heads = passages.filter((p) => p.head && p.heading);
  if (heads.length) {
    const top = Math.min(...heads.map((p) => p.level || 2));
    const item = (p: Passage, text: string) => ({
      id: p.id,
      ord: p.ord,
      label: p.section ? sectionMark(p.section) : '',
      text: clip(text),
      level: Math.min(3, Math.max(1, (p.level || top) - top + 1)),
    });
    const items = heads.map((p) => {
      const text = p.section ? p.heading!.replace(/^[\d٠-٩]+(\.[\d٠-٩]+)*\.?\s+/, '') : p.heading!;
      return item(p, text);
    });
    // A numbered sentence is its own passage. It belongs in the contents under its clause number (issue 452).
    for (const p of passages) {
      if (p.head || !p.section || !clauseLike(p.section)) continue;
      items.push(item(p, p.text.split('\n')[0]));
    }
    items.sort((a, b) => a.ord - b.ord);
    return items;
  }
  if (d.kind === 'pdf') {
    const seen = new Set<number>();
    return passages.filter((p) => p.page && !seen.has(p.page) && seen.add(p.page)).map((p) => ({ id: p.id, ord: p.ord, label: '', text: t(`Page ${p.page}`, `صفحة ${p.page}`), level: 1 }));
  }
  return passages.length > 1 ? passages.slice(0, 40).map((p) => ({ id: p.id, ord: p.ord, label: p.label, text: clip(p.text.split('\n')[0], 40), level: 1 })) : [];
}

/** The outline entry a passage falls under: the last one that starts at or before it. */
function itemFor(items: OutlineItem[], ord?: number | null) {
  if (ord == null) return null;
  let hit: OutlineItem | null = null;
  for (const it of items) if (it.ord <= ord) hit = it;
  return hit?.id ?? null;
}

/** Which passage is being read: the first one crossing the upper third of the scroll area. */
function useScrollSpy(passages: Passage[], outline: OutlineItem[]) {
  const [ord, setOrd] = useState<number | null>(null);
  useEffect(() => {
    setOrd(null);
    if (outline.length < 2 || typeof IntersectionObserver === 'undefined') return;
    const root = document.getElementById('main');
    const seen = new Map<number, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(Number((e.target as HTMLElement).dataset.ord), e.isIntersecting);
        const visible = [...seen.entries()].filter(([, v]) => v).map(([k]) => k);
        if (visible.length) setOrd(Math.min(...visible));
      },
      { root, rootMargin: '-15% 0px -60% 0px' },
    );
    const els = document.querySelectorAll<HTMLElement>('.lib-article [data-ord]');
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [passages, outline]);
  return ord;
}

function Outline({ items, active, kind }: { items: OutlineItem[]; active: string | null; kind: string }) {
  const { t } = useI18n();
  const pick = usePick();
  const title = kind === 'vtt' ? t('Moments', 'محطات الاجتماع') : TIMED.has(kind) ? t('Moments', 'محطات التسجيل') : kind === 'csv' || kind === 'xlsx' ? t('Row groups', 'مجموعات الصفوف') : kind === 'pptx' ? t('Slides', 'الشرائح') : t('Contents', 'المحتويات');
  return (
    <nav className="lib-outline" aria-label={title}>
      <div className="caps">{title}</div>
      <ol>
        {items.map((it) => (
          <li key={it.id} className={cx(`l${it.level}`, it.id === active && 'on')}>
            <button type="button" onClick={() => pick(it.id)} aria-current={it.id === active ? 'location' : undefined}>
              {it.label && (
                <span className="lib-outline-no mono" dir="ltr">
                  {it.label}
                </span>
              )}
              <span className="lib-outline-text" dir="auto">
                {it.text}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

// ---- bodies -------------------------------------------------------------------------------

function passageMark(p: Passage) {
  // Slides ("S3") and line ranges ("L41") show their number. A plain number shows §.
  // Article 5, 1.1(a) and المادة 5 already are the label a person sees (issue 452).
  return /^[SL]\d+$/.test(p.section || '') ? p.section!.slice(1) : p.section && !GROUP.test(p.section) ? sectionMark(p.section) : p.label.length <= 6 ? p.label : '';
}

function Gutter({ p }: { p: Passage }) {
  const { t } = useI18n();
  const pick = usePick();
  const label = passageMark(p);
  if (!label) return null;
  return (
    <button type="button" className="lib-gutter mono" onClick={() => pick(p.id)} title={t('Link to this passage', 'رابط هذا المقطع')}>
      <bdi dir="ltr">{label}</bdi>
    </button>
  );
}

function Heading({ level, children }: { level: number | null; children: ReactNode }) {
  const l = Math.min(4, Math.max(2, level || 2));
  return l === 2 ? <h2 className="lib-h">{children}</h2> : l === 3 ? <h3 className="lib-h">{children}</h3> : <h4 className="lib-h">{children}</h4>;
}

function TextBody({ data, chunk }: { data: DocResponse; chunk: string | null }) {
  const { t } = useI18n();
  const d = data.document;
  const md = MD_KINDS.has(d.kind);
  const ocrPages = new Set(d.meta.ocr?.pages || []);
  if (!data.passages.length) return <Empty icon="file-question" title={t('No readable text', 'لا يوجد نص مقروء')} />;
  // A long clause number (Article 5, Schedule 1) widens the margin for the whole document (issue 452).
  const wide = data.passages.some((p) => passageMark(p).length > 6);
  return (
    <div className={cx('lib-text', wide && 'lib-wide-nos')}>
      {data.passages.map((p, i) => {
        const prev = data.passages[i - 1];
        const pageBreak = d.kind === 'pdf' && p.page != null && p.page !== prev?.page;
        return (
          <Fragment key={p.id}>
            {pageBreak && (
              <div className="lib-pagebreak" aria-hidden={i === 0}>
                <span>
                  {t(`Page ${p.page}`, `صفحة ${p.page}`)}
                  {ocrPages.has(p.page!) && (
                    <em className="lib-ocrmark">
                      <Icon name="scan-text" size={12} />
                      {t('scan, machine-read', 'مسح ضوئي، قراءة آلية')}
                    </em>
                  )}
                </span>
              </div>
            )}
            <section id={p.id} data-ord={p.ord} className={cx('lib-passage', p.id === chunk && 'hit', !p.text && 'only-head')}>
              {p.head && p.heading && p.text.trim() === p.heading.trim() ? (
                <div className="lib-passage-body lib-titleline">
                  <Gutter p={p} />
                  <Heading level={p.level}>{p.heading}</Heading>
                </div>
              ) : (
                <>
                  {p.head && p.heading && <Heading level={p.level}>{p.heading}</Heading>}
                  {p.text && (
                    <div className="lib-passage-body">
                      <Gutter p={p} />
                      {md ? <Markdown text={unwrapSoftBreaks(p.text)} autoDir={false} /> : <div className="lib-plain">{p.text}</div>}
                    </div>
                  )}
                </>
              )}
            </section>
          </Fragment>
        );
      })}
    </div>
  );
}

function Transcript({ data, chunk }: { data: DocResponse; chunk: string | null }) {
  const { t, num } = useI18n();
  const pick = usePick();
  const d = data.document;
  const m = d.meta;
  const cues = m.cues || [];
  const speakers = m.speakers || [];
  const byChunk = new Map<number, Cue[]>();
  for (const c of cues) if (c.chunk != null) byChunk.set(c.chunk, [...(byChunk.get(c.chunk) || []), c]);
  const notes = data.passages.find((p) => !byChunk.has(p.ord));
  // Recordings play above their transcript; a moment's time jumps the player there.
  const player = useRef<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(-1);
  const isMedia = d.kind === 'audio' || d.kind === 'video';
  const seek = (at: number, play: boolean) => {
    const el = player.current;
    if (!el) return;
    el.currentTime = at;
    if (play) void el.play().catch(() => {});
  };
  useEffect(() => {
    const p = data.passages.find((x) => x.id === chunk);
    if (p?.t != null) seek(p.t, false);
  }, [chunk]);
  const onTime = () => {
    const at = player.current?.currentTime ?? 0;
    const c = cues.find((x) => at >= x.start && at < x.end);
    const i = c ? c.i : -1;
    if (i !== playing) setPlaying(i);
  };
  return (
    <div className="lib-transcript">
      {isMedia && (
        <div className={cx('lib-player', d.kind === 'video' && 'video')}>
          {d.kind === 'video' ? (
            <video ref={(el) => void (player.current = el)} src={d.fileUrl} controls preload="metadata" onTimeUpdate={onTime} />
          ) : (
            <audio ref={(el) => void (player.current = el)} src={d.fileUrl} controls preload="metadata" onTimeUpdate={onTime} />
          )}
        </div>
      )}
      <div className="lib-transcript-head">
        <div className="lib-speakers">
          {speakers.map((s) => (
            <span key={s} className="lib-speaker">
              <Avatar name={s} size="sm" />
              {s}
              <span className="tiny muted">{num(cues.filter((c) => c.speaker === s).length)}</span>
            </span>
          ))}
        </div>
        <span className="tiny muted mono" dir="ltr">
          {fmtTime(m.duration)}
        </span>
      </div>
      {notes && (m.notes || []).length > 0 && (
        <section id={notes.id} data-ord={notes.ord} className={cx('lib-notes', notes.id === chunk && 'hit')}>
          <div className="caps">{t('Meeting notes', 'ملاحظات الاجتماع')}</div>
          <div className="lib-plain">{(m.notes || []).join('\n\n')}</div>
        </section>
      )}
      {data.passages
        .filter((p) => byChunk.has(p.ord))
        .map((p) => (
          <section key={p.id} id={p.id} data-ord={p.ord} className={cx('lib-cuegroup', p.id === chunk && 'hit')}>
            {byChunk.get(p.ord)!.map((c, i, arr) => {
              const same = i > 0 && arr[i - 1].speaker === c.speaker;
              return (
                <div key={c.i} className={cx('lib-cue', same && 'cont', c.i === playing && 'now')}>
                  <button
                    type="button"
                    className="lib-cue-time mono"
                    dir="ltr"
                    onClick={() => {
                      pick(p.id);
                      seek(c.start, true);
                    }}
                    title={isMedia ? t('Play from here', 'تشغيل من هنا') : t('Link to this moment', 'رابط هذه اللحظة')}
                  >
                    {fmtTime(c.start)}
                  </button>
                  <span className="lib-cue-who">{!same && c.speaker && <Avatar name={c.speaker} size="sm" />}</span>
                  <div className="lib-cue-body">
                    {!same && c.speaker && <b>{c.speaker}</b>}
                    <p>{c.text}</p>
                  </div>
                </div>
              );
            })}
          </section>
        ))}
    </div>
  );
}

/** Row-group sections: "12-17" for one table, "2:12-17" for the second sheet of a workbook. */
const GROUP = /^(?:(\d+):)?(\d+)-(\d+)$/;
/** A clause number Word or a typed article already shows, as opposed to a row group or a slide (issue 452). */
function clauseLike(section: string) {
  return /^(?:\d+(?:\.\d+)*(?:\([a-z]\))?|(?:Article|Schedule) \d+|(?:المادة|البند) \d+(?:\.\d+)*)$/i.test(section);
}
/** § for 4.2. A clause Word already numbered, or an article, keeps that label (issue 452). */
function sectionMark(section: string) {
  if (/^\d+(?:\.\d+)*$/.test(section)) return `§${section}`;
  if (/^(?:\d+(?:\.\d+)*\([a-z]\)|(?:Article|Schedule) \d+|(?:المادة|البند) \d+(?:\.\d+)*)$/i.test(section)) return section;
  return `§${section}`;
}
const groupOf = (p: Passage) => {
  const m = (p.section || '').match(GROUP);
  return m ? { p, sheet: m[1] ? Number(m[1]) : 1, a: Number(m[2]), b: Number(m[3]) } : null;
};

function DataTable({ data, chunk }: { data: DocResponse; chunk: string | null }) {
  const { t } = useI18n();
  const m = data.document.meta;
  const sheets = m.sheets?.length ? m.sheets : [{ name: '', columns: m.columns || [], rows: m.rows || [], totalRows: m.totalRows ?? (m.rows || []).length }];
  const many = sheets.length > 1;
  const groups = data.passages.map(groupOf).filter((g): g is NonNullable<ReturnType<typeof groupOf>> => !!g);
  return (
    <div className="lib-csv">
      {many && (
        <nav className="lib-sheets" aria-label={t('Sheets', 'الأوراق')}>
          {sheets.map((s, i) => (
            <a key={i} href={`#sheet-${i + 1}`} className="lib-sheet-tab" onClick={(e) => (e.preventDefault(), document.getElementById(`sheet-${i + 1}`)?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }))}>
              <Icon name="sheet" size={13} />
              <span dir="auto">{s.name}</span>
            </a>
          ))}
        </nav>
      )}
      {sheets.map((s, i) => (
        <SheetTable
          key={i}
          n={i + 1}
          name={many ? s.name : ''}
          cols={s.columns}
          rows={s.rows}
          total={s.totalRows ?? s.rows.length}
          groups={groups.filter((g) => g.sheet === i + 1)}
          head={data.passages.find((p) => (many ? p.section === `${i + 1}:cols` : !p.section))}
          chunk={chunk}
        />
      ))}
    </div>
  );
}

function SheetTable({ n, name, cols, rows, total, groups, head, chunk }: { n: number; name: string; cols: string[]; rows: string[][]; total: number; groups: { p: Passage; a: number; b: number }[]; head?: Passage; chunk: string | null }) {
  const { t, num } = useI18n();
  const hit = groups.find((g) => g.p.id === chunk);
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <div className="lib-sheet" id={`sheet-${n}`}>
      <div id={head?.id} data-ord={head?.ord} className={cx('lib-csv-head', head && head.id === chunk && 'hit')}>
        <Icon name={name ? 'sheet' : 'table-2'} size={15} />
        {name && (
          <b className="small" dir="auto">
            {name}
          </b>
        )}
        <span className="small muted">{t(`${num(total)} rows · ${num(cols.length)} columns`, `${num(total)} صفًا · ${num(cols.length)} أعمدة`)}</span>
        {hit && (
          <Badge tone="attention" icon="crosshair">
            {t(`Cited: ${hit.p.label}`, `المقطع المستشهد به: ${hit.p.label}`)}
          </Badge>
        )}
      </div>
      <div className="table-wrap lib-table-wrap">
        <table className="table lib-table">
          <thead>
            <tr>
              <th className="num">#</th>
              {cols.map((c, j) => (
                <th key={j}>{humanise(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => {
              const k = i + 1;
              const g = groups.find((x) => k >= x.a && k <= x.b);
              const first = g && g.a === k;
              return (
                <tr key={k} id={first ? g!.p.id : undefined} data-ord={first ? g!.p.ord : undefined} className={cx(hit && k >= hit.a && k <= hit.b && 'hit', first && k > 1 && 'grp')}>
                  <td className="num mono muted">{k}</td>
                  {cols.map((_, j) => (
                    <td key={j} className={cx(isNumber(r[j]) && 'num mono')}>
                      {r[j]}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {total > shown.length && <p className="tiny muted">{t(`Showing the first ${shown.length} of ${total} rows. Open the original for the rest.`, `يُعرض أول ${num(shown.length)} من ${num(total)} صفًا. افتح الملف الأصلي للباقي.`)}</p>}
    </div>
  );
}

function ImageView({ data, chunk }: { data: DocResponse; chunk: string | null }) {
  const { t } = useI18n();
  const d = data.document;
  // The first passage is the caption; the rest is text recognition found in the picture.
  const read = data.passages.slice(1);
  return (
    <figure className="lib-figure">
      <a href={d.fileUrl} target="_blank" rel="noreferrer" className="lib-figure-frame" title={t('Open full size', 'فتح بالحجم الكامل')}>
        <img src={d.fileUrl} alt={d.caption || ownTitle(d)} />
      </a>
      {(d.caption || d.tags?.length) && (
        <figcaption>
          {d.caption && <p dir="auto">{d.caption}</p>}
          {!!d.tags?.length && (
            <div className="row wrap gap-4">
              {d.tags.map((x) => (
                <span key={x} className="lib-word" dir="auto">
                  {x}
                </span>
              ))}
            </div>
          )}
        </figcaption>
      )}
      {read.length > 0 && (
        <div className="lib-imgtext">
          <div className="caps">
            <Icon name="scan-text" size={13} />
            {t('Text in the image', 'النص في الصورة')}
          </div>
          {read.map((p) => (
            <section key={p.id} id={p.id} data-ord={p.ord} className={cx('lib-passage', p.id === chunk && 'hit')}>
              <div className="lib-plain" dir="auto">
                {p.text}
              </div>
            </section>
          ))}
        </div>
      )}
    </figure>
  );
}

/** Names the engine in the reader's language ("this server" is the organisation's own machine). */
const engineName = (e: string, ar: boolean) => (ar ? e.replace(' (this server)', ' (خادم الجهة)') : e);

/**
 * Text a machine read (scans, photos of documents, recordings) is marked as such, with the engine
 * and how sure it was, so people check names and numbers against the original before quoting.
 */
export function MachineRead({ d }: { d: DocDetail }) {
  const { t, lang, num } = useI18n();
  const ar = lang === 'ar';
  const s = d.meta.speech;
  const o = d.meta.ocr;
  const list = (ps: number[]) => ps.map((n) => num(n)).join(ar ? '، ' : ', ');
  if (s)
    return (
      <div className="card lib-banner machine rise">
        <Icon name="audio-lines" size={18} />
        <div className="grow">
          <b dir="auto">{t(`Transcribed by ${engineName(s.engine, false)}`, `فرّغه آليًا: ${engineName(s.engine, true)}`)}</b>
          <p className="small">
            {t('Names, numbers and dates can be misheard. Play the moment before quoting it.', 'قد تُسمع الأسماء والأرقام والتواريخ خطأً. شغّل المقطع قبل الاقتباس منه.')}
            {s.truncated && ` ${t('Only the first part of the recording was transcribed; the limit is set under Settings → Reading files.', 'فُرّغ الجزء الأول فقط من التسجيل؛ يُضبط الحد من الإعدادات ← قراءة الملفات.')}`}
          </p>
          {s.note && <p className="tiny muted">{s.note}</p>}
        </div>
        {s.language && <Badge tone="mono">{s.language === 'ar' ? t('Arabic', 'العربية') : s.language === 'en' ? t('English', 'الإنجليزية') : s.language.toUpperCase()}</Badge>}
        <Badge tone={s.via === 'builtin' ? 'ok' : 'info'} icon={s.via === 'builtin' ? 'server' : 'route'}>
          {s.via === 'builtin' ? t('Stayed on this server', 'بقي على خادم الجهة') : t('Approved speech model', 'نموذج كلام معتمد')}
        </Badge>
      </div>
    );
  if (!o) return null;
  // A picture whose text recognition failed: say so, rather than show the picture as read.
  if (typeof o.failed === 'string')
    return (
      <div className="card lib-banner attention">
        <Icon name="scan-line" size={18} />
        <div className="grow">
          <b>{t('The text in this picture could not be read', 'تعذرت قراءة النص في هذه الصورة')}</b>
          <p className="small">{t('Searching the Library will not find words from it. Try again later, or ask an administrator to check Settings → Reading files.', 'لن يجد البحث في المكتبة كلمات منها. حاول لاحقًا، أو اطلب من المسؤول مراجعة الإعدادات ← قراءة الملفات.')}</p>
          <p className="tiny muted" dir="ltr">{o.failed}</p>
        </div>
      </div>
    );
  const failedPages = Array.isArray(o.failed) ? o.failed : [];
  if (o.off || !o.engine)
    return o.notRead?.length ? (
      <div className="card lib-banner attention">
        <Icon name="scan-line" size={18} />
        <div className="grow">
          <b>{t(`Page ${list(o.notRead)} had no text and was not read`, `لم تُقرأ الصفحة ${list(o.notRead)} لعدم وجود نص فيها`)}</b>
          <p className="small">{o.off ? t('Text recognition is switched off (Settings → Reading files).', 'التعرف على النص متوقف (الإعدادات ← قراءة الملفات).') : t('Nothing readable was found on it.', 'لم يُعثر فيها على نص مقروء.')}</p>
        </div>
      </div>
    ) : null;
  const conf = o.confidence;
  const low = o.lowConfidence || [];
  const pdf = d.kind === 'pdf';
  return (
    <div className="card lib-banner machine rise">
      <Icon name="scan-text" size={18} />
      <div className="grow">
        <b dir="auto">
          {pdf
            ? t(`${o.pages!.length === 1 ? `Page ${list(o.pages!)} is a scan` : `Pages ${list(o.pages!)} are scans`}, read by ${engineName(o.engine, false)}`, `${o.pages!.length === 1 ? `الصفحة ${list(o.pages!)} مسح ضوئي` : `الصفحات ${list(o.pages!)} مسح ضوئي`}، قرأها آليًا: ${engineName(o.engine, true)}`)
            : t(`Text in the picture read by ${engineName(o.engine, false)}`, `قرأ النص في الصورة آليًا: ${engineName(o.engine, true)}`)}
        </b>
        <p className="small">{t('Check names, numbers and dates against the original before quoting.', 'طابق الأسماء والأرقام والتواريخ مع الأصل قبل الاقتباس.')}</p>
        {(low.length > 0 || !!o.notRead?.length || !!failedPages.length) && (
          <p className="tiny">
            {low.length > 0 && t(`Hard to read: page ${list(low)}. `, `صعبة القراءة: الصفحة ${list(low)}. `)}
            {!!o.notRead?.length && t(`Not read (over the page limit): ${list(o.notRead)}. `, `لم تُقرأ (تجاوزت حد الصفحات): ${list(o.notRead)}. `)}
            {!!failedPages.length && t(`Could not be read: ${list(failedPages.map((f) => f.page))}.`, `تعذرت قراءتها: ${list(failedPages.map((f) => f.page))}.`)}
          </p>
        )}
        {!!o.unsure?.length && (
          <div className="lib-unsure">
            <p className="small">
              <b>{t(`Figures that may be misread (${num(o.unsureCount || o.unsure.length)})`, `أرقام قد تكون قُرئت خطأً (${num(o.unsureCount || o.unsure.length)})`)}</b>
              {' '}
              {t('The scan was hard to read here, so check each against the original before quoting it. Answers that use one say it is unsure.', 'تعذّرت قراءتها بثقة من المسح الضوئي، فطابق كلًّا منها مع الأصل قبل الاقتباس. والإجابات التي تستخدم أحدها تذكر أنه غير مؤكد.')}
            </p>
            <ul>
              {o.unsure.map((u, i) => (
                <li key={i} className="tiny">
                  {pdf && u.page ? <span className="muted">{t(`p. ${u.page}`, `ص ${num(u.page)}`)} · </span> : null}
                  {/* The line as read, with this figure marked; other doubtful figures on the line are shown plain. */}
                  <bdi dir="auto">
                    {u.line.split(/\[unsure: ([^\]]*)\]/).map((part, j) => (j % 2 === 0 ? part : part === u.text ? <mark key={j}>{part}</mark> : part))}
                  </bdi>
                </li>
              ))}
            </ul>
          </div>
        )}
        {o.note && <p className="tiny muted">{o.note}</p>}
      </div>
      {conf != null && (
        <Badge tone={conf >= 85 ? 'ok' : conf >= 70 ? 'info' : 'attention'} icon="gauge">
          {t(`${conf}% sure`, `ثقة ${num(conf)}٪`)}
        </Badge>
      )}
      <Badge tone={o.via === 'builtin' ? 'ok' : 'info'} icon={o.via === 'builtin' ? 'server' : 'route'}>
        {o.via === 'builtin' ? t('Stayed on this server', 'بقي على خادم الجهة') : t('Approved vision model', 'نموذج رؤية معتمد')}
      </Badge>
    </div>
  );
}

// ---- aside --------------------------------------------------------------------------------

const CLEARANCE_TEXT: Record<string, { en: string; ar: string }> = {
  public: { en: 'public', ar: 'العام' },
  internal: { en: 'internal', ar: 'الداخلي' },
  confidential: { en: 'confidential', ar: 'السري' },
  secret: { en: 'secret', ar: 'السري للغاية' },
};
const RULE_ICON: Record<string, string> = { all: 'building-2', group: 'users', role: 'id-card', user: 'user' };

function WhoCanSee({ access }: { access: Access }) {
  const { t, tx, num, lang } = useI18n();
  const count = useCount();
  const { me } = useSession();
  const [showBlocked, setShowBlocked] = useState(false);
  const level = tx(CLEARANCE_TEXT[access.classification]);
  const ruleText = (r: Access['rules'][number]) => tx(r.label);
  const labelFor = (p?: string) => {
    const r = access.rules.find((x) => x.principal === p);
    return r ? ruleText(r) : '';
  };
  const needs =
    access.classification === 'public' || access.classification === 'internal'
      ? t('Any member of staff on the list below can open it.', 'يمكن لأي موظف مدرج أدناه فتحه.')
      : t(`Only people cleared for ${level} information or higher, and only if they are on the list below.`, `فقط من لديهم تصريح للاطلاع على المعلومات ذات التصنيف ${level} أو أعلى، وبشرط أن يكونوا مدرجين أدناه.`);
  return (
    <section className="card lib-panel">
      <div className="lib-panel-head">
        <Icon name="shield-check" size={16} />
        <h3 className="grow">{t('Who can see this', 'من يمكنه الاطلاع')}</h3>
        <Cls c={access.classification} always />
      </div>
      <div className="lib-panel-body col gap-12">
        <p className="small">{needs}</p>
        <ul className="lib-rules">
          {access.rules.map((r) => (
            <li key={r.principal}>
              <Icon name={RULE_ICON[r.kind] || 'users'} size={14} />
              <span className="grow">{ruleText(r)}</span>
              <span className="tiny muted nowrap">{r.allowed === r.members ? count(r.members, 'person') : t(`${r.allowed} of ${r.members}`, `${num(r.allowed)} من ${num(r.members)}`)}</span>
            </li>
          ))}
        </ul>
        <div className="lib-people">
          <div className="caps">{t(`Can open it · ${access.people.length}`, `يمكنهم فتحه · ${num(access.people.length)}`)}</div>
          {access.people.map((p) => (
            <div key={p.id} className="lib-person">
              <Avatar name={p.name} id={p.id} size="sm" />
              <div className="grow">
                <div className="ellipsis small">
                  {personName(p, lang)}
                  {me?.user?.id === p.id && <span className="lib-you">{t('You', 'أنت')}</span>}
                </div>
                <div className="tiny muted ellipsis">{personTitle(p, lang) || labelFor(p.via)}</div>
              </div>
            </div>
          ))}
        </div>
        {access.blocked.length > 0 && (
          <div className="lib-people blocked">
            <button type="button" className="lib-disclose caps" onClick={() => setShowBlocked((v) => !v)} aria-expanded={showBlocked}>
              <Icon name={showBlocked ? 'chevron-down' : 'chevron-right'} size={13} />
              {t(`Cannot open it · ${access.blocked.length}`, `لا يمكنهم فتحه · ${num(access.blocked.length)}`)}
            </button>
            {showBlocked &&
              access.blocked.map((p) => (
                <div key={p.id} className="lib-person">
                  <Avatar name={p.name} id={p.id} size="sm" />
                  <div className="grow">
                    <div className="ellipsis small">
                      {personName(p, lang)}
                      {me?.user?.id === p.id && <span className="lib-you">{t('You', 'أنت')}</span>}
                    </div>
                    <div className="tiny muted">
                      {p.reason === 'clearance'
                        ? t(`On the list, but cleared only for ${tx(CLEARANCE_TEXT[p.clearance])} information`, `مدرج، لكن تصريحه يقتصر على المعلومات ذات التصنيف ${tx(CLEARANCE_TEXT[p.clearance])}`)
                        : t('Not on the access list', 'غير مدرج في قائمة الاطلاع')}
                    </div>
                  </div>
                  <Icon name="lock" size={13} className="muted" />
                </div>
              ))}
          </div>
        )}
        <p className="tiny muted">{t('Search, citations and the agent apply the same rule: nobody sees a passage from a document they cannot open.', 'يطبّق البحث والاستشهادات والوكيل القاعدة نفسها: لا يرى أحد مقطعًا من مستند لا يحق له فتحه.')}</p>
      </div>
    </section>
  );
}

function Details({ data, collectionName }: { data: DocResponse; collectionName: (id: string) => string }) {
  const { t, tx, lang, num } = useI18n();
  const count = useCount();
  const validity = useValidity();
  const modelName = useModelName();
  const d = data.document;
  const rows: [string, ReactNode][] = [
    [t('Collection', 'المجموعة'), <Link to={`/library?c=${encodeURIComponent(d.collection)}`}>{collectionName(d.collection)}</Link>],
    [t('Type', 'النوع'), tx(KIND_TEXT[d.kind] || KIND_TEXT.md)],
  ];
  if (d.version) rows.push([t('Version', 'الإصدار'), <span className="mono">{versionLabel(d.version)}</span>]);
  rows.push([t('In force', 'السريان'), validity(d.validFrom, d.validTo)]);
  if (d.kind !== 'image') rows.push([t('Language', 'اللغة'), d.lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')]);
  if (d.owner)
    rows.push([
      t('Owner', 'المالك'),
      <span className="col gap-4">
        <span>{personName(d.owner, lang)}</span>
        {personTitle(d.owner, lang) && <span className="tiny muted">{personTitle(d.owner, lang)}</span>}
      </span>,
    ]);
  const src = d.meta.source;
  let from: string | null = null;
  try {
    from = src?.finalUrl ? new URL(src.finalUrl).hostname : null;
  } catch {
    from = null;
  }
  rows.push([
    t('Source', 'المصدر'),
    src?.finalUrl ? (
      <span className="col gap-4">
        <span>
          {t('Imported from', 'استُورد من')}{' '}
          <a href={src.finalUrl} target="_blank" rel="noopener noreferrer" className="lib-break" dir="ltr">
            {from}
          </a>
          {d.createdBy ? ` ${t('by', 'بواسطة')} ${personName(d.createdBy, lang)}` : ''}
        </span>
        <span className="tiny muted">
          {t('Read', 'قُرئ')} <RelTime at={src.fetchedAt || d.createdAt} /> · {t('the saved copy is what Sullam cites', 'النسخة المحفوظة هي ما يستشهد به سُلّم')}
        </span>
      </span>
    ) : src?.attachment ? (
      <span>
        {t('Added from a conversation', 'أُضيف من محادثة')}
        {d.createdBy ? ` ${t('by', 'بواسطة')} ${personName(d.createdBy, lang)}` : ''} · <RelTime at={d.createdAt} />
      </span>
    ) : d.source === 'pack' ? (
      t('Installed with the organisation’s library', 'مثبّت ضمن مكتبة الجهة')
    ) : (
      <span>
        {t('Uploaded', 'رُفع')}
        {d.createdBy ? ` ${t('by', 'بواسطة')} ${personName(d.createdBy, lang)}` : ''} · <RelTime at={d.createdAt} />
      </span>
    ),
  ]);
  if (d.fileName) rows.push([t('File', 'الملف'), <span className="lib-break" dir="ltr">{d.fileName}{d.size ? ` · ${fileSize(d.size, lang)}` : ''}</span>]);
  if (d.kind === 'pdf' && d.meta.pages) rows.push([t('Pages', 'الصفحات'), num(d.meta.pages)]);
  if (d.kind === 'pptx' && d.meta.slides) rows.push([t('Slides', 'الشرائح'), num(d.meta.slides)]);
  if (d.kind === 'xlsx' && d.meta.sheets?.length) rows.push([t('Sheets', 'الأوراق'), <span dir="auto">{d.meta.sheets.map((s) => s.name).join(' · ')}</span>]);
  // What a workbook left out (issue 222): rows past the reading limit, hidden sheets, formulas the file holds no value for.
  for (const s of d.meta.sheets || [])
    if (s.rowsRead != null && s.totalRows)
      rows.push([
        d.meta.sheets!.length > 1 ? t(`Rows read in ${s.name}`, `الصفوف المقروءة في ${s.name}`) : t('Rows read', 'الصفوف المقروءة'),
        <span className="lib-hidden">
          {t(`The first ${num(s.rowsRead)} of ${num(s.totalRows)}`, `أول ${num(s.rowsRead)} من ${num(s.totalRows)}`)}
          <span className="tiny muted"> · {t('the rest was not read, and answers say so', 'لم يُقرأ الباقي، وتذكر الإجابات ذلك')}</span>
        </span>,
      ]);
  if (d.meta.hiddenSheets?.length)
    rows.push([
      t('Hidden sheets', 'أوراق مخفية'),
      <span className="lib-hidden">
        <span dir="auto">{d.meta.hiddenSheets.join(' · ')}</span>
        <span className="tiny muted"> · {t('not read', 'لم تُقرأ')}</span>
      </span>,
    ]);
  if (d.meta.formulas?.notWorkedOut)
    rows.push([
      t('Formulas', 'الصيغ'),
      <span className="lib-hidden">
        {t(`${num(d.meta.formulas.notWorkedOut)} with no value saved in the file`, `${num(d.meta.formulas.notWorkedOut)} بلا قيمة محفوظة في الملف`)}
        <span className="tiny muted"> · {t('shown as the formula; open and save the file in Excel to work them out', 'تظهر بصيغتها؛ افتح الملف واحفظه في Excel لتُحسب')}</span>
      </span>,
    ]);
  const hid = d.meta.hidden;
  if (hid && (hid.text || hid.rows || hid.columns || hid.slides))
    rows.push([
      t('Hidden in the file', 'مخفي في الملف'),
      <span className="lib-hidden">
        {[hid.text && count(hid.text, 'passage'), hid.rows && count(hid.rows, 'row'), hid.columns && count(hid.columns, 'column'), hid.slides && count(hid.slides, 'slide')].filter(Boolean).join(' · ')}
        <span className="tiny muted"> · {t('read, and labelled hidden', 'مقروء، وموسوم بأنه مخفي')}</span>
      </span>,
    ]);
  const mail = d.meta.mail;
  if (d.kind === 'eml' && mail) {
    if (mail.from) rows.push([t('From', 'من'), <span className="lib-break" dir="auto">{mail.from}</span>]);
    // Where answers are asked for, when that is not the sender (issue 806).
    if (mail.replyTo) rows.push([t('Reply-To', 'الرد إلى'), <span className="lib-break" dir="auto">{mail.replyTo}</span>]);
    if (mail.to) rows.push([t('To', 'إلى'), <span className="lib-break" dir="auto">{mail.to}</span>]);
    if (mail.date) rows.push([t('Sent', 'أُرسلت'), <span dir="auto">{mail.date}</span>]);
    if (mail.attachments?.length) rows.push([t('Its attachments', 'مرفقاتها'), <span className="lib-break" dir="auto">{mail.attachments.join(', ')}</span>]);
  }
  if (TIMED.has(d.kind) && d.meta.duration) rows.push([t('Length', 'المدة'), <span className="mono" dir="ltr">{fmtTime(d.meta.duration)}</span>]);
  const reader = d.meta.speech?.engine || d.meta.ocr?.engine;
  if (reader) rows.push([d.meta.speech ? t('Transcribed by', 'فرّغه') : t('Text read by', 'قرأ النص'), <span dir="auto">{engineName(reader, lang === 'ar')}</span>]);
  if (d.kind === 'image' && d.width && d.height) rows.push([t('Size', 'الأبعاد'), <span className="mono" dir="ltr">{`${d.width} × ${d.height}`}</span>]);
  if (d.passages != null) rows.push([t('Indexed', 'الفهرسة'), `${count(d.passages, 'passage')} · ${modelName(data.index)}`]);
  if (d.sha256)
    rows.push([
      t('Fingerprint', 'البصمة'),
      <span className="mono tiny" dir="ltr" title={`SHA-256 ${d.sha256}`}>
        {d.sha256.slice(0, 16)}…
      </span>,
    ]);
  return (
    <section className="card lib-panel">
      <div className="lib-panel-head">
        <Icon name="info" size={16} />
        <h3 className="grow">{t('Details', 'التفاصيل')}</h3>
      </div>
      <dl className="kv lib-panel-body">
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function Versions({ versions }: { versions: DocResponse['versions'] }) {
  const { t } = useI18n();
  const validity = useValidity();
  return (
    <section className="card lib-panel">
      <div className="lib-panel-head">
        <Icon name="git-branch" size={16} />
        <h3 className="grow">{t('Versions and languages', 'الإصدارات واللغات')}</h3>
      </div>
      <ol className="lib-versions">
        {versions.map((v) => (
          <li key={v.id}>
            <button type="button" className={cx('lib-version', v.isThis && 'on', v.status !== 'current' && 'dim')} onClick={() => !v.isThis && navigate(`/library/doc/${v.id}`)} aria-current={v.isThis ? 'page' : undefined}>
              <span className="lib-version-rail" aria-hidden>
                <i className={cx(v.status === 'current' && 'cur')} />
              </span>
              <span className="grow col gap-4 min-w0">
                <span className="row gap-8">
                  <b className="mono">{versionLabel(v.version) || t('Version', 'إصدار')}</b>
                  <LangChip lang={v.lang} />
                  {v.isThis && <span className="tiny muted">{t('Viewing', 'المعروض')}</span>}
                </span>
                <span className="tiny muted">{validity(v.validFrom, v.validTo)}</span>
              </span>
              <StatusBadge status={v.status} from={v.validFrom} />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
