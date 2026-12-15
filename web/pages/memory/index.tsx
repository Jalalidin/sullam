// Memory area (/memory): what Sullam keeps between conversations, where each line came from, and
// the reviews that tidy it. Everything here can be read, changed or removed by the person it is about.
import { errorText } from '../../lib/errors.ts';
import './memory.css';
import { useEffect, useMemo, useState } from 'react';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { navigate } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Badge, Cls, Empty, ErrorNote, Field, Icon, Modal, PageHead, RelTime, Seg, Spinner, Switch, confirmDialog, cx, tabArrows, toast, toastError } from '../../ui/index.tsx';
import { ClassPick } from '../../ui/class-pick.tsx';
import type { DataClass } from '../../lib/types.ts';

type Kind = 'preference' | 'fact' | 'instruction' | 'insight' | 'note';
type Scope = 'personal' | 'shared';
interface Note {
  id: string;
  scope: Scope;
  kind: Kind;
  text: string;
  source: 'person' | 'agent' | 'dream';
  quote: string | null;
  pinned: boolean;
  thread: { id: string; title: string } | null;
  created_at: string;
  updated_at: string;
  /** The agent whose own note this is; none for what is known about the person. */
  agent?: { id: string; name: string } | null;
  /** The agent that proposed a note that is waiting. */
  proposedBy?: string | null;
  status?: 'active' | 'pending' | 'retired';
  /** What this note replaced, when a fact changed. */
  replaces?: string | null;
  /** The sensitive kinds it is about, kept because the person turned them on (issue 72). */
  special?: SpecialKind[];
  /** Read only in work at this class or above: the class of the work it came from, or the one the person gave it. */
  dataClass?: DataClass;
}
interface Src {
  threadId: string;
  title: string;
  quote: string;
  at: string;
}
interface Change {
  op: 'merge' | 'replace' | 'add' | 'retire';
  text?: string;
  kind?: Kind;
  reason: string;
  source?: Src;
  before?: string[];
  /** Waits for the person to tick it: pinned (a pinned note or an instruction), unproven (a retire without their words). */
  hold?: 'pinned' | 'unproven';
}
interface Review {
  id: string;
  status: 'running' | 'review' | 'nothing' | 'applied' | 'discarded' | 'undone' | 'failed';
  trigger: 'manual' | 'nightly';
  instructions: string | null;
  /** above: conversations and notes left out because no model allowed for this person may read their class. */
  read: { threads: number; messages: number; notes: number; above?: number } | null;
  changes: Change[];
  applied: number[] | null;
  summary: string | null;
  error: string | null;
  created_at: string;
  ended_at: string | null;
}
type ReviewMode = 'review' | 'auto' | 'off';
/** Kinds memory keeps only when the person turns them on (server/memory/special.ts). */
type SpecialKind = 'health' | 'belief' | 'ethnicity' | 'politics' | 'sexuality' | 'biometric';
const SPECIAL: Record<SpecialKind, { en: string; ar: string }> = {
  health: { en: 'Health', ar: 'الحالة الصحية' },
  belief: { en: 'Religion or belief', ar: 'الدين أو المعتقد' },
  ethnicity: { en: 'Ethnic origin', ar: 'الأصل العرقي' },
  politics: { en: 'Political views or union membership', ar: 'الآراء السياسية أو العضوية النقابية' },
  sexuality: { en: 'Sexual orientation or sex life', ar: 'التوجه الجنسي أو الحياة الجنسية' },
  biometric: { en: 'Biometric or genetic data', ar: 'البيانات الحيوية أو الوراثية' },
};
const SPECIAL_KINDS = Object.keys(SPECIAL) as SpecialKind[];
interface Resp {
  prefs: { enabled: boolean; dream: ReviewMode; special?: SpecialKind[] };
  brief: string;
  notes: Note[];
  agents?: { id: string; name: string; isDefault: boolean }[];
  agentNotes?: Note[];
  pending?: Note[];
  recent?: Note[];
  shared: { brief: string; notes: Note[]; canEdit: boolean } | null;
  open: Review | null;
  dreams: Review[];
  limits: { note: number; brief: number; notes: number };
}

const KIND: Record<Kind, { icon: string; en: string; ar: string }> = {
  preference: { icon: 'heart', en: 'Preference', ar: 'تفضيل' },
  fact: { icon: 'bookmark', en: 'Fact', ar: 'معلومة' },
  instruction: { icon: 'list-checks', en: 'Instruction', ar: 'تعليمات' },
  insight: { icon: 'lightbulb', en: 'Insight', ar: 'استنتاج' },
  note: { icon: 'sticky-note', en: 'Note', ar: 'ملاحظة' },
};
const OP: Record<Change['op'], { icon: string; tone: 'accent' | 'info' | 'ok' | 'mono'; en: string; ar: string }> = {
  add: { icon: 'plus', tone: 'ok', en: 'New', ar: 'جديد' },
  replace: { icon: 'refresh-cw', tone: 'info', en: 'Update', ar: 'تحديث' },
  merge: { icon: 'merge', tone: 'accent', en: 'Merge', ar: 'دمج' },
  retire: { icon: 'archive', tone: 'mono', en: 'Drop', ar: 'إسقاط' },
};
const PHASES = ['reading', 'comparing', 'writing'] as const;

function MemoryPage() {
  const { t, num } = useI18n();
  const { me } = useSession();
  const m = useApi<Resp>('memory');
  const [phase, setPhase] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [filter, setFilter] = useState<Kind | 'all'>('all');

  useEvents([`user:${me?.user?.id}`, 'memory'], (ev) => {
    if (ev.type === 'memory.changed') m.reload(true);
    if (ev.type !== 'memory.dream') return;
    setPhase(ev.data?.phase || null);
    m.reload(true);
    if (ev.data?.status === 'nothing') toast(t('Memory is already tidy. Nothing to change.', 'الذاكرة مرتّبة. لا شيء يحتاج إلى تغيير.'), { tone: 'ok' });
    if (ev.data?.status === 'failed') toast(t('The memory review did not finish. Nothing was changed.', 'لم تكتمل مراجعة الذاكرة. لم يتغيّر شيء.'), { tone: 'danger' });
  });

  const d = m.data;
  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast(done, { tone: 'ok' });
      await m.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const setEnabled = (enabled: boolean) =>
    call(
      () => api('memory/prefs', { method: 'PUT', body: { enabled } }),
      enabled ? t('Memory is on.', 'الذاكرة مفعّلة.') : t('Memory is paused. Nothing is read or added until you switch it back on.', 'الذاكرة متوقفة مؤقتًا. لا يُقرأ منها ولا يُضاف إليها حتى تعيد تفعيلها.'),
    );

  const setSpecial = (k: SpecialKind, on: boolean) => {
    const was = d?.prefs.special || [];
    const special = on ? [...was, k] : was.filter((x) => x !== k);
    return call(
      () => api('memory/prefs', { method: 'PUT', body: { special } }),
      on ? t('Notes about this are kept from now on, and marked.', 'تُحفظ الملاحظات عن ذلك من الآن، وتُعلَّم.') : t('Nothing new about this is kept. Notes already kept stay until you forget them.', 'لن يُحفظ شيء جديد عن ذلك، وتبقى الملاحظات المحفوظة حتى تحذفها.'),
    );
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: d?.notes.length || 0 };
    for (const n of d?.notes || []) c[n.kind] = (c[n.kind] || 0) + 1;
    return c;
  }, [d?.notes]);
  const shown = (d?.notes || []).filter((n) => filter === 'all' || n.kind === filter);
  const shownKinds = (['all', 'preference', 'fact', 'instruction', 'insight', 'note'] as const).filter((k) => k === 'all' || counts[k]);
  const busy = d?.open?.status === 'running';

  return (
    <div className="page mem-page">
      <PageHead
        title={t('Memory', 'الذاكرة')}
        sub={t('What Sullam keeps about you between conversations.', 'ما يحتفظ به سُلّم عنك بين المحادثات.')}
        actions={
          d && (
            <>
              <label className={cx('mem-toggle', d.prefs.enabled && 'on')}>
                <Switch on={d.prefs.enabled} onChange={setEnabled} label={t('Memory', 'الذاكرة')} />
                <span>{d.prefs.enabled ? t('On', 'مفعّلة') : t('Paused', 'متوقفة')}</span>
              </label>
              <button className="btn primary" onClick={() => setAsking(true)} disabled={!d.prefs.enabled || !!d.open}>
                {busy ? <Spinner /> : <Icon name="moon-star" />}
                {t('Review memory', 'مراجعة الذاكرة')}
              </button>
            </>
          )
        }
      />
      {m.error && <ErrorNote error={m.error} onRetry={() => m.reload()} />}
      {!d && !m.error && <div className="skeleton mem-skel" />}
      {d && (
        <div className="mem-grid">
          <div className="mem-main">
            {!d.prefs.enabled && (
              <div className="mem-paused">
                <Icon name="circle-pause" size={16} />
                <span>{t('Memory is paused. Sullam neither reads these notes nor adds to them. What is saved stays here until you remove it.', 'الذاكرة متوقفة مؤقتًا. لا يقرأ سُلّم هذه الملاحظات ولا يضيف إليها. يبقى المحفوظ هنا حتى تحذفه.')}</span>
              </div>
            )}
            {d.open && <ReviewCard key={d.open.id} review={d.open} phase={phase} onDone={() => m.reload(true)} />}
            {!!d.pending?.length && <ToReview notes={d.pending} onChanged={() => m.reload(true)} />}
            <Brief text={d.brief} limit={d.limits.brief} scope="personal" onSaved={() => m.reload(true)} />

            <div className="mem-sec">
              <h2>{t('What Sullam has learned', 'ما تعلّمه سُلّم')}</h2>
              <span className="mem-count">{num(d.notes.length)}</span>
              <span className="grow" />
              {d.notes.length > 3 && (
                <div className="mem-filter" role="tablist" onKeyDown={tabArrows(shownKinds, filter, setFilter)}>
                  {shownKinds.map((k) => (
                    <button key={k} role="tab" aria-selected={filter === k} tabIndex={filter === k ? 0 : -1} className={cx(filter === k && 'on')} onClick={() => setFilter(k)}>
                      {k === 'all' ? t('All', 'الكل') : t(KIND[k].en, KIND[k].ar)}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <AddNote scope="personal" limit={d.limits.note} empty={!d.notes.length} onAdded={() => m.reload(true)} />
            {!d.notes.length ? (
              <Empty icon="brain" title={t('Say “remember that …” in any conversation and it is kept here.', 'قل «تذكّر أنّ…» في أي محادثة وسيُحفظ هنا.')} />
            ) : (
              <ul className="mem-notes">
                {shown.map((n, i) => (
                  <NoteRow key={n.id} note={n} index={i} limit={d.limits.note} canEdit onChanged={() => m.reload(true)} />
                ))}
              </ul>
            )}

            {/* Each agent's own notebook: what it learned doing its job. No other agent reads it. */}
            {(d.agents || [])
              .map((a) => ({ a, notes: (d.agentNotes || []).filter((n) => n.agent?.id === a.id) }))
              .filter((x) => x.notes.length)
              .map(({ a, notes }) => (
                <div key={a.id}>
                  <div className="mem-sec">
                    <h2 dir="auto">{t(`${a.isDefault && a.name === 'Sullam' ? 'Sullam' : a.name}’s own notes`, `ملاحظات ${a.isDefault && a.name === 'Sullam' ? 'سُلّم' : a.name} الخاصة`)}</h2>
                    <span className="mem-count">{num(notes.length)}</span>
                    <span className="grow" />
                    <Badge tone="outline" icon="bot">
                      {t('Read by this assistant only', 'يقرؤها هذا المساعد وحده')}
                    </Badge>
                  </div>
                  <ul className="mem-notes">
                    {notes.map((n, i) => (
                      <NoteRow key={n.id} note={n} index={i} limit={d.limits.note} canEdit onChanged={() => m.reload(true)} />
                    ))}
                  </ul>
                </div>
              ))}
            {!!d.recent?.length && (
              <details className="mem-recent">
                <summary>
                  <Icon name="sparkles" size={14} />
                  {t(`Learned in the last two weeks (${num(d.recent.length)})`, `ما تعلّمه في الأسبوعين الأخيرين (${num(d.recent.length)})`)}
                </summary>
                <ul>
                  {d.recent.map((n) => (
                    <li key={n.id} dir="auto">
                      <span>{n.text}</span>
                      <span className="tiny muted">
                        {n.agent ? n.agent.name : n.source === 'dream' ? t('memory review', 'مراجعة الذاكرة') : t('about you', 'عنك')} · <RelTime at={n.created_at} />
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {d.shared && (d.shared.canEdit || d.shared.notes.length > 0 || d.shared.brief) && (
              <>
                <div className="mem-sec shared">
                  <h2>{t('Shared with everyone', 'مشتركة مع الجميع')}</h2>
                  <span className="mem-count">{num(d.shared.notes.length)}</span>
                  <span className="grow" />
                  <Badge tone="outline" icon="users-round">
                    {d.shared.canEdit ? t('You can edit', 'يمكنك التعديل') : t('Kept by an administrator', 'يديرها مسؤول')}
                  </Badge>
                </div>
                <p className="mem-lead small muted">{t('Sullam reads these in every person’s conversations: how the organisation works, its terms and its house rules.', 'يقرأها سُلّم في محادثات الجميع: طريقة عمل المؤسسة ومصطلحاتها وقواعدها.')}</p>
                {(d.shared.canEdit || d.shared.brief) && <Brief text={d.shared.brief} limit={d.limits.brief} scope="shared" readOnly={!d.shared.canEdit} onSaved={() => m.reload(true)} />}
                {d.shared.canEdit && <AddNote scope="shared" limit={d.limits.note} onAdded={() => m.reload(true)} />}
                {d.shared.notes.length > 0 && (
                  <ul className="mem-notes">
                    {d.shared.notes.map((n, i) => (
                      <NoteRow key={n.id} note={n} index={i} limit={d.limits.note} canEdit={d.shared!.canEdit} onChanged={() => m.reload(true)} />
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          <aside className="mem-side">
            <section className="mem-card plain">
              <h3>{t('How memory works', 'كيف تعمل الذاكرة')}</h3>
              <ul className="mem-how">
                <li>
                  <Icon name="notebook-pen" size={16} />
                  <span>
                    <b>{t('Saved when you ask', 'تُحفظ عندما تطلب')}</b>
                    {t('Say “remember that …” and it is kept, with a link back to the conversation.', 'قل «تذكّر أنّ…» فيُحفظ مع رابط إلى المحادثة.')}
                  </span>
                </li>
                <li>
                  <Icon name="moon-star" size={16} />
                  <span>
                    <b>{t('Tidied while you are away', 'تُرتَّب في غيابك')}</b>
                    {t('Sullam re-reads recent conversations, merges repeats and replaces what is out of date.', 'يعيد سُلّم قراءة المحادثات الأخيرة ويدمج المكرّر ويستبدل ما تقادم.')}
                  </span>
                </li>
                <li>
                  <Icon name="shield-check" size={16} />
                  <span>
                    <b>{t('Yours to control', 'تحت تصرّفك')}</b>
                    {t('Passwords, keys, card and ID numbers are refused, and health and other sensitive details wait until you turn them on. Forgetting a note removes it for good.', 'تُرفض كلمات المرور والمفاتيح وأرقام البطاقات والهويات، ولا تُحفظ المعلومات الصحية وغيرها من المعلومات الحساسة إلا إذا فعّلتها. حذف الملاحظة يزيلها نهائيًا.')}
                  </span>
                </li>
              </ul>
            </section>

            <section className="mem-card">
              <h3>{t('Sensitive details', 'المعلومات الحساسة')}</h3>
              <p className="small muted mem-lead">{t('Memory keeps nothing about these unless you turn them on. A note kept this way is marked.', 'لا تحفظ الذاكرة شيئًا عن هذه إلا إذا فعّلتها، وتُعلَّم كل ملاحظة تُحفظ بهذه الطريقة.')}</p>
              <ul className="mem-special-list">
                {SPECIAL_KINDS.map((k) => {
                  const on = !!d.prefs.special?.includes(k);
                  return (
                    <li key={k}>
                      <label className={cx('mem-special-row', on && 'on')}>
                        <Switch on={on} onChange={(v) => setSpecial(k, v)} label={t(SPECIAL[k].en, SPECIAL[k].ar)} disabled={!d.prefs.enabled} />
                        <span>{t(SPECIAL[k].en, SPECIAL[k].ar)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <p className="tiny muted mem-mode">{t('ID and passport numbers, visa or immigration status and criminal records are never kept.', 'لا تُحفظ أبدًا أرقام الهوية أو جواز السفر، ولا التأشيرة أو وضع الإقامة، ولا السوابق الجنائية.')}</p>
            </section>

            <section className="mem-card">
              <h3>{t('Overnight review', 'المراجعة الليلية')}</h3>
              <Seg<ReviewMode>
                className="mem-seg"
                value={d.prefs.dream}
                onChange={(dream) => call(() => api('memory/prefs', { method: 'PUT', body: { dream } }))}
                options={[
                  { id: 'review', label: t('Ask me', 'اسألني') },
                  { id: 'auto', label: t('Apply', 'طبّق') },
                  { id: 'off', label: t('Off', 'إيقاف') },
                ]}
              />
              <p className="small muted mem-mode">
                {d.prefs.dream === 'review'
                  ? t('After a day with new conversations, Sullam proposes changes and waits for you to accept them.', 'بعد يوم فيه محادثات جديدة، يقترح سُلّم تغييرات وينتظر موافقتك.')
                  : d.prefs.dream === 'auto'
                    ? t('Sullam applies its changes overnight and tells you. Each review can be undone.', 'يطبّق سُلّم تغييراته ليلًا ويخبرك. يمكن التراجع عن كل مراجعة.')
                    : t('Sullam reviews memory only when you ask.', 'يراجع سُلّم الذاكرة عندما تطلب فقط.')}
              </p>
              <History reviews={d.dreams.filter((r) => r.id !== d.open?.id)} onChanged={() => m.reload(true)} />
            </section>
          </aside>
        </div>
      )}
      {asking && <StartReview onClose={() => setAsking(false)} onStarted={() => (setAsking(false), setPhase('reading'), m.reload(true))} />}
    </div>
  );
}

/** The hand-written part: a few lines the person keeps themself, read at the start of every conversation. */
function Brief({ text, limit, scope, readOnly, onSaved }: { text: string; limit: number; scope: Scope; readOnly?: boolean; onSaved: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState(text);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(text), [text]);
  const dirty = v.trim() !== text.trim();
  const save = async () => {
    setBusy(true);
    try {
      await api('memory/brief', { method: 'PUT', body: { text: v, scope } });
      toast(t('Saved. Sullam reads it from the next conversation.', 'حُفظ. يقرؤه سُلّم من المحادثة التالية.'), { tone: 'ok' });
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const personal = scope === 'personal';
  return (
    <section className={cx('mem-brief', dirty && 'dirty')}>
      <div className="mem-brief-head">
        <span className="mem-tile">
          <Icon name={personal ? 'user-round' : 'building-2'} size={17} />
        </span>
        <div>
          <h2>{personal ? t('About you', 'نبذة عنك') : t('About the organisation', 'نبذة عن المؤسسة')}</h2>
          <p className="small muted">
            {personal
              ? t('Written by you. Sullam reads it at the start of every conversation.', 'تكتبها أنت. يقرؤها سُلّم في بداية كل محادثة.')
              : t('Written by an administrator. Sullam reads it in everyone’s conversations.', 'يكتبها مسؤول. يقرؤها سُلّم في محادثات الجميع.')}
          </p>
        </div>
      </div>
      <textarea
        className="input mem-brief-text"
        aria-label={personal ? t('About you', 'نبذة عنك') : t('About the organisation', 'نبذة عن المؤسسة')}
        dir="auto"
        value={v}
        readOnly={readOnly}
        maxLength={limit}
        onChange={(e) => setV(e.target.value)}
        placeholder={
          personal
            ? t('What you do, what you are working on, how you like answers written…', 'ما تعمله، وما تعمل عليه الآن، وكيف تفضّل أن تُكتب الإجابات…')
            : t('What the organisation does, the words it uses, the rules every answer should follow…', 'ما تعمله المؤسسة ومصطلحاتها والقواعد التي تتبعها كل إجابة…')
        }
      />
      {dirty && (
        <div className="mem-brief-foot">
          <span className="small muted">
            {v.length.toLocaleString('en')} / {limit.toLocaleString('en')}
          </span>
          <span className="grow" />
          <button className="btn ghost sm" onClick={() => setV(text)} disabled={busy}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary sm" onClick={save} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {t('Save', 'حفظ')}
          </button>
        </div>
      )}
    </section>
  );
}

function AddNote({ scope, limit, empty, onAdded }: { scope: Scope; limit: number; empty?: boolean; onAdded: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState('');
  const [cls, setCls] = useState<DataClass>('internal');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (v.trim().length < 3 || busy) return;
    setBusy(true);
    try {
      await api('memory/notes', { body: { text: v, scope, dataClass: cls } });
      setV('');
      onAdded();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const ideas = [
    t('I prefer short answers with the conclusion first', 'أفضّل إجابات قصيرة تبدأ بالخلاصة'),
    t('Write dates like 12 Nov 2026', 'اكتب التواريخ هكذا: 12 نوفمبر 2026'),
    t('Always show the source of a number', 'اذكر دائمًا مصدر أي رقم'),
  ];
  return (
    <div className="mem-add-wrap">
      <form
        className="mem-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Icon name="plus" size={16} />
        <input
          dir="auto"
          value={v}
          maxLength={limit}
          onChange={(e) => setV(e.target.value)}
          placeholder={scope === 'shared' ? t('Add a note everyone’s conversations should know…', 'أضف ملاحظة تعرفها محادثات الجميع…') : t('Add something Sullam should remember…', 'أضف شيئًا يتذكّره سُلّم…')}
          aria-label={t('New note', 'ملاحظة جديدة')}
        />
        <ClassPick value={cls} onChange={setCls} disabled={busy} hint={t('Only work at this class or above reads the note.', 'لا يقرأ الملاحظة إلا عمل بهذا التصنيف أو أعلى.')} />
        <button className="btn sm" type="submit" disabled={busy || v.trim().length < 3}>
          {busy ? <Spinner /> : t('Add', 'إضافة')}
        </button>
      </form>
      {empty && scope === 'personal' && (
        <div className="mem-ideas">
          {ideas.map((s) => (
            <button key={s} type="button" onClick={() => setV(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function NoteRow({ note, index, limit, canEdit, onChanged }: { note: Note; index: number; limit: number; canEdit: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const k = KIND[note.kind] || KIND.note;
  const patch = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api(`memory/notes/${note.id}`, { method: 'PATCH', body });
      setEditing(false);
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const forget = async () => {
    const ok = await confirmDialog({
      title: t('Forget this note?', 'حذف هذه الملاحظة من الذاكرة؟'),
      body: `“${note.text}”\n\n${t('Sullam stops using it straight away. This cannot be undone.', 'يتوقف سُلّم عن استخدامها فورًا. لا يمكن التراجع عن ذلك.')}`,
      confirm: t('Forget', 'حذف'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`memory/notes/${note.id}`, { method: 'DELETE' });
      toast(t('Forgotten.', 'حُذفت من الذاكرة.'));
      onChanged();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <li className={cx('mem-note', note.pinned && 'pinned', editing && 'editing')} style={{ animationDelay: `${Math.min(index, 12) * 30}ms` }}>
      <span className={cx('mem-kind', `k-${note.kind}`)} title={t(k.en, k.ar)}>
        <Icon name={k.icon} size={15} />
      </span>
      <div className="mem-note-body">
        {editing ? (
          <>
            <textarea className="input mem-edit" dir="auto" autoFocus value={v} maxLength={limit} onChange={(e) => setV(e.target.value)} />
            <div className="mem-edit-foot">
              <button className="btn ghost sm" onClick={() => (setEditing(false), setV(note.text))} disabled={busy}>
                {t('Cancel', 'إلغاء')}
              </button>
              <button className="btn primary sm" onClick={() => patch({ text: v })} disabled={busy || v.trim().length < 3}>
                {busy ? <Spinner /> : <Icon name="check" />}
                {t('Save', 'حفظ')}
              </button>
            </div>
          </>
        ) : (
          <p className="mem-text" dir="auto">
            {note.text}
          </p>
        )}
        <div className="mem-meta">
          <span>{t(k.en, k.ar)}</span>
          {canEdit ? (
            <ClassPick value={note.dataClass || 'internal'} onChange={(c) => c !== (note.dataClass || 'internal') && patch({ dataClass: c })} disabled={busy} hint={t('Only work at this class or above reads the note.', 'لا يقرأ الملاحظة إلا عمل بهذا التصنيف أو أعلى.')} />
          ) : (
            <Cls c={note.dataClass} />
          )}
          <i />
          {note.source === 'person' ? (
            <span>{t('Added by you', 'أضفتها أنت')}</span>
          ) : note.thread ? (
            <button className="mem-src" onClick={() => navigate(`/chat/${note.thread!.id}`)} title={note.quote ? `“${note.quote}”` : undefined}>
              <Icon name={note.source === 'dream' ? 'moon-star' : 'message-square-text'} size={12} />
              <span dir="auto">{note.thread.title}</span>
            </button>
          ) : (
            <span>{note.source === 'dream' ? t('From a memory review', 'من مراجعة للذاكرة') : t('Saved in a conversation', 'حُفظت في محادثة')}</span>
          )}
          <i />
          <RelTime at={note.updated_at} />
          {!!note.special?.length && (
            <>
              <i />
              <span className="mem-special" title={t('Kept because you turned this kind of detail on under Sensitive details.', 'حُفظت لأنك فعّلت هذا النوع من المعلومات تحت «المعلومات الحساسة».')}>
                <Icon name="lock" size={12} />
                {note.special.map((k) => t(SPECIAL[k].en, SPECIAL[k].ar)).join(t(', ', '، '))}
              </span>
            </>
          )}
          {note.replaces && (
            <button
              className="mem-src"
              title={`${t('It replaced', 'حلّت محل')}: “${note.replaces}”`}
              onClick={async () => {
                try {
                  await api(`memory/notes/${note.id}/undo`, { body: {} });
                  toast(t('The earlier note is back.', 'عادت الملاحظة السابقة.'));
                  onChanged();
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <Icon name="undo-2" size={12} />
              <span>{t('Undo the change', 'تراجع عن التغيير')}</span>
            </button>
          )}
        </div>
      </div>
      {canEdit && !editing && (
        <div className="mem-acts">
          <button className={cx('btn icon sm ghost', note.pinned && 'on')} onClick={() => patch({ pinned: !note.pinned })} aria-label={note.pinned ? t('Unpin', 'إلغاء التثبيت') : t('Pin: always keep in view', 'تثبيت: تبقى حاضرة دائمًا')} title={note.pinned ? t('Unpin', 'إلغاء التثبيت') : t('Pin: always keep in view', 'تثبيت: تبقى حاضرة دائمًا')}>
            <Icon name={note.pinned ? 'pin-off' : 'pin'} />
          </button>
          <button className="btn icon sm ghost" onClick={() => setEditing(true)} aria-label={t('Edit', 'تعديل')} title={t('Edit', 'تعديل')}>
            <Icon name="pencil" />
          </button>
          <button className="btn icon sm ghost" onClick={forget} aria-label={t('Forget', 'حذف')} title={t('Forget', 'حذف')}>
            <Icon name="trash-2" />
          </button>
        </div>
      )}
      {note.pinned && !editing && (
        <span className="mem-pin" aria-hidden>
          <Icon name="pin" size={12} />
        </span>
      )}
    </li>
  );
}

/** Notes that wait for a yes or a no: written after outside content was read, or proposed by another agent. */
function ToReview({ notes, onChanged }: { notes: Note[]; onChanged: () => void }) {
  const { t, num } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (id: string, yes: boolean) => {
    setBusy(id);
    try {
      await api(`memory/notes/${id}/${yes ? 'accept' : 'decline'}`, { body: {} });
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="mem-review-list" aria-label={t('To review', 'للمراجعة')}>
      <div className="mem-sec">
        <h2>{t('To review', 'للمراجعة')}</h2>
        <span className="mem-count">{num(notes.length)}</span>
      </div>
      <p className="mem-lead small muted">{t('Sullam does not use these until you say yes. A note waits here when a web page, a file from outside or a connected app was read in the conversation, when one of your other agents proposes something about you, or when Sullam learned it from your work.', 'لا يستخدم سُلّم هذه حتى توافق. تنتظر الملاحظة هنا حين تُقرأ في المحادثة صفحة ويب أو ملف خارجي أو تطبيق متصل، أو حين يقترح أحد وكلائك الآخرين شيئًا عنك، أو حين يتعلّمها سُلّم من عملك.')}</p>
      <ul className="mem-notes">
        {notes.map((n) => (
          <li key={n.id} className="mem-note pending">
            <span className="mem-kind" aria-hidden>
              <Icon name="circle-help" size={15} />
            </span>
            <div className="mem-note-body">
              <p className="mem-text" dir="auto">
                {n.text}
              </p>
              <div className="mem-meta">
                <span>{n.proposedBy === 'after-work' ? t('Sullam learned this from your work', 'تعلّمها سُلّم من عملك') : n.proposedBy && n.agent === null && n.proposedBy !== 'Sullam' ? t(`${n.proposedBy} proposes this`, `يقترحها ${n.proposedBy}`) : t('Written after outside content was read', 'كُتبت بعد قراءة محتوى خارجي')}</span>
                <Cls c={n.dataClass} />
                {n.thread && (
                  <>
                    <i />
                    <button className="mem-src" onClick={() => navigate(`/chat/${n.thread!.id}`)}>
                      <Icon name="message-square-text" size={12} />
                      <span dir="auto">{n.thread.title}</span>
                    </button>
                  </>
                )}
                {n.replaces && (
                  <>
                    <i />
                    <span dir="auto">{t(`Would replace: “${n.replaces}”`, `ستحل محل: «${n.replaces}»`)}</span>
                  </>
                )}
              </div>
              <div className="mem-edit-foot">
                <button className="btn ghost sm" disabled={busy === n.id} onClick={() => void decide(n.id, false)}>
                  {t('No, drop it', 'لا، احذفها')}
                </button>
                <button className="btn primary sm" disabled={busy === n.id} onClick={() => void decide(n.id, true)}>
                  {busy === n.id ? <Spinner /> : <Icon name="check" />}
                  {t('Yes, keep it', 'نعم، احفظها')}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A review in progress, or one waiting for the person: each proposed change can be left out. */
function ReviewCard({ review, phase, onDone }: { review: Review; phase: string | null; onDone: () => void }) {
  const { t, num } = useI18n();
  // A change held for the person starts unticked: it is applied only if they tick it.
  const [off, setOff] = useState<Set<number>>(() => new Set(review.changes.flatMap((c, i) => (c.hold ? [i] : []))));
  const [busy, setBusy] = useState<'apply' | 'discard' | null>(null);
  const running = review.status === 'running';
  const step = Math.max(0, PHASES.indexOf((phase || 'reading') as (typeof PHASES)[number]));
  const picks = review.changes.map((_, i) => i).filter((i) => !off.has(i));
  const act = async (verb: 'apply' | 'discard') => {
    setBusy(verb);
    try {
      await api(`memory/dreams/${review.id}/${verb}`, { body: verb === 'apply' ? { picks } : {} });
      toast(verb === 'apply' ? t(`Memory updated: ${picks.length} ${picks.length === 1 ? 'change' : 'changes'}. You can undo this review.`, `حُدّثت الذاكرة: ${picks.length} تغيير. يمكنك التراجع عن هذه المراجعة.`) : t('Review discarded. Memory is unchanged.', 'أُهملت المراجعة. لم تتغيّر الذاكرة.'), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const toggle = (i: number) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  const labels = [t('Reading recent conversations', 'قراءة المحادثات الأخيرة'), t('Comparing with memory', 'المقارنة مع الذاكرة'), t('Writing proposals', 'كتابة المقترحات')];
  return (
    <section className={cx('mem-review', running && 'running')}>
      <header>
        <span className="mem-moon">
          <Icon name="moon-star" size={18} />
        </span>
        <div className="grow">
          <h2>{running ? t('Reviewing memory…', 'تجري مراجعة الذاكرة…') : t('Memory review', 'مراجعة الذاكرة')}</h2>
          <p className="small">
            {running
              ? t('Nothing changes until you accept.', 'لا يتغيّر شيء قبل موافقتك.')
              : review.read
                ? t(
                    `Sullam re-read ${num(review.read.threads)} ${review.read.threads === 1 ? 'conversation' : 'conversations'} and ${num(review.read.notes)} ${review.read.notes === 1 ? 'note' : 'notes'}. It suggests ${num(review.changes.length)} ${review.changes.length === 1 ? 'change' : 'changes'}.`,
                    `أعاد سُلّم قراءة ${num(review.read.threads)} محادثة و${num(review.read.notes)} ملاحظة، ويقترح ${num(review.changes.length)} تغيير.`,
                  ) +
                  (review.read.above
                    ? ' ' +
                      t(
                        `${num(review.read.above)} kept at a higher class ${review.read.above === 1 ? 'was' : 'were'} left out: no model you may use is allowed that class.`,
                        `استُبعد ${num(review.read.above)} من المحفوظ بتصنيف أعلى: لا يُسمح بهذا التصنيف لأي نموذج متاح لك.`,
                      )
                    : '')
                : review.summary}
          </p>
        </div>
        {!running && (
          <Badge tone="attention" icon="hand">
            {t('Waiting for you', 'بانتظارك')}
          </Badge>
        )}
      </header>
      {running ? (
        <ol className="mem-phases">
          {labels.map((l, i) => (
            <li key={l} className={cx(i < step && 'done', i === step && 'now')}>
              <span className="mem-ph-dot">{i < step ? <Icon name="check" size={12} /> : i === step ? <Spinner /> : null}</span>
              {l}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <ul className="mem-changes">
            {review.changes.map((c, i) => {
              const op = OP[c.op];
              const on = !off.has(i);
              return (
                <li key={i} className={cx('mem-change', !on && 'off')} style={{ animationDelay: `${Math.min(i, 10) * 55}ms` }}>
                  <label className="mem-check">
                    <input type="checkbox" checked={on} onChange={() => toggle(i)} aria-label={t('Include this change', 'تضمين هذا التغيير')} />
                  </label>
                  <div className="mem-change-body">
                    <div className="mem-change-top">
                      <Badge tone={op.tone} icon={op.icon}>
                        {t(op.en, op.ar)}
                      </Badge>
                      <span className="small muted" dir="auto">
                        {c.reason}
                      </span>
                    </div>
                    {(c.before || []).map((b, j) => (
                      <p key={j} className="mem-before" dir="auto">
                        {b}
                      </p>
                    ))}
                    {c.text && (
                      <p className="mem-after" dir="auto">
                        {c.op !== 'add' && <Icon name="arrow-right" size={14} />}
                        <span>{c.text}</span>
                      </p>
                    )}
                    {c.op === 'merge' && !c.source && <p className="tiny muted">{t('Made only from the words of these notes.', 'مكتوبة بكلمات هذه الملاحظات وحدها.')}</p>}
                    {c.hold && (
                      <p className="mem-hold small" dir="auto">
                        <Icon name="hand" size={13} />
                        <span>
                          {c.hold === 'pinned'
                            ? t('You pinned this note, or it is an instruction: the review only suggests the change. Tick it to make it.', 'ثبّتَّ هذه الملاحظة أو هي تعليمة: المراجعة تقترح التغيير فقط. حدّده لإجرائه.')
                            : t('Nothing you said shows this note is no longer true. Tick it only if you agree.', 'لا شيء مما قلته يُظهر أن هذه الملاحظة لم تعد صحيحة. حدّده فقط إن كنت توافق.')}
                        </span>
                      </p>
                    )}
                    {c.source && (
                      <button className="mem-quote" onClick={() => navigate(`/chat/${c.source!.threadId}`)}>
                        <Icon name="quote" size={12} />
                        <span dir="auto">
                          “{c.source.quote}” <b>{t('Open conversation', 'افتح المحادثة')}</b>
                        </span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <footer>
            <span className="small muted">{t('Untick anything you do not want. Applied reviews can be undone.', 'ألغِ تحديد ما لا تريده. يمكن التراجع عن المراجعات المطبّقة.')}</span>
            <span className="grow" />
            <button className="btn ghost" onClick={() => act('discard')} disabled={!!busy}>
              {busy === 'discard' ? <Spinner /> : null}
              {t('Discard', 'إهمال')}
            </button>
            <button className="btn primary" onClick={() => act('apply')} disabled={!!busy || !picks.length}>
              {busy === 'apply' ? <Spinner /> : <Icon name="check" />}
              {t(`Apply ${picks.length} ${picks.length === 1 ? 'change' : 'changes'}`, `تطبيق ${picks.length} تغيير`)}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}

function History({ reviews, onChanged }: { reviews: Review[]; onChanged: () => void }) {
  const { t, num } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  if (!reviews.length) return <p className="mem-none small muted">{t('No reviews yet.', 'لا مراجعات بعد.')}</p>;
  // Only the newest applied review can be taken back: older ones may have been built on since.
  const undoable = reviews.find((r) => r.status === 'applied')?.id;
  const undo = async (r: Review) => {
    setBusy(r.id);
    try {
      await api(`memory/dreams/${r.id}/undo`, { body: {} });
      toast(t('Review undone. Memory is as it was before.', 'تم التراجع عن المراجعة. عادت الذاكرة كما كانت.'), { tone: 'ok' });
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const STATUS: Record<Review['status'], { en: string; ar: string; icon: string }> = {
    running: { en: 'Running', ar: 'جارية', icon: 'loader' },
    review: { en: 'Waiting for you', ar: 'بانتظارك', icon: 'hand' },
    nothing: { en: 'Nothing to change', ar: 'لا تغيير', icon: 'check' },
    applied: { en: 'Applied', ar: 'طُبّقت', icon: 'check-check' },
    discarded: { en: 'Discarded', ar: 'أُهملت', icon: 'x' },
    undone: { en: 'Undone', ar: 'تم التراجع', icon: 'undo-2' },
    failed: { en: 'Did not finish', ar: 'لم تكتمل', icon: 'triangle-alert' },
  };
  return (
    <ul className="mem-history">
      {reviews.slice(0, 6).map((r) => {
        const s = STATUS[r.status];
        const n = r.status === 'applied' ? r.applied?.length ?? r.changes.length : r.changes.length;
        return (
          <li key={r.id} className={cx(`s-${r.status}`)}>
            <span className="mem-h-ico">
              <Icon name={s.icon} size={13} />
            </span>
            <div className="grow">
              <b>
                {t(s.en, s.ar)}
                {n > 0 && r.status !== 'nothing' ? ` · ${num(n)}` : ''}
              </b>
              <span className="small muted">
                {r.trigger === 'nightly' ? t('Overnight', 'ليلًا') : t('You asked', 'بطلبك')} · <RelTime at={r.ended_at || r.created_at} />
              </span>
            </div>
            {r.id === undoable && (
              <button className="btn sm ghost" onClick={() => undo(r)} disabled={busy === r.id}>
                {busy === r.id ? <Spinner /> : <Icon name="undo-2" />}
                {t('Undo', 'تراجع')}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function StartReview({ onClose, onStarted }: { onClose: () => void; onStarted: () => void }) {
  const { t } = useI18n();
  const [focus, setFocus] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api('memory/dreams', { body: { instructions: focus.trim() || undefined } });
      onStarted();
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      icon={<Icon name="moon-star" />}
      title={t('Review memory', 'مراجعة الذاكرة')}
      footer={
        <>
          {err && <span className="small mem-err grow">{err}</span>}
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" onClick={start} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="moon-star" />}
            {t('Start review', 'ابدأ المراجعة')}
          </button>
        </>
      }
    >
      <div className="mem-start">
        <p>
          {t(
            'Sullam re-reads your recent conversations next to what it already remembers, then proposes what to merge, update, add or drop. Your notes stay as they are until you accept.',
            'يعيد سُلّم قراءة محادثاتك الأخيرة مع ما يتذكّره، ثم يقترح ما يُدمج أو يُحدَّث أو يُضاف أو يُسقط. تبقى ملاحظاتك كما هي حتى توافق.',
          )}
        </p>
        <Field label={t('Anything to focus on?', 'هل تريد التركيز على شيء؟')} hint={t('Optional', 'اختياري')}>
          <input className="input" dir="auto" autoFocus value={focus} maxLength={300} onChange={(e) => setFocus(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && start()} placeholder={t('For example: how I like reports written', 'مثال: كيف أفضّل كتابة التقارير')} />
        </Field>
      </div>
    </Modal>
  );
}

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = AREA.memory;

export const routes: PageRoute[] = [{ path: '/memory', area: 'memory', render: () => <MemoryPage /> }];
