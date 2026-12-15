// Attachments: chips in the composer tray and on sent messages, the preview sheet with the parts
// Sullam read, and the small dialogs for links and Library documents.
import { useEffect, useState, type ReactNode } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { KIND_ICON, KIND_TEXT, KIND_TONE, LIMITS, fileSize } from '../lib/files.ts';
import { canReveal, reveal, revealShared } from '../lib/folders.ts';
import { desktop } from '../lib/desktop.ts';
import type { AttachmentBrief, DataClass } from '../lib/types.ts';
import { cx, Icon, Cls, tabArrows, Dropdown, Markdown, Modal, Spinner, Loading, ErrorNote, Seg, openSheet, closeSheet, toast, type MenuItem, toastError } from '../ui/index.tsx';

/** One entry in the composer tray: on its way up, being read, ready, or refused. */
export interface TrayItem {
  key: string;
  name: string;
  source: 'file' | 'link' | 'text' | 'library';
  state: 'uploading' | 'reading' | 'ready' | 'error';
  progress?: number;
  error?: string;
  a?: AttachmentBrief;
  /** Local preview of an image while it uploads. */
  thumb?: string;
  retry?: () => void;
}

const CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];

/** The kind used for the icon: links and pasted text keep their own look. */
export const attKind = (a: { kind: string; docKind?: string | null }) => (a.kind === 'link' ? 'link' : a.kind === 'text' ? 'text' : a.docKind || 'txt');
const isImage = (a?: { docKind?: string | null } | null) => a?.docKind === 'image';

/** Arabic counts: 1 and 2 have their own forms; 3–10 take the plural, 11+ the singular. */
const arCount = (n: number, num: (n: number) => string, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${num(n)} ${few}` : `${num(n)} ${many}`);

/** "PDF · 12 pages", "Spreadsheet · 2 sheets · 140 rows", "example.com · Web page". */
/** Page numbers with runs shortened: "4, 5, 9" and "31–40". */
function pageRanges(ps: number[], num: (n: number) => string, ar: boolean) {
  const s = [...new Set(ps)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    if (j - i >= 2) out.push(`${num(s[i])}–${num(s[j])}`);
    else for (let n = i; n <= j; n++) out.push(num(s[n]));
    i = j + 1;
  }
  return out.join(ar ? '، ' : ', ');
}

export function useAttText() {
  const { t, tx, num, lang } = useI18n();
  /** `compact` drops the kind word when the tile and the name already say it (the chat-box tray is narrow). */
  return (a: AttachmentBrief, compact = false) => {
    const s = a.summary;
    const word = tx(KIND_TEXT[a.kind === 'text' ? 'text' : a.docKind || 'txt'] || KIND_TEXT.txt);
    const bits: string[] = [];
    if (a.kind === 'link') bits.push(a.host || tx(KIND_TEXT.link));
    if (a.kind === 'library') bits.push(t('Library', 'المكتبة'));
    if (a.kind !== 'text') bits.push(word);
    if (s.pages) bits.push(lang === 'ar' ? arCount(s.pages, num, 'صفحة واحدة', 'صفحتان', 'صفحات', 'صفحة') : `${num(s.pages)} ${s.pages === 1 ? 'page' : 'pages'}`);
    if (s.slides) bits.push(lang === 'ar' ? arCount(s.slides, num, 'شريحة واحدة', 'شريحتان', 'شرائح', 'شريحة') : `${num(s.slides)} ${s.slides === 1 ? 'slide' : 'slides'}`);
    if (s.sheets && s.sheets > 1) bits.push(lang === 'ar' ? arCount(s.sheets, num, 'ورقة واحدة', 'ورقتان', 'أوراق', 'ورقة') : `${num(s.sheets)} sheets`);
    if (s.rows) bits.push(lang === 'ar' ? arCount(s.rows, num, 'صف واحد', 'صفّان', 'صفوف', 'صفًا') : `${num(s.rows)} ${s.rows === 1 ? 'row' : 'rows'}`);
    // A long file says how many parts it was split into (issue 836). A short one already says its pages or rows.
    if (s.passages != null && s.passages > 10) bits.push(lang === 'ar' ? arCount(s.passages, num, 'جزء واحد', 'جزءان', 'أجزاء', 'جزءًا') : `${num(s.passages)} ${s.passages === 1 ? 'part' : 'parts'}`);
    // A sheet longer than the reading limit says how much of it was read (issue 222). The count is the
    // workbook's, so it does not say "the first": a short second sheet was read whole.
    if (s.rowsRead != null && s.rows) bits.push(t(`Read: ${num(s.rowsRead)}`, `قُرئ ${num(s.rowsRead)} منها فقط`));
    if (s.width && s.height) bits.push(`${num(s.width)}×${num(s.height)}`);
    if (a.kind === 'text') bits.push(word);
    if (bits.length < 2 && a.size && a.kind === 'file') bits.push(fileSize(a.size, lang));
    if (compact && a.kind === 'file' && bits.length > 1) bits.splice(bits.indexOf(word), 1);
    // What text recognition did not read, in the Library page's words, so nobody takes a sample for the whole file.
    const u = s.unread;
    if (u) {
      const list = (ps: number[]) => pageRanges(ps, num, lang === 'ar');
      if (u.picture) bits.push(t('The text in this picture could not be read', 'تعذرت قراءة النص في هذه الصورة'));
      if (u.notRead.length) bits.push(u.off ? t(`Not read (text recognition is off): ${list(u.notRead)}`, `لم تُقرأ (التعرف على النص متوقف): ${list(u.notRead)}`) : t(`Not read (over the page limit): ${list(u.notRead)}`, `لم تُقرأ (تجاوزت حد الصفحات): ${list(u.notRead)}`));
      if (u.failed.length) bits.push(t(`Could not be read: ${list(u.failed)}`, `تعذرت قراءتها: ${list(u.failed)}`));
      if (u.hard.length) bits.push(t(`Hard to read: page ${list(u.hard)}`, `صعبة القراءة: الصفحة ${list(u.hard)}`));
    }
    return bits.join(' · ');
  };
}

export function FileTile({ kind, size = 'md', onClick, label }: { kind: string; size?: 'sm' | 'md'; onClick?: () => void; label?: string }) {
  const cls = cx('att-tile', size, KIND_TONE[kind] && `t-${KIND_TONE[kind]}`);
  const ico = <Icon name={KIND_ICON[kind] || 'file-text'} size={size === 'sm' ? 14 : 17} />;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-label={label}>
      {ico}
    </button>
  ) : (
    <span className={cls} aria-hidden>
      {ico}
    </span>
  );
}

/**
 * Data class of an attachment, changeable by its owner before it is sent. One person's own assistant
 * has no classification scheme to show: there the control is a small shield, and the class appears
 * only once the person has raised it.
 */
function ClassPicker({ a, onChange, up }: { a: AttachmentBrief; onChange: (a: AttachmentBrief) => void; up?: boolean }) {
  const { t } = useI18n();
  const { me } = useSession();
  const mine = CLASSES.indexOf((me?.user?.clearance || 'internal') as DataClass);
  const quiet = me?.workspace?.kind === 'personal' && CLASSES.indexOf(a.classification) <= CLASSES.indexOf('internal');
  const set = async (c: DataClass) => {
    try {
      const r = await api<{ attachment: AttachmentBrief }>(`attachments/${a.id}`, { method: 'PATCH', body: { classification: c } });
      onChange(r.attachment);
    } catch (e) {
      toastError(e);
    }
  };
  const items: MenuItem[] = [
    { heading: quiet ? t('Limit which models may read this', 'حدّد النماذج التي يجوز لها قراءته') : t('How sensitive is this?', 'ما درجة حساسيته؟') },
    ...CLASSES.map((c, i) => ({ label: <Cls c={c} always />, icon: <Icon name={c === a.classification ? 'check' : 'circle-dashed'} />, disabled: i > mine, onClick: () => set(c) })),
    { heading: t('Higher classes go only to models allowed to see them.', 'لا تُرسل الدرجات الأعلى إلا إلى النماذج المسموح لها.') },
  ];
  return (
    <Dropdown
      up={up}
      align="start"
      items={items}
      trigger={(_, toggle) => (
        quiet ? (
          <button type="button" className="att-cls quiet" onClick={toggle} title={t('Limit which models may read this', 'حدّد النماذج التي يجوز لها قراءته')} aria-label={t('Limit which models may read this', 'حدّد النماذج التي يجوز لها قراءته')}>
            <Icon name="shield" size={12} />
          </button>
        ) : (
          <button type="button" className="att-cls" onClick={toggle} title={t('Change how sensitive this is', 'تغيير درجة الحساسية')}>
            <Cls c={a.classification} />
            <Icon name="chevron-down" size={10} />
          </button>
        )
      )}
    />
  );
}

/** A chip in the composer tray. */
export function TrayChip({ item, onRemove, onUpdate, up }: { item: TrayItem; onRemove: () => void; onUpdate: (a: AttachmentBrief) => void; up?: boolean }) {
  const { t } = useI18n();
  const text = useAttText();
  const a = item.a;
  const img = item.thumb || (isImage(a) ? a!.previewUrl : null);
  const open = a ? () => openAttachment(a.id) : undefined;
  const removeBtn = (
    <button type="button" className="att-x" onClick={onRemove} aria-label={t(`Remove ${item.name}`, `إزالة ${item.name}`)} title={t('Remove', 'إزالة')}>
      <Icon name="x" size={12} />
    </button>
  );
  const bar = item.state === 'uploading' && (
    <span className="att-bar" aria-hidden>
      <span style={{ width: `${Math.round((item.progress || 0) * 100)}%` }} />
    </span>
  );
  if (img && item.state !== 'error') {
    return (
      <div className={cx('att-chip img', item.state)} title={item.name}>
        <button type="button" className="att-thumb" onClick={open} disabled={!open} aria-label={t(`Preview ${item.name}`, `معاينة ${item.name}`)}>
          <img src={img} alt="" />
        </button>
        {item.state !== 'ready' && (
          <span className="att-busy">
            <Spinner />
          </span>
        )}
        {removeBtn}
        {bar}
      </div>
    );
  }
  const kind = a ? attKind(a) : item.source === 'file' ? 'txt' : item.source;
  let meta: ReactNode;
  if (item.state === 'uploading') meta = <span>{t(`Uploading ${Math.round((item.progress || 0) * 100)}%`, `جارٍ الرفع ${Math.round((item.progress || 0) * 100)}%`)}</span>;
  else if (item.state === 'reading')
    meta = (
      <span className="row gap-4">
        <Spinner className="att-spin" />
        {item.source === 'link' ? t('Opening the page…', 'جارٍ فتح الصفحة…') : t('Reading…', 'جارٍ القراءة…')}
      </span>
    );
  else if (item.state === 'error')
    meta = (
      <span className="att-err ellipsis" title={item.error}>
        {item.error}
      </span>
    );
  else if (a)
    meta = (
      <>
        <span className="ellipsis" dir="auto" title={text(a)}>
          {text(a, true)}
        </span>
        <ClassPicker a={a} onChange={onUpdate} up={up} />
      </>
    );
  return (
    <div className={cx('att-chip', item.state)}>
      <FileTile kind={item.state === 'error' ? 'error' : kind} onClick={open} label={t(`Preview ${item.name}`, `معاينة ${item.name}`)} />
      <div className="att-text">
        <button type="button" className="att-name" onClick={open} disabled={!open} dir="auto" title={a?.url || item.name}>
          {a?.kind === 'link' ? a.title || item.name : item.name}
        </button>
        <div className="att-meta">{meta}</div>
      </div>
      {item.state === 'error' && item.retry && (
        <button type="button" className="btn sm ghost att-retry" onClick={item.retry}>
          <Icon name="rotate-ccw" />
          {t('Retry', 'إعادة')}
        </button>
      )}
      {removeBtn}
      {bar}
    </div>
  );
}

/** What a person attached, shown above their message. */
export function MessageAttachments({ items }: { items?: AttachmentBrief[] | null }) {
  const text = useAttText();
  const { t } = useI18n();
  if (!items?.length) return null;
  return (
    <div className="chat-atts">
      {items.map((a) =>
        isImage(a) && a.previewUrl ? (
          <button key={a.id} type="button" className="att-chip img sent" onClick={() => openAttachment(a.id)} title={a.name} aria-label={t(`Preview ${a.name}`, `معاينة ${a.name}`)}>
            <img src={a.previewUrl} alt="" loading="lazy" />
          </button>
        ) : (
          <button key={a.id} type="button" className="att-chip sent" onClick={() => openAttachment(a.id)}>
            <FileTile kind={attKind(a)} />
            <span className="att-text">
              <span className="att-name" dir="auto">
                {a.kind === 'link' ? a.title || a.name : a.name}
              </span>
              <span className="att-meta">
                <span className="ellipsis" dir="auto" title={text(a)}>
                  {text(a, true)}
                </span>
              </span>
            </span>
          </button>
        ),
      )}
    </div>
  );
}

/** The desktop app saves through the system dialog, so the button says what will happen there. */
const SAVE_AS = !!desktop?.onDownloaded;
const downloadUrl = (a: AttachmentBrief) => (a.previewUrl ? `${a.previewUrl}?download=1` : null);

/** Shows where a file from Save as… went, with Show in Finder (desktop app only). Called once at start. */
export function listenForSaves() {
  if (!desktop?.onDownloaded || desktop.window === 'quick') return;
  desktop.onDownloaded(({ path, name }) => {
    const ar = document.documentElement.lang === 'ar';
    toast(ar ? `حُفظ ${name}` : `Saved ${name}`, { tone: 'ok', action: canReveal ? { label: ar ? 'إظهار في Finder' : 'Show in Finder', onClick: () => reveal(path) } : undefined, ms: 6000 });
  });
}

/** Files Sullam made during an answer: shown under it, each with Open, Save as and (once saved) Show in Finder. */
export function MadeFiles({ items }: { items?: AttachmentBrief[] | null }) {
  const { t } = useI18n();
  const text = useAttText();
  const files = (items || []).filter((a) => a.made);
  if (!files.length) return null;
  return (
    <div className="made-files" role="list" aria-label={t('Files Sullam made', 'ملفات أنشأها سُلّم')}>
      {files.map((a) => {
        const dl = downloadUrl(a);
        return (
          <div key={a.id} className="made-file" role="listitem">
            <FileTile kind={attKind(a)} onClick={() => openAttachment(a.id)} label={t(`Open ${a.name}`, `فتح ${a.name}`)} />
            <div className="att-text">
              <button type="button" className="att-name" onClick={() => openAttachment(a.id)} dir="auto" title={a.name}>
                {a.name}
              </button>
              <div className="att-meta">
                <span className="ellipsis" dir="auto">
                  {a.saved ? t(`Saved in ${a.saved}`, `محفوظ في ${a.saved}`) : text(a)}
                </span>
                <Cls c={a.classification} />
              </div>
            </div>
            <div className="made-acts">
              <button type="button" className="btn sm ghost" onClick={() => openAttachment(a.id)}>
                <Icon name="eye" />
                {t('Open', 'فتح')}
              </button>
              {dl && (
                <a className="btn sm ghost" href={dl} download={a.name} title={SAVE_AS ? t('Choose where to save it', 'اختر مكان حفظه') : t('Save it to your Downloads', 'احفظه في التنزيلات')}>
                  <Icon name="download" />
                  {SAVE_AS ? t('Save as…', 'حفظ باسم…') : t('Download', 'تنزيل')}
                </a>
              )}
              {a.saved && canReveal && (
                <button
                  type="button"
                  className="btn icon sm ghost"
                  onClick={() =>
                    revealShared(a.saved!)
                      .then((ok) => !ok && toast(t('That file is no longer there.', 'لم يعد هذا الملف موجودًا.'), { tone: 'danger' }))
                      .catch((e) => toastError(e))
                  }
                  title={t('Show in Finder', 'إظهار في Finder')}
                  aria-label={t('Show in Finder', 'إظهار في Finder')}
                >
                  <Icon name="folder-search" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A Markdown file Sullam made, shown formatted rather than as raw text. */
function MadeMarkdown({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : ''))
      .then((s) => live && setText(s))
      .catch(() => live && setText(''));
    return () => {
      live = false;
    };
  }, [url]);
  if (text == null) return <Loading lines={4} />;
  return text ? (
    <div className="att-made-doc">
      <Markdown text={text} />
    </div>
  ) : null;
}

interface Table {
  sheets: { name: string; rows: string[][]; rtl: boolean }[];
  more: boolean;
}

const looksNumeric = (s: string) => /^[-+(]?[\d.,\s]+%?\)?$/.test(s.trim()) && /\d/.test(s);

/** A spreadsheet shown as a table: sheet tabs, the first row as column names, numbers to the end. */
function SheetTable({ id }: { id: string }) {
  const { t, num } = useI18n();
  const { data, error, loading } = useApi<Table>(`attachments/${id}/table`, [id]);
  const [at, setAt] = useState(0);
  if (loading && !data) return <Loading lines={4} />;
  if (error || !data?.sheets.length) return null;
  const sh = data.sheets[Math.min(at, data.sheets.length - 1)];
  const [head, ...body] = sh.rows;
  return (
    <div className="att-table">
      {data.sheets.length > 1 && (
        <div className="att-table-tabs" role="tablist" aria-label={t('Sheets', 'الأوراق')} onKeyDown={tabArrows(data.sheets.map((_, i) => i), at, setAt)}>
          {data.sheets.map((s, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === at} tabIndex={i === at ? 0 : -1} className={cx('att-table-tab', i === at && 'on')} onClick={() => setAt(i)} dir="auto">
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="att-table-scroll" dir={sh.rtl ? 'rtl' : 'ltr'} tabIndex={0} aria-label={t(`Sheet ${sh.name}`, `الورقة ${sh.name}`)}>
        <table>
          {head && (
            <thead>
              <tr>
                {head.map((h, i) => (
                  <th key={i} dir="auto">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {r.map((v, ci) => (
                  <td key={ci} dir="auto" className={looksNumeric(v) ? 'num' : undefined}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.more && (
        <p className="small muted">
          {t(`Showing the first ${num(sh.rows.length)} rows. Open the file to see all of it.`, `يظهر أول ${num(sh.rows.length)} صفًا. افتح الملف لرؤيته كاملًا.`)}
        </p>
      )}
    </div>
  );
}

// ---- preview sheet ---------------------------------------------------------------------------

interface Preview {
  attachment: AttachmentBrief;
  parts: { part: number; label: string; heading: string | null; text: string; href: string | null }[];
  total: number;
  canAddToLibrary: boolean;
  canClassify?: boolean;
}

/** Opens the attachment in the side sheet, scrolled to one part when a source points there. */
export function openAttachment(id: string, part?: number) {
  openSheet({ title: <PreviewTitle />, width: 600, render: () => <AttachmentPreview id={id} focus={part} /> });
}

function PreviewTitle() {
  const { t } = useI18n();
  return <b>{t('File', 'الملف')}</b>;
}

export function AttachmentPreview({ id, focus }: { id: string; focus?: number }) {
  const { t, num } = useI18n();
  const text = useAttText();
  const { data, error, loading, reload } = useApi<Preview>(`attachments/${id}?limit=400`, [id]);
  const [open, setOpen] = useState<Set<number>>(() => new Set(focus != null ? [focus] : []));
  const [filing, setFiling] = useState(false);
  const [lowering, setLowering] = useState<DataClass | null>(null);
  if (loading && !data) return <Loading lines={5} />;
  if (error || !data) return <ErrorNote error={error} onRetry={() => reload()} />;
  const a = data.attachment;
  const img = isImage(a);
  // A web page or drawing Sullam made is shown as itself, in a locked frame (server: /attachments/:id/view).
  const ext = (a.ext || '').toLowerCase();
  const frame = a.made && a.kind === 'file' && ['.html', '.htm', '.svg'].includes(ext) ? `/api/attachments/${a.id}/view` : null;
  const madeMd = a.made && a.kind === 'file' && ext === '.md' && !!a.previewUrl;
  // A spreadsheet is shown as a table; one Sullam made shows only that (its parts repeat the table).
  const table = a.kind === 'file' && ['.xlsx', '.csv', '.tsv'].includes(ext);
  const goLibrary = (href: string) => {
    closeSheet();
    navigate(href.replace(/^#/, ''));
  };
  return (
    <div className="col gap-12">
      <div className="att-sheet-head">
        <FileTile kind={attKind(a)} />
        <div className="grow">
          <div className="att-sheet-name" dir="auto">
            {a.kind === 'link' ? a.title || a.name : a.name}
          </div>
          <div className="tiny muted row wrap" style={{ gap: 6 }}>
            <span dir="auto">{text(a)}</span>
            {data.canClassify ? <MadeClassMenu a={a} onChange={() => reload()} onLower={setLowering} /> : <Cls c={a.classification} />}
          </div>
        </div>
      </div>

      <div className="att-actions">
        {a.kind === 'link' && a.finalUrl && (
          <a className="btn sm" href={a.finalUrl} target="_blank" rel="noopener noreferrer">
            <Icon name="external-link" />
            {t('Open the page', 'فتح الصفحة')}
          </a>
        )}
        {a.kind === 'library' && a.href && (
          <button className="btn sm" onClick={() => goLibrary(a.href!)}>
            <Icon name="library-big" />
            {t('Open in the Library', 'فتح في المكتبة')}
          </button>
        )}
        {a.kind !== 'library' && a.previewUrl && (
          <>
            <a className="btn sm ghost" href={a.previewUrl} target="_blank" rel="noopener">
              <Icon name="eye" />
              {a.kind === 'link' ? t('Saved copy', 'النسخة المحفوظة') : t('Open original', 'فتح الأصل')}
            </a>
            <a className="btn sm ghost" href={`${a.previewUrl}?download=1`} download={a.name}>
              <Icon name="download" />
              {SAVE_AS ? t('Save as…', 'حفظ باسم…') : t('Download', 'تنزيل')}
            </a>
          </>
        )}
        {data.canAddToLibrary && !filing && (
          <button className="btn sm ghost" onClick={() => setFiling(true)}>
            <Icon name="library-big" />
            {t('Add to the Library', 'إضافة إلى المكتبة')}
          </button>
        )}
      </div>

      {filing && <FileToLibrary a={a} onDone={() => setFiling(false)} />}
      {lowering && <LowerClass a={a} to={lowering} onDone={(changed) => (setLowering(null), changed && reload())} />}

      {a.made && (
        <div className="att-note">
          <Icon name="sparkles" size={14} />
          <span className="grow">
            {a.saved ? (
              <>
                {t('Made by Sullam in this conversation and saved in', 'أنشأه سُلّم في هذه المحادثة وحُفظ في')}{' '}
                <span className="mono att-url" dir="ltr">
                  {a.saved}
                </span>
                .
              </>
            ) : (
              t('Made by Sullam in this conversation. To change it, ask in the chat; Sullam makes a new version.', 'أنشأه سُلّم في هذه المحادثة. لتغييره اطلب ذلك في المحادثة، فيُنشئ سُلّم نسخة جديدة.')
            )}
          </span>
          {a.saved && canReveal && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() =>
                revealShared(a.saved!)
                  .then((ok) => !ok && toast(t('That file is no longer there.', 'لم يعد هذا الملف موجودًا.'), { tone: 'danger' }))
                  .catch((e) => toastError(e))
              }
            >
              <Icon name="folder-search" />
              {t('Show in Finder', 'إظهار في Finder')}
            </button>
          )}
        </div>
      )}
      {a.local && (
        <div className="att-note">
          <Icon name="folder-open" size={14} />
          <span className="grow">
            {t('From your folder', 'من مجلدك')}{' '}
            <span className="mono att-url" dir="ltr">
              {a.local}
            </span>
            . {t('Sullam read it as it was then; if the file changes, ask again to read the new version.', 'قرأه سُلّم كما كان حينها؛ إن تغيّر الملف فاطلب قراءته من جديد.')}
          </span>
          {canReveal && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() =>
                revealShared(a.local!)
                  .then((ok) => !ok && toast(t('That file is no longer there.', 'لم يعد هذا الملف موجودًا.'), { tone: 'danger' }))
                  .catch((e) => toastError(e))
              }
            >
              <Icon name="folder-search" />
              {t('Show in Finder', 'إظهار في Finder')}
            </button>
          )}
        </div>
      )}
      {a.kind === 'link' && a.finalUrl && (
        <div className="att-note">
          <Icon name="globe" size={14} />
          <span>
            {t('Read from', 'قُرئت من')}{' '}
            <span className="mono att-url" dir="ltr">
              {a.finalUrl}
            </span>
            . {t('Sullam saved a copy, so answers stay the same if the page changes.', 'احتفظ سُلّم بنسخة، فتبقى الإجابات كما هي إن تغيّرت الصفحة.')}
          </span>
        </div>
      )}
      {a.summary.truncated && (
        <div className="att-note attention">
          <Icon name="scissors" size={14} />
          <span>
            {a.summary.rowsRead != null && a.summary.rows
              ? (a.summary.sheets ?? 1) > 1
                ? t(
                    `Sullam read ${num(a.summary.rowsRead)} of the ${num(a.summary.rows)} rows, each sheet from its top, and answers about the whole workbook say so. Attach the other rows as a file of their own to ask about them.`,
                    `قرأ سُلّم ${num(a.summary.rowsRead)} من ${num(a.summary.rows)} صفًا، كل ورقة من أولها، والإجابات عن الملف كله تذكر ذلك. أرفق بقية الصفوف في ملف مستقل للسؤال عنها.`,
                  )
                : t(
                    `Sullam read the first ${num(a.summary.rowsRead)} of ${num(a.summary.rows)} rows, and answers about the whole sheet say so. Attach the other rows as a file of their own to ask about them.`,
                    `قرأ سُلّم أول ${num(a.summary.rowsRead)} من ${num(a.summary.rows)} صفًا، والإجابات عن الورقة كلها تذكر ذلك. أرفق بقية الصفوف في ملف مستقل للسؤال عنها.`,
                  )
              : t('This is very long, so Sullam read only the first part. Attach the section you need for the rest.', 'الملف طويل جدًا، فقرأ سُلّم الجزء الأول فقط. أرفق القسم الذي تحتاجه لبقية المحتوى.')}
          </span>
        </div>
      )}

      {img && a.previewUrl && (
        <>
          <img className="att-img" src={a.previewUrl} alt={a.name} />
          <div className="att-note">
            <Icon name="scan-eye" size={14} />
            <span>{t('Images go to models that can see, hosted or on your own servers. The offline demo model cannot.', 'تُرسل الصور إلى النماذج القادرة على الرؤية، المستضافة أو على خوادمكم. النموذج التجريبي دون اتصال لا يستطيع ذلك.')}</span>
          </div>
        </>
      )}

      {frame && <iframe className="att-frame" src={frame} sandbox={a.docKind === 'svg' ? '' : 'allow-scripts'} title={a.name} referrerPolicy="no-referrer" />}
      {madeMd && <MadeMarkdown url={a.previewUrl!} />}
      {table && <SheetTable id={a.id} />}

      {data.parts.length > 0 && !madeMd && !(table && a.made) && (
        <>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <b className="small">{a.made ? t('What is in it', 'محتواه') : t('What Sullam read', 'ما قرأه سُلّم')}</b>
            <span className="tiny muted">{data.total > data.parts.length ? t(`First ${num(data.parts.length)} of ${num(data.total)} parts`, `أول ${num(data.parts.length)} من ${num(data.total)} جزءًا`) : t(`${num(data.total)} parts`, `${num(data.total)} أجزاء`)}</span>
          </div>
          <ol className="att-parts">
            {data.parts.map((p) => {
              const on = focus === p.part;
              const full = open.has(p.part) || p.text.length < 520;
              return (
                <li
                  key={p.part}
                  className={cx('att-part', on && 'on')}
                  ref={(el) => {
                    if (on) el?.scrollIntoView({ block: 'center' });
                  }}
                >
                  <div className="row">
                    <span className="att-part-label">{p.label}</span>
                    {/* A sheet's parts are labelled "Fees · rows 1–3" already; don't repeat "Fees". */}
                    {p.heading && !p.label.startsWith(`${p.heading} ·`) && (
                      <b className="small ellipsis" dir="auto">
                        {p.heading}
                      </b>
                    )}
                    <span className="grow" />
                    {p.href && (
                      <button className="ag-link" onClick={() => goLibrary(p.href!)}>
                        {t('Open', 'فتح')} <Icon name="arrow-right" size={12} />
                      </button>
                    )}
                  </div>
                  <div className={cx('att-part-text', !full && 'clip')} dir="auto">
                    {p.text}
                  </div>
                  {!full && (
                    <button className="ag-link" onClick={() => setOpen(new Set([...open, p.part]))}>
                      <Icon name="chevron-down" size={12} /> {t('Show all', 'عرض الكل')}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

/**
 * The class of a file Sullam made, for the person it was made for. It starts at the class of the work that made
 * it; raising it takes one tap, marking it below that asks why first (LowerClass).
 */
function MadeClassMenu({ a, onChange, onLower }: { a: AttachmentBrief; onChange: () => void; onLower: (c: DataClass) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const mine = CLASSES.indexOf((me?.user?.clearance || 'internal') as DataClass);
  const floor = a.inherited ? CLASSES.indexOf(a.inherited) : -1;
  const set = async (c: DataClass) => {
    try {
      await api(`attachments/${a.id}`, { method: 'PATCH', body: { classification: c } });
      onChange();
    } catch (e) {
      toastError(e);
    }
  };
  const items: MenuItem[] = [
    { heading: t('How sensitive is this?', 'ما درجة حساسيته؟') },
    ...CLASSES.map((c, i) => ({ label: <Cls c={c} always />, icon: <Icon name={c === a.classification ? 'check' : 'circle-dashed'} />, disabled: i > mine || c === a.classification, onClick: () => (i < floor ? onLower(c) : set(c)) })),
    {
      heading: a.inherited
        ? t('It took its class from the work that made it. Marking it lower asks why.', 'أخذ تصنيفه من العمل الذي أنشأه، وتصنيفه أدنى من ذلك يتطلب ذكر السبب.')
        : t('Higher classes go only to models allowed to see them.', 'لا تُرسل الدرجات الأعلى إلا إلى النماذج المسموح لها.'),
    },
  ];
  return (
    <Dropdown
      align="start"
      items={items}
      trigger={(_, toggle) => (
        <button type="button" className="att-cls" onClick={toggle} title={t('Change how sensitive this is', 'تغيير درجة الحساسية')}>
          <Cls c={a.classification} always />
          <Icon name="chevron-down" size={10} />
        </button>
      )}
    />
  );
}

/** Marking a made file below the class of its work: the reason is asked for and kept in the activity record. */
function LowerClass({ a, to, onDone }: { a: AttachmentBrief; to: DataClass; onDone: (changed: boolean) => void }) {
  const { t } = useI18n();
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api(`attachments/${a.id}`, { method: 'PATCH', body: { classification: to, reason: why.trim() } });
      onDone(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="att-file col">
      <div className="small row wrap gap-4">
        <span>{t('Made from work marked', 'أُنشئ من عمل مصنّف')}</span>
        <Cls c={a.inherited || a.classification} always />
        <Icon name="arrow-right" size={12} />
        <Cls c={to} always />
      </div>
      <label className="field">
        <span className="label">{t('Why may it be marked lower?', 'لماذا يجوز تصنيفه أدنى؟')}</span>
        <input className="input" dir="auto" value={why} maxLength={500} autoFocus onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && why.trim().length >= 4 && !busy && go()} />
      </label>
      <div className="row wrap">
        <span className="tiny muted grow">{t('Your reason is kept in the activity record.', 'يُحفظ السبب في سجل النشاط.')}</span>
        <button className="btn sm ghost" onClick={() => onDone(false)}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn sm primary" onClick={go} disabled={busy || why.trim().length < 4}>
          {busy ? <Spinner /> : <Icon name="check" />}
          {t('Mark it lower', 'صنّفه أدنى')}
        </button>
      </div>
    </div>
  );
}

/** Files an attachment into the Library, for the person alone or for everyone. */
function FileToLibrary({ a, onDone }: { a: AttachmentBrief; onDone: () => void }) {
  const { me } = useSession();
  const { t } = useI18n();
  const [access, setAccess] = useState<'me' | 'all'>('me');
  const [title, setTitle] = useState((a.title || a.name).replace(/\.[a-z0-9]{2,5}$/i, ''));
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api<{ document: { id: string; href: string } }>(`attachments/${a.id}/to-library`, { body: { access, title } });
      toast(t('Added to the Library. It is being indexed now.', 'أُضيف إلى المكتبة، وتجري فهرسته الآن.'), {
        tone: 'ok',
        action: {
          label: t('Open', 'فتح'),
          onClick: () => {
            closeSheet();
            navigate(r.document.href.replace(/^#/, ''));
          },
        },
      });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="att-file col">
      <label className="field">
        <span className="label">{t('Title in the Library', 'العنوان في المكتبة')}</span>
        <input className="input" dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="row wrap">
        <Seg
          value={access}
          onChange={setAccess}
          options={[
            { id: 'me', label: t('Only me', 'أنا فقط'), icon: 'lock' },
            { id: 'all', label: t('Everyone who may see it', 'كل من يحق له'), icon: 'users' },
          ]}
        />
        <span className="grow" />
        <button className="btn sm ghost" onClick={onDone}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn sm primary" onClick={go} disabled={busy || !title.trim()}>
          {busy ? <Spinner /> : <Icon name="check" />}
          {t('Add', 'إضافة')}
        </button>
      </div>
      {(me?.workspace?.kind !== 'personal' || CLASSES.indexOf(a.classification) > CLASSES.indexOf('internal')) && <span className="tiny muted">{t(`It keeps its class (${a.classification}). The Library still applies each person's clearance.`, 'يحتفظ بدرجة تصنيفه، وتطبّق المكتبة صلاحية كل شخص.')}</span>}
    </div>
  );
}

// ---- dialogs ---------------------------------------------------------------------------------

export function LinkDialog({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (url: string) => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (open) setUrl('');
  }, [open]);
  const ok = /^https?:\/\/\S+\.\S+/i.test(url.trim()) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(url.trim());
  const add = () => {
    if (!ok) return;
    const u = url.trim();
    onAdd(/^https?:\/\//i.test(u) ? u : `https://${u}`);
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<Icon name="link" />}
      title={t('Add a link', 'إضافة رابط')}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" onClick={add} disabled={!ok}>
            {t('Read this page', 'اقرأ هذه الصفحة')}
          </button>
        </>
      }
    >
      <div className="col">
        <input className="input" dir="ltr" type="url" inputMode="url" autoFocus placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <span className="tiny muted">{t(`Web pages, PDFs and other documents up to ${LIMITS.linkMb} MB. Sullam saves a copy. Pages behind a sign-in, and addresses inside your network, are not opened unless an administrator allows them.`, `صفحات الويب وملفات PDF والمستندات الأخرى حتى ${LIMITS.linkMb} م.ب. يحتفظ سُلّم بنسخة. لا تُفتح الصفحات التي تتطلب تسجيل الدخول ولا العناوين داخل شبكتكم إلا بإذن المسؤول.`)}</span>
      </div>
    </Modal>
  );
}

interface LibDoc {
  id: string;
  title: string;
  title_ar?: string | null;
  collection: string;
  kind: string;
  lang?: string | null;
  version?: string | null;
  status: string;
  classification: DataClass;
}

/** Pick documents the person can already see; they are attached by reference, not copied. */
export function LibraryPicker({ open, onClose, onPick, room, title, action }: { open: boolean; onClose: () => void; onPick: (docs: LibDoc[]) => void; room: number; /** In place of "Attach from the Library" (a project adds files, it does not attach them). */ title?: string; /** The button's words for n picked documents (0: none yet). */ action?: (n: number) => string }) {
  const { t, tx, lang } = useI18n();
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [picked, setPicked] = useState<LibDoc[]>([]);
  useEffect(() => {
    if (open) {
      setQ('');
      setDq('');
      setPicked([]);
    }
  }, [open]);
  useEffect(() => {
    const h = setTimeout(() => setDq(q.trim()), 200);
    return () => clearTimeout(h);
  }, [q]);
  const list = useApi<{ documents: LibDoc[] }>(open ? `library/documents?status=current${dq ? `&q=${encodeURIComponent(dq)}` : ''}` : null, [open, dq]);
  const docs = (list.data?.documents || []).slice(0, 60);
  const toggle = (d: LibDoc) => setPicked((p) => (p.some((x) => x.id === d.id) ? p.filter((x) => x.id !== d.id) : p.length >= room ? p : [...p, d]));
  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<Icon name="library-big" />}
      title={title || t('Attach from the Library', 'إرفاق من المكتبة')}
      footer={
        <>
          <span className="tiny muted grow">{t(`Up to ${room} more`, `حتى ${room} أخرى`)}</span>
          <button className="btn" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button
            className="btn primary"
            disabled={!picked.length}
            onClick={() => {
              onPick(picked);
              onClose();
            }}
          >
            {action ? action(picked.length) : picked.length ? t(`Attach ${picked.length}`, `إرفاق ${picked.length}`) : t('Attach', 'إرفاق')}
          </button>
        </>
      }
    >
      <div className="col">
        <div className="att-search">
          <Icon name="search" size={15} />
          <input className="input" dir="auto" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search titles…', 'ابحث في العناوين…')} />
        </div>
        {list.loading && !list.data ? (
          <Loading lines={4} />
        ) : !docs.length ? (
          <div className="muted small att-empty">{t('No documents match.', 'لا توجد مستندات مطابقة.')}</div>
        ) : (
          <ul className="att-pick-list">
            {docs.map((d) => {
              const on = picked.some((x) => x.id === d.id);
              return (
                <li key={d.id}>
                  <button type="button" className={cx('att-pick', on && 'on')} onClick={() => toggle(d)} aria-pressed={on}>
                    <span className="att-check">{on && <Icon name="check" size={12} />}</span>
                    <FileTile kind={d.kind} size="sm" />
                    <span className="grow col" style={{ gap: 0, minWidth: 0 }}>
                      <span className="ellipsis small" dir="auto">
                        {lang === 'ar' ? d.title_ar || d.title : d.title}
                      </span>
                      <span className="tiny muted ellipsis">
                        {d.collection} · {tx(KIND_TEXT[d.kind] || KIND_TEXT.md)}
                        {d.lang === 'ar' ? ' · ع' : d.lang === 'en' ? ' · EN' : ''}
                      </span>
                    </span>
                    <Cls c={d.classification} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
