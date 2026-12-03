// Checking documents against the policy (cheque scans on a contract, say): upload, see what Sullam
// read and which checks pass, correct any value, then accept or reject each document. Nothing is
// saved until "Confirm"; accepting a document that fails a blocking check needs a reason.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { navigate } from '../../lib/router.tsx';
import { openSourceHref } from '../../agent/SourceReader.tsx';
import { Badge, Icon, Seg, Spinner, closeSheet, cx, openSheet } from '../../ui/index.tsx';
import type { Bi } from './shared.tsx';

export interface ReviewEntry {
  id: string;
  name: Bi;
  description: Bi | null;
  button: Bi;
  accept: string;
  maxFiles: number;
  creates: Bi;
  open: number | null;
  samples?: string[];
}
interface Check {
  id: string;
  label: Bi;
  severity: 'block' | 'warn';
  ok: boolean | null;
  detail: Bi;
  cite: (Bi & { href?: string | null }) | null;
}
interface ChildView {
  id: string;
  title: string;
  date: string | null;
  dateText: string | null;
  amount: number | null;
  amountText: string | null;
}
interface Doc {
  fileId: string;
  fields: Record<string, any>;
  child: ChildView | null;
  paired: boolean;
  checks: Check[];
  verdict: 'pass' | 'look' | 'fail';
  file?: { id: string; name: string; size: number; mime: string };
  excerpt?: string;
  engine?: string | null;
  confidence?: number | null;
  note?: string | null;
}
interface Reading {
  id: string;
  name: Bi;
  parent: { id: string; title: string };
  fields: { id: string; label: Bi; type: 'text' | 'number' | 'date' | 'boolean' }[];
  children: { label: Bi; options: ChildView[] } | null;
  docs: Doc[];
}
type Choice = { decision: 'accept' | 'reject'; reason: string; child?: string | null };

const VERDICT = {
  pass: { en: 'All checks pass', ar: 'اجتاز كل الفحوص', tone: 'ok' as const, icon: 'circle-check' },
  look: { en: 'Check by eye', ar: 'تحقق بالنظر', tone: 'attention' as const, icon: 'eye' },
  fail: { en: 'Fails a policy check', ar: 'لم يجتز فحصًا', tone: 'danger' as const, icon: 'circle-x' },
};

// Shown when the record has nothing open to pair documents with (a contract whose schedule is not
// confirmed yet, say): documents are still read and checked, but date and amount checks have nothing to compare.
function NothingToPair() {
  const { t } = useI18n();
  return (
    <div className="rev-note" role="note">
      <Icon name="info" size={15} />
      <span>
        {t(
          'Nothing on this record is waiting for a document yet, so dates and amounts have nothing to be compared with. Finish the earlier step first (confirm the schedule, for example), then check the documents again.',
          'لا يوجد في هذا السجل ما ينتظر مستندًا بعد، لذا لا تُقارن التواريخ والمبالغ بشيء. أكمل الخطوة السابقة أولًا (اعتماد الجدول مثلًا) ثم أعد فحص المستندات.',
        )}
      </span>
    </div>
  );
}

export function openReview(entry: ReviewEntry, parent: { id: string; title: string }, onDone: () => void) {
  openSheet({
    width: 1040,
    title: <ReviewTitle entry={entry} parent={parent} />,
    render: () => <ReviewFlow entry={entry} parentId={parent.id} onDone={onDone} />,
  });
}

function ReviewTitle({ entry, parent }: { entry: ReviewEntry; parent: { title: string } }) {
  const { t, tx } = useI18n();
  return (
    <div>
      <div className="caps">
        {t('Document check', 'فحص المستندات')} · <bdi>{parent.title}</bdi>
      </div>
      <h3 className="apps-sheet-title">{tx(entry.name)}</h3>
    </div>
  );
}

function ReviewFlow({ entry, parentId, onDone }: { entry: ReviewEntry; parentId: string; onDone: () => void }) {
  const { t, tx, num } = useI18n();
  const [busy, setBusy] = useState<'' | 'reading' | 'checking' | 'saving'>('');
  const [error, setError] = useState<{ text: string; details?: string[] } | null>(null);
  const [rd, setRd] = useState<Reading | null>(null);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [done, setDone] = useState<{ created: { id: string; title: string; titleLabel?: { en: string; ar: string }; file: string; overridden: boolean }[]; rejected: number; list: string } | null>(null);
  const [over, setOver] = useState(false);
  const previews = useRef(new Map<string, string>());
  const timer = useRef<any>(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      for (const u of previews.current.values()) URL.revokeObjectURL(u);
    },
    [],
  );

  const read = async (list: FileList | File[] | null | undefined) => {
    const files = [...(list || [])];
    if (!files.length) return;
    setBusy('reading');
    setError(null);
    const fd = new FormData();
    fd.append('parentId', parentId);
    for (const f of files) fd.append('file[]', f);
    try {
      const r = await api<Reading>(`reviews/${entry.id}/read`, { body: fd });
      r.docs.forEach((d, i) => {
        const f = files[i];
        if (f && f.type.startsWith('image/')) previews.current.set(d.fileId, URL.createObjectURL(f));
      });
      setRd(r);
      setChoice(Object.fromEntries(r.docs.map((d) => [d.fileId, { decision: d.verdict === 'fail' ? 'reject' : 'accept', reason: '' } as Choice])));
    } catch (e) {
      setError({ text: errorText(e), details: (e as ApiError).data?.details });
    } finally {
      setBusy('');
    }
  };
  const useSamples = async () => {
    const names = entry.samples || [];
    setBusy('reading');
    try {
      const files = await Promise.all(
        names.map(async (name, i) => {
          const res = await fetch(`/api/reviews/${entry.id}/samples/${i}?parent=${encodeURIComponent(parentId)}`, { credentials: 'same-origin' });
          if (!res.ok) throw new Error(t('The sample files are not available.', 'الملفات التجريبية غير متاحة.'));
          const blob = await res.blob();
          return new File([blob], name, { type: blob.type });
        }),
      );
      await read(files);
    } catch (e) {
      setError({ text: errorText(e) });
      setBusy('');
    }
  };

  // Corrections and pairing changes re-run the checks on the server (debounced), keeping what was read.
  const recheck = (next: Reading, ch: Record<string, Choice>) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setBusy('checking');
      try {
        const r = await api<Reading>(`reviews/${entry.id}/assess`, { body: { parentId, docs: next.docs.map((d) => ({ fileId: d.fileId, fields: d.fields, ...(ch[d.fileId]?.child !== undefined ? { child: ch[d.fileId].child } : {}) })) } });
        setRd((cur) => (cur ? { ...cur, children: r.children, docs: cur.docs.map((d, i) => ({ ...d, ...r.docs[i], fields: d.fields })) } : cur));
      } catch (e) {
        setError({ text: errorText(e) });
      } finally {
        setBusy('');
      }
    }, 350);
  };
  const setField = (fileId: string, key: string, v: any) => {
    if (!rd) return;
    const next = { ...rd, docs: rd.docs.map((d) => (d.fileId === fileId ? { ...d, fields: { ...d.fields, [key]: v } } : d)) };
    setRd(next);
    recheck(next, choice);
  };
  const setPick = (fileId: string, patch: Partial<Choice>) => {
    const ch = { ...choice, [fileId]: { ...choice[fileId], ...patch } };
    setChoice(ch);
    if ('child' in patch && rd) recheck(rd, ch);
  };

  const blocked = (d: Doc) => d.checks.some((k) => k.ok === false && k.severity === 'block');
  const missingReason = rd ? rd.docs.filter((d) => choice[d.fileId]?.decision === 'accept' && blocked(d) && !choice[d.fileId].reason.trim()) : [];
  const accepted = rd ? rd.docs.filter((d) => choice[d.fileId]?.decision === 'accept').length : 0;
  const rejected = rd ? rd.docs.length - accepted : 0;
  const counts = useMemo(() => {
    const c = { pass: 0, look: 0, fail: 0 };
    for (const d of rd?.docs || []) c[d.verdict]++;
    return c;
  }, [rd]);

  const save = async () => {
    if (!rd) return;
    setBusy('saving');
    setError(null);
    try {
      const r = await api<NonNullable<typeof done>>(`reviews/${entry.id}/confirm`, {
        body: { parentId, docs: rd.docs.map((d) => ({ fileId: d.fileId, fields: d.fields, child: choice[d.fileId]?.child !== undefined ? choice[d.fileId].child : d.child?.id || null, accept: choice[d.fileId]?.decision === 'accept', reason: choice[d.fileId]?.reason || '' })) },
      });
      setDone(r);
      onDone();
    } catch (e) {
      setError({ text: errorText(e), details: (e as ApiError).data?.details });
    } finally {
      setBusy('');
    }
  };

  if (done)
    return (
      <div className="imp-done">
        <span className="imp-done-mark">
          <Icon name="check" size={22} />
        </span>
        <h4>{t(`${num(done.created.length)} accepted, ${num(done.rejected)} rejected`, `قُبل ${num(done.created.length)} ورُفض ${num(done.rejected)}`)}</h4>
        {done.created.length > 0 && (
          <ul className="rev-made">
            {done.created.map((c) => (
              <li key={c.id}>
                <Icon name={c.overridden ? 'hand' : 'file-check-2'} size={15} />
                <button className="link-btn" onClick={() => (closeSheet(), navigate(`/record/${c.id}`))}>
                  {c.titleLabel && <span className="rev-made-k">{tx(c.titleLabel)} </span>}
                  <bdi>{c.title}</bdi>
                </button>
                <span className="tiny muted">
                  <bdi>{c.file}</bdi>
                  {c.overridden ? t(' · accepted with a reason', ' · قُبل مع ذكر السبب') : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="subtle small">{t('Every decision, and any reason given, is in the ledger. Rejected documents are noted on the record.', 'كل قرار وسببه محفوظ في سجل التدقيق، والمستندات المرفوضة مدوّنة في السجل.')}</p>
        <button className="btn" onClick={closeSheet}>
          {t('Close', 'إغلاق')}
        </button>
      </div>
    );

  return (
    <div className="imp rev">
      {!rd ? (
        <>
          {entry.description && <p className="subtle small">{tx(entry.description)}</p>}
          <label
            className={cx('imp-drop', over && 'over', busy && 'busy')}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              read(e.dataTransfer.files);
            }}
          >
            <input type="file" multiple accept={entry.accept} hidden onChange={(e) => read(e.target.files)} disabled={!!busy} />
            {busy === 'reading' ? <Spinner /> : <Icon name="scan-text" size={26} />}
            <strong>{busy === 'reading' ? t('Reading the documents…', 'جارٍ قراءة المستندات…') : t('Drop the scans here, or choose them', 'أفلت الصور هنا أو اخترها')}</strong>
            <span className="tiny muted">
              {t(`Up to ${entry.maxFiles} files (${entry.accept.replace(/\./g, '').toUpperCase().replace(/,/g, ', ')}). Sullam reads each one and checks it against the policy. Nothing is saved until you confirm.`, `حتى ${entry.maxFiles} ملفًا. يقرأ سُلّم كل مستند ويفحصه وفق السياسة، ولا يُحفظ شيء قبل تأكيدك.`)}
            </span>
          </label>
          {!!entry.samples?.length && (
            <button className="btn ghost sm imp-sample" onClick={useSamples} disabled={!!busy}>
              <Icon name="file-input" />
              {entry.samples.length === 1 ? t('Use the sample file', 'استخدم الملف التجريبي') : t(`Use the ${num(entry.samples.length)} sample files`, `استخدم الملفات التجريبية (${num(entry.samples.length)})`)}
            </button>
          )}
          {entry.open === 0 ? (
            <NothingToPair />
          ) : entry.open != null ? (
            <p className="tiny muted">{t(`${num(entry.open)} items on this record still need a document.`, `${num(entry.open)} بندًا في هذا السجل ما زالت تحتاج إلى مستند.`)}</p>
          ) : null}
        </>
      ) : (
        <>
          <div className="imp-sum">
            {(['pass', 'look', 'fail'] as const).map((k) =>
              counts[k] ? (
                <span key={k} className={cx('imp-chip', `tone-${VERDICT[k].tone}`)}>
                  <Icon name={VERDICT[k].icon} size={14} />
                  {t(VERDICT[k].en, VERDICT[k].ar)}
                  <b>{num(counts[k])}</b>
                </span>
              ) : null,
            )}
            {busy === 'checking' && (
              <span className="tiny muted row gap-4">
                <Spinner /> {t('Checking again…', 'جارٍ إعادة الفحص…')}
              </span>
            )}
          </div>
          {rd.children && !rd.children.options.length && <NothingToPair />}
          <div className="rev-docs">
            {rd.docs.map((d, i) => (
              <DocCard key={d.fileId} n={i + 1} d={d} rd={rd} preview={previews.current.get(d.fileId)} choice={choice[d.fileId]} onField={(k, v) => setField(d.fileId, k, v)} onPick={(p) => setPick(d.fileId, p)} />
            ))}
          </div>
        </>
      )}
      {error && (
        <div className="imp-error" role="alert">
          <Icon name="triangle-alert" size={16} />
          <div>
            <div>{error.text}</div>
            {error.details?.length ? (
              <ul className="tiny">
                {error.details.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      )}
      {rd && (
        <div className="imp-foot">
          <button className="btn ghost" onClick={() => (setRd(null), setError(null))} disabled={!!busy}>
            <Icon name="arrow-left" className="flip-rtl" />
            {t('Choose other documents', 'اختر مستندات أخرى')}
          </button>
          <span className="grow tiny muted">
            {missingReason.length
              ? t(`Say why you accept ${missingReason.length === 1 ? 'the document' : `${missingReason.length} documents`} that fail a policy check.`, 'اذكر سبب قبول المستندات التي لم تجتز فحص السياسة.')
              : t('Each decision is recorded with the checks Sullam ran.', 'يُسجَّل كل قرار مع الفحوص التي أجراها سُلّم.')}
          </span>
          <button className="btn primary" onClick={save} disabled={!!busy || missingReason.length > 0}>
            {busy === 'saving' ? <Spinner /> : <Icon name="check" />}
            {t(`Confirm: ${num(accepted)} accepted, ${num(rejected)} rejected`, `تأكيد: ${num(accepted)} مقبول، ${num(rejected)} مرفوض`)}
          </button>
        </div>
      )}
    </div>
  );
}

function DocCard({ n, d, rd, preview, choice, onField, onPick }: { n: number; d: Doc; rd: Reading; preview?: string; choice?: Choice; onField: (k: string, v: any) => void; onPick: (p: Partial<Choice>) => void }) {
  const { t, tx, num } = useI18n();
  const v = VERDICT[d.verdict];
  const fails = d.checks.some((k) => k.ok === false && k.severity === 'block');
  const decision = choice?.decision || 'accept';
  const childId = choice?.child !== undefined ? choice.child : d.child?.id || null;
  const options = rd.children ? [...(d.child && !rd.children.options.some((o) => o.id === d.child!.id) ? [d.child] : []), ...rd.children.options] : [];
  const ok = d.checks.filter((k) => k.ok).length;
  return (
    <article className={cx('rev-doc', `is-${d.verdict}`, decision === 'reject' && 'rejected')} style={{ animationDelay: `${(n - 1) * 50}ms` }}>
      <div className="rev-scan">
        {preview ? <img src={preview} alt={d.file?.name || ''} /> : <Icon name="file-text" size={34} />}
        <div className="rev-scan-meta tiny">
          <bdi className="rev-file">{d.file?.name || t(`Document ${n}`, `المستند ${n}`)}</bdi>
          {d.engine && (
            <span className="muted">
              {t('Read by', 'قرأه')} {d.engine}
              {d.confidence != null ? ` · ${num(Math.round(d.confidence))}%` : ''}
            </span>
          )}
          {d.note && <span className="muted">{d.note}</span>}
        </div>
      </div>
      <div className="rev-body">
        <div className="row gap-8 wrap">
          <span className="rev-n">{num(n)}</span>
          <Badge tone={v.tone} icon={v.icon}>
            {t(v.en, v.ar)}
          </Badge>
          <span className="tiny muted grow">{t(`${ok} of ${d.checks.length} checks pass`, `${ok} من ${d.checks.length} فحوص ناجحة`)}</span>
        </div>
        <div className="rev-fields">
          {rd.fields.map((f) => (
            <label key={f.id} className={cx('rev-f', (d.fields[f.id] == null || d.fields[f.id] === '') && f.type !== 'boolean' && 'blank')}>
              <span className="tiny muted">{tx(f.label)}</span>
              {f.type === 'boolean' ? (
                <Seg
                  className="sm"
                  value={d.fields[f.id] ? 'yes' : 'no'}
                  onChange={(x) => onField(f.id, x === 'yes')}
                  options={[
                    { id: 'yes', label: t('Yes', 'نعم') },
                    { id: 'no', label: t('No', 'لا') },
                  ]}
                />
              ) : (
                <input
                  className="input sm"
                  dir={f.type === 'text' ? 'auto' : 'ltr'}
                  type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                  step={f.type === 'number' ? 'any' : undefined}
                  value={d.fields[f.id] ?? ''}
                  placeholder={t('Not read. Type it', 'لم يُقرأ، اكتبه')}
                  onChange={(e) => onField(f.id, f.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)}
                />
              )}
            </label>
          ))}
        </div>
        {rd.children && (
          <label className="rev-pair">
            <span className="tiny muted">
              {tx(rd.children.label)} {d.paired && childId === d.child?.id ? <em>· {t('paired by Sullam', 'اقترحه سُلّم')}</em> : null}
            </span>
            <select className="select sm" value={childId || ''} onChange={(e) => onPick({ child: e.target.value || null })}>
              <option value="">{t('None of these', 'لا شيء مما يلي')}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {[o.title, o.dateText, o.amountText].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </label>
        )}
        <ul className="rev-checks">
          {d.checks.map((k) => (
            <li key={k.id} className={cx('rev-check', k.ok === true ? 'ok' : k.ok === false ? (k.severity === 'block' ? 'bad' : 'warn') : 'unknown')}>
              <Icon name={k.ok === true ? 'check' : k.ok === false ? (k.severity === 'block' ? 'x' : 'triangle-alert') : 'eye'} size={14} />
              <div className="grow">
                <div className="small">
                  <b>{tx(k.label)}</b> <span className="subtle">{tx(k.detail)}</span>
                </div>
                {k.cite &&
                  (k.cite.href ? (
                    <button className="rev-cite tiny" onClick={() => openSourceHref(k.cite!.href!, tx(k.cite!))} title={t('Read the rule in full, at this section', 'قراءة القاعدة كاملة عند هذا القسم')}>
                      <Icon name="book-open" size={12} />
                      <span dir="auto">{tx(k.cite)}</span>
                    </button>
                  ) : (
                    <span className="rev-cite tiny">
                      <Icon name="book-open" size={12} />
                      <span dir="auto">{tx(k.cite)}</span>
                    </span>
                  ))}
              </div>
            </li>
          ))}
        </ul>
        <div className="rev-decide">
          <Seg
            value={decision}
            onChange={(x) => onPick({ decision: x })}
            options={[
              { id: 'accept', label: t('Accept', 'قبول'), icon: 'check' },
              { id: 'reject', label: t('Reject', 'رفض'), icon: 'x' },
            ]}
          />
          {(decision === 'reject' || fails) && (
            <input
              className={cx('input sm grow', decision === 'accept' && fails && !choice?.reason.trim() && 'need')}
              dir="auto"
              value={choice?.reason || ''}
              placeholder={decision === 'accept' ? t('Why accept it anyway? (required, recorded in the ledger)', 'لماذا تقبله رغم ذلك؟ (إلزامي، يُسجَّل)') : t('Reason (optional, noted on the record)', 'السبب (اختياري، يُدوَّن في السجل)')}
              onChange={(e) => onPick({ reason: e.target.value })}
            />
          )}
        </div>
      </div>
    </article>
  );
}
