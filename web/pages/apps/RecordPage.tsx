// One record: fields, the status stepper, messages (outbox), notes, the change history, linked
// agent jobs, routine runs and related records. "Ask Sullam about this record" opens a chat with
// the record named, so the agent's tools pick it up and cite it.
import { useRef, useState, type ReactNode } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n, textLang } from '../../lib/i18n.tsx';
import { askNow, Link, navigate } from '../../lib/router.tsx';
import { openJob } from '../../shell/panel.ts';
import { Avatar, Badge, Cls, CopyButton, Empty, Icon, Loading, RelTime, Spinner, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { MatchCard } from './Import.tsx';
import { openReview, type ReviewEntry } from './Review.tsx';
import { FieldValue, RecordForm } from './fields.tsx';
import { SignoffCard } from '../routines/Signoff.tsx';
import type { ApprovalView } from '../routines/shared.tsx';
import { DraftLetter, useDraftEdit, type DraftField } from '../../agent/DraftLetter.tsx';
import { RISK_TEXT, badgeTone, field, option, subtitleFor, toneFor, type Bi, type EntityDef, type FieldDef, type RecordSlim } from './shared.tsx';

interface Detail {
  record: RecordSlim;
  createdBy: Bi;
  updatedBy: Bi;
  module: { id: string; name: Bi; icon: string; installed: boolean };
  entity: EntityDef;
  canWrite: boolean;
  /** An administrator: may erase the record, or one field's value, for good (issue 577). */
  canErase?: boolean;
  actions: { id: string; toolName: string; title: Bi; risk: string; param: string; draftField: string | null; hasText: boolean; to: string | null }[];
  history: { version: number; at: string; by: string; byType: string; byName: Bi; jobId: string | null; change: any; note: string | null }[];
  notes: { id: string; body: string; body_ar: string | null; by: string; by_type: string; at: string; run_id: string | null; job_id: string | null; byName: Bi }[];
  outbox: {
    id: string;
    tool: string;
    kind: string;
    to_addr: string | null;
    subject: string | null;
    subject_ar?: string | null;
    body: string | null;
    body_ar: string | null;
    status: string;
    by: string;
    by_type: string;
    at: string;
    run_id: string | null;
    job_id: string | null;
    byName: Bi;
    /** The class the message was written at: the highest of the record's and its work's. */
    data_class?: string;
    canEdit?: boolean;
    editable?: DraftField[];
    edited?: { by: string; byName: Bi; at: string; fields: string[] } | null;
  }[];
  refs: Record<string, { id: string; title: string; entity: Bi | null } | null>;
  related: { module?: string; app?: Bi | null; entity: string; field: string; label: Bi; statusField: string | null; showLabel?: Bi; items: { id: string; title: string; status: string | null; state: { en: string; ar: string; tone: string } | null; updated_at: string; shown?: Bi; rank?: number }[] }[];
  jobs: { id: string; at: string | null; via: string; title: string | null; status: string | null; user: Bi | null }[];
  signoffs?: ApprovalView[];
  importLine?: { import: string; name: Bi; status: string | null; note: string | null; canMatch: boolean };
  reviews?: ReviewEntry[];
  systems?: { id: string; at: string; ok: boolean; mode: 'simulate' | 'live'; ms: number; error: string | null; system: Bi; operation: Bi; icon: string; response: any; inbound?: boolean }[];
  runs?: { id: string; routine: { id: string; name: Bi }; status: string; started_at: string; finished_at: string | null; resume_at: string | null; signoff?: boolean; error: Bi | null; last: Bi | null; href: string }[];
  documents?: { id: string; title: Bi; layout: 'bilingual' | 'en' | 'ar'; issued: number }[];
  notices?: { from: { id: string; title: string; entity: Bi } | null; field: Bi; text: string }[];
  merge?: { into: { id: string; title: string } | null; from: { id: string; title: string; at: string; basis: string; byName: Bi }[] } | null;
}

const JOB_STATUS: Record<string, { en: string; ar: string; tone?: 'ok' | 'attention' | 'danger' | 'accent' }> = {
  running: { en: 'Running', ar: 'قيد التنفيذ', tone: 'accent' },
  queued: { en: 'Queued', ar: 'في الانتظار', tone: 'accent' },
  needs_you: { en: 'Needs you', ar: 'بانتظارك', tone: 'attention' },
  waiting: { en: 'Needs you', ar: 'بانتظارك', tone: 'attention' },
  done: { en: 'Done', ar: 'منجزة', tone: 'ok' },
  failed: { en: 'Failed', ar: 'تعذّرت', tone: 'danger' },
  stopped: { en: 'Stopped', ar: 'أُوقفت', tone: 'danger' },
  cancelled: { en: 'Cancelled', ar: 'أُلغيت' },
};
export const RUN_STATUS: Record<string, { en: string; ar: string; tone?: 'ok' | 'attention' | 'danger' | 'accent' | 'info'; icon: string }> = {
  running: { en: 'Running', ar: 'قيد التشغيل', tone: 'accent', icon: 'loader' },
  waiting: { en: 'Waiting', ar: 'في الانتظار', tone: 'info', icon: 'hourglass' },
  done: { en: 'Done', ar: 'اكتمل', tone: 'ok', icon: 'check' },
  failed: { en: 'Failed', ar: 'تعذّر', tone: 'danger', icon: 'triangle-alert' },
  skipped: { en: 'Skipped', ar: 'تُخطّي', icon: 'skip-forward' },
  stopped: { en: 'Stopped', ar: 'أُوقف', tone: 'danger', icon: 'octagon-x' },
  rejected: { en: 'Declined', ar: 'مرفوض', tone: 'danger', icon: 'circle-x' },
};
const OUT_STATUS: Record<string, { en: string; ar: string; tone?: 'info' | 'attention' | 'ok'; icon: string }> = {
  draft: { en: 'Draft for review', ar: 'مسودة للمراجعة', tone: 'info', icon: 'pencil-line' },
  queued: { en: 'Held in the outbox', ar: 'محتجز في صندوق الصادر', tone: 'attention', icon: 'inbox' },
  sent: { en: 'Sent', ar: 'أُرسل', tone: 'ok', icon: 'send' },
  cancelled: { en: 'Cancelled', ar: 'أُلغي', icon: 'x' },
};

// ---- status stepper ---------------------------------------------------------------------------------
function Stepper({ f, value, canWrite, onPick }: { f: FieldDef; value: any; canWrite: boolean; onPick: (id: string) => void }) {
  const { t, tx } = useI18n();
  const opts = f.options || [];
  const main = opts.filter((o) => toneFor(f, o.id) !== 'danger');
  const side = opts.filter((o) => toneFor(f, o.id) === 'danger');
  const idx = main.findIndex((o) => o.id === value);
  return (
    <div className="apps-stepper" role="list" aria-label={tx(f.label)}>
      <ol>
        {main.map((o, i) => {
          const state = idx < 0 ? 'todo' : i < idx ? 'done' : i === idx ? 'on' : 'todo';
          return (
            <li key={o.id} className={cx(state, `t-${toneFor(f, o.id)}`)} role="listitem" aria-current={state === 'on' ? 'step' : undefined}>
              <button type="button" disabled={!canWrite || state === 'on'} onClick={() => onPick(o.id)} title={canWrite && state !== 'on' ? t(`Move to ${o.en}`, `نقل إلى «${o.ar || o.en}»`) : undefined}>
                <span className="apps-step-dot">{state === 'done' ? <Icon name="check" size={12} strokeWidth={2.5} /> : <span>{i + 1}</span>}</span>
                <span className="apps-step-label">{tx(o)}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {side.length > 0 && (
        <div className="apps-step-side">
          <span className="tiny muted">{t('or', 'أو')}</span>
          {side.map((o) => (
            <button key={o.id} type="button" className={cx('apps-step-alt', value === o.id && 'on')} disabled={!canWrite || value === o.id} onClick={() => onPick(o.id)}>
              <Icon name={value === o.id ? 'circle-x' : 'circle-dashed'} size={13} />
              {tx(o)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- history ---------------------------------------------------------------------------------------
function Who({ by, byType, name }: { by: string; byType: string; name: string }) {
  if (byType === 'agent') return <Avatar name={name} agent size="sm" />;
  if (by?.startsWith('routine:') || byType === 'system')
    return (
      <span className="apps-who-sys" aria-hidden>
        <Icon name="workflow" size={12} />
      </span>
    );
  return <Avatar name={name} id={by} size="sm" />;
}

function Change({ ent, change, refs }: { ent: EntityDef; change: any; refs: Detail['refs'] }) {
  const { t, tx } = useI18n();
  if (change?.created) return <span>{t('created this record', 'أنشأ هذا السجل')}</span>;
  if (change?.deleted) return <span>{t('deleted this record', 'حذف هذا السجل')}</span>;
  const keys = Object.keys(change || {});
  return (
    <ul className="apps-diff">
      {keys.map((k) => {
        const f = field(ent, k);
        const long = f?.type === 'longtext';
        return (
          <li key={k}>
            <span className="muted">{f ? tx(f.label) : k}</span>
            {change[k]?.erased ? (
              <span className="small">{t('value erased for good', 'مُحيت القيمة نهائيًا')}</span>
            ) : long ? (
              <span className="small">{change[k]?.to ? t('updated', 'حُدِّث') : t('cleared', 'مُسح')}</span>
            ) : (
              <span className="row wrap gap-4">
                {change[k]?.from != null && change[k]?.from !== '' && (
                  <>
                    <s className="apps-from">
                      <FieldValue f={f} v={change[k].from} compact refTitle={refs[k]?.title} />
                    </s>
                    <Icon name="arrow-right" size={12} className="muted" />
                  </>
                )}
                <FieldValue f={f} v={change[k]?.to} compact badge={k === ent.statusField} refTitle={refs[k]?.title} />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Timeline({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  const [all, setAll] = useState(false);
  const list = all ? d.history : d.history.slice(0, 6);
  // Notes written by the system: the routine note repeats the actor line, and sample data is labelled.
  const noteText = (note: string) => (/^(Routine|Workflow): /.test(note) ? null : note === 'Sample data' ? t('Sample data', 'بيانات تجريبية') : note);
  return (
    <section className="card apps-side-card">
      <div className="card-head">
        <Icon name="history" size={16} />
        <h3 className="grow">{t('History', 'سجل التغييرات')}</h3>
        <span className="tiny muted">{t(`version ${d.record.version}`, `الإصدار ${d.record.version}`)}</span>
      </div>
      <ol className="apps-timeline">
        {list.map((h) => (
          <li key={h.version}>
            <Who by={h.by} byType={h.byType} name={tx(h.byName)} />
            <div className="grow">
              <div className="small">
                <b>{tx(h.byName)}</b> <Change ent={d.entity} change={h.change} refs={d.refs} />
              </div>
              {h.note && noteText(h.note) && <div className="tiny muted apps-note-line">{noteText(h.note)}</div>}
              <div className="tiny muted row gap-4">
                <RelTime at={h.at} />
                {h.jobId && (
                  <>
                    <span aria-hidden>·</span>
                    <button className="apps-linkbtn" onClick={() => openJob(h.jobId)}>
                      {t('Open the job', 'فتح المهمة')}
                    </button>
                  </>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {d.history.length > 6 && (
        <div className="card-foot">
          <button className="btn sm ghost" onClick={() => setAll((a) => !a)}>
            {all ? t('Show less', 'عرض أقل') : t(`Show all ${d.history.length} changes`, `عرض جميع التغييرات (${d.history.length})`)}
          </button>
        </div>
      )}
    </section>
  );
}

// ---- side lists -----------------------------------------------------------------------------------------
function Jobs({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  if (!d.jobs.length) return null;
  return (
    <section className="card apps-side-card">
      <div className="card-head">
        <Icon name="sparkles" size={16} />
        <h3 className="grow">{t('Sullam jobs', 'مهام سُلّم')}</h3>
        <span className="tiny muted">{d.jobs.length}</span>
      </div>
      <div className="list">
        {d.jobs.map((j) => {
          const st = JOB_STATUS[j.status || ''] || null;
          return (
            <button key={j.id} className="list-item clickable apps-li" onClick={() => openJob(j.id)}>
              <Avatar name="Sullam" agent size="sm" />
              <span className="grow">
                <span className="small ellipsis block">
                  {j.title || t('Job', 'مهمة')}
                </span>
                <span className="tiny muted">
                  {j.user ? `${tx(j.user)} · ` : ''}
                  <RelTime at={j.at} />
                </span>
              </span>
              {st && <Badge tone={st.tone}>{t(st.en, st.ar)}</Badge>}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Runs({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  if (!d.runs?.length) return null;
  return (
    <section className="card apps-side-card">
      <div className="card-head">
        <Icon name="workflow" size={16} />
        <h3 className="grow">{t('Workflows on this record', 'سير العمل على هذا السجل')}</h3>
      </div>
      <div className="list">
        {d.runs.map((r) => {
          const st = RUN_STATUS[r.status] || RUN_STATUS.done;
          return (
            <Link key={r.id} to={r.href.replace(/^#/, '')} className="list-item clickable apps-li">
              <span className={cx('apps-run-ico', st.tone)}>
                <Icon name={st.icon} size={13} />
              </span>
              <span className="grow">
                <span className="small ellipsis" style={{ display: 'block', color: 'var(--ink)' }}>
                  {tx(r.routine.name)}
                </span>
                <span className="tiny muted apps-clip1">{r.signoff && r.last ? tx(r.last) : r.status === 'waiting' && r.resume_at ? t(`Waiting until ${new Date(r.resume_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, `ينتظر حتى ${new Date(r.resume_at).toLocaleDateString('ar-AE-u-nu-latn', { day: 'numeric', month: 'short' })}`) : r.error ? tx(r.error) : r.last ? tx(r.last) : ''}</span>
              </span>
              <span className="tiny muted nowrap">
                <RelTime at={r.started_at} />
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/** Documents this record can print now (tax invoice, award letter, certificate), with how often each was printed. */
function Documents({ d }: { d: Detail }) {
  const { t, tx, num } = useI18n();
  if (!d.documents?.length) return null;
  return (
    <section className="card apps-side-card">
      <div className="card-head">
        <Icon name="printer" size={16} />
        <h3 className="grow">{t('Documents', 'المستندات')}</h3>
        <span className="tiny muted">{d.documents.length}</span>
      </div>
      <div className="list">
        {d.documents.map((doc) => (
          <Link key={doc.id} to={`/record/${d.record.id}/doc/${doc.id}`} className="list-item clickable apps-li">
            <span className="apps-run-ico accent">
              <Icon name="file-text" size={13} />
            </span>
            <span className="grow">
              <span className="small ellipsis" style={{ display: 'block', color: 'var(--ink)' }}>
                {tx(doc.title)}
              </span>
              <span className="tiny muted apps-clip1">
                {doc.layout === 'bilingual' ? t('English and Arabic', 'بالعربية والإنجليزية') : doc.layout === 'ar' ? t('Arabic', 'بالعربية') : t('English', 'بالإنجليزية')}
                {' · '}
                {doc.issued ? t(`printed ${num(doc.issued)}×`, `طُبع ${num(doc.issued)} مرة`) : t('not printed yet', 'لم يُطبع بعد')}
              </span>
            </span>
            <Icon name="chevron-right" size={14} className="muted" />
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Calls to outside systems about this record (the ledger, a portal), newest first, with what came back. */
function Systems({ d }: { d: Detail }) {
  const { t, tx, num } = useI18n();
  if (!d.systems?.length) return null;
  const ref = (r: any) => (r && typeof r === 'object' ? (Object.values(r).find((v) => typeof v === 'string' && /[A-Z]{2,}[-/]?\d{3,}/.test(v)) as string | undefined) : undefined);
  return (
    <section className="card apps-side-card">
      <div className="card-head">
        <Icon name="cable" size={16} />
        <h3 className="grow">{t('Outside systems', 'الأنظمة الخارجية')}</h3>
        <span className="tiny muted">{d.systems.length}</span>
      </div>
      <div className="list">
        {d.systems.map((c) => (
          <details key={c.id} className="apps-sys">
            <summary className="list-item clickable apps-li">
              <span className={cx('apps-run-ico', c.ok ? 'ok' : 'danger')}>
                <Icon name={!c.ok ? 'circle-x' : c.inbound ? 'arrow-down-left' : c.icon} size={13} />
              </span>
              <span className="grow">
                <span className="small ellipsis" style={{ display: 'block', color: 'var(--ink)' }}>
                  {c.inbound ? t('From', 'من') + ' ' : ''}
                  {tx(c.system)} · {tx(c.operation)}
                </span>
                <span className="tiny muted apps-clip1">
                  {c.inbound
                    ? c.error || (c.response?.action === 'created' ? t('Created this record', 'أنشأ هذا السجل') : t('Updated this record', 'حدّث هذا السجل'))
                    : c.error || ref(c.response) || (c.ok ? t('Answered', 'أجاب') : t('Failed', 'فشل'))}
                  {c.mode === 'simulate' && ` · ${t('simulated', 'محاكاة')}`}
                  {!c.inbound && ` · ${num(c.ms)} ${t('ms', 'ملّي ثانية')}`}
                </span>
              </span>
              <span className="tiny muted nowrap">
                <RelTime at={c.at} />
              </span>
            </summary>
            {c.response != null && (
              <pre className="apps-sys-json" dir="ltr">
                {JSON.stringify(c.response, null, 2).slice(0, 1500)}
              </pre>
            )}
          </details>
        ))}
      </div>
    </section>
  );
}

function Related({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  const groups = d.related.filter((g) => g.items.length);
  if (!groups.length) return null;
  return (
    <>
      {groups.map((g) => (
        <section key={`${g.entity}.${g.field}`} className="card apps-side-card">
          <div className="card-head">
            <Icon name="link-2" size={16} />
            <h3 className="grow">
              {tx(g.label)}
              {g.app && <span className="tiny muted apps-rel-app"> · {tx(g.app)}</span>}
            </h3>
            <span className="tiny muted">{g.items.length}</span>
          </div>
          <div className="list">
            {g.items.slice(0, 8).map((x) => (
              <Link key={x.id} to={`/record/${x.id}`} className="list-item clickable apps-li">
                {x.rank != null && <span className={cx('apps-rank', x.rank === 1 && 'first')} aria-label={t(`Rank ${x.rank}`, `الترتيب ${x.rank}`)}>{x.rank}</span>}
                <span className="grow small ellipsis">
                  <bdi>{x.title}</bdi>
                </span>
                {x.shown && <span className="tiny muted nowrap tnum" title={g.showLabel ? tx(g.showLabel) : undefined}>{tx(x.shown)}</span>}
                {x.state && <Badge tone={badgeTone(x.state.tone as any)}>{tx(x.state)}</Badge>}
              </Link>
            ))}
          </div>
          {g.items.length > 8 && <div className="card-foot tiny muted">{t(`and ${g.items.length - 8} more`, `و${g.items.length - 8} أخرى`)}</div>}
        </section>
      ))}
    </>
  );
}

// ---- erasure (issue 577) ------------------------------------------------------------------------------
/** For a request to erase personal data: the whole record, or one field's value, for good, with what stays said plainly. */
function EraseSheet({ d, onDone }: { d: Detail; onDone: (gone: boolean) => void }) {
  const { t, tx } = useI18n();
  const [what, setWhat] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const r = d.record;
  const filled = d.entity.fields.filter((f) => !f.compute && r.data[f.id] != null && r.data[f.id] !== '');
  const f = filled.find((x) => x.id === what);
  const go = async () => {
    const ok = await confirmDialog({
      title: f ? t(`Erase the value of ${f.label.en} for good?`, `محو قيمة «${f.label.ar || f.label.en}» نهائيًا؟`) : t(`Erase ${r.title} for good?`, `محو ${r.title} نهائيًا؟`),
      body: <p className="subtle">{t('This cannot be undone.', 'لا يمكن التراجع عن ذلك.')}</p>,
      confirm: t('Erase', 'محو'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      if (f) await api(`records/${r.id}/erase-field`, { body: { field: f.id, reason } });
      else await api(`records/${r.id}`, { method: 'DELETE', body: { reason } });
      closeSheet();
      toast(f ? t('Erased. The record keeps a line saying the value was erased.', 'تم المحو. يحتفظ السجل بسطر يذكر أن القيمة مُحيت.') : t('The record was erased.', 'مُحي السجل.'), { tone: 'ok' });
      onDone(!f);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack gap-12">
      <p className="small">{t('For a request to erase personal data. What is erased cannot be brought back.', 'لطلب محو بيانات شخصية. ما يُمحى لا يمكن استعادته.')}</p>
      <label className="field">
        <span className="label">{t('What to erase', 'ما يُمحى')}</span>
        <select className="select" value={what} onChange={(e) => setWhat(e.target.value)}>
          <option value="">{t('The whole record', 'السجل كله')}</option>
          {filled.map((x) => (
            <option key={x.id} value={x.id}>
              {t(`The value of ${x.label.en}`, `قيمة «${x.label.ar || x.label.en}»`)}
            </option>
          ))}
        </select>
      </label>
      <div className="small subtle stack gap-8">
        <p>
          <strong>{t('Goes:', 'يُمحى:')}</strong>{' '}
          {f
            ? t('the value, from the record, from every line of its history, and from its notes and messages wherever it was written out.', 'القيمة، من السجل ومن كل سطر في سجل تغييراته، ومن ملاحظاته ورسائله حيثما كُتبت.')
            : t('the record, its history, its notes, its messages and its files.', 'السجل وسجل تغييراته وملاحظاته ورسائله وملفاته.')}
        </p>
        <p>
          <strong>{t('Stays:', 'يبقى:')}</strong>{' '}
          {t(
            'the activity record, whose lines name the record by its title and say which fields changed, never their values; letters and desk items, workflow runs and findings about it; chats and work that mentioned it; and backups, until they expire.',
            'سجل التدقيق، وأسطره تذكر السجل بعنوانه والحقول التي تغيّرت دون قيمها؛ والخطابات وبنود المكاتب وتشغيلات سير العمل والملاحظات الاستباقية المتعلقة به؛ والمحادثات والأعمال التي ذكرته؛ والنسخ الاحتياطية حتى تنتهي مدتها.',
          )}
        </p>
      </div>
      <label className="field">
        <span className="label">{t('Why', 'السبب')}</span>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('The request it answers, such as DP-0412', 'الطلب الذي يستجيب له، مثل DP-0412')} />
      </label>
      <p className="tiny muted">{t('The reason is kept in the activity record, so write no personal data in it.', 'يُحفظ السبب في سجل التدقيق، فلا تكتب فيه بيانات شخصية.')}</p>
      <div className="row gap-8">
        <button className="btn danger solid" disabled={busy || reason.trim().length < 3} onClick={go}>
          {busy ? <Spinner /> : <Icon name="trash-2" />}
          {f ? t('Erase the value', 'محو القيمة') : t('Erase the record', 'محو السجل')}
        </button>
      </div>
    </div>
  );
}

// ---- messages and notes ------------------------------------------------------------------------------
function Message({ o, recordId, reload }: { o: Detail['outbox'][number]; recordId: string; reload: () => void }) {
  const { t, tx, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [which, setWhich] = useState<'en' | 'ar'>(lang === 'ar' && o.body_ar ? 'ar' : 'en');
  const [busy, setBusy] = useState<string | null>(null);
  const draft = { to: o.to_addr, subject: o.subject, subject_ar: o.subject_ar, body: o.body || '', body_ar: o.body_ar, editable: o.editable || [] };
  const edit = useDraftEdit(draft);
  const st = OUT_STATUS[o.status] || OUT_STATUS.draft;
  const body = which === 'ar' && o.body_ar ? o.body_ar : o.body || '';
  const canEdit = !!o.canEdit && o.status === 'draft';
  const go = async (what: 'save' | 'queue' | 'discard') => {
    if (what === 'discard') {
      const ok = await confirmDialog({
        title: t('Discard this draft?', 'تجاهل هذه المسودة؟'),
        body: <p className="subtle">{t('Nothing has been sent. The draft is cancelled and the record notes who discarded it.', 'لم يُرسل شيء. تُلغى المسودة ويُسجَّل في السجل من تجاهلها.')}</p>,
        confirm: t('Discard', 'تجاهل'),
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(what);
    try {
      const path = `records/${recordId}/outbox/${o.id}`;
      const edits = edit.editing && edit.changed ? edit.edits : undefined;
      if (what === 'save') await api(path, { method: 'PATCH', body: { edits: edits || {} } });
      else await api(`${path}/${what}`, { body: what === 'queue' ? { edits } : {} });
      toast(
        what === 'save'
          ? t('Saved. Still a draft; nothing was sent.', 'حُفظت. ما زالت مسودة؛ لم يُرسل شيء.')
          : what === 'queue'
            ? t(`Approved and queued for ${o.to_addr || 'the recipient'}. Held in the outbox.`, `اعتُمدت ووُضعت في صندوق الصادر باسم ${o.to_addr || 'المستلم'}.`)
            : t('Discarded. Nothing was sent.', 'تم التجاهل. لم يُرسل شيء.'),
        { tone: what === 'discard' ? undefined : 'ok' },
      );
      edit.cancel();
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <li className={cx('apps-msg', `s-${o.status}`)}>
      <div className="row top">
        <span className={cx('apps-msg-ico', st.tone)}>
          <Icon name={st.icon} size={14} />
        </span>
        <div className="grow">
          <div className="row wrap" style={{ gap: 6 }}>
            <b className="small">{o.subject || t('Message', 'رسالة')}</b>
            <Cls c={o.data_class} />
            <Badge tone={st.tone}>{t(st.en, st.ar)}</Badge>
          </div>
          <div className="tiny muted">
            {o.to_addr && (
              <>
                {t('To', 'إلى')}{' '}
                <span dir="ltr" className="apps-ltr">
                  {o.to_addr}
                </span>{' '}
                ·{' '}
              </>
            )}
            {tx(o.byName)} · <RelTime at={o.at} />
          </div>
        </div>
        {o.body_ar && o.body && !edit.editing && (
          <div className="seg apps-mini-seg" role="radiogroup" aria-label={t('Language', 'اللغة')}>
            <button className={cx(which === 'en' && 'on')} role="radio" aria-checked={which === 'en'} onClick={() => setWhich('en')}>
              EN
            </button>
            <button className={cx(which === 'ar' && 'on')} role="radio" aria-checked={which === 'ar'} onClick={() => setWhich('ar')}>
              ع
            </button>
          </div>
        )}
      </div>
      {edit.editing ? (
        <>
          <DraftLetter className="apps-msg-edit" draft={draft} edit={edit} />
          <div className="row wrap" style={{ gap: 6 }}>
            <button className="btn sm primary" disabled={!!busy || edit.empty} onClick={() => go('queue')}>
              {busy === 'queue' ? <Spinner /> : <Icon name="send" />}
              {edit.changed ? t('Approve edited letter', 'اعتماد الرسالة المعدّلة') : t('Approve and queue', 'اعتماد ووضع في قائمة الإرسال')}
            </button>
            <button className="btn sm" disabled={!!busy || !edit.changed || edit.empty} onClick={() => go('save')}>
              {busy === 'save' ? <Spinner /> : <Icon name="save" />}
              {t('Save draft', 'حفظ المسودة')}
            </button>
            <button className="btn sm ghost" disabled={!!busy} onClick={edit.cancel}>
              {t('Cancel', 'إلغاء')}
            </button>
          </div>
        </>
      ) : (
        body && (
          <div className={cx('apps-msg-body', !open && 'clamped')} {...textLang(body)}>
            {body}
          </div>
        )
      )}
      {o.edited && !edit.editing && (
        <div className="apps-msg-edited">
          <Icon name="pencil-line" size={11} />
          {t(`Edited by ${tx(o.edited.byName)}`, `عدّله ${tx(o.edited.byName)}`)} · <RelTime at={o.edited.at} />
        </div>
      )}
      {!edit.editing && (
      <div className="row" style={{ gap: 4 }}>
        {body && body.split('\n').length > 4 && (
          <button className="btn sm ghost" onClick={() => setOpen((x) => !x)}>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} />
            {open ? t('Show less', 'عرض أقل') : t('Read all', 'قراءة الكل')}
          </button>
        )}
        {body && <CopyButton icon text={body} />}
        <span className="grow" />
        {o.status === 'queued' && <span className="tiny muted">{t('No mail connector here: nothing has left the server.', 'لا يوجد موصل بريد هنا: لم يغادر شيء الخادم.')}</span>}
        {o.status === 'draft' && o.run_id && !canEdit && <span className="tiny muted">{t('Drafted by a workflow. A person sends it.', 'صاغه سير العمل، ويرسله موظف.')}</span>}
        {canEdit && (
          <>
            <button className="btn sm ghost" disabled={!!busy} onClick={() => go('discard')} title={t('Discard draft', 'تجاهل المسودة')}>
              {busy === 'discard' ? <Spinner /> : <Icon name="trash-2" />}
            </button>
            <button className="btn sm" disabled={!!busy} onClick={edit.start}>
              <Icon name="pencil" />
              {t('Edit', 'تعديل')}
            </button>
            <button className="btn sm primary" disabled={!!busy} onClick={() => go('queue')}>
              {busy === 'queue' ? <Spinner /> : <Icon name="send" />}
              {t('Approve and queue', 'اعتماد ووضع في قائمة الإرسال')}
            </button>
          </>
        )}
      </div>
      )}
    </li>
  );
}

function Notes({ d, reload }: { d: Detail; reload: () => void }) {
  const { t, tx, lang } = useI18n();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api(`records/${d.record.id}/notes`, { body: { body: text.trim() } });
      setText('');
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="card-head">
        <Icon name="sticky-note" size={16} />
        <h3 className="grow">{t('Notes', 'الملاحظات')}</h3>
        <span className="tiny muted">{d.notes.length || ''}</span>
      </div>
      {d.notes.length ? (
        <ul className="apps-notes-list">
          {d.notes.map((n) => {
            const body = lang === 'ar' && n.body_ar ? n.body_ar : n.body;
            return (
              <li key={n.id}>
                <Who by={n.by} byType={n.by_type} name={tx(n.byName)} />
                <div className="grow">
                  <div className="tiny muted">
                    <b className="subtle">{tx(n.byName)}</b> · <RelTime at={n.at} />
                    {n.job_id && (
                      <>
                        {' '}
                        ·{' '}
                        <button className="apps-linkbtn" onClick={() => openJob(n.job_id)}>
                          {t('job', 'المهمة')}
                        </button>
                      </>
                    )}
                  </div>
                  <div className="apps-note-body" {...textLang(body)}>
                    {body}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="small muted" style={{ padding: '12px 16px 0' }}>
          {t('No notes yet.', 'لا توجد ملاحظات بعد.')}
        </p>
      )}
      {d.canWrite && (
        <form
          className="apps-note-form"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <textarea
            className="textarea"
            rows={2}
            dir="auto"
            value={text}
            placeholder={t('Add a note for the team…', 'أضف ملاحظة للفريق…')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && add()}
            aria-label={t('New note', 'ملاحظة جديدة')}
          />
          <button className="btn" disabled={busy || !text.trim()}>
            {busy ? <Spinner /> : <Icon name="plus" />}
            {t('Add note', 'إضافة ملاحظة')}
          </button>
        </form>
      )}
    </section>
  );
}

// ---- actions -------------------------------------------------------------------------------------------
async function runAction(d: Detail, a: Detail['actions'][number], t: (en: string, ar?: string) => string, tx: (v: any) => string, done: () => void) {
  const draft = a.draftField ? String(d.record.data[a.draftField] || '') : '';
  let text = draft;
  let to = a.to || '';
  const risk = RISK_TEXT[a.risk] || RISK_TEXT.write;
  const ok = await confirmDialog({
    title: `${tx(a.title)} · ${d.record.title}`,
    confirm: tx(a.title),
    body: (
      <div className="col gap-12">
        <Badge tone={risk.tone} icon={a.risk === 'external' ? 'globe' : 'pencil'}>
          {t(risk.en, risk.ar)}
        </Badge>
        <label className="field">
          <span className="label">{t('To', 'إلى')}</span>
          <input className="input" dir="ltr" defaultValue={to} onChange={(e) => (to = e.target.value)} placeholder="name@example.ae" />
        </label>
        <label className="field">
          <span className="label">{a.draftField ? tx(field(d.entity, a.draftField)?.label) : t('Text', 'النص')}</span>
          <textarea className="textarea" rows={8} dir="auto" defaultValue={draft} onChange={(e) => (text = e.target.value)} />
        </label>
        <p className="tiny muted">{t('This installation has no outbound mail connector, so it is held in the outbox and recorded in the Ledger.', 'لا يوجد في هذا التثبيت موصل بريد صادر، لذا يُحتجز في صندوق الصادر ويُسجَّل في السجل الموثّق.')}</p>
      </div>
    ),
  });
  if (!ok) return;
  try {
    const r = await api<{ to: string }>(`records/${d.record.id}/actions/${a.id}`, { body: { text, to: to || undefined } });
    toast(t(`Queued to ${r.to}. Held in the outbox.`, `أُضيف إلى صندوق الصادر باسم ${r.to}.`), { tone: 'ok' });
    done();
  } catch (e) {
    toastError(e);
  }
}

// ---- page ------------------------------------------------------------------------------------------
/** Remarks on this record and on the records it links to: shown, never blocking. */
function Notices({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  if (!d.notices?.length) return null;
  return (
    <section className="card apps-notices mb-16" aria-label={t('Remarks', 'ملاحظات')}>
      <div className="card-head">
        <Icon name="message-square-warning" size={16} />
        <h3 className="grow">{t('Remarks to keep in mind', 'ملاحظات يجب مراعاتها')}</h3>
        <span className="tiny muted">{t('Shown for information; nothing is blocked.', 'للعلم فقط؛ لا يُوقف أي إجراء.')}</span>
      </div>
      <ul className="apps-notice-list">
        {d.notices.map((n, i) => (
          <li key={i}>
            <span className="caps muted">
              {n.from ? (
                <>
                  {tx(n.from.entity)} <Link to={`/record/${n.from.id}`}>{n.from.title}</Link> · {tx(n.field)}
                </>
              ) : (
                tx(n.field)
              )}
            </span>
            <bdi className="apps-notice-text">{n.text}</bdi>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A merged duplicate points to the record kept; the record kept lists what was folded into it. */
function MergeState({ d }: { d: Detail }) {
  const { t, tx } = useI18n();
  const m = d.merge;
  if (!m) return null;
  if (m.into)
    return (
      <div className="card pad attention row gap-12 mb-16">
        <Icon name="git-merge" />
        <span className="grow small">
          {t('This record was merged into', 'دُمج هذا السجل في')} <Link to={`/record/${m.into.id}`}>{m.into.title}</Link>
          {t('. It is kept for the trail and is read-only.', '. وهو محفوظ للأثر ولا يمكن تعديله.')}
        </span>
      </div>
    );
  return (
    <div className="card pad row gap-12 mb-16">
      <Icon name="git-merge" />
      <div className="grow small">
        {m.from.map((x) => (
          <div key={x.id}>
            {t('Merged in:', 'دُمج فيه:')} <Link to={`/record/${x.id}`}>{x.title}</Link> · {tx(x.byName)} · <RelTime at={x.at} />
            <div className="tiny muted">{x.basis}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Possible duplicates (same Emirates ID or trade licence); the people the list names may merge them. */
function Duplicates({ d, reload }: { d: Detail; reload: () => void }) {
  const { t, tx } = useI18n();
  const s = useApi<{ canMerge: boolean; candidates: { id: string; title: string; matched: { field: string; label: Bi; value: string }[] }[] }>(d.merge?.into ? null : `records/${d.record.id}/duplicates`, [d.record.updated_at]);
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const list = s.data?.candidates || [];
  if (!list.length) return null;
  // This record is the one kept; the duplicate's links move here.
  const merge = async (dupId: string, title: string) => {
    const ok = await confirmDialog({
      title: t(`Merge ${title} into ${d.record.title}?`, `دمج ${title} في ${d.record.title}؟`),
      confirm: t('Merge', 'دمج'),
      body: <p className="subtle">{t('Every link to the duplicate moves to this record. The duplicate is kept, marked merged and read-only.', 'تنتقل كل الروابط إلى هذا السجل، ويُحفظ السجل المكرر بحالة «مدموج» للقراءة فقط.')}</p>,
    });
    if (!ok) return;
    setBusy(dupId);
    try {
      const r = await api<{ count: number }>(`records/${dupId}/merge`, { body: { into: d.record.id, basis } });
      toast(t(`Merged. ${r.count} link(s) moved to ${d.record.title}.`, `تم الدمج ونُقل ${r.count} من الروابط إلى ${d.record.title}.`), { tone: 'ok' });
      setBasis('');
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card mb-16 apps-dupes">
      <div className="card-head">
        <Icon name="copy" size={16} />
        <h3 className="grow">{t('Possible duplicate', 'سجل مكرر محتمل')}</h3>
      </div>
      <div className="pad col gap-12">
        {list.map((c) => (
          <div key={c.id} className="row wrap gap-12">
            <div className="grow small">
              <Link to={`/record/${c.id}`}>{c.title}</Link>
              <div className="tiny muted">{c.matched.map((m) => `${tx(m.label)}: ${m.value}`).join(' · ')}</div>
            </div>
            {s.data?.canMerge && (
              <button className="btn sm" disabled={busy !== null || basis.trim().length < 5} onClick={() => merge(c.id, c.title)}>
                {busy === c.id ? <Spinner /> : <Icon name="git-merge" />}
                {t('Merge into this record', 'دمجه في هذا السجل')}
              </button>
            )}
          </div>
        ))}
        {s.data?.canMerge ? (
          <label className="field">
            <span className="label">{t('Basis for the merge', 'سند الدمج')}</span>
            <input className="input" value={basis} onChange={(e) => setBasis(e.target.value)} placeholder={t('e.g. Same Emirates ID; confirmed with the trade licence', 'مثال: الهوية نفسها؛ تأكّد من الرخصة التجارية')} />
          </label>
        ) : (
          <span className="tiny muted">{t('Only the people named for this list can merge records.', 'لا يدمج السجلات إلا المعيّنون لهذه القائمة.')}</span>
        )}
      </div>
    </section>
  );
}

export function RecordPage({ id }: { id: string }) {
  const { t, tx, lang } = useI18n();
  const s = useApi<Detail>(`records/${id}`);
  const d = s.data;
  const timer = useRef<any>(null);
  const soon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => s.reload(true), 250);
  };
  useEvents(['records'], (ev) => (ev.data?.record?.id === id || ev.data?.recordId === id) && soon());
  useEvents(['global'], (ev) => ev.type.startsWith('routine.run.') && ev.data?.recordId === id && soon());

  if (s.error && !d)
    return (
      <div className="page narrow">
        <Empty
          icon="file-question"
          title={t('This record is not available', 'هذا السجل غير متاح')}
          action={
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              <Link to="/apps" className="btn">
                {t('Back to apps', 'العودة إلى التطبيقات')}
              </Link>
              <button type="button" className="btn" onClick={() => s.reload()}>
                {t('Try again', 'إعادة المحاولة')}
              </button>
            </div>
          }
        >
          {s.error}
        </Empty>
      </div>
    );
  if (!d)
    return (
      <div className="page">
        <Loading lines={8} />
      </div>
    );

  const e = d.entity;
  const r = d.record;
  const sf = field(e, e.statusField);
  const sub = subtitleFor(e, r, lang);
  const longs = e.fields.filter((f) => f.type === 'longtext');
  const shorts = e.fields.filter((f) => f.type !== 'longtext' && f.id !== e.statusField && f.id !== e.titleField);
  const statusText = sf ? tx(option(sf, r.data[sf.id])) : '';
  const prompt = t(
    `Tell me about ${e.label.en.toLowerCase()} ${r.title}: where it stands, what is missing and what should happen next.`,
    `أخبرني عن ${e.label.ar || e.label.en} ${r.title}: أين وصل، وما الناقص، وما الخطوة التالية؟`,
  );

  const setStatus = async (to: string) => {
    if (!sf) return;
    const label = tx(option(sf, to));
    const ok = await confirmDialog({
      title: t(`Move ${r.title} to ${label}?`, `نقل ${r.title} إلى «${label}»؟`),
      confirm: t('Move', 'نقل'),
      body: <p className="subtle">{t('The change is versioned in the history. Workflows that watch this list may react to it.', 'يُحفظ التغيير في سجل التغييرات، وقد يتفاعل معه سير العمل الذي يراقب هذه القائمة.')}</p>,
    });
    if (!ok) return;
    try {
      await api(`records/${r.id}`, { method: 'PATCH', body: { patch: { [sf.id]: to } } });
      toast(t(`${r.title} is now ${label}.`, `أصبحت حالة ${r.title}: «${label}».`), { tone: 'ok' });
      s.reload(true);
    } catch (err) {
      toastError(err);
    }
  };

  const edit = () =>
    openSheet({
      width: 680,
      title: (
        <div>
          <div className="caps">{tx(e.label)}</div>
          <h3 className="apps-sheet-title">
            {t('Edit', 'تعديل')} <bdi>{r.title}</bdi>
          </h3>
        </div>
      ),
      render: () => (
        <RecordForm
          module={d.module.id}
          entity={e}
          record={r}
          onSaved={() => {
            closeSheet();
            toast(t('Changes saved.', 'حُفظت التغييرات.'), { tone: 'ok' });
            s.reload(true);
          }}
        />
      ),
    });

  const actions: ReactNode = (
    <>
      <button className="btn primary" onClick={() => askNow(prompt)}>
        <Icon name="sparkles" />
        {t('Ask Sullam about this record', 'اسأل سُلّم عن هذا السجل')}
      </button>
      {d.canWrite && (
        <button className="btn" onClick={edit}>
          <Icon name="pencil" />
          {t('Edit', 'تعديل')}
        </button>
      )}
      {d.reviews?.map((rv) => (
        <button key={rv.id} className="btn" onClick={() => openReview(rv, { id: r.id, title: r.title }, () => s.reload(true))} title={rv.description ? tx(rv.description) : undefined}>
          <Icon name="scan-text" />
          {tx(rv.button)}
          {rv.open ? <span className="btn-count">{rv.open}</span> : null}
        </button>
      ))}
      {d.canWrite &&
        d.actions.map((a) => (
          <button key={a.id} className="btn" onClick={() => runAction(d, a, t, tx, () => s.reload(true))} title={t(RISK_TEXT[a.risk]?.en || '', RISK_TEXT[a.risk]?.ar)}>
            <Icon name={a.risk === 'external' ? 'send' : 'zap'} />
            {tx(a.title)}
          </button>
        ))}
      {d.canErase && (
        <button className="btn danger" onClick={() => openSheet({ title: t('Erase personal data', 'محو البيانات الشخصية'), render: () => <EraseSheet d={d} onDone={(gone) => (gone ? navigate(`/apps/${d.module.id}/${d.entity.id}`) : s.reload(true))} /> })}>
          <Icon name="trash-2" />
          {t('Erase…', 'محو…')}
        </button>
      )}
    </>
  );

  return (
    <div className="page wide apps-record">
      <nav className="apps-breadcrumb caps" aria-label={t('Breadcrumb', 'مسار التنقل')}>
        <Link to="/apps">{t('Apps', 'التطبيقات')}</Link>
        <Icon name="chevron-right" size={12} />
        <Link to={`/apps/${d.module.id}`}>{tx(d.module.name)}</Link>
        <Icon name="chevron-right" size={12} />
        <Link to={`/apps/${d.module.id}/${e.id}`}>{tx(e.plural)}</Link>
      </nav>
      <header className="apps-rec-head">
        <span className="apps-tile lg">
          <Icon name={e.icon || d.module.icon} size={22} />
        </span>
        <div className="grow">
          <div className="row wrap" style={{ gap: 10 }}>
            <h1 className="apps-rec-title">
              <bdi>{r.title}</bdi>
            </h1>
            {sf && r.data[sf.id] && <Badge tone={badgeTone(toneFor(sf, r.data[sf.id]))}>{statusText}</Badge>}
            <Cls c={r.classification} />
          </div>
          <div className="small subtle row wrap" style={{ gap: 6, marginTop: 4 }}>
            {sub && r.data[sub.id] && (
              <>
                <span>
                  <FieldValue f={sub} v={r.data[sub.id]} compact />
                </span>
                <span className="muted" aria-hidden>
                  ·
                </span>
              </>
            )}
            <span className="muted">
              {t('Updated', 'آخر تحديث')} <RelTime at={r.updated_at} /> {t('by', 'بواسطة')} {tx(d.updatedBy)}
            </span>
          </div>
        </div>
      </header>
      <div className="apps-rec-actions">{actions}</div>

      {!d.module.installed && (
        <div className="card pad attention row gap-12 mb-16">
          <Icon name="archive" />
          <span className="grow small">{t('This app is uninstalled. The record is archived and read-only.', 'هذا التطبيق غير مثبّت. السجل مؤرشف ولا يمكن تعديله.')}</span>
        </div>
      )}

      <MergeState d={d} />
      <Notices d={d} />
      <Duplicates d={d} reload={() => s.reload(true)} />

      {sf && (
        <div className="card apps-stepper-card">
          <Stepper f={sf} value={r.data[sf.id]} canWrite={d.canWrite} onPick={setStatus} />
        </div>
      )}

      {d.signoffs?.map((v) => (
        <SignoffCard key={v.runId} v={v} onDone={() => s.reload(true)} />
      ))}

      {d.importLine?.canMatch && <MatchCard recordId={r.id} title={r.title} note={d.importLine.note} onDone={() => s.reload(true)} />}

      <div className="apps-rec-grid">
        <div className="apps-rec-main">
          <section className="card">
            <div className="card-head">
              <Icon name="list" size={16} />
              <h3 className="grow">{t('Details', 'التفاصيل')}</h3>
              <span className="tiny muted">
                {t('Created', 'أُنشئ')} <RelTime at={r.created_at} /> · {tx(d.createdBy)}
              </span>
            </div>
            <dl className="apps-kv">
              {shorts.map((f) => (
                <div key={f.id} className={cx('apps-kv-row', (r.data[f.id] == null || r.data[f.id] === '') && 'blank')}>
                  <dt>
                    {tx(f.label)}
                    {f.compute && (
                      <span className="apps-calc" title={`= ${f.compute}`} aria-label={t('Calculated', 'محسوب')}>
                        <Icon name="sigma" size={12} />
                      </span>
                    )}
                    {f.rollup && (
                      <span className="apps-calc" title={`${f.rollup.agg}(${f.rollup.entity}${f.rollup.field ? `.${f.rollup.field}` : ''})`} aria-label={t('Summary of linked records', 'ملخّص السجلات المرتبطة')}>
                        <Icon name="sigma" size={12} />
                      </span>
                    )}
                  </dt>
                  <dd>
                    <FieldValue f={f} v={r.data[f.id]} refTitle={d.refs[f.id]?.title} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {longs.map((f) => {
            const v = r.data[f.id];
            const act = d.actions.find((a) => a.draftField === f.id);
            if (!v && !/draft|letter|reply/.test(f.id)) return null;
            return (
              <section key={f.id} className={cx('card apps-doc', !v && 'empty')}>
                <div className="card-head">
                  <Icon name={/letter|reply|draft/.test(f.id) ? 'file-pen-line' : 'align-left'} size={16} />
                  <h3 className="grow">{tx(f.label)}</h3>
                  {v && <CopyButton icon text={String(v)} />}
                </div>
                {v ? (
                  <div className="apps-doc-body" {...textLang(String(v), lang === 'ar' ? 'rtl' : 'ltr')}>
                    {String(v)}
                  </div>
                ) : (
                  <p className="small muted apps-doc-empty">{t('Nothing drafted yet. Ask Sullam to draft it, or a workflow will when it applies.', 'لم تُصَغ بعد. اطلب من سُلّم صياغتها، أو سيصوغها سير العمل عند انطباقه.')}</p>
                )}
                {v && act && d.canWrite && (
                  <div className="card-foot">
                    <span className="tiny muted grow">{t(RISK_TEXT[act.risk]?.en || '', RISK_TEXT[act.risk]?.ar)}</span>
                    <button className="btn sm primary" onClick={() => runAction(d, act, t, tx, () => s.reload(true))}>
                      <Icon name="send" />
                      {tx(act.title)}
                    </button>
                  </div>
                )}
              </section>
            );
          })}

          {d.outbox.length > 0 && (
            <section className="card">
              <div className="card-head">
                <Icon name="mail" size={16} />
                <h3 className="grow">{t('Messages', 'الرسائل')}</h3>
                <span className="tiny muted">{d.outbox.length}</span>
              </div>
              <ul className="apps-msgs">
                {d.outbox.map((o) => (
                  <Message key={o.id} o={o} recordId={d.record.id} reload={() => s.reload(true)} />
                ))}
              </ul>
            </section>
          )}

          <Notes d={d} reload={() => s.reload(true)} />
        </div>

        <aside className="apps-rec-side">
          <Documents d={d} />
          <Runs d={d} />
          <Systems d={d} />
          <Jobs d={d} />
          <Related d={d} />
          <Timeline d={d} />
        </aside>
      </div>
    </div>
  );
}
