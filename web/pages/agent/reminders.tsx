// What Sullam will remind this person of: due ones first (Done, an hour later, tomorrow), then what is
// coming. Added from a chat ("I need to reply to Sara today") or here by hand.
import { useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { cx, Dropdown, Icon, toastError } from '../../ui/index.tsx';

interface Reminder {
  id: string;
  text: string;
  due_at: string;
  status: 'pending' | 'sent' | 'done' | 'cancelled';
  thread_id: string | null;
  source: string;
}

const SHOWN = 5;
const pad = (n: number) => String(n).padStart(2, '0');
/** A moment as the value of a datetime-local input, in this browser's time. */
const localInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const inAnHour = () => localInput(new Date(Date.now() + 3_600_000).toISOString());
/** The input's value as one exact moment, so a server on another clock reads the time the person picked. */
const instant = (v: string) => {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : v;
};

export function RemindersCard() {
  const { t } = useI18n();
  const { me } = useSession();
  const q = useApi<{ reminders: Reminder[] }>('resident/reminders');
  useEvents([`user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'agent.changed' || (ev.type === 'notification' && ev.data?.kind === 'reminder')) q.reload(true);
  });
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const list = q.data?.reminders || [];
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{t('Reminders', 'التذكيرات')}</h2>
        {!adding && (
          <button className="btn sm" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            {t('Add a reminder', 'إضافة تذكير')}
          </button>
        )}
      </div>
      {adding && (
        <ReminderForm
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            q.reload(true);
          }}
        />
      )}
      {list.length ? (
        <div className="ag2-list">
          {shown.map((r) => (
            <ReminderRow key={r.id} r={r} onChange={() => q.reload(true)} />
          ))}
          {list.length > SHOWN && (
            <button className="ag2-more" onClick={() => setAll(!all)}>
              {all ? t('Show fewer', 'عرض أقل') : t(`Show all ${list.length}`, `عرض الكل (${list.length})`)}
            </button>
          )}
        </div>
      ) : (
        !adding &&
        q.data && <p className="ag2-lead">{t('Nothing to be reminded of. Say “remind me…” or “I need to reply to…” in any chat, or add one here.', 'لا شيء للتذكير به. قل «ذكّرني…» أو «عليّ أن أرد على…» في أي محادثة، أو أضف تذكيرًا هنا.')}</p>
      )}
    </section>
  );
}

function ReminderRow({ r, onChange }: { r: Reminder; onChange: () => void }) {
  const { t, dateTime, rel } = useI18n();
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const due = r.status === 'sent';
  const act = async (what: string, body: object = {}) => {
    setBusy(what);
    try {
      await api(`resident/reminders/${r.id}/${what}`, { body });
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  if (editing)
    return (
      <ReminderForm
        r={r}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          onChange();
        }}
      />
    );
  return (
    <div className={cx('ag2-rem', due && 'due')}>
      <Icon name="bell" size={15} className="ag2-rem-icon" />
      <div className="ag2-rem-txt">
        <b dir="auto">{r.text}</b>
        <span className="tiny muted">
          {dateTime(r.due_at)} · {due ? t('due', 'حان وقته') : rel(r.due_at)}
          {r.thread_id && (
            <>
              {' · '}
              <a href={`#/chat/${r.thread_id}`}>{t('From a chat', 'من محادثة')}</a>
            </>
          )}
        </span>
      </div>
      <div className="ag2-rem-acts">
        <button className="btn sm" disabled={!!busy} onClick={() => act('done')}>
          <Icon name="check" />
          {t('Done', 'تم')}
        </button>
        {/* Done stays in view; later, changing and removing are in the row's menu. */}
        <Dropdown
          trigger={(open, toggle) => (
            <button className={cx('btn sm ghost icon', open && 'on')} onClick={toggle} disabled={!!busy} title={t('More', 'المزيد')} aria-label={t('More for this reminder', 'المزيد لهذا التذكير')} aria-expanded={open}>
              <Icon name="ellipsis" />
            </button>
          )}
          items={[
            ...(due
              ? [
                  { icon: <Icon name="clock" />, label: t('In 1 hour', 'بعد ساعة'), onClick: () => void act('snooze', { choice: 'hour' }) },
                  { icon: <Icon name="sunrise" />, label: t('Tomorrow', 'غدًا'), onClick: () => void act('snooze', { choice: 'tomorrow' }) },
                ]
              : [{ icon: <Icon name="pencil" />, label: t('Change', 'تغيير'), onClick: () => setEditing(true) }]),
            { divider: true },
            { icon: <Icon name="x" />, label: t('Remove', 'إزالة'), onClick: () => void act('cancel') },
          ]}
        />
      </div>
    </div>
  );
}

function ReminderForm({ r, onClose, onSaved }: { r?: Reminder; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(r?.text || '');
  const [due, setDue] = useState(r ? localInput(r.due_at) : inAnHour());
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (r) await api(`resident/reminders/${r.id}`, { method: 'PATCH', body: { text, due: instant(due) } });
      else await api('resident/reminders', { body: { text, due: instant(due) } });
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card pad ag2-rem-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Remind me to…', 'ذكّرني أن…')} aria-label={t('What to be reminded of', 'ما تريد التذكير به')} maxLength={300} autoFocus dir="auto" />
      <input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t('When', 'متى')} />
      <div className="ag2-rem-form-acts">
        <button type="button" className="btn sm ghost" onClick={onClose}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button type="submit" className="btn sm primary" disabled={busy || !text.trim() || !due}>
          {r ? t('Save', 'حفظ') : t('Add', 'إضافة')}
        </button>
      </div>
    </form>
  );
}
