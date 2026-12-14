// Importing a file into a list (a bank statement into statement lines, say): choose the file, see
// what Sullam would do with every line, then confirm. Nothing changes until "Import". Lines it could
// not match get a "Match by hand" card on their record page, with ranked suggestions.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { navigate } from '../../lib/router.tsx';
import { Badge, Empty, Icon, LoadError, RelTime, Spinner, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { FieldValue } from './fields.tsx';
import { field, option, type Bi, type EntityDef } from './shared.tsx';

export interface ImportDefView {
  id: string;
  name: Bi;
  description: Bi | null;
  target: { module: string; entity: string; label: Bi };
  statusField: string | null;
  typeField: string | null;
  /** Whether any line can be matched to another record; when none can, lines are counted, not matches. */
  matches: boolean;
  preview: string[];
  amount: string | null;
  columns: string[];
  accept: string;
  recent: { id: string; file_name: string; by: string; byName: Bi; committed_at: string; counts: Record<string, number> }[];
  sample: string | null;
}

type Status = 'matched' | 'matched_by_hand' | 'unmatched' | 'skipped' | 'duplicate';
/** The lines an earlier import brought in (repeats of lines already imported are not). */
const lineCount = (c: Record<string, number>) => (c.matched || 0) + (c.unmatched || 0) + (c.skipped || 0);
interface Line {
  n: number;
  data: Record<string, any>;
  type: string | null;
  status: Status;
  reason: Bi;
  target?: { id: string; title: string };
  candidates?: number;
  /** Why confirming would refuse this line (a value outside its list, a required field left empty). */
  refused?: Bi;
}
interface Preview {
  runId: string;
  file: string;
  counts: Record<string, number>;
  lines: Line[];
  /** How a text file was read when it was not UTF-8 (Windows-1256 from Arabic Excel, say). */
  encoding?: { id: string; en: string; ar: string } | null;
  /** Cells whose letters were lost (U+FFFD, or "????"), first 20; counts.unreadable has them all. */
  unreadable?: { row: number; column: string; value: string }[];
  /** Workflows that start when a record of this list is created; run is false for past records (the default). */
  workflows?: { run: boolean; list: { id: string; name: Bi }[] };
  /** Lines confirming would refuse, first 20, with why; counts.refused has them all (issue 790). */
  refused?: { row: number; en: string; ar: string }[];
}

export const LINE_STATUS: Record<Status, { en: string; ar: string; tone: 'ok' | 'attention' | 'info' | undefined; icon: string }> = {
  matched: { en: 'Matched', ar: 'مطابَق', tone: 'ok', icon: 'link-2' },
  matched_by_hand: { en: 'Matched by hand', ar: 'طوبق يدويًا', tone: 'ok', icon: 'hand' },
  unmatched: { en: 'Needs a match', ar: 'يحتاج إلى مطابقة', tone: 'attention', icon: 'circle-help' },
  skipped: { en: 'Nothing to match', ar: 'لا يلزم ربطه', tone: 'info', icon: 'circle-minus' },
  duplicate: { en: 'Already imported', ar: 'مستورد من قبل', tone: undefined, icon: 'copy' },
};

export function useImports(module: string, entity: string | undefined) {
  return useApi<{ imports: ImportDefView[] }>(entity ? `imports?target=${module}.${entity}` : null, [module, entity]);
}

export function openImport(def: ImportDefView, ent: EntityDef, tx: (v: Bi) => string, t: (en: string, ar?: string) => string, onDone: () => void) {
  openSheet({
    width: 1120,
    title: (
      <div>
        <div className="caps">{t('Import', 'استيراد')}</div>
        <h3 className="apps-sheet-title">{tx(def.name)}</h3>
      </div>
    ),
    render: () => <ImportFlow def={def} ent={ent} onDone={onDone} />,
  });
}

function ImportFlow({ def, ent, onDone }: { def: ImportDefView; ent: EntityDef; onDone: () => void }) {
  const { t, tx, num, lang } = useI18n();
  // The rows behind a refusal, in the reader's language when the server sent them in it.
  const detailsOf = (e: unknown): string[] | undefined => {
    const data = (e as ApiError).data;
    return (lang === 'ar' && Array.isArray(data?.details_ar) && data.details_ar.length ? data.details_ar : data?.details) || undefined;
  };
  const [busy, setBusy] = useState<'' | 'reading' | 'saving'>('');
  const [error, setError] = useState<{ text: string; details?: string[] } | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [done, setDone] = useState<{ counts: Record<string, number>; created: number; updated: number } | null>(null);
  const [filter, setFilter] = useState<Status | 'refused' | ''>('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const read = async (file: File | undefined) => {
    if (!file) return;
    setBusy('reading');
    setError(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      setPv(await api<Preview>(`imports/${def.id}/preview`, { body: fd }));
      setFilter('');
    } catch (e) {
      setError({ text: errorText(e), details: detailsOf(e) });
    } finally {
      setBusy('');
    }
  };
  const useSample = async () => {
    if (!def.sample) return;
    setBusy('reading');
    try {
      const res = await fetch(`/api/imports/${def.id}/sample`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(t('The sample file is not available.', 'الملف التجريبي غير متاح.'));
      const blob = await res.blob();
      await read(new File([blob], def.sample, { type: blob.type }));
    } catch (e) {
      setError({ text: errorText(e) });
      setBusy('');
    }
  };
  const save = async () => {
    if (!pv) return;
    const lost = pv.counts.unreadable || 0;
    // Cells that cannot be read are imported only on a second, explicit yes.
    if (
      lost &&
      !(await confirmDialog({
        title: t(`Import with ${num(lost)} unreadable ${lost === 1 ? 'cell' : 'cells'}?`, `استيراد الملف وفيه خلايا لا تُقرأ (${num(lost)})؟`),
        body: <p className="subtle">{t('Those cells are saved as they are, question marks included, and the Ledger says you chose this. Saving the file again as “CSV UTF-8” keeps the letters.', 'تُحفظ تلك الخلايا كما هي، بعلامات الاستفهام، ويذكر سجل التدقيق أنك اخترت ذلك. حفظ الملف مرة أخرى بصيغة «CSV UTF-8» يُبقي الحروف.')}</p>,
        confirm: t('Import as it is', 'استيراد كما هو'),
      }))
    )
      return;
    setBusy('saving');
    setError(null);
    try {
      const r = await api<{ counts: Record<string, number>; created: number; updated: number }>(`imports/runs/${pv.runId}/commit`, { body: lost ? { unreadable: 'import' } : {} });
      setDone(r);
      onDone();
    } catch (e) {
      setError({ text: errorText(e), details: detailsOf(e) });
    } finally {
      setBusy('');
    }
  };

  const typeF = field(ent, def.typeField || undefined);
  const cols = def.preview.map((id) => field(ent, id)).filter(Boolean) as EntityDef['fields'];
  const lines = useMemo(() => (pv ? pv.lines.filter((l) => !filter || (filter === 'refused' ? !!l.refused : l.status === filter || (filter === 'matched' && l.status === 'matched_by_hand'))) : []), [pv, filter]);
  const toImport = pv ? pv.counts.total - (pv.counts.duplicate || 0) : 0;
  const refused = pv?.counts.refused || 0;
  const wf = pv?.workflows;
  const wfNames = (wf?.list || []).map((w) => (lang === 'ar' ? `«${tx(w.name)}»` : `“${tx(w.name)}”`)).join(lang === 'ar' ? '، ' : ', ');
  const wfLine = !wf
    ? ''
    : !wf.list.length
      ? t('No workflows will run.', 'لن يبدأ أي سير عمل.')
      : wf.run
        ? t(
            wf.list.length === 1 ? `This workflow starts for each new line: ${wfNames}.` : `These workflows start for each new line: ${wfNames}.`,
            wf.list.length === 1 ? `يبدأ سير العمل هذا لكل بند جديد: ${wfNames}.` : `تبدأ مسارات العمل هذه لكل بند جديد: ${wfNames}.`,
          )
        : t(`No workflows will run: these lines are kept as past records, so ${wfNames} will not start.`, `لن يبدأ أي سير عمل، فهذه البنود تُحفظ سجلاتٍ سابقة ولن يبدأ ${wfNames}.`);
  // Two lines can match the same record (a cheque deposited and returned on one statement).
  const willUpdate = pv ? new Set(pv.lines.filter((l) => l.status === 'matched' && l.target).map((l) => l.target!.id)).size : 0;
  const listHref = (status: string) => {
    const base = `/apps/${def.target.module}/${def.target.entity}`;
    if (!def.statusField) return base;
    return ent.statusField === def.statusField ? `${base}?view=table&status=${status}` : `${base}?view=table&f.${def.statusField}=${status}`;
  };

  if (done)
    return (
      <div className="imp-done">
        <span className="imp-done-mark">
          <Icon name="check" size={22} />
        </span>
        <h4>{t(`${num(done.created)} lines imported`, `استُورد ${num(done.created)} بندًا`)}</h4>
        <p className="subtle">
          {def.matches
            ? t(
                `${num(done.counts.matched)} lines matched and ${num(done.updated)} records updated. ${num(done.counts.unmatched)} ${done.counts.unmatched === 1 ? 'needs' : 'need'} a match by hand.`,
                `طوبق ${num(done.counts.matched)} بندًا وحُدّث ${num(done.updated)} سجلًا. ${num(done.counts.unmatched)} بحاجة إلى مطابقة يدوية.`,
              )
            : t('They came in as they are: this import does not match lines to other records.', 'أُدخلت كما هي، فهذا الاستيراد لا يربط البنود بسجلات أخرى.')}
        </p>
        <div className="row gap-8 wrap" style={{ justifyContent: 'center' }}>
          {done.counts.unmatched > 0 && (
            <button
              className="btn primary"
              onClick={() => {
                closeSheet();
                navigate(listHref('unmatched'));
              }}
            >
              <Icon name="circle-help" />
              {t('Show the lines that need a match', 'اعرض البنود التي تحتاج إلى مطابقة')}
            </button>
          )}
          <button className="btn" onClick={closeSheet}>
            {t('Close', 'إغلاق')}
          </button>
        </div>
      </div>
    );

  return (
    <div className="imp">
      {!pv ? (
        <>
          {def.description && <p className="subtle small">{tx(def.description)}</p>}
          <label
            className={cx('imp-drop', over && 'over', busy && 'busy')}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              read(e.dataTransfer.files?.[0]);
            }}
          >
            <input ref={input} type="file" accept={def.accept} hidden onChange={(e) => read(e.target.files?.[0] || undefined)} disabled={!!busy} />
            {busy === 'reading' ? <Spinner /> : <Icon name="file-spreadsheet" size={26} />}
            <strong>{busy === 'reading' ? t('Reading the file…', 'جارٍ قراءة الملف…') : t('Drop the file here, or choose it', 'أفلت الملف هنا أو اختره')}</strong>
            <span className="tiny muted">
              {t('CSV or Excel. Sullam reads it and shows what it would do. Nothing changes until you confirm.', 'CSV أو Excel. يقرأ سُلّم الملف ويعرض ما سيفعله، ولا يتغير شيء قبل تأكيدك.')}
            </span>
          </label>
          {def.sample && (
            <button className="btn ghost sm imp-sample" onClick={useSample} disabled={!!busy}>
              <Icon name="file-input" />
              {t('Use the sample file', 'استخدم الملف التجريبي')}
              <bdi className="tiny muted">{def.sample}</bdi>
            </button>
          )}
          <div className="imp-cols tiny muted">
            {t('Expected columns', 'الأعمدة المتوقعة')}:{' '}
            {def.columns.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
          {def.recent.length > 0 && (
            <section className="imp-recent">
              <div className="caps">{t('Earlier imports', 'استيرادات سابقة')}</div>
              <ul>
                {def.recent.map((r) => (
                  <li key={r.id}>
                    <Icon name="file-check-2" size={15} />
                    <bdi className="grow">{r.file_name}</bdi>
                    <span className="tiny muted">
                      {def.matches
                        ? t(`${r.counts.matched} matched · ${r.counts.unmatched} by hand`, `${r.counts.matched} مطابَق · ${r.counts.unmatched} يدويًا`)
                        : t(`${num(lineCount(r.counts))} lines`, `البنود: ${num(lineCount(r.counts))}`)}
                    </span>
                    <span className="tiny muted">
                      {tx(r.byName)} · <RelTime at={r.committed_at} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        <>
          <div className="imp-file row gap-8">
            <Icon name="file-spreadsheet" size={16} />
            <bdi className="grow">{pv.file}</bdi>
            <span className="tiny muted">{t(`${num(pv.counts.total)} lines read`, `قُرئ ${num(pv.counts.total)} بندًا`)}{pv.counts.ignored ? t(` · ${pv.counts.ignored} balance lines left out`, ` · استُبعد ${pv.counts.ignored} من بنود الرصيد`) : ''}</span>
          </div>
          {pv.encoding && (
            <p className="imp-enc tiny muted">
              <Icon name="languages" size={14} />
              {tx(pv.encoding)}
            </p>
          )}
          {!!pv.unreadable?.length && (
            <div className="imp-lost" role="alert">
              <Icon name="triangle-alert" size={16} />
              <div>
                <div>
                  {t(
                    `${num(pv.counts.unreadable || pv.unreadable.length)} ${(pv.counts.unreadable || pv.unreadable.length) === 1 ? 'cell cannot' : 'cells cannot'} be read: the letters were lost when the file was saved. In Excel, save it again as “CSV UTF-8”, then choose it here.`,
                    `في الملف خلايا لا تُقرأ (${num(pv.counts.unreadable || pv.unreadable.length)})، فقد ضاعت حروفها عند حفظه. احفظه في Excel مرة أخرى بصيغة «CSV UTF-8» ثم اختره هنا.`,
                  )}
                </div>
                <ul className="tiny">
                  {pv.unreadable.slice(0, 5).map((u) => (
                    <li key={`${u.row}:${u.column}`}>
                      {t(`Row ${num(u.row)}, ${u.column}: `, `السطر ${num(u.row)}، ${u.column}: `)}
                      <bdi>{u.value}</bdi>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {!!pv.refused?.length && (
            <div className="imp-lost imp-refused" role="alert">
              <Icon name="ban" size={16} />
              <div>
                <div>
                  {t(
                    `${refused === 1 ? '1 line would be refused' : `${num(refused)} lines would be refused`}, so nothing can be imported yet. Correct ${refused === 1 ? 'it' : 'them'} in the file, then choose it again.`,
                    `${refused === 1 ? 'سيُرفض بند واحد' : `سيُرفض ${num(refused)} من البنود`}، فلا يمكن استيراد شيء بعد. صحّحها في الملف ثم اختره مرة أخرى.`,
                  )}
                </div>
                <ul className="tiny">
                  {pv.refused.map((p) => (
                    <li key={p.row}>
                      {t(`Row ${num(p.row)}: `, `السطر ${num(p.row)}: `)}
                      {t(p.en, p.ar)}
                    </li>
                  ))}
                </ul>
                {refused > pv.refused.length && <div className="tiny">{t(`…and ${num(refused - pv.refused.length)} more.`, `…و${num(refused - pv.refused.length)} غيرها.`)}</div>}
              </div>
            </div>
          )}
          <div className="imp-sum" role="radiogroup" aria-label={t('Show', 'عرض')}>
            <button role="radio" aria-checked={!filter} className={cx('imp-chip', !filter && 'on')} onClick={() => setFilter('')}>
              {t('All', 'الكل')}
              <b>{num(pv.counts.total)}</b>
            </button>
            {(['matched', 'unmatched', 'skipped', 'duplicate'] as Status[]).map((k) =>
              pv.counts[k] ? (
                <button key={k} role="radio" aria-checked={filter === k} className={cx('imp-chip', `tone-${LINE_STATUS[k].tone || 'neutral'}`, filter === k && 'on')} onClick={() => setFilter(filter === k ? '' : k)}>
                  <Icon name={LINE_STATUS[k].icon} size={14} />
                  {t(LINE_STATUS[k].en, LINE_STATUS[k].ar)}
                  <b>{num(pv.counts[k])}</b>
                </button>
              ) : null,
            )}
            {refused > 0 && (
              <button role="radio" aria-checked={filter === 'refused'} className={cx('imp-chip', 'tone-danger', filter === 'refused' && 'on')} onClick={() => setFilter(filter === 'refused' ? '' : 'refused')}>
                <Icon name="ban" size={14} />
                {t('Will be refused', 'سيُرفض')}
                <b>{num(refused)}</b>
              </button>
            )}
          </div>
          <div className="table-wrap imp-table">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">#</th>
                  {cols.map((f) => (
                    <th key={f.id} className={cx((f.type === 'money' || f.type === 'number') && 'num')}>
                      {tx(f.label)}
                    </th>
                  ))}
                  {typeF && <th>{tx(typeF.label)}</th>}
                  <th className="imp-result-cell">{t('What Sullam will do', 'ما سيفعله سُلّم')}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => {
                  const st = LINE_STATUS[l.status];
                  return (
                    <tr key={l.n} className={cx('imp-row', `is-${l.status}`)}>
                      <td className="num tiny muted">{l.n}</td>
                      {cols.map((f) => (
                        <td key={f.id} className={cx((f.type === 'money' || f.type === 'number') && 'num', f.type === 'text' && 'imp-desc')}>
                          <FieldValue f={f} v={l.data[f.id]} compact />
                        </td>
                      ))}
                      {typeF && <td>{l.type ? <Badge tone="outline">{tx(option(typeF, l.type) || { en: l.type })}</Badge> : <span className="muted">—</span>}</td>}
                      <td className="imp-result-cell">
                        <div className="imp-result">
                          {l.refused ? (
                            <>
                              <Badge tone="danger" icon="ban">
                                {t('Will be refused', 'سيُرفض')}
                              </Badge>
                              <span className="tiny danger-text">{tx(l.refused)}</span>
                            </>
                          ) : (
                            <>
                              <Badge tone={st.tone} icon={st.icon}>
                                {t(st.en, st.ar)}
                              </Badge>
                              <span className="tiny subtle">{tx(l.reason)}</span>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!lines.length && <Empty icon="filter-x" title={t('No lines of this kind', 'لا توجد بنود من هذا النوع')} />}
          </div>
          {pv.lines.length < pv.counts.total && <p className="tiny muted">{t(`Showing the first ${pv.lines.length} lines.`, `يُعرض أول ${pv.lines.length} بند.`)}</p>}
        </>
      )}
      {error && (
        <div className="imp-error" role="alert">
          <Icon name="triangle-alert" size={16} />
          <div>
            <div>{error.text}</div>
            {error.details?.length ? (
              <ul className="tiny">
                {error.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      )}
      {pv && (
        <div className="imp-foot">
          <button className="btn ghost" onClick={() => (setPv(null), setError(null))} disabled={!!busy}>
            <Icon name="arrow-left" />
            {t('Choose another file', 'اختر ملفًا آخر')}
          </button>
          <span className="grow tiny muted">
            {def.matches
              ? t(
                  willUpdate === pv.counts.matched
                    ? `${num(willUpdate)} records will be updated. Every change is in the history and the ledger.`
                    : `${num(pv.counts.matched)} lines matched, ${num(willUpdate)} records will be updated. Every change is in the history and the ledger.`,
                  willUpdate === pv.counts.matched
                    ? `سيُحدَّث ${num(willUpdate)} سجلًا، وكل تغيير محفوظ في سجل التغييرات وسجل التدقيق.`
                    : `طوبق ${num(pv.counts.matched)} بندًا وسيُحدَّث ${num(willUpdate)} سجلًا، وكل تغيير محفوظ في سجل التغييرات وسجل التدقيق.`,
                )
              : t('Each line is added as it is. Every addition is in the history and the ledger.', 'يُضاف كل بند كما هو، وكل إضافة محفوظة في سجل التغييرات وسجل التدقيق.')}
            {wfLine && (
              <span className="imp-wf" data-run={wf?.run && wf.list.length ? 'yes' : 'no'}>
                <Icon name={wf?.run && wf.list.length ? 'workflow' : 'circle-pause'} size={13} />
                {wfLine}
              </span>
            )}
          </span>
          <button className="btn primary" onClick={save} disabled={!!busy || toImport <= 0 || refused > 0}>
            {busy === 'saving' ? <Spinner /> : <Icon name={refused > 0 ? 'ban' : 'download'} />}
            {refused > 0 ? t('Correct the file first', 'صحّح الملف أولًا') : toImport > 0 ? t(`Import ${num(toImport)} lines`, `استيراد ${num(toImport)} بندًا`) : t('Nothing new to import', 'لا جديد للاستيراد')}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- matching one line by hand ----------------------------------------------------------------------
interface Candidates {
  rule: string;
  own: string | null;
  rules: { id: string; label: Bi; entity: Bi }[];
  want: { id: string; label: Bi; value: string }[];
  items: { id: string; title: string; fields: { id: string; label: Bi; value: string; same: boolean; close?: boolean }[] }[];
}

export function MatchCard({ recordId, title, note, onDone }: { recordId: string; title: string; note: string | null; onDone: () => void }) {
  const { t, tx } = useI18n();
  const [rule, setRule] = useState<string>('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const timer = useRef<any>(null);
  const path = `imports/lines/${recordId}/candidates?${new URLSearchParams({ ...(rule ? { rule } : {}), ...(query ? { q: query } : {}) })}`;
  const c = useApi<Candidates>(path, [path]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const d = c.data;
  const current = d?.rules.find((r) => r.id === d.rule);

  const pick = async (item: Candidates['items'][number]) => {
    const ok = await confirmDialog({
      title: t(`Match ${title} to ${item.title}?`, `ربط ${title} بـ${item.title}؟`),
      confirm: t('Match', 'ربط'),
      body: <p className="subtle">{t('Sullam links the two and applies the same changes as an automatic match. It is recorded in both histories and the ledger.', 'يربط سُلّم السجلين ويطبّق التغييرات نفسها كما في المطابقة التلقائية، ويُسجَّل ذلك في السجلين وفي سجل التدقيق.')}</p>,
    });
    if (!ok) return;
    try {
      await api(`imports/lines/${recordId}/match`, { body: { targetId: item.id, rule: d?.rule } });
      toast(t(`Matched to ${item.title}.`, `رُبط بـ${item.title}.`), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <section className="card imp-match">
      <div className="card-head">
        <Icon name="circle-help" size={16} />
        <h3 className="grow">{t('Match by hand', 'مطابقة يدوية')}</h3>
        <Badge tone="attention">{t('Needs a match', 'يحتاج إلى مطابقة')}</Badge>
      </div>
      <div className="imp-match-body">
        {note && <p className="small subtle">{note}</p>}
        {d && d.rules.length > 1 && (
          <div className="row gap-4 wrap">
            <span className="tiny muted">{t('Look among', 'ابحث ضمن')}</span>
            {d.rules.map((r) => (
              <button key={r.id} className={cx('apps-chip', r.id === d.rule && 'on')} onClick={() => setRule(r.id)}>
                {tx(r.entity)}
                {r.id === d.own ? ` · ${t('suggested', 'مقترح')}` : ''}
              </button>
            ))}
          </div>
        )}
        {d && d.want.length > 0 && (
          <div className="imp-want tiny">
            <span className="muted">{t('From the line', 'من البند')}:</span>
            {d.want.map((w) => (
              <span key={w.id} className="imp-want-chip">
                {tx(w.label)} <b dir="ltr">{w.value || '—'}</b>
              </span>
            ))}
          </div>
        )}
        <label className="apps-search imp-match-search">
          <Icon name="search" size={15} />
          <input
            value={q}
            dir="auto"
            placeholder={current ? t(`Search ${current.entity.en.toLowerCase()}`, `ابحث في ${current.entity.ar || current.entity.en}`) : t('Search', 'بحث')}
            onChange={(e) => {
              setQ(e.target.value);
              clearTimeout(timer.current);
              const v = e.target.value.trim();
              timer.current = setTimeout(() => setQuery(v), 250);
            }}
          />
        </label>
        {!d && c.error ? (
          <LoadError compact error={c.error} onRetry={c.reload} />
        ) : !d && c.loading ? (
          <div className="row gap-8 small muted">
            <Spinner /> {t('Finding likely records…', 'جارٍ البحث عن السجلات المحتملة…')}
          </div>
        ) : d && d.items.length ? (
          <ul className="imp-cands">
            {d.items.map((it, i) => (
              <li key={it.id} style={{ animationDelay: `${i * 30}ms` }}>
                <div className="grow">
                  <bdi className="imp-cand-title">{it.title}</bdi>
                  <div className="imp-cand-fields">
                    {it.fields.map((f) => (
                      <span key={f.id} className={cx('imp-cand-f', f.same ? 'same' : f.close ? 'close' : 'diff')} title={f.same ? t('Same as the line', 'مطابق للبند') : f.close ? t('Close to the line', 'قريب من البند') : t('Differs from the line', 'يختلف عن البند')}>
                        <Icon name={f.same ? 'check' : f.close ? 'circle-dot' : 'x'} size={12} />
                        {tx(f.label)} <b dir="ltr">{f.value || '—'}</b>
                      </span>
                    ))}
                  </div>
                </div>
                <button className="btn sm" onClick={() => pick(it)}>
                  <Icon name="link-2" />
                  {t('Match', 'ربط')}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">{query ? t('Nothing found. Try another search.', 'لم يُعثر على شيء. جرّب بحثًا آخر.') : t('No record shares a value with this line. Search to find it.', 'لا يوجد سجل يشترك في قيمة مع هذا البند. ابحث للعثور عليه.')}</p>
        )}
      </div>
    </section>
  );
}
