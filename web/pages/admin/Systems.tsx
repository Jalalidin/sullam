// Settings → Connected systems: the outside systems this installation talks to (a ledger, a payment
// gateway, a portal). Each one is simulated until an admin switches it to live on the server, and
// every call is logged. A test call shows exactly what the system answered.
import { errorText } from '../../lib/errors.ts';
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Badge, Empty, ErrorNote, Field, Icon, Loading, RelTime, Spinner, Switch, cx, toastError } from '../../ui/index.tsx';
import { Modal, confirmDialog, toast } from '../../ui/overlays.tsx';
import { Link } from '../../lib/router.tsx';
import { CLASS_TEXT, CardHead, Callout, CodeLine, Head, SecretInput, useLive, type Bi2 } from './shared.tsx';
import type { DataClass } from '../../lib/types.ts';

type Risk = 'read' | 'write' | 'external';
/** Why an operation has its risk: its HTTP method, words in its name, the description, or an administrator. */
type RiskFrom = 'method' | 'words' | 'file' | 'admin';
interface Op {
  id: string;
  name: Bi2;
  description: Bi2 | null;
  risk: Risk;
  riskFrom: RiskFrom | null;
  /** A looser risk the description (fetched from a link) gave it; it counts once an administrator accepts it. */
  riskSuggested: Risk | null;
  agent: boolean;
  tool: string | null;
  input: { module: string; entity: string; label: Bi2 } | null;
  method: string;
  scenarios: Bi2[];
  /** Extra values the call reads ({{input.x}}); the Test form asks for each. */
  inputs: { id: string; hint: string | null }[];
}
interface Inbound {
  id: string;
  name: Bi2;
  description: Bi2 | null;
  action: 'create' | 'update' | 'upsert';
  target: { module: string; entity: string; label: Bi2 };
  path: string;
}
interface System {
  id: string;
  name: Bi2;
  description: Bi2 | null;
  kind: string;
  icon: string;
  mode: 'simulate' | 'live';
  /** The most sensitive material a live call may send. */
  maxClass?: DataClass;
  host: string | null;
  egress: { ok: boolean; reason?: string } | null;
  secret: { name: string | null; set: boolean; typed?: boolean } | null;
  /** 'user' = an administrator connected it here from its API description; 'pack' = part of the installation. */
  source: 'pack' | 'user';
  /** "May only read": every operation that changes stays off. */
  readOnly?: boolean;
  specUrl: string | null;
  addedAt: string | null;
  wrapped: boolean;
  counts: { calls: number; ok: number; last: string | null };
  operations: Op[];
  inbound: Inbound[];
  inboundKey: { name: string | null; set: boolean } | null;
  recent: { id: string; at: string; operation: Bi2; inbound: boolean; ok: boolean; ms: number; error: string | null; record: string | null; byName: Bi2 }[];
}
interface Result {
  ok: boolean;
  mode: string;
  ms: number;
  response: any;
  saved: string[];
  record: { id: string; title: string } | null;
  error?: string;
  scenario?: Bi2;
}

const RISK: Record<Risk, { en: string; ar: string; tone: 'info' | 'attention' | 'danger'; icon: string }> = {
  read: { en: 'Reads', ar: 'قراءة', tone: 'info', icon: 'eye' },
  write: { en: 'Changes data', ar: 'يغيّر البيانات', tone: 'attention', icon: 'pencil-line' },
  external: { en: 'Reaches people outside', ar: 'يصل إلى جهات خارجية', tone: 'danger', icon: 'send' },
};

const RISKS: Risk[] = ['read', 'write', 'external'];
/** Why an operation is taken to do what it does, in a few words. */
function whyText(from: RiskFrom, method: string): { en: string; ar: string } {
  if (from === 'words') return { en: 'Its name says it changes something', ar: 'يدل اسمها على أنها تغيّر شيئًا' };
  if (from === 'file') return { en: 'Set in the description', ar: 'محدّد في الوصف' };
  if (from === 'admin') return { en: 'Set by an administrator', ar: 'حدّده مسؤول' };
  return method === 'GET' ? { en: 'A GET, so it reads', ar: 'طلب GET، لذا فهو قراءة' } : { en: `A ${method}, so it counts as a change`, ar: `طلب ${method}، لذا يُعدّ تغييرًا` };
}

/**
 * What an operation of a system connected from its API description is taken to do, why, and the
 * administrator's choice. A suggestion from the description counts only once it is accepted here.
 */
function RiskPick({ name, method, risk, from, suggested, disabled, onChange }: { name: string; method: string; risk: Risk; from: RiskFrom | null; suggested: Risk | null; disabled?: boolean; onChange: (r: Risk) => void }) {
  const { t } = useI18n();
  const why = from ? whyText(from, method) : null;
  return (
    <div className="col gap-2">
      <div className="row wrap gap-4">
        <select className="select admin-select" value={risk} onChange={(e) => onChange(e.target.value as Risk)} disabled={disabled} aria-label={t(`What ${name} does`, `ما تفعله ${name}`)}>
          {RISKS.map((r) => (
            <option key={r} value={r}>
              {t(RISK[r].en, RISK[r].ar)}
            </option>
          ))}
        </select>
        {why && <span className="tiny muted">{t(why.en, why.ar)}</span>}
      </div>
      {suggested && (
        <div className="row wrap gap-4 tiny">
          <span className="muted">{t(`The description says it ${suggested === 'read' ? 'only reads' : 'does more'}. It counts as a change until you accept that.`, `يقول الوصف إنها ${suggested === 'read' ? 'تقرأ فقط' : 'تفعل أكثر'}. تُعدّ تغييرًا إلى أن تقبل ذلك.`)}</span>
          <button type="button" className="btn sm ghost" onClick={() => onChange(suggested)} disabled={disabled}>
            <Icon name="check" />
            {t(`Accept: ${RISK[suggested].en}`, `قبول: ${RISK[suggested].ar}`)}
          </button>
        </div>
      )}
    </div>
  );
}

function OpRow({ sys, op, onDone }: { sys: System; op: Op; onDone: () => void }) {
  const { t, tx, num } = useI18n();
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState('');
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const blocked = sys.mode === 'live' && op.risk !== 'read';
  const asks = !!op.input || op.inputs.length > 0;
  const run = async () => {
    setBusy(true);
    setRes(null);
    try {
      setRes(await api<Result>(`connectors/${sys.id}/${op.id}/test`, { method: 'POST', body: { record: ref.trim() || null, input: Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])) } }));
    } catch (e) {
      setRes({ ok: false, mode: sys.mode, ms: 0, response: null, saved: [], record: null, error: errorText(e) });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  const [saving, setSaving] = useState(false);
  const change = async (body: Record<string, unknown>) => {
    setSaving(true);
    try {
      await api(`connectors/${sys.id}`, { method: 'PATCH', body });
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
      onDone();
    }
  };
  const allow = (on: boolean) => change({ agent: { [op.id]: on } });
  // "May only read": an operation that changes stays off until that is lifted or the operation is marked as reading.
  const held = !!sys.readOnly && op.risk !== 'read';
  const r = RISK[op.risk];
  return (
    <div className="sys-op">
      <div className="sys-op-main">
        <div className="grow">
          <div className="row wrap gap-4">
            <b className="small">{tx(op.name)}</b>
            {sys.source !== 'user' && (
              <Badge tone={r.tone}>
                <Icon name={r.icon} size={11} />
                {t(r.en, r.ar)}
              </Badge>
            )}
            {op.agent && sys.source !== 'user' && (
              <Badge tone="accent" title={op.tool || undefined}>
                <Icon name="sparkles" size={11} />
                {t('Sullam can use', 'متاح لسُلّم')}
              </Badge>
            )}
            {sys.source === 'user' && <span className="tiny muted mono" dir="ltr">{op.method}</span>}
          </div>
          {op.description && <div className="tiny muted admin-mt4">{tx(op.description)}</div>}
          {sys.source === 'user' && (
            <div className="admin-mt4">
              <RiskPick name={tx(op.name)} method={op.method} risk={op.risk} from={op.riskFrom} suggested={op.riskSuggested} disabled={saving} onChange={(to) => change({ risk: { [op.id]: to } })} />
            </div>
          )}
          {op.input && <div className="tiny muted">{t('About a', 'يخص')} {tx(op.input.label).toLowerCase()}</div>}
          {op.scenarios.length > 0 && (
            <div className="tiny muted">
              {t('Simulated answers:', 'إجابات المحاكاة:')} {op.scenarios.map((x) => tx(x)).join(' · ')}
            </div>
          )}
        </div>
        {sys.source === 'user' && (
          <label className="sys-allow" title={op.tool || undefined}>
            <span className="tiny muted">{t('Sullam can use', 'متاح لسُلّم')}</span>
            <Switch on={op.agent} onChange={allow} disabled={saving || held} label={t(`Sullam can use ${tx(op.name)}`, `متاح لسُلّم: ${tx(op.name)}`)} />
          </label>
        )}
        {!blocked && (
          <button className="btn icon sm ghost" onClick={() => (asks ? setOpen((o) => !o) : run())} disabled={busy} title={t('Test this operation', 'اختبار هذه العملية')} aria-label={t('Test this operation', 'اختبار هذه العملية')}>
            {busy ? <Spinner /> : <Icon name="play" />}
          </button>
        )}
      </div>
      {open && asks && (
        <form
          className="row wrap gap-4 sys-op-form rise"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          {op.input && <input className="input" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t(`Reference of the ${tx(op.input.label).toLowerCase()}`, `مرجع ${tx(op.input.label)}`)} aria-label={t(`Reference of the ${tx(op.input.label).toLowerCase()}`, `مرجع ${tx(op.input.label)}`)} dir="ltr" autoFocus />}
          {op.inputs.map((k, i) => (
            <input key={k.id} className="input mono" value={vals[k.id] || ''} onChange={(e) => setVals((v) => ({ ...v, [k.id]: e.target.value }))} placeholder={k.id} title={k.hint || undefined} aria-label={k.hint || k.id} dir="ltr" autoFocus={!op.input && i === 0} />
          ))}
          <button className="btn sm primary" disabled={busy || (!!op.input && !ref.trim())}>
            {busy ? <Spinner /> : <Icon name="play" />}
            {t('Run', 'تشغيل')}
          </button>
        </form>
      )}
      {res && (
        <div className={cx('admin-test', res.ok ? 'ok' : 'bad')} role="status">
          <Icon name={res.ok ? 'circle-check' : 'circle-x'} />
          <div className="grow">
            <b>
              {res.ok ? t('Answered', 'أجاب') : t('Failed', 'فشل')}
              {res.ok && ` · ${num(res.ms)} ${t('ms', 'ملّي ثانية')}`}
              {res.mode === 'simulate' && ` · ${t('simulated', 'محاكاة')}`}
              {res.scenario && ` · ${tx(res.scenario)}`}
            </b>
            {res.error && <div className="admin-mt4 wrap-any" title={res.error}>{errorText(res.error)}</div>}
            {res.record && res.saved.length > 0 && (
              <div className="tiny admin-mt4">
                {t('Saved on', 'حُفظ في')} {res.record.title}: <span className="mono">{res.saved.join(', ')}</span>
              </div>
            )}
            {res.ok && res.response != null && (
              <pre className="sys-json" dir="ltr">
                {JSON.stringify(res.response, null, 2).slice(0, 1800)}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface InResult {
  ok: boolean;
  action: 'created' | 'updated' | null;
  record: { id: string; title: string } | null;
  saved: string[];
  error?: string;
}
const ACTION_TEXT = {
  create: { en: 'Adds a record to', ar: 'يضيف سجلًا إلى' },
  update: { en: 'Updates a record in', ar: 'يحدّث سجلًا في' },
  upsert: { en: 'Adds or updates a record in', ar: 'يضيف أو يحدّث سجلًا في' },
};

/** A message the system sends in. Test sends its sample (editable) as if the system had sent it. */
function InRow({ sys, m, onDone }: { sys: System; m: Inbound; onDone: () => void }) {
  const { t, tx } = useI18n();
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<InResult | null>(null);
  const open = async () => {
    if (text != null) return setText(null);
    try {
      const r = await api<{ sample: any }>(`connectors/${sys.id}/inbound/${m.id}/sample`);
      setText(JSON.stringify(r.sample, null, 2));
      setRes(null);
    } catch (e) {
      setRes({ ok: false, action: null, record: null, saved: [], error: errorText(e) });
    }
  };
  const send = async () => {
    let payload: any;
    try {
      payload = JSON.parse(text || '{}');
    } catch {
      setRes({ ok: false, action: null, record: null, saved: [], error: t('The message is not valid JSON.', 'الرسالة ليست JSON صالحًا.') });
      return;
    }
    setBusy(true);
    try {
      setRes(await api<InResult>(`connectors/${sys.id}/inbound/${m.id}/test`, { method: 'POST', body: { payload } }));
    } catch (e) {
      setRes({ ok: false, action: null, record: null, saved: [], error: errorText(e) });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <div className="sys-op">
      <div className="sys-op-main">
        <div className="grow">
          <div className="row wrap gap-4">
            <Icon name="arrow-down-left" size={14} />
            <b className="small">{tx(m.name)}</b>
            <Badge tone="info">{t('Comes in', 'وارد')}</Badge>
          </div>
          {m.description && <div className="tiny muted admin-mt4">{tx(m.description)}</div>}
          <div className="tiny muted">
            {t(ACTION_TEXT[m.action].en, ACTION_TEXT[m.action].ar)} {tx(m.target.label).toLowerCase()} · <span className="mono" dir="ltr">POST {m.path}</span>
          </div>
        </div>
        <button className="btn sm" onClick={open} aria-expanded={text != null}>
          <Icon name="flask-conical" />
          {t('Send a test message', 'إرسال رسالة تجريبية')}
        </button>
      </div>
      {text != null && (
        <div className="col gap-4 sys-op-form rise">
          <textarea className="textarea mono sys-json-edit" rows={Math.min(14, text.split('\n').length + 1)} value={text} onChange={(e) => setText(e.target.value)} dir="ltr" spellCheck={false} aria-label={t('Message', 'الرسالة')} />
          <div className="row gap-4">
            <span className="tiny muted grow">{t('Sent as if it came from the system; recorded as a test in the Ledger.', 'تُرسل كأنها من النظام، وتُسجَّل في السجل الموثّق على أنها تجربة.')}</span>
            <button className="btn sm primary" onClick={send} disabled={busy}>
              {busy ? <Spinner /> : <Icon name="send" />}
              {t('Send', 'إرسال')}
            </button>
          </div>
        </div>
      )}
      {res && (
        <div className={cx('admin-test', res.ok ? 'ok' : 'bad')} role="status">
          <Icon name={res.ok ? 'circle-check' : 'circle-x'} />
          <div className="grow">
            <b>{res.ok ? (res.action === 'created' ? t('Record added', 'أُضيف السجل') : t('Record updated', 'حُدّث السجل')) : t('Refused', 'رُفضت')}</b>
            {res.error && <div className="admin-mt4 wrap-any" title={res.error}>{errorText(res.error)}</div>}
            {res.record && (
              <div className="tiny admin-mt4">
                <Link to={`/record/${res.record.id}`}>{res.record.title}</Link>
                {res.saved.length > 0 && <span className="mono muted"> · {res.saved.join(', ')}</span>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SystemCard({ s, reload }: { s: System; reload: () => void }) {
  const { t, tx, num } = useI18n();
  const live = s.mode === 'live';
  const mine = s.source === 'user';
  const disconnect = async () => {
    const ok = await confirmDialog({
      title: t(`Disconnect ${tx(s.name)}?`, `فصل ${tx(s.name)}؟`),
      body: t('Sullam stops using it at once, and scheduled tasks that rely on it will report that it is gone. The history of calls stays in the Ledger. Nothing changes in the system itself.', 'يتوقف سُلّم عن استخدامه فورًا، والمهام المجدولة التي تعتمد عليه ستُبلغ بأنه لم يعد متاحًا. يبقى سجل الاستدعاءات في السجل الموثّق، ولا يتغير شيء في النظام نفسه.'),
      confirm: t('Disconnect', 'فصل'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`connectors/${s.id}`, { method: 'DELETE' });
      toast(t(`${tx(s.name)} disconnected`, `فُصل ${tx(s.name)}`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
    reload();
  };
  // "May only read": every operation that changes is turned off, and none can be turned on until it is lifted.
  const readOnly = async (on: boolean) => {
    try {
      await api(`connectors/${s.id}`, { method: 'PATCH', body: { readOnly: on } });
      toast(on ? t(`${tx(s.name)} may only read now`, `${tx(s.name)} يقرأ فقط الآن`) : t(`${tx(s.name)} may change things again. Turn on what Sullam may use.`, `يمكن لـ${tx(s.name)} أن يغيّر الأشياء مجددًا. شغّل ما يمكن لسُلّم استخدامه.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
    reload();
  };
  // What a live call may send: work or a record above it stays in Sullam; above Internal, Sullam asks every time.
  const clear = async (to: DataClass) => {
    try {
      await api(`connectors/${s.id}/ceiling`, { method: 'PUT', body: { maxClass: to } });
      toast(t(`${tx(s.name)} is cleared for ${CLASS_TEXT[to].label.en} material`, `${tx(s.name)} مسموح له الآن بمواد «${CLASS_TEXT[to].label.ar}»`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
    reload();
  };
  return (
    <section className="card">
      <div className="card-body col">
        <CardHead
          icon={s.icon}
          tone={live ? 'ok' : 'accent'}
          title={
            <span className="row wrap gap-4">
              {tx(s.name)}
              <Badge tone={live ? 'ok' : 'info'}>
                <Icon name={live ? 'radio' : 'flask-conical'} size={11} />
                {live ? t('Live', 'فعلي') : t('Simulated', 'محاكاة')}
              </Badge>
            </span>
          }
          sub={s.description ? tx(s.description) : mine ? t('Connected from its API description.', 'رُبط من وصف واجهته البرمجية.') : undefined}
          extra={
            mine ? (
              <button className="btn sm ghost" onClick={disconnect}>
                <Icon name="unplug" />
                {t('Disconnect', 'فصل')}
              </button>
            ) : undefined
          }
        />
        <div className="sys-facts">
          <span>
            <Icon name="server" size={13} />
            {s.host ? <span className="mono" dir="ltr">{s.host}</span> : <span className="muted">{t('No address yet', 'لا يوجد عنوان بعد')}</span>}
          </span>
          {s.egress && !s.egress.ok && (
            <span className="warn">
              <Icon name="shield-alert" size={13} />
              {t('Outside the allowed network', 'خارج الشبكة المسموح بها')}
            </span>
          )}
          {s.secret && (
            <span className={cx(!s.secret.set && 'muted')}>
              <Icon name="key-round" size={13} />
              {s.secret.typed ? t('Key stored encrypted on this server', 'المفتاح محفوظ مشفّرًا على هذا الخادم') : s.secret.set ? t('Secret set on the server', 'السر مضبوط على الخادم') : t('Secret not set', 'السر غير مضبوط')}
              {s.secret.name && <span className="mono tiny" dir="ltr"> {s.secret.name}</span>}
            </span>
          )}
          <label className="row gap-4" title={t('The most sensitive material a live call may send. Work or a record above it is refused before anything is sent; in anything beyond everyday work, Sullam asks every time.', 'أكثر المواد حساسية التي يجوز أن يرسلها استدعاء فعلي. يُرفض العمل أو السجل الأعلى منها قبل إرسال أي شيء، وفي كل ما يتجاوز العمل اليومي يسأل سُلّم في كل مرة.')}>
            <Icon name="shield" size={13} />
            <span className="nowrap">{t('Cleared for', 'مسموح له بـ')}</span>
            <select className="select admin-select" value={s.maxClass || 'internal'} onChange={(e) => clear(e.target.value as DataClass)} aria-label={t('Cleared for', 'مسموح له بـ')}>
              {(['public', 'internal', 'confidential'] as DataClass[]).map((c) => (
                <option key={c} value={c}>
                  {tx(CLASS_TEXT[c].label)}
                </option>
              ))}
            </select>
          </label>
          <span>
            <Icon name="activity" size={13} />
            {t(`${num(s.counts.calls)} calls in 30 days`, `${num(s.counts.calls)} استدعاء خلال 30 يومًا`)}
            {s.counts.calls > s.counts.ok && <span className="warn"> · {t(`${num(s.counts.calls - s.counts.ok)} failed`, `${num(s.counts.calls - s.counts.ok)} فشل`)}</span>}
          </span>
        </div>
        {mine && (
          <label className="row gap-4 small">
            <Switch on={!!s.readOnly} onChange={readOnly} label={t('May only read', 'يقرأ فقط')} />
            <span className="grow">
              <b>{t('May only read', 'يقرأ فقط')}</b>
              <span className="tiny muted"> · {t('Every operation that changes stays off, and Sullam has no tool for it.', 'كل عملية تغيّر تبقى متوقفة، ولا يملك سُلّم أداة لها.')}</span>
            </span>
          </label>
        )}
        <div className="sys-ops">
          {s.operations.map((op) => (
            <OpRow key={op.id} sys={s} op={op} onDone={reload} />
          ))}
          {s.inbound.map((m) => (
            <InRow key={m.id} sys={s} m={m} onDone={reload} />
          ))}
        </div>
        {mine && (
          <details className="sys-recent">
            <summary className="small">
              <Icon name="panel-right-open" size={13} />
              {t(`Put Sullam inside ${tx(s.name)}`, `ضع سُلّم داخل ${tx(s.name)}`)}
            </summary>
            <div className="col gap-4 admin-mt4">
              <span className="tiny muted">
                {t(
                  'Add this line to the system’s pages. An “Ask Sullam” button appears there and opens a side panel that knows what the person has on screen. The server only allows the addresses listed in SULLAM_EMBED_ORIGINS, or under embedOrigins in the config file.',
                  'أضف هذا السطر إلى صفحات النظام، فيظهر زر «اسأل سُلّم» ويفتح لوحة جانبية تعرف ما يراه الشخص على الشاشة. لا يسمح الخادم إلا بالعناوين المذكورة في SULLAM_EMBED_ORIGINS أو تحت embedOrigins في ملف الإعدادات.',
                )}
              </span>
              <CodeLine text={`<script src="${location.origin}/embed.js" data-system="${tx(s.name).replace(/"/g, '')}" defer></script>`} />
            </div>
          </details>
        )}
        {s.inboundKey && s.mode === 'live' && !s.inboundKey.set && (
          <div className="tiny warn">
            <Icon name="key-round" size={13} /> {t('No key is set for incoming messages, so the system cannot send any yet.', 'لم يُضبط مفتاح للرسائل الواردة، فلا يستطيع النظام إرسال أي رسالة بعد.')}
            {s.inboundKey.name && <span className="mono" dir="ltr"> {s.inboundKey.name}</span>}
          </div>
        )}
        {s.recent.length > 0 && (
          <details className="sys-recent">
            <summary className="small">
              <Icon name="history" size={13} />
              {t('Recent calls', 'آخر الاستدعاءات')}
            </summary>
            <ul>
              {s.recent.map((c) => (
                <li key={c.id}>
                  <span className={cx('dot', c.ok ? 'ok' : 'danger')} />
                  <span className="grow ellipsis small">
                    {c.inbound && <Icon name="arrow-down-left" size={12} />} {tx(c.operation)} <span className="muted">· {tx(c.byName)}</span>
                    {c.error && <span className="warn" title={c.error}> · {errorText(c.error)}</span>}
                  </span>
                  <span className="tiny muted nowrap">{num(c.ms)} {t('ms', 'ملّي ثانية')}</span>
                  <RelTime at={c.at} className="tiny muted nowrap" />
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

interface Found {
  id: string;
  name: string;
  description: string | null;
  baseUrl: string | null;
  egress: { ok: boolean; reason?: string; host?: string } | null;
  auth: 'none' | 'bearer' | 'basic' | 'header';
  authHeader: string | null;
  wrapped: boolean;
  operations: { id: string; name: string; description: string | null; method: string; path: string; risk: Risk; riskFrom: RiskFrom | null; riskSuggested: Risk | null; tag: string | null; params: number }[];
  title: string;
  version: string | null;
  skipped: { method: string; path: string; reason: string }[];
  exists: 'pack' | 'user' | null;
  /** The connection this description would replace: one connected here under the same short name. */
  existing: { id: string; name: Bi2; baseUrl: string | null; key: boolean; moves: boolean } | null;
}
/** The scheme, host and port of an address; empty when it is not one. A stored key belongs to one of these. */
const addressOf = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return '';
  }
};

/** Connect a system the organisation already runs: give the address of its API description, look at what Sullam found, connect. */
function Connect({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t, tx, num } = useI18n();
  const [url, setUrl] = useState('');
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [name, setName] = useState('');
  const [base, setBase] = useState('');
  const [key, setKey] = useState('');
  const [allow, setAllow] = useState<Record<string, boolean>>({});
  // What the administrator set an operation to (accepting a suggestion is one of these), and "may only read".
  const [risk, setRisk] = useState<Record<string, Risk>>({});
  const [readOnly, setReadOnly] = useState(false);
  const [replace, setReplace] = useState(false);
  const source = () => (paste ? { text } : { url: url.trim() });
  const read = async () => {
    setBusy(true);
    setErr('');
    try {
      const f = await api<Found>('connectors/discover', { method: 'POST', body: source() });
      setFound(f);
      setName(f.name);
      setBase(f.baseUrl || '');
      setAllow(Object.fromEntries(f.operations.map((o) => [o.id, true])));
      setRisk({});
      setReadOnly(false);
      setReplace(false);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const connect = async () => {
    if (!found) return;
    setBusy(true);
    setErr('');
    try {
      await api('connectors', { method: 'POST', body: { ...source(), id: found.id, name: name.trim() || found.name, baseUrl: base.trim() || undefined, key: key.trim() || undefined, risk, readOnly, allow: found.operations.filter((o) => usable(o)).map((o) => o.id), ...(found.existing ? { replace } : {}) } });
      toast(t(`${name || found.name} is connected`, `تم ربط ${name || found.name}`), { tone: 'ok' });
      onDone();
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const riskOf = (o: Found['operations'][number]) => risk[o.id] || o.risk;
  const usable = (o: Found['operations'][number]) => !!allow[o.id] && (!readOnly || riskOf(o) === 'read');
  const reads = found?.operations.filter((o) => riskOf(o) === 'read') || [];
  const writes = found?.operations.filter((o) => riskOf(o) !== 'read') || [];
  const on = found ? found.operations.filter(usable).length : 0;
  // Connecting again: the key on file is kept only while the address (scheme, host and port) stays the same.
  const was = found?.existing || null;
  const newBase = base.trim() || found?.baseUrl || '';
  const moves = !!was && addressOf(newBase) !== addressOf(was.baseUrl || '');
  const keyOnFile = !!was?.key && !moves;
  const needsKey = !!found && found.auth !== 'none' && !key.trim() && !keyOnFile;
  const group = (title: string, note: string, ops: Found['operations']) =>
    ops.length > 0 && (
      <div className="col gap-4">
        <div className="row gap-4">
          <b className="small grow">
            {title} <span className="muted">· {num(ops.length)}</span>
          </b>
          <button type="button" className="btn sm ghost" onClick={() => setAllow((a) => ({ ...a, ...Object.fromEntries(ops.map((o) => [o.id, !ops.every((x) => a[x.id])])) }))}>
            {ops.every((o) => allow[o.id]) ? t('Allow none', 'لا شيء') : t('Allow all', 'السماح للكل')}
          </button>
        </div>
        <div className="tiny muted">{note}</div>
        <div className="sys-ops sys-found">
          {ops.map((o) => (
            <div key={o.id} className="sys-op sys-pick">
              <div className="grow col gap-2">
                <b className="small">{o.name}</b>
                <div className="tiny muted mono ellipsis" dir="ltr">
                  {o.method} {o.path}
                </div>
                <RiskPick name={o.name} method={o.method} risk={riskOf(o)} from={risk[o.id] ? 'admin' : o.riskFrom} suggested={risk[o.id] ? null : o.riskSuggested} onChange={(to) => setRisk((r) => ({ ...r, [o.id]: to }))} />
              </div>
              <Switch on={usable(o)} onChange={(v) => setAllow((a) => ({ ...a, [o.id]: v }))} disabled={readOnly && riskOf(o) !== 'read'} label={t(`Sullam can use ${o.name}`, `متاح لسُلّم: ${o.name}`)} />
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <Modal
      open
      wide
      onClose={onClose}
      icon={<Icon name="plug-zap" size={18} />}
      title={found ? t(`Connect ${name || found.name}`, `ربط ${name || found.name}`) : t('Connect a system', 'ربط نظام')}
      footer={
        found ? (
          <>
            <button className="btn" onClick={() => setFound(null)} disabled={busy}>
              {t('Back', 'رجوع')}
            </button>
            <button className="btn primary" onClick={connect} disabled={busy || !on || needsKey || found.exists === 'pack' || (!!was && !replace)}>
              {busy ? <Spinner /> : <Icon name="plug-zap" />}
              {t(`Connect with ${num(on)} ${on === 1 ? 'operation' : 'operations'}`, `ربط مع ${num(on)} عملية`)}
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              {t('Cancel', 'إلغاء')}
            </button>
            <button className="btn primary" onClick={read} disabled={busy || (paste ? !text.trim() : !url.trim())}>
              {busy ? <Spinner /> : <Icon name="scan-search" />}
              {t('Read the description', 'قراءة الوصف')}
            </button>
          </>
        )
      }
    >
      {!found ? (
        <>
          <p className="small m-0">
            {t(
              'Most systems publish a description of their API (OpenAPI, also called Swagger). Give its address and Sullam turns each operation into something it can do for people, under the same permissions, approvals and Ledger as everything else.',
              'تنشر معظم الأنظمة وصفًا لواجهتها البرمجية (OpenAPI أو Swagger). أدخل عنوانه فيحوّل سُلّم كل عملية إلى شيء يستطيع فعله للناس، ضمن الصلاحيات والموافقات والسجل الموثّق نفسها.',
            )}
          </p>
          {paste ? (
            <Field label={t('The API description', 'وصف الواجهة البرمجية')} hint={t('JSON or YAML.', 'JSON أو YAML.')}>
              <textarea className="textarea mono sys-json-edit" rows={10} value={text} onChange={(e) => setText(e.target.value)} dir="ltr" spellCheck={false} autoFocus />
            </Field>
          ) : (
            <Field label={t('Address of the API description', 'عنوان وصف الواجهة البرمجية')} hint={t('For example https://leasing.example.com/api/openapi.json', 'مثل ‎https://leasing.example.com/api/openapi.json')}>
              <input
                className="input mono"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && url.trim() && !busy && read()}
                placeholder="https://"
                dir="ltr"
                spellCheck={false}
                autoFocus
              />
            </Field>
          )}
          <button type="button" className="btn sm ghost self-start" onClick={() => setPaste((p) => !p)}>
            <Icon name={paste ? 'link' : 'clipboard-paste'} />
            {paste ? t('Give its address instead', 'أدخل العنوان بدلًا من ذلك') : t('Paste the description instead', 'ألصق الوصف بدلًا من ذلك')}
          </button>
        </>
      ) : (
        <>
          <div className="sys-found-head">
            <Field label={t('Name people will see', 'الاسم الذي يراه الناس')}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('Where the system is', 'عنوان النظام')}>
              <input className="input mono" value={base} onChange={(e) => setBase(e.target.value)} dir="ltr" spellCheck={false} />
            </Field>
          </div>
          <div className="sys-facts">
            <span>
              <Icon name="file-check-2" size={13} />
              {t(`Read ${num(found.operations.length)} operations from “${found.title}”`, `قُرئت ${num(found.operations.length)} عملية من «${found.title}»`)}
              {found.version && <span className="muted"> · {found.version}</span>}
            </span>
            {found.wrapped && (
              <span>
                <Icon name="package-open" size={13} />
                {t('Answers come wrapped; refusals are read as refusals', 'الإجابات مغلّفة، ويُقرأ الرفض على أنه رفض')}
              </span>
            )}
            {found.egress && !found.egress.ok && (
              <span className="warn">
                <Icon name="shield-alert" size={13} />
                {t('Outside the allowed network', 'خارج الشبكة المسموح بها')}
              </span>
            )}
          </div>
          {found.exists === 'pack' && <Callout tone="danger" icon="circle-alert">{t('A system with this short name is already part of this installation. Change the name above and read the description again.', 'يوجد نظام بهذا الاسم المختصر ضمن هذا التثبيت. غيّر الاسم أعلاه واقرأ الوصف مرة أخرى.')}</Callout>}
          {was && (
            <>
              <Callout tone="attention" icon="refresh-cw" title={t(`“${tx(was.name)}” is already connected`, `«${tx(was.name)}» مرتبط من قبل`)}>
                {t('Connecting again replaces its operations with what this description says.', 'إعادة الربط تستبدل عملياته بما يقوله هذا الوصف.')}
                <div className="sys-move">
                  <div>
                    <span className="tiny muted">{t('Address now', 'العنوان الآن')}</span>
                    <span className="mono wrap-any" dir="ltr">
                      {was.baseUrl || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="tiny muted">{moves ? t('New address', 'العنوان الجديد') : t('Address after (the same)', 'العنوان بعد الربط (نفسه)')}</span>
                    <span className="mono wrap-any" dir="ltr">
                      {newBase || '—'}
                    </span>
                  </div>
                </div>
                {moves && found.auth !== 'none' && was.key && (
                  <div className="admin-mt4">{t('The address changes, so type the key for the new address. The key stored here is only used for the address it was typed for.', 'العنوان يتغيّر، فأدخل مفتاح العنوان الجديد. المفتاح المحفوظ هنا لا يُستخدم إلا للعنوان الذي أُدخل من أجله.')}</div>
                )}
              </Callout>
              <label className="agt-confirm">
                <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                <span>
                  <b>{t(`Replace “${tx(was.name)}”.`, `استبدال «${tx(was.name)}».`)}</b>{' '}
                  {moves ? t('I confirm it is the same system at a new address.', 'أؤكد أنه النظام نفسه على عنوان جديد.') : t('I confirm it is the same system.', 'أؤكد أنه النظام نفسه.')}
                </span>
              </label>
            </>
          )}
          {found.auth !== 'none' && (
            <Field
              label={found.auth === 'header' ? t(`Key (sent as ${found.authHeader || 'a header'})`, `المفتاح (يُرسل في ${found.authHeader || 'ترويسة'})`) : t('Key for this server to use', 'المفتاح الذي يستخدمه هذا الخادم')}
              hint={t('Stored encrypted on this server. It is never shown again and never given to a model.', 'يُحفظ مشفّرًا على هذا الخادم، ولا يُعرض مرة أخرى ولا يُعطى لأي نموذج.')}
            >
              <SecretInput label={t('Key', 'المفتاح')} value={key} onChange={setKey} hint={keyOnFile ? t('key on file', 'المفتاح محفوظ') : undefined} />
            </Field>
          )}
          <label className="row gap-4 small">
            <Switch on={readOnly} onChange={setReadOnly} label={t('May only read', 'يقرأ فقط')} />
            <span className="grow">
              <b>{t('May only read', 'يقرأ فقط')}</b>
              <span className="tiny muted"> · {t('Every operation that changes stays off, and Sullam has no tool for it. You can lift this later.', 'كل عملية تغيّر تبقى متوقفة، ولا يملك سُلّم أداة لها. يمكنك رفع ذلك لاحقًا.')}</span>
            </span>
          </label>
          {group(t('Sullam can read', 'يستطيع سُلّم أن يقرأ'), t('Used to answer questions. Nothing in the system changes.', 'تُستخدم للإجابة عن الأسئلة، ولا يتغير شيء في النظام.'), reads)}
          {group(
            t('Sullam can prepare changes', 'يستطيع سُلّم أن يجهّز تغييرات'),
            t('Each change waits for a person’s approval until that kind of work has earned more trust, and is written to the Ledger under their name.', 'كل تغيير ينتظر موافقة شخص إلى أن يكسب هذا النوع من العمل ثقة أكبر، ويُكتب في السجل الموثّق باسمه.'),
            writes,
          )}
          {found.skipped.length > 0 && (
            <details className="sys-recent">
              <summary className="small">
                <Icon name="circle-slash" size={13} />
                {t(`${num(found.skipped.length)} left out`, `استُبعدت ${num(found.skipped.length)}`)}
              </summary>
              <ul>
                {found.skipped.slice(0, 30).map((x) => (
                  <li key={`${x.method} ${x.path}`} className="small">
                    <span className="mono" dir="ltr">
                      {x.method.toUpperCase()} {x.path}
                    </span>
                    <span className="muted">· {x.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {err && <ErrorNote error={err} />}
    </Modal>
  );
}

export function Systems() {
  const { t, num } = useI18n();
  const v = useApi<{ connectors: System[]; live: number; mcp?: { url: string; tools: number } }>('connectors');
  useLive(['connectors.changed'], () => v.reload(true));
  const list = v.data?.connectors || [];
  const [adding, setAdding] = useState(false);
  return (
    <div className="admin-stack">
      <Head
        id="systems"
        actions={
          <button className="btn primary" onClick={() => setAdding(true)}>
            <Icon name="plug-zap" />
            {t('Connect a system', 'ربط نظام')}
          </button>
        }
      />
      {adding && <Connect onClose={() => setAdding(false)} onDone={() => v.reload(true)} />}
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      <Callout tone="info" icon="cable">
        {t(
          'Sullam reaches a system only through the operations you allow here, and every call is written to the ledger with who made it.',
          'لا يصل سُلّم إلى أي نظام إلا عبر العمليات التي تسمح بها هنا، ويُسجَّل كل استدعاء في السجل مع من قام به.',
        )}
      </Callout>
      {v.data?.mcp && list.length > 0 && (
        <section className="card">
          <div className="card-body col">
            <CardHead
              icon="waypoints"
              tone="accent"
              title={t('Also available to other AI tools', 'متاحة أيضًا لأدوات الذكاء الاصطناعي الأخرى')}
              sub={t(
                `Every operation switched on below is also an MCP tool (${num(v.data.mcp.tools)} now). Any assistant that speaks MCP can use these systems through Sullam, with the same approvals, limits and Ledger entries.`,
                `كل عملية مفعّلة أدناه هي أيضًا أداة MCP (${num(v.data.mcp.tools)} الآن). أي مساعد يدعم MCP يستطيع استخدام هذه الأنظمة عبر سُلّم، بالموافقات والحدود نفسها وبقيود السجل الموثّق نفسها.`,
              )}
              extra={
                <a className="btn sm ghost" href="#/settings/integrations">
                  <Icon name="key-round" />
                  {t('Tokens and access', 'الرموز والصلاحيات')}
                </a>
              }
            />
            <CodeLine label="MCP" text={v.data.mcp.url} />
          </div>
        </section>
      )}
      {!v.data ? !v.error && <Loading /> : list.length ? list.map((s) => <SystemCard key={s.id} s={s} reload={() => v.reload(true)} />) : <Empty icon="cable" title={t('No connected systems yet', 'لا توجد أنظمة مرتبطة بعد')} />}
    </div>
  );
}
