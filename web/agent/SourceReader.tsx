// Sources as a reader. A citation opens the whole document it came from, scrolled to the exact
// passage Sullam relied on and marked there, in a panel beside the conversation rather than instead
// of it. Arrows step through the other sources; "All sources" lists them with their quotes.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../lib/api.ts';
import { canReveal, revealShared } from '../lib/folders.ts';
import { useI18n } from '../lib/i18n.tsx';
import { readWhen } from '../lib/sources.ts';
import { navigate } from '../lib/router.tsx';
import { scrollBehavior } from '../lib/viewport.ts';
import type { Citation } from '../lib/types.ts';
import { cx, Icon, Badge, Cls, Dropdown, ErrorNote, Loading, openSheet, closeSheet, toast, toastError } from '../ui/index.tsx';
import { AttachmentPreview, openAttachment } from './attachments.tsx';
import { DocBody, MachineRead, PickProvider, buildOutline, passageAtTime, type DocResponse, type Passage } from '../pages/library/DocPage.tsx';
import { KindTile, StatusBadge, docDir, ownTitle, versionLabel } from '../pages/library/shared.tsx';
import { FieldValue } from '../pages/apps/fields.tsx';
import type { EntityDef, RecordSlim } from '../pages/apps/shared.tsx';
import './reader.css';

export type Cite = Citation & { n: number };
type Bi = { en: string; ar: string };

/** #/library/doc/<id>?chunk=<passage> (or ?t=00:12:31 for a moment in a recording). */
export function parseDocHref(href?: string | null) {
  const m = (href || '').match(/^#?\/library\/doc\/([^?#/]+)(?:\?(.*))?$/);
  if (!m) return null;
  const q = new URLSearchParams(m[2] || '');
  return { docId: decodeURIComponent(m[1]), chunk: q.get('chunk'), t: q.get('t') };
}
const recordIdOf = (c: Cite) => c.recordId || (c.url || '').match(/^#?\/record\/([^?#/]+)/)?.[1] || null;
const docOf = (c: Cite) => {
  const h = parseDocHref(c.url);
  if (h) return { ...h, chunk: h.chunk || c.chunkId || null };
  return c.docId ? { docId: c.docId, chunk: c.chunkId || null, t: null } : null;
};
const readable = (c: Cite) => !!(docOf(c) || c.attachmentId || recordIdOf(c));
/** The passage a citation names when it carries no passage id: "§3.2", "Section 7.2", "البند 3.2", or a heading word. */
function passageAtLocator(passages: Passage[], ...texts: (string | null | undefined)[]) {
  for (const raw of texts) {
    const s = (raw || '').trim();
    if (!s) continue;
    const num = s.match(/(?:§|section|sec\.|policy|clause|item|البند|القسم|المادة)\s*(\d+(?:\.\d+)*)/i)?.[1] || s.match(/^(\d+(?:\.\d+)*)$/)?.[1];
    if (num) {
      const p = passages.find((x) => x.section === num || x.label === `§${num}`);
      if (p) return p.id;
    } else if (s.length >= 4) {
      const p = passages.find((x) => x.head && (x.heading || '').toLowerCase().includes(s.toLowerCase()));
      if (p) return p.id;
    }
  }
  return null;
}

const WIDTH = 780;

/** Opens the sources of an answer: the reader at source n, or the list when no n is given. */
export function openCitations(citations: Cite[], focus?: number) {
  openSheet({ title: <ReaderTitle count={citations.length} />, width: WIDTH, render: () => <SourceReader citations={citations} focus={focus} /> });
}

/** Opens one Library link (a briefing's rule, a desk source) in the reader. */
export function openSourceHref(href: string, title: string, extra: Partial<Citation> = {}) {
  openCitations([{ n: 1, title, url: href, ...extra }], 1);
}

function ReaderTitle({ count }: { count: number }) {
  const { t, num } = useI18n();
  return (
    <div className="col gap-4">
      <b>{count === 1 ? t('Source', 'المصدر') : t('Sources', 'المصادر')}</b>
      <span className="tiny muted">{count === 1 ? t('The full text, at the place Sullam relied on', 'النص كاملًا، عند الموضع الذي اعتمد عليه سُلّم') : t(`${num(count)} cited in this answer`, `${num(count)} مصدرًا مستشهدًا به في هذه الإجابة`)}</span>
    </div>
  );
}

function SourceReader({ citations, focus }: { citations: Cite[]; focus?: number }) {
  const { t, num } = useI18n();
  const [at, setAt] = useState<number | null>(focus ?? (citations.length === 1 ? citations[0].n : null));
  const top = useRef<HTMLDivElement>(null);
  const go = (n: number | null) => {
    setAt(n);
    top.current?.closest('.sheet-body')?.scrollTo({ top: 0 });
  };
  const c = at == null ? null : citations.find((x) => x.n === at) || null;
  const i = c ? citations.indexOf(c) : -1;

  // ← and → step through the sources while the reader is open (not while typing).
  useEffect(() => {
    if (!c || citations.length < 2) return;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) || el?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      const rtl = document.documentElement.dir === 'rtl';
      const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
      const next = citations[i + step];
      if (!step || !next) return;
      e.preventDefault();
      go(next.n);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [c?.n]);

  if (!c) return <CitationList citations={citations} onRead={(n) => go(n)} />;
  return (
    <div className="src" ref={top}>
      {citations.length > 1 && (
        <nav className="src-strip" aria-label={t('Sources', 'المصادر')}>
          <button className="btn sm ghost" onClick={() => go(null)}>
            <Icon name="list" />
            {t('All sources', 'كل المصادر')}
          </button>
          <span className="src-pills">
            {citations.map((x) => (
              <button key={x.n} className={cx('src-pill', x.n === c.n && 'on')} onClick={() => go(x.n)} title={x.title} aria-current={x.n === c.n}>
                {x.n}
              </button>
            ))}
          </span>
          <span className="grow" />
          <span className="tiny muted src-count">{t(`${num(i + 1)} of ${num(citations.length)}`, `${num(i + 1)} من ${num(citations.length)}`)}</span>
          <button className="btn icon sm ghost" disabled={i <= 0} onClick={() => go(citations[i - 1].n)} aria-label={t('Previous source', 'المصدر السابق')}>
            <Icon name="chevron-left" />
          </button>
          <button className="btn icon sm ghost" disabled={i >= citations.length - 1} onClick={() => go(citations[i + 1].n)} aria-label={t('Next source', 'المصدر التالي')}>
            <Icon name="chevron-right" />
          </button>
        </nav>
      )}
      <SourceView key={c.n} c={c} />
    </div>
  );
}

function SourceView({ c }: { c: Cite }) {
  const doc = docOf(c);
  if (doc) return <DocSource c={c} docId={doc.docId} chunk={doc.chunk} time={doc.t} />;
  if (c.attachmentId) return <AttachmentPreview id={c.attachmentId} focus={c.part} />;
  const rid = recordIdOf(c);
  if (rid) return <RecordSource c={c} id={rid} />;
  return <QuoteOnly c={c} />;
}

/** What the citation itself carries, for sources Sullam can't open in full (a web page, a removed file). */
function QuoteOnly({ c, note }: { c: Cite; note?: string }) {
  const { t } = useI18n();
  return (
    <div className="col gap-12">
      <div className="src-head">
        <span className="src-ico">
          <Icon name={c.external ? 'globe' : 'quote'} size={18} />
        </span>
        <div className="grow">
          <h2 className="src-title" dir="auto">
            {c.title}
          </h2>
          <div className="src-badges">
            {c.locator && <Badge tone="attention" icon="crosshair">{c.locator}</Badge>}
            {c.classification && <Cls c={c.classification} />}
          </div>
        </div>
        {c.external && (
          <a className="btn sm" href={c.external} target="_blank" rel="noopener noreferrer">
            <Icon name="external-link" />
            {t('Open the page', 'فتح الصفحة')}
          </a>
        )}
      </div>
      {note && <p className="small muted">{note}</p>}
      {c.snippet ? <blockquote className="ag-snippet src-quote">{c.snippet}</blockquote> : <p className="small muted">{t('No text was kept with this source.', 'لم يُحفظ نص مع هذا المصدر.')}</p>}
    </div>
  );
}

// ---- a Library document ---------------------------------------------------------------------------
function DocSource({ c, docId, chunk, time }: { c: Cite; docId: string; chunk: string | null; time: string | null }) {
  const { t, tx, lang } = useI18n();
  const s = useApi<DocResponse>(`library/documents/${encodeURIComponent(docId)}`, [docId]);
  const body = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState<'up' | 'down' | null>(null);
  const data = s.data && s.data.document.id === docId ? s.data : undefined;
  const target = chunk || (data ? passageAtTime(data.passages, time) || passageAtLocator(data.passages, c.locator, c.title) : null);
  const cited = data?.passages.find((p) => p.id === target) || null;
  const outline = useMemo(() => (data ? buildOutline(data, t) : []), [data, lang]);

  const find = (id: string) => body.current?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) || null;
  // Bring a passage into view without losing context: if it already starts in the top half (or fits
  // whole), stay at the top with the title; a long passage starts below the sticky strip; a short one
  // sits in the upper third.
  const scrollTo = (id: string, smooth = true) => {
    const el = find(id);
    if (!el) return;
    const behavior: ScrollBehavior = smooth ? scrollBehavior() : 'auto';
    const box = el.closest<HTMLElement>('.sheet-body');
    if (!box) return el.scrollIntoView({ block: 'center', behavior });
    const strip = box.querySelector('.src-strip')?.getBoundingClientRect().height || 0;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const h = el.offsetHeight;
    const room = box.clientHeight - strip;
    const y = top + h <= box.clientHeight - 24 || top <= box.clientHeight * 0.5 ? 0 : h >= room * 0.6 ? top - strip - 12 : top - strip - (room - h) / 3;
    box.scrollTo({ top: Math.max(0, y), behavior });
  };

  // Land on the cited passage as soon as the text is there.
  useEffect(() => {
    if (!data || !target) return;
    const id = requestAnimationFrame(() => scrollTo(target, false));
    return () => cancelAnimationFrame(id);
  }, [data?.document.id, target]);

  // Once the reader scrolls away from it, offer the way back.
  useEffect(() => {
    if (!data || !target || typeof IntersectionObserver === 'undefined') return;
    const el = find(target);
    if (!el) return;
    const root = body.current?.closest('.sheet-body') || null;
    const io = new IntersectionObserver(([e]) => setAway(e.isIntersecting ? null : e.boundingClientRect.top < (e.rootBounds?.top ?? 0) ? 'up' : 'down'), { root, threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [data?.document.id, target]);

  if (s.loading && !data) return <Loading lines={8} />;
  // A withdrawn document answers, and says so. It does not fall through to the "could not be opened" quote (issue 488).
  if (s.data && (s.data.withdrawn || s.data.document?.withdrawn)) {
    const note = s.data.document.notice || c.notice || { en: 'This document was withdrawn.', ar: 'سُحب هذا المستند.' };
    return (
      <div className="col gap-12">
        <header className="src-head">
          <KindTile kind={s.data.document.kind || 'txt'} />
          <div className="grow">
            <h2 className="src-title" dir="auto">
              {ownTitle(s.data.document)}
            </h2>
            <div className="src-badges">
              <Cls c={s.data.document.classification} />
            </div>
          </div>
        </header>
        <div className="card attention lib-banner" role="status">
          <Icon name="file-x" size={18} />
          <div className="grow">
            <b>{tx(note)}</b>
            <p className="small">{t('The file and its text are no longer in the library.', 'لم يعد الملف ونصه في المكتبة.')}</p>
          </div>
        </div>
      </div>
    );
  }
  if (!data)
    return (
      <div className="col gap-12">
        <ErrorNote error={s.error} onRetry={() => s.reload()} />
        <QuoteOnly c={c} note={t('The document could not be opened for you. This is the passage Sullam quoted.', 'تعذّر فتح المستند لك. هذا هو المقطع الذي اقتبسه سُلّم.')} />
      </div>
    );

  const d = data.document;
  const dir = docDir(d.lang);
  const note = c.notice || (d.needsMatch ? d.twinNotice : undefined);
  const isImage = d.kind === 'image';
  const title = isImage ? (lang === 'ar' && d.title_ar) || d.title : ownTitle(d);
  const where = c.locator || cited?.label || '';
  const open = () => {
    closeSheet();
    navigate(`/library/doc/${encodeURIComponent(d.id)}${target ? `?chunk=${encodeURIComponent(target)}` : ''}`);
  };

  return (
    <div className="src-doc" ref={body}>
      <header className="src-head">
        <KindTile kind={d.kind} />
        <div className="grow">
          <h2 className="src-title" dir={isImage ? 'auto' : dir} lang={isImage ? undefined : d.lang || undefined}>
            {title}
          </h2>
          <div className="src-badges">
            <Cls c={d.classification} />
            {d.version && <Badge tone="mono">{versionLabel(d.version)}</Badge>}
            <StatusBadge status={d.status} from={d.validFrom} quiet />
          </div>
        </div>
        <div className="src-acts">
          {outline.length > 1 && (
            <Dropdown
              menuClass="src-toc"
              items={[{ heading: t('Contents', 'المحتويات') }, ...outline.slice(0, 60).map((o) => ({ label: <span dir="auto">{o.label ? `${o.label}  ${o.text}` : o.text}</span>, icon: <Icon name={o.id === target ? 'crosshair' : 'dot'} />, onClick: () => scrollTo(o.id) }))]}
              trigger={(_, toggle) => (
                <button className="btn sm ghost" onClick={toggle}>
                  <Icon name="list-tree" />
                  {t('Contents', 'المحتويات')}
                </button>
              )}
            />
          )}
          <button className="btn sm" onClick={open}>
            <Icon name="library" />
            {t('Open in Library', 'فتح في المكتبة')}
          </button>
        </div>
      </header>

      {note && (
        <div className="card attention lib-banner" role="status">
          <Icon name={c.withdrawn ? 'file-x' : 'history'} size={18} />
          <div className="grow">
            <b>{tx(note)}</b>
          </div>
          {c.replacedBy && (
            <button
              className="btn sm"
              type="button"
              onClick={() => {
                closeSheet();
                navigate(`/library/doc/${c.replacedBy!.id}`);
              }}
            >
              {t(c.replacedBy.version ? `Open version ${c.replacedBy.version}` : 'Open the current version', c.replacedBy.version ? `فتح الإصدار ${c.replacedBy.version}` : 'فتح الإصدار الساري')}
            </button>
          )}
        </div>
      )}

      {target && cited ? (
        <button className="src-cited" onClick={() => scrollTo(target)}>
          <Icon name="crosshair" size={14} />
          <span className="grow" dir="auto">
            {t('Sullam relied on ', 'اعتمد سُلّم على ')}
            <b dir="auto">{where || t('the marked passage', 'المقطع المظلّل')}</b>
            {cited.heading && cited.heading !== where && <span className="muted"> · {cited.heading}</span>}
          </span>
          <span className="src-cited-go">{t('Go to it', 'الانتقال إليه')}</span>
        </button>
      ) : (
        c.snippet && (
          <div className="src-cited off">
            <Icon name="info" size={14} />
            <span className="grow">{t('This version no longer has the exact passage. The quote Sullam used:', 'لم يعد هذا الإصدار يتضمن المقطع نفسه. الاقتباس الذي استخدمه سُلّم:')}</span>
          </div>
        )
      )}
      {!cited && c.snippet && <blockquote className="ag-snippet src-quote">{c.snippet}</blockquote>}

      <MachineRead d={d} />

      <article className={cx('card lib-article src-article', `k-${d.kind}`)} dir={dir} lang={d.lang || undefined}>
        <PickProvider value={(id) => scrollTo(id)}>
          <DocBody data={data} chunk={target} />
        </PickProvider>
      </article>

      {away && target && (
        <button className="src-back" onClick={() => scrollTo(target)}>
          <Icon name={away === 'up' ? 'arrow-up' : 'arrow-down'} size={14} />
          {t('Back to the cited section', 'العودة إلى المقطع المستشهد به')}
        </button>
      )}
    </div>
  );
}

// ---- a record ---------------------------------------------------------------------------------------
interface RecordDetail {
  record: RecordSlim;
  entity: EntityDef;
  module: { id: string; name: Bi };
}
function RecordSource({ c, id }: { c: Cite; id: string }) {
  const { t, tx } = useI18n();
  const s = useApi<RecordDetail>(`records/${encodeURIComponent(id)}`, [id]);
  if (s.loading && !s.data) return <Loading lines={6} />;
  if (!s.data)
    return (
      <div className="col gap-12">
        <ErrorNote error={s.error} onRetry={() => s.reload()} />
        <QuoteOnly c={c} />
      </div>
    );
  const { record: r, entity: e, module: m } = s.data;
  const loc = (c.locator || '').toLowerCase();
  const fields = e.fields.filter((f) => f.id !== e.titleField && r.data[f.id] != null && r.data[f.id] !== '' && !(Array.isArray(r.data[f.id]) && !r.data[f.id].length));
  return (
    <div className="src-doc">
      <header className="src-head">
        <span className="src-ico">
          <Icon name={e.icon || 'file-badge'} size={18} />
        </span>
        <div className="grow">
          <h2 className="src-title" dir="auto">
            {r.title}
          </h2>
          <div className="src-badges">
            <span className="tiny muted">
              {tx(m.name)} · {tx(e.label)}
            </span>
            <Cls c={r.classification} />
          </div>
        </div>
        <button
          className="btn sm"
          onClick={() => {
            closeSheet();
            navigate(`/record/${encodeURIComponent(r.id)}`);
          }}
        >
          <Icon name="arrow-up-right" />
          {t('Open record', 'فتح السجل')}
        </button>
      </header>
      <dl className="card src-fields">
        {fields.map((f) => {
          const hit = !!loc && (loc === f.id.toLowerCase() || loc === f.label.en.toLowerCase() || loc === (f.label.ar || '').toLowerCase());
          return (
            <div key={f.id} className={cx('src-field', hit && 'hit')}>
              <dt>{tx(f.label)}</dt>
              <dd dir="auto">
                <FieldValue f={f as any} v={r.data[f.id]} />
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

// ---- the list ---------------------------------------------------------------------------------------
export function CitationList({ citations, focus, onRead }: { citations: Cite[]; focus?: number; onRead?: (n: number) => void }) {
  const { t, tx, date } = useI18n();
  const read = onRead || ((n: number) => openCitations(citations, n));
  if (!citations.length) return <div className="muted small">{t('No sources were used.', 'لم تُستخدم أي مصادر.')}</div>;
  return (
    <ol className="ag-cites">
      {citations.map((c) => {
        const can = readable(c);
        const when = readWhen(c.at, date);
        return (
          <li
            key={c.n}
            className={cx('ag-cite', focus === c.n && 'on')}
            ref={(el) => {
              if (focus === c.n) el?.scrollIntoView({ block: 'nearest' });
            }}
          >
            <span className="ag-cite-n">{c.n}</span>
            <div className="grow">
              <div className="row wrap gap-4" style={{ gap: 6 }}>
                {can ? (
                  <button className="ag-cite-title src-titlebtn" onClick={() => read(c.n)} dir="auto">
                    {c.title}
                  </button>
                ) : (
                  <b className="ag-cite-title" dir="auto">
                    {c.title}
                  </b>
                )}
                {c.version && <span className="tiny muted">v{c.version}</span>}
                {c.classification && <Cls c={c.classification} />}
              </div>
              <div className="tiny muted row gap-4" style={{ gap: 6 }}>
                <Icon name={recordIdOf(c) ? 'file-badge' : c.local ? 'folder-open' : c.attachmentId && !c.external ? 'paperclip' : c.external ? 'globe' : 'file-text'} size={12} />
                {recordIdOf(c) ? (
                  t('Record', 'سجل')
                ) : c.local ? (
                  <>
                    {t('From your folder', 'من مجلدك')}
                    <span className="mono src-local" dir="ltr" title={c.local}>
                      {c.local}
                    </span>
                  </>
                ) : c.attachmentId && !c.external ? (
                  t('Attached to this conversation', 'مرفق بهذه المحادثة')
                ) : c.external ? (
                  t('Web page', 'صفحة ويب')
                ) : (
                  t('Document', 'مستند')
                )}
                {c.locator && <span className="mono">· {c.locator}</span>}
                {when && <span title={when.full}>· {t(`read ${when.short}`, `قُرئ ${when.short}`)}</span>}
              </div>
              {c.notice && <p className="small">{tx(c.notice)}</p>}
              {c.snippet && !c.withdrawn && <blockquote className="ag-snippet">{c.snippet}</blockquote>}
              {c.replacedBy && (
                <button
                  className="btn sm ghost"
                  type="button"
                  onClick={() => {
                    closeSheet();
                    navigate(`/library/doc/${c.replacedBy!.id}`);
                  }}
                >
                  {t(c.replacedBy.version ? `Open version ${c.replacedBy.version}` : 'Open the current version', c.replacedBy.version ? `فتح الإصدار ${c.replacedBy.version}` : 'فتح الإصدار الساري')}
                </button>
              )}
              <div className="row wrap ag-cite-actions">
                {can && (
                  <button className="btn sm ghost ag-cite-open" onClick={() => read(c.n)}>
                    <Icon name="book-open" />
                    {t('Read in full, at this passage', 'القراءة كاملة عند هذا المقطع')}
                  </button>
                )}
                {c.attachmentId && !can && (
                  <button className="btn sm ghost ag-cite-open" onClick={() => openAttachment(c.attachmentId!, c.part)}>
                    {t('Open the exact place', 'فتح الموضع بالتحديد')}
                  </button>
                )}
                {c.local && canReveal && (
                  <button
                    className="btn sm ghost ag-cite-open"
                    onClick={() =>
                      revealShared(c.local!)
                        .then((ok) => !ok && toast(t('That file is no longer there.', 'لم يعد هذا الملف موجودًا.'), { tone: 'danger' }))
                        .catch((e) => toastError(e))
                    }
                  >
                    <Icon name="folder-search" />
                    {t('Show in Finder', 'إظهار في Finder')}
                  </button>
                )}
                {c.external && (
                  <a className="btn sm ghost ag-cite-open" href={c.external} target="_blank" rel="noopener noreferrer" title={c.external}>
                    <Icon name="external-link" />
                    {t('Open the page', 'فتح الصفحة')}
                  </a>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
