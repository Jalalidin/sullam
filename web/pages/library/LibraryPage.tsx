// Library home: hybrid search with "why this result", documents grouped by collection, images and
// the gaps list. State lives in the URL (?c=&tab=&q=&mode=&asOf=) so the sidebar and links share it.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { TIMED } from '../../lib/files.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Cls, Empty, ErrorNote, Icon, Loading, PageHead, Seg, Tabs, cx, toast, toastError } from '../../ui/index.tsx';
import { GapsPanel } from './Gaps.tsx';
import { openUpload } from './Upload.tsx';
import {
  KindTile,
  LangChip,
  Snippet,
  StatusBadge,
  WhyPopover,
  fmtTime,
  personName,
  recentSearches,
  rememberSearch,
  uiTitle,
  ownTitle,
  docDir,
  useCollectionName,
  useCount,
  useLibraryMeta,
  useModelName,
  useValidity,
  versionLabel,
  type DocSummary,
  type LibraryMeta,
  type Result,
  type SearchResponse,
} from './shared.tsx';

type Mode = 'hybrid' | 'keyword' | 'semantic';
type Tab = 'documents' | 'images' | 'gaps';

export function LibraryPage({ route }: { route: Route }) {
  const { t, num } = useI18n();
  const count = useCount();
  const meta = useLibraryMeta();
  const qs = route.query;
  const tab = (['documents', 'images', 'gaps'].includes(qs.get('tab') || '') ? qs.get('tab') : 'documents') as Tab;
  const collection = qs.get('c') || null;
  const urlQ = qs.get('q') || '';
  const mode = (['hybrid', 'keyword', 'semantic'].includes(qs.get('mode') || '') ? qs.get('mode') : 'hybrid') as Mode;
  const asOf = qs.get('asOf') || '';
  const collectionName = useCollectionName(meta.data);
  const today = meta.data?.today;

  // Typing updates the URL after a short pause; the URL drives the search.
  const { me } = useSession();
  const [text, setText] = useState(urlQ);
  const typed = useRef(urlQ);
  useEffect(() => {
    if (urlQ !== typed.current) setText(urlQ);
  }, [urlQ]);
  useEffect(() => {
    if (text === urlQ) return;
    const h = setTimeout(() => {
      typed.current = text;
      setQuery('q', text.trim() || null);
    }, 320);
    return () => clearTimeout(h);
  }, [text]);

  const searching = !!urlQ.trim() && tab !== 'gaps';
  const [res, setRes] = useState<{ loading: boolean; data?: SearchResponse; error?: string }>({ loading: false });
  const seq = useRef(0);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (!searching) return setRes({ loading: false });
    const my = ++seq.current;
    setRes((r) => ({ ...r, loading: true, error: undefined }));
    api<SearchResponse>('library/search', { body: { q: urlQ, mode, collection, asOf: asOf || null, images: tab === 'images', kind: tab === 'documents' ? 'text' : undefined, k: 24 } })
      .then((d) => {
        if (my !== seq.current) return;
        setRes({ loading: false, data: d });
        if (d.results.length) rememberSearch(urlQ);
      })
      .catch((e) => my === seq.current && setRes({ loading: false, error: errorText(e) }));
  }, [urlQ, mode, collection, asOf, tab, searching, bump]);
  useEvents(['global'], (ev) => ev.type === 'library.changed' && searching && setBump((n) => n + 1));

  const totals = meta.data?.totals;
  // One person: the search modes and the date sit behind "Filters". Gaps (questions the library could not
  // answer) shows once there are documents to ask about, for everyone.
  const fold = me?.workspace?.kind === 'personal';
  // Questions the library could not answer mean something once it holds documents.
  const gaps = !!totals && (totals.documents > 0 || tab === 'gaps');
  const title = collection ? collectionName(collection) : tab === 'images' ? t('Images', 'الصور') : tab === 'gaps' ? t('Gaps', 'الفجوات') : t('Library', 'المكتبة');

  return (
    <div className="page lib-page">
      <PageHead
        eyebrow={
          collection || tab !== 'documents' ? (
            <Link to="/library" className="lib-crumb">
              <Icon name="arrow-left" size={13} />
              {t('Library', 'المكتبة')}
            </Link>
          ) : undefined
        }
        title={title}
        sub={
          totals && totals.documents === 0
            ? t('Add documents and ask about them in English or Arabic.', 'أضف مستندات واسأل عنها بالعربية أو الإنجليزية.')
            : totals
            ? t(
                `${count(totals.documents - totals.images, 'document')}${totals.images ? `, ${count(totals.images, 'image')}` : ''} and ${count(totals.passages, 'passage')}, searchable in English and Arabic.`,
                `${count(totals.documents - totals.images, 'document')}${totals.images ? ` و${count(totals.images, 'image')}` : ''} و${count(totals.passages, 'passage')}، قابلة للبحث بالعربية والإنجليزية.`,
              )
            : undefined
        }
        actions={
          // An empty library shows its own "Add the first document" button, so the header stays quiet.
          meta.data?.canUpload &&
          !(totals && totals.documents === 0) && (
            <button className="btn primary" onClick={() => openUpload({ meta: meta.data, collection })}>
              <Icon name="upload" />
              {t('Add document', 'إضافة مستند')}
            </button>
          )
        }
      />

      {tab !== 'gaps' && (
        <SearchBar
          text={text}
          setText={setText}
          mode={mode}
          asOf={asOf}
          today={today}
          fold={fold}
          images={tab === 'images'}
          suggestions={meta.data?.suggestions || []}
          onPick={(v) => {
            typed.current = v;
            setText(v);
            setQuery('q', v);
          }}
        />
      )}

      <CollectionChips meta={meta.data} active={collection} />

      <Tabs
        className="lib-tabs"
        value={tab}
        onChange={(id) => setQuery('tab', id === 'documents' ? null : id)}
        tabs={[
          { id: 'documents', label: t('Documents', 'المستندات'), icon: 'file-text', count: totals ? totals.documents - totals.images : undefined },
          { id: 'images', label: t('Images', 'الصور'), icon: 'images', count: totals?.images },
          ...(gaps ? [{ id: 'gaps', label: t('Gaps', 'الفجوات'), icon: 'message-circle-question', count: totals?.gaps, attention: !!totals?.gaps }] : []),
        ]}
      />

      <div className="lib-body">
        {/* The document list needs the collections; if they fail to load, only this note shows. */}
        {meta.error && <ErrorNote error={meta.error} onRetry={() => meta.reload()} />}
        {tab === 'gaps' ? (
          <GapsPanel meta={meta.data} />
        ) : searching ? (
          <SearchResults res={res} meta={meta.data} images={tab === 'images'} asOf={asOf} collection={collection} onClearDate={() => setQuery('asOf', null)} />
        ) : tab === 'images' ? (
          <ImageBrowser meta={meta.data} collection={collection} />
        ) : meta.error && !meta.data ? null : (
          <DocumentBrowser meta={meta.data} collection={collection} />
        )}
      </div>
    </div>
  );
}

// ---- search bar ---------------------------------------------------------------------------

function SearchBar({ text, setText, mode, asOf, today, fold, images, suggestions, onPick }: { text: string; setText: (v: string) => void; mode: Mode; asOf: string; today?: string; fold: boolean; images: boolean; suggestions: string[]; onPick: (v: string) => void }) {
  const { t, date } = useI18n();
  // Folded: one search box and a Filters button; it starts open when a filter is already set.
  const active = mode !== 'hybrid' || !!asOf;
  const [open, setOpen] = useState(active);
  const show = !fold || open;
  const recent = useMemo(() => recentSearches(), [text === '']);
  // Suggestions and recent searches are questions about documents, so the images tab has none.
  const chips = text || images ? [] : recent.length ? recent.slice(0, 4) : suggestions;
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="lib-search">
      <div className="lib-search-row">
        <label className="lib-search-input">
          <Icon name="search" size={18} />
          <input
            ref={input}
            dir="auto"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setText('')}
            placeholder={images ? t('Describe the image, in English or Arabic', 'صف الصورة بالعربية أو الإنجليزية') : t('Ask or search the library, in English or Arabic', 'اسأل أو ابحث في المكتبة بالعربية أو الإنجليزية')}
            aria-label={t('Search the library', 'البحث في المكتبة')}
          />
          {text && (
            <button type="button" className="btn icon sm ghost" onClick={() => (setText(''), input.current?.focus())} aria-label={t('Clear', 'مسح')}>
              <Icon name="x" />
            </button>
          )}
        </label>
        <div className="lib-search-opts">
          {fold && (
            <button type="button" className={cx('btn lib-filters', show && 'on')} aria-expanded={show} onClick={() => setOpen(!open)}>
              <Icon name="sliders-horizontal" size={15} />
              {t('Filters', 'عوامل التصفية')}
              {active && !show && <span className="dot accent" aria-label={t('A filter is on', 'يوجد عامل تصفية مفعّل')} />}
            </button>
          )}
          {show && (
            <>
          <Seg
            value={mode}
            onChange={(m) => setQuery('mode', m === 'hybrid' ? null : m)}
            options={[
              { id: 'hybrid', label: t('Hybrid', 'مدمج'), icon: 'blend' },
              { id: 'keyword', label: t('Keywords', 'الكلمات'), icon: 'text-search' },
              { id: 'semantic', label: t('Meaning', 'المعنى'), icon: 'sparkles' },
            ]}
          />
          <label className={cx('lib-asof', asOf && 'on')} title={t('Search the versions that were in force on a date', 'ابحث في الإصدارات التي كانت سارية في تاريخ محدد')}>
            <Icon name="calendar-days" size={15} />
            <span className="tiny">{t('As of', 'بتاريخ')}</span>
            <input type="date" value={asOf || today || ''} max="2100-12-31" onChange={(e) => setQuery('asOf', e.target.value && e.target.value !== today ? e.target.value : null)} />
            {asOf && (
              <button type="button" className="lib-asof-reset" onClick={(e) => (e.preventDefault(), setQuery('asOf', null))} aria-label={t('Back to today', 'العودة إلى اليوم')}>
                <Icon name="x" size={13} />
              </button>
            )}
          </label>
            </>
          )}
        </div>
      </div>
      {asOf && (
        <div className="lib-asof-note">
          <Icon name="history" size={14} />
          {t(`Showing what was in force on ${date(asOf)}. Versions superseded since then are included; later ones are not.`, `تُعرض المستندات التي كانت سارية في ${date(asOf)}، بما فيها الإصدارات الملغاة لاحقًا، دون الإصدارات الأحدث.`)}
        </div>
      )}
      {chips.length > 0 && (
        <div className="lib-suggest">
          <span className="tiny muted">{recent.length ? t('Recent', 'عمليات بحث سابقة') : t('Try', 'جرّب')}</span>
          {chips.map((s) => (
            <button key={s} type="button" className="lib-chip" dir="auto" onClick={() => onPick(s)}>
              {recent.length ? <Icon name="history" size={12} /> : <Icon name="search" size={12} />}
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CollectionChips({ meta, active }: { meta?: LibraryMeta; active: string | null }) {
  const { t, tx, num } = useI18n();
  if (!meta) return null;
  const cols = meta.collections.filter((c) => c.count > 0 && c.id !== 'Images');
  if (!cols.length && !active) return null;
  const go = (c: string | null) => setQuery('c', c);
  return (
    <div className="lib-chips" role="navigation" aria-label={t('Collections', 'المجموعات')}>
      <button className={cx('lib-chip', !active && 'on')} onClick={() => go(null)}>
        {t('All', 'الكل')}
      </button>
      {cols.map((c) => (
        <button key={c.id} className={cx('lib-chip', active === c.id && 'on')} onClick={() => go(c.id)}>
          <Icon name={c.icon} size={13} />
          {tx(c.name)} <span className="muted">{num(c.count)}</span>
        </button>
      ))}
    </div>
  );
}

// ---- results ------------------------------------------------------------------------------

function SearchResults({ res, meta, images, asOf, collection, onClearDate }: { res: { loading: boolean; data?: SearchResponse; error?: string }; meta?: LibraryMeta; images: boolean; asOf: string; collection: string | null; onClearDate: () => void }) {
  const { t, num } = useI18n();
  const count = useCount();
  const collectionName = useCollectionName(meta);
  const modelName = useModelName();
  const [logged, setLogged] = useState('');
  if (res.error) return <ErrorNote error={res.error} />;
  if (!res.data)
    return (
      <div className="col gap-12">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card pad">
            <Loading lines={3} />
          </div>
        ))}
      </div>
    );
  const d = res.data;
  const logGap = async () => {
    try {
      await api('library/gaps', { body: { question: d.q } });
      setLogged(d.q);
      toast(t('Logged as a gap. The library owners will see it.', 'سُجّل كفجوة وسيراه مسؤولو المكتبة.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
  };
  if (!d.results.length)
    return (
      <div className="card">
        <Empty
          icon="scan-search"
          title={t(`Nothing found for “${d.q}”`, `لا نتائج لـ «${d.q}»`)}
          action={
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              {asOf && (
                <button className="btn sm" onClick={onClearDate}>
                  {t('Search today’s versions', 'ابحث في الإصدارات الحالية')}
                </button>
              )}
              {collection && (
                <button className="btn sm" onClick={() => setQuery('c', null)}>
                  {t('Search all collections', 'ابحث في كل المجموعات')}
                </button>
              )}
              {d.mode !== 'hybrid' && (
                <button className="btn sm" onClick={() => setQuery('mode', null)}>
                  {t('Use hybrid search', 'استخدم البحث المدمج')}
                </button>
              )}
              {!images && (
                <button className="btn sm" onClick={logGap} disabled={logged === d.q}>
                  <Icon name="message-circle-question" />
                  {logged === d.q ? t('Logged', 'سُجّل') : t('Log this as a gap', 'سجّله كفجوة')}
                </button>
              )}
            </div>
          }
        >
          {t(`Searched ${count(d.considered, 'document')} you can see${collection ? ` in ${collectionName(collection)}` : ''}. Documents you cannot see are never searched.`, `بُحث في ${count(d.considered, 'document')} متاحة لك${collection ? ` ضمن ${collectionName(collection)}` : ''}. لا يُبحث أبدًا في مستندات لا يحق لك الاطلاع عليها.`)}
        </Empty>
      </div>
    );
  return (
    <div className={cx('col gap-12', res.loading && 'lib-stale')}>
      <div className="lib-results-head">
        <span>
          {images ? count(d.results.length, 'image') : t(`${count(d.results.length, 'passage')} in ${count(d.documents, 'document')}`, `${count(d.results.length, 'passage')} في ${count(d.documents, 'document')}`)}
        </span>
        <span className="muted">·</span>
        <span className="muted mono tiny">{t(`${d.took} ms`, `${num(d.took)} ملي ث`)}</span>
        <span className="grow" />
        <span className="lib-model tiny" title={t('Meaning search model', 'نموذج البحث بالمعنى')}>
          <Icon name="cpu" size={12} />
          {modelName(d.model)}
        </span>
      </div>
      {!images && d.answered === false && (
        <div className="lib-weak" role="status">
          <Icon name="circle-help" size={18} />
          <div className="grow">
            <b>{t('Nothing here answers this well', 'لا شيء هنا يجيب عن هذا بوضوح')}</b>
            <p className="small muted">{t('These are the closest passages, but none covers most of the question. The agent would say it cannot answer from the sources.', 'هذه أقرب المقاطع، لكن لا يغطي أيٌّ منها معظم السؤال. سيقول الوكيل إنه لا يستطيع الإجابة من المصادر.')}</p>
          </div>
          <button className="btn sm" onClick={logGap} disabled={logged === d.q}>
            <Icon name={logged === d.q ? 'check' : 'message-circle-question'} />
            {logged === d.q ? t('Logged', 'سُجّل') : t('Log this as a gap', 'سجّله كفجوة')}
          </button>
        </div>
      )}
      {images ? (
        <div className="lib-images stagger">
          {d.results.map((r) => (
            <ImageCard key={r.chunkId} id={r.docId} title={ownTitle(r)} caption={r.caption} cls={r.classification} lang={r.lang} />
          ))}
        </div>
      ) : (
        <div className="col gap-12 stagger">
          {d.results.map((r) => (
            <ResultCard key={r.chunkId} r={r} mode={d.mode} model={modelName(d.model)} collectionName={collectionName} />
          ))}
        </div>
      )}
    </div>
  );
}

function ResultCard({ r, mode, model, collectionName }: { r: Result; mode: Mode; model: string; collectionName: (id: string) => string }) {
  const { t } = useI18n();
  const validity = useValidity();
  const isTime = TIMED.has(r.kind) && r.locator.t != null;
  return (
    <article className={cx('card lib-hit', r.status !== 'current' && 'dim')}>
      <div className="lib-hit-top">
        <KindTile kind={r.kind} size="sm" />
        <span className="small muted">{collectionName(r.collection)}</span>
        <span className="lib-loc mono" dir="ltr">
          {isTime ? fmtTime(r.locator.t) : r.locator.label}
        </span>
        {r.version && <span className="tiny muted">{versionLabel(r.version)}</span>}
        <StatusBadge status={r.status} from={r.validFrom} quiet />
        <span className="grow" />
        <LangChip lang={r.lang} />
        <Cls c={r.classification} />
      </div>
      <Link to={r.href} className="lib-hit-title" dir={docDir(r.lang)} lang={r.lang || undefined}>
        {ownTitle(r)}
      </Link>
      {(r.heading || r.speaker) && (
        <div className="lib-hit-heading small" dir={docDir(r.lang)}>
          {r.speaker ? (
            <>
              <Icon name="mic" size={12} /> {r.speaker}
            </>
          ) : (
            r.heading
          )}
        </div>
      )}
      <Snippet segs={r.snippet} lang={r.lang} />
      <div className="lib-hit-foot">
        <span className="tiny muted">{validity(r.validFrom, r.validTo)}</span>
        <span className="grow" />
        <WhyPopover why={r.why} model={model} mode={mode} />
        <Link to={r.href} className="btn sm">
          {t('Open passage', 'فتح المقطع')}
          <Icon name="arrow-right" />
        </Link>
      </div>
    </article>
  );
}

// ---- browsing -----------------------------------------------------------------------------

interface Row {
  primary: DocSummary;
  langs: DocSummary[];
}

/** One row per document, with its language versions side by side. */
function pairRows(docs: DocSummary[], lang: string): Row[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const d of docs) {
    if (seen.has(d.id)) continue;
    const pair = d.pairId ? byId.get(d.pairId) : undefined;
    const langs = [d, ...(pair && !seen.has(pair.id) ? [pair] : [])].sort((a, b) => (a.lang === 'ar' ? 1 : 0) - (b.lang === 'ar' ? 1 : 0));
    langs.forEach((x) => seen.add(x.id));
    rows.push({ primary: langs.find((x) => x.lang === lang) || langs[0], langs });
  }
  return rows;
}

function DocumentBrowser({ meta, collection }: { meta?: LibraryMeta; collection: string | null }) {
  const { t, tx, num, lang } = useI18n();
  const count = useCount();
  const docs = useApi<{ documents: DocSummary[] }>(`library/documents${collection ? `?collection=${encodeURIComponent(collection)}` : ''}`, [collection]);
  const twins = useApi<{ documents: DocSummary[] }>(`library/documents?needsMatch=1${collection ? `&collection=${encodeURIComponent(collection)}` : ''}`, [collection]);
  useEvents(['global'], (ev) => {
    if (ev.type !== 'library.changed') return;
    docs.reload(true);
    twins.reload(true);
  });
  if (docs.error && !docs.data) return <ErrorNote error={docs.error} onRetry={() => docs.reload()} />;
  if (!docs.data || !meta)
    return (
      <div className="card pad">
        <Loading lines={6} />
      </div>
    );
  const list = docs.data.documents.filter((d) => d.kind !== 'image');
  if (!list.length)
    return (
      <div className="card">
        <Empty
          icon="library-big"
          title={collection ? t('Nothing here yet', 'لا شيء هنا بعد') : t('The library is empty', 'المكتبة فارغة')}
          action={
            meta.canUpload && (
              <button className={collection ? 'btn' : 'btn primary'} onClick={() => openUpload({ meta, collection })}>
                <Icon name="upload" />
                {t('Add the first document', 'أضف أول مستند')}
              </button>
            )
          } />
      </div>
    );
  const openTwins = twins.data?.documents || [];
  const groups = meta.collections.map((c) => ({ c, docs: list.filter((d) => d.collection === c.id) })).filter((g) => g.docs.length);
  const known = new Set(meta.collections.map((c) => c.id));
  const rest = list.filter((d) => !known.has(d.collection));
  return (
    <div className="col gap-24 stagger">
      {openTwins.length > 0 && (
        <section className="lib-group">
          <div className="lib-group-head">
            <Icon name="languages" size={15} />
            <b>{t('Documents with an unresolved twin', 'مستندات بترجمة لم تُحدَّث')}</b>
            <span className="tiny muted">{count(openTwins.length, 'document')}</span>
          </div>
          <div className="card lib-doclist">
            {openTwins.map((d) => (
              <DocRow key={d.id} row={{ primary: d, langs: [d] }} />
            ))}
          </div>
        </section>
      )}
      {groups.map(({ c, docs }) => (
        <section key={c.id} className="lib-group">
          {!collection && (
            <div className="lib-group-head">
              <Icon name={c.icon} size={15} />
              <button className="lib-group-title" onClick={() => setQuery('c', c.id)}>
                {tx(c.name)}
              </button>
              <span className="tiny muted">{count(c.count, 'document')}</span>
            </div>
          )}
          <div className="card lib-doclist">
            {pairRows(docs, lang).map((row) => (
              <DocRow key={row.primary.id} row={row} />
            ))}
          </div>
        </section>
      ))}
      {rest.length > 0 && (
        <div className="card lib-doclist">
          {pairRows(rest, lang).map((row) => (
            <DocRow key={row.primary.id} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

function DocRow({ row }: { row: Row }) {
  const { t, lang, num } = useI18n();
  const count = useCount();
  const validity = useValidity();
  const d = row.primary;
  return (
    <div className={cx('lib-doc', d.status !== 'current' && 'dim')} onClick={() => navigate(`/library/doc/${d.id}`)} role="link">
      <KindTile kind={d.kind} />
      <div className="grow lib-doc-main">
        <Link to={`/library/doc/${d.id}`} className="lib-doc-title" onClick={(e) => e.stopPropagation()}>
          {uiTitle(d, lang)}
        </Link>
        <div className="lib-doc-meta tiny muted">
          {d.version && <span className="mono">{versionLabel(d.version)}</span>}
          {d.needsMatch && <span>{t('Newer version in the other language', 'إصدار أحدث باللغة الأخرى')}</span>}
          <span>{validity(d.validFrom, d.validTo)}</span>
          {d.owner && <span>{personName(d.owner, lang)}</span>}
          {d.passages != null && <span>{count(d.passages, 'passage')}</span>}
        </div>
      </div>
      <div className="lib-doc-side">
        <StatusBadge status={d.status} from={d.validFrom} quiet />
        <span className="lib-doc-langs" onClick={(e) => e.stopPropagation()}>
          {row.langs.map((x) => (
            <Link key={x.id} to={`/library/doc/${x.id}`} className={cx('lib-lang', 'link', x.id === d.id && 'on')} title={x.lang === 'ar' ? t('Read in Arabic', 'اقرأ بالعربية') : t('Read in English', 'اقرأ بالإنجليزية')}>
              {x.lang === 'ar' ? 'ع' : 'EN'}
            </Link>
          ))}
        </span>
        <Cls c={d.classification} />
      </div>
    </div>
  );
}

function ImageBrowser({ meta, collection }: { meta?: LibraryMeta; collection: string | null }) {
  const { t } = useI18n();
  const imgs = useApi<{ documents: DocSummary[] }>(`library/documents?kind=image${collection ? `&collection=${encodeURIComponent(collection)}` : ''}`, [collection]);
  useEvents(['global'], (ev) => ev.type === 'library.changed' && imgs.reload(true));
  if (imgs.error && !imgs.data) return <ErrorNote error={imgs.error} onRetry={() => imgs.reload()} />;
  if (!imgs.data)
    return (
      <div className="lib-images">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton" style={{ aspectRatio: '4 / 3' }} />
        ))}
      </div>
    );
  if (!imgs.data.documents.length)
    return (
      <div className="card">
        <Empty
          icon="images"
          title={t('No images yet', 'لا توجد صور بعد')}
          action={
            meta?.canUpload && (
              <button className="btn primary sm" onClick={() => openUpload({ meta, collection: 'Images' })}>
                <Icon name="upload" />
                {t('Add an image', 'إضافة صورة')}
              </button>
            )
          } />
      </div>
    );
  return (
    <div className="lib-images stagger">
      {imgs.data.documents.map((d) => (
        <ImageCard key={d.id} id={d.id} title={ownTitle(d)} caption={d.caption} cls={d.classification} lang={d.lang} />
      ))}
    </div>
  );
}

function ImageCard({ id, title, caption, cls, lang }: { id: string; title: string; caption?: string | null; cls: string; lang?: string | null }) {
  return (
    <Link to={`/library/doc/${id}`} className="card lib-image">
      <div className="lib-image-frame">
        <img src={`/api/library/file/${id}`} alt={caption || title} loading="lazy" />
        <span className="lib-image-cls">
          <Cls c={cls} />
        </span>
      </div>
      <div className="lib-image-cap" dir={docDir(lang)}>
        <b className="ellipsis">{title}</b>
        {caption && <span className="tiny muted lib-clamp2">{caption}</span>}
      </div>
    </Link>
  );
}
