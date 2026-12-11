// What the agent noticed in a message: a meeting to put in the calendar, a reminder it set, a routine it
// could take on. One short card each, under the answer, with one tap to add, change, say no or undo.
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { cx, Icon, Spinner, toast, toastError } from '../ui/index.tsx';
import { whenLabel, type When } from '../pages/agent/goals.tsx';

export interface Notice {
  id: string;
  job_id: string | null;
  kind: 'event' | 'reminder' | 'goal';
  title: string;
  detail: { start?: string; end?: string; minutes?: number; where?: string | null; who?: string | null; due?: string; when?: When; brief?: string };
  status: 'offered' | 'added' | 'dismissed' | 'undone' | 'failed';
  ref: { target?: string; reminderId?: string; goalId?: string } | null;
  note: string | null;
  offer_always: number;
  reminder: { id: string; status: string; due_at: string } | null;
  ics: string | null;
}

/** A local "YYYY-MM-DDTHH:MM" for a date input, from an ISO time. */
const localInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** An input's value as one exact moment, so a server on another clock reads the time the person picked. */
const instant = (v: string) => {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : v;
};
/** Saves the calendar file through the browser, which hands it to the calendar app. */
type Tr = (en: string, ar: string) => string;
const lengthLabel = (m: number, t: Tr) =>
  m < 60 ? t(`${m} min`, `${m} دقيقة`) : m === 60 ? t('1 hour', 'ساعة') : m === 90 ? t('1.5 hours', 'ساعة ونصف') : m === 120 ? t('2 hours', 'ساعتان') : m % 60 === 0 ? t(`${m / 60} hours`, `${m / 60} ساعات`) : t(`${Math.floor(m / 60)} h ${m % 60} min`, `${Math.floor(m / 60)} س ${m % 60} د`);

const saveIcs = (n: Notice) => {
  const a = document.createElement('a');
  a.href = `/api/${n.ics}`;
  a.download = 'event.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
};

export function NoticeCards({ items, onChange }: { items: Notice[]; onChange: () => void }) {
  const shown = items.filter((n) => n.status !== 'dismissed');
  if (!shown.length) return null;
  return (
    <div className="notice-stack">
      {shown.map((n) => (
        <NoticeCard key={n.id} n={n} onChange={onChange} />
      ))}
    </div>
  );
}

function NoticeCard({ n, onChange }: { n: Notice; onChange: () => void }) {
  const { t, tx, lang } = useI18n();
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString(lang === 'ar' ? 'ar' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const act = async (what: string, path: string, body: any = {}) => {
    setBusy(what);
    try {
      const r = await api<{ notice: Notice }>(`resident/notices/${n.id}/${path}`, { body });
      if (what === 'add' && r.notice.ref?.target === 'ics') saveIcs(r.notice);
      if (what === 'undo' && r.notice.note) toast(r.notice.note);
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  const always = async (on: boolean) => {
    setBusy('always');
    try {
      await api(`resident/notices/${n.id}/always`, { body: { on } });
      if (on) toast(n.kind === 'event' ? t('Meetings you mention will be added without asking. Each card keeps Undo.', 'ستُضاف الاجتماعات التي تذكرها دون سؤال، مع زر التراجع في كل بطاقة.') : t('Routines you ask for will be set up without asking. Each card keeps Undo.', 'ستُعدّ المهام المتكررة التي تطلبها دون سؤال، مع زر التراجع في كل بطاقة.'), { tone: 'ok' });
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };

  const d = n.detail;
  const icon = n.kind === 'event' ? 'calendar-clock' : n.kind === 'reminder' ? 'bell' : 'repeat';
  const when = n.kind === 'event' ? `${fmt(d.start)}${d.minutes ? ` · ${lengthLabel(d.minutes, t)}` : ''}${d.where ? ` · ${d.where}` : ''}` : n.kind === 'reminder' ? fmt(n.reminder?.due_at || d.due) : d.when ? whenLabel(d.when, t, tx) : '';
  const target = n.ref?.target || '';
  const where = target === 'apple' ? t('Apple Calendar', 'تقويم Apple') : target === 'ics' ? t('a calendar file', 'ملف تقويم') : target.startsWith('tool:') ? t('your connected calendar', 'تقويمك المتصل') : t('your calendar', 'تقويمك');
  const done = n.reminder && n.reminder.status === 'done';

  let lead: string;
  if (n.status === 'failed') lead = n.kind === 'reminder' ? t('Could not set a reminder', 'تعذّر ضبط التذكير') : n.kind === 'event' ? t('Could not add to your calendar', 'تعذّرت الإضافة إلى تقويمك') : t('Could not set this up', 'تعذّر إعداد هذا');
  else if (n.status === 'undone') lead = n.kind === 'reminder' ? t('Reminder removed', 'أُزيل التذكير') : n.kind === 'event' ? t('Taken out of your calendar', 'أُزيل من تقويمك') : t('Goal removed', 'أُزيل الهدف');
  else if (n.kind === 'event') lead = n.status === 'added' ? t(`Added to ${where}`, `أُضيف إلى ${where}`) : t('Add to your calendar?', 'إضافة إلى تقويمك؟');
  else if (n.kind === 'reminder') lead = n.status === 'offered' ? t('Set a reminder?', 'ضبط تذكير؟') : done ? t('Done', 'تم') : t('Reminder set', 'تم ضبط تذكير');
  else lead = n.status === 'added' ? t('New goal', 'هدف جديد') : t('Set this up?', 'إعداد هذا؟');

  const btn = (what: string, label: string, onClick: () => void, primary = false) => (
    <button type="button" className={cx('btn sm', primary ? 'primary' : 'ghost')} disabled={!!busy} onClick={onClick}>
      {busy === what && <Spinner />}
      {label}
    </button>
  );

  return (
    <div className={cx('notice-card', n.status !== 'offered' && n.status !== 'failed' && 'settled', n.status === 'undone' && 'undone', n.status === 'failed' && 'failed')} role="group" aria-label={lead}>
      <div className="notice-row">
        <Icon name={icon} size={15} className="notice-icon" />
        <div className="notice-txt grow">
          <span className="notice-lead">{lead}</span>{' '}
          <b dir="auto">{n.title}</b>
          {when && <span className="notice-when"> · {when}</span>}
          {n.status === 'failed' && n.note && (
            <span className="notice-note" dir="auto">
              {n.note}
            </span>
          )}
        </div>
        <div className="notice-acts">
          {(n.status === 'offered' || (n.status === 'failed' && n.kind !== 'reminder')) && (
            <>
              {btn('add', n.kind === 'goal' ? t('Set up', 'إعداد') : n.status === 'failed' ? t('Try again', 'حاول مجددًا') : n.kind === 'reminder' ? t('Set it', 'اضبطه') : t('Add', 'إضافة'), () => act('add', 'add'), true)}
              {btn('edit', t('Edit', 'تعديل'), () => setEditing((v) => !v))}
              {btn('no', t('No', 'لا'), () => act('no', 'dismiss'))}
            </>
          )}
          {n.status === 'added' && n.kind === 'reminder' && !done && btn('edit', t('Change', 'تغيير'), () => setEditing((v) => !v))}
          {n.status === 'added' && n.kind === 'event' && target === 'ics' && btn('file', t('Calendar file', 'ملف التقويم'), () => saveIcs(n))}
          {n.status === 'added' && n.kind === 'goal' && btn('open', t('Open', 'فتح'), () => navigate('/agent?tab=goals'))}
          {n.status === 'added' && !done && btn('undo', t('Undo', 'تراجع'), () => act('undo', 'undo'))}
        </div>
      </div>
      {editing && <NoticeEdit n={n} onDone={() => (setEditing(false), onChange())} onCancel={() => setEditing(false)} />}
      {n.status === 'added' && n.offer_always === 1 && (
        <div className="notice-always">
          <span className="grow">{n.kind === 'event' ? t('Add meetings you mention without asking?', 'إضافة الاجتماعات التي تذكرها دون سؤال؟') : t('Set up routines you ask for without asking?', 'إعداد المهام المتكررة التي تطلبها دون سؤال؟')}</span>
          {btn('always', t('Always add', 'أضف دائمًا'), () => void always(true))}
          {btn('keep', t('Keep asking', 'استمر في السؤال'), () => void always(false))}
        </div>
      )}
    </div>
  );
}

const KINDS: [When['kind'], string, string][] = [
  ['daily', 'Every day', 'كل يوم'],
  ['weekdays', 'Weekdays', 'أيام العمل'],
  ['weekly', 'Once a week', 'مرة في الأسبوع'],
];
const WEEKDAYS: [string, string][] = [
  ['Sunday', 'الأحد'],
  ['Monday', 'الاثنين'],
  ['Tuesday', 'الثلاثاء'],
  ['Wednesday', 'الأربعاء'],
  ['Thursday', 'الخميس'],
  ['Friday', 'الجمعة'],
  ['Saturday', 'السبت'],
];

function NoticeEdit({ n, onDone, onCancel }: { n: Notice; onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const d = n.detail;
  const [title, setTitle] = useState(n.title);
  const [start, setStart] = useState(d.start ? localInput(d.start) : '');
  const [minutes, setMinutes] = useState(d.minutes || 30);
  const [due, setDue] = useState(localInput(n.reminder?.due_at || d.due || new Date().toISOString()));
  const [when, setWhen] = useState<When>(d.when || { kind: 'daily', at: '08:00' });
  const [brief, setBrief] = useState(d.brief || '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const body = n.kind === 'event' ? { title, start: instant(start), minutes } : n.kind === 'reminder' ? { title, due: instant(due) } : { title, brief, when };
      await api(`resident/notices/${n.id}`, { method: 'PATCH', body });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notice-edit">
      <input className="input" dir="auto" value={title} maxLength={n.kind === 'reminder' ? 200 : 80} onChange={(e) => setTitle(e.target.value)} aria-label={t('Title', 'العنوان')} />
      {n.kind === 'event' && (
        <div className="notice-edit-row">
          <input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} aria-label={t('Starts', 'يبدأ')} />
          <select className="select" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} aria-label={t('Length', 'المدة')}>
            {[15, 30, 45, 60, 90, 120].map((m) => (
              <option key={m} value={m}>
                {lengthLabel(m, t)}
              </option>
            ))}
          </select>
        </div>
      )}
      {n.kind === 'reminder' && <input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t('When', 'متى')} />}
      {n.kind === 'goal' && (
        <>
          <textarea className="textarea" dir="auto" rows={3} value={brief} maxLength={1000} onChange={(e) => setBrief(e.target.value)} aria-label={t('What to do each time', 'ما يُفعل كل مرة')} />
          <div className="notice-edit-row">
            <select className="select" value={when.kind} onChange={(e) => setWhen({ ...when, kind: e.target.value as When['kind'], ...(e.target.value === 'weekly' ? { day: when.day ?? 0 } : {}) })} aria-label={t('How often', 'كم مرة')}>
              {KINDS.map(([k, en, ar]) => (
                <option key={k} value={k}>
                  {t(en, ar)}
                </option>
              ))}
            </select>
            {when.kind === 'weekly' && (
              <select className="select" value={when.day ?? 0} onChange={(e) => setWhen({ ...when, day: Number(e.target.value) })} aria-label={t('Day', 'اليوم')}>
                {WEEKDAYS.map(([en, ar], i) => (
                  <option key={en} value={i}>
                    {t(en, ar)}
                  </option>
                ))}
              </select>
            )}
            <input className="input" type="time" value={when.at || '08:00'} onChange={(e) => setWhen({ ...when, at: e.target.value })} aria-label={t('At', 'الساعة')} />
          </div>
        </>
      )}
      <div className="notice-edit-acts">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="button" className="btn sm primary" disabled={busy || !title.trim()} onClick={save}>
          {busy && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}
