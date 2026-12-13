// A letter Sullam drafted, as the person approving it sees it: the recipient (locked; it comes from the
// record), the subject and the text in English and Arabic. In edit mode the subject and text become
// fields; only what changed is sent back, and what is approved is exactly what is queued.
import { useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../lib/i18n.tsx';
import { cx, Icon, RelTime, tabArrows } from '../ui/index.tsx';
import './draft.css';

type Bi = { en: string; ar: string };
export type DraftField = 'subject' | 'subject_ar' | 'body' | 'body_ar';
export interface DraftShape {
  to: string | null;
  /** A recipient whose address reads as another, said in both languages. */
  toNote?: { en: string; ar: string } | null;
  subject?: string | null;
  subject_ar?: string | null;
  body: string;
  body_ar?: string | null;
  editable?: DraftField[];
}
export interface DraftEdited {
  byName?: Bi | string | null;
  at?: string | null;
  fields?: string[];
}
type Values = Record<DraftField, string>;

const valuesOf = (d: DraftShape): Values => ({ subject: d.subject || '', subject_ar: d.subject_ar || '', body: d.body || '', body_ar: d.body_ar || '' });
const norm = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();

export function useDraftEdit(draft: DraftShape | null | undefined) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<Values>(() => valuesOf(draft || { to: null, body: '' }));
  const base = useMemo(() => valuesOf(draft || { to: null, body: '' }), [draft]);
  const editable = draft?.editable || [];
  const edits: Partial<Values> = {};
  if (editing) for (const f of editable) if (norm(value[f]) !== norm(base[f])) edits[f] = value[f];
  const changed = Object.keys(edits).length > 0;
  const empty = editing && editable.some((f) => (f === 'body' || f === 'subject') && base[f].trim() && !value[f].trim());
  return {
    editing,
    value,
    edits,
    changed,
    /** The body or subject was emptied; the server refuses that. */
    empty,
    start: () => {
      setValue(valuesOf(draft || { to: null, body: '' }));
      setEditing(true);
    },
    cancel: () => setEditing(false),
    reset: () => setValue(base),
    set: (f: DraftField, v: string) => setValue((x) => ({ ...x, [f]: v })),
  };
}
export type DraftEdit = ReturnType<typeof useDraftEdit>;

export function DraftLetter({ draft, edit, edited, status, lines = 3, className }: { draft: DraftShape; edit?: DraftEdit; edited?: DraftEdited | null; status?: ReactNode; lines?: number; className?: string }) {
  const { t, tx, lang } = useI18n();
  const hasAr = !!(draft.body_ar || draft.subject_ar || draft.editable?.includes('body_ar'));
  const [which, setWhich] = useState<'en' | 'ar'>(lang === 'ar' && hasAr ? 'ar' : 'en');
  const [all, setAll] = useState(false);
  const ar = which === 'ar' && hasAr;
  const sf: DraftField = ar ? 'subject_ar' : 'subject';
  const bf: DraftField = ar ? 'body_ar' : 'body';
  const editing = !!edit?.editing;
  const subject = (ar ? draft.subject_ar || draft.subject : draft.subject) || '';
  const body = (ar ? draft.body_ar || draft.body : draft.body) || '';
  const paras = body.split('\n').filter((l) => l.trim());
  const can = (f: DraftField) => !!draft.editable?.includes(f);
  const tabChanged = (l: 'en' | 'ar') => !!edit && Object.keys(edit.edits).some((f) => (l === 'ar' ? f.endsWith('_ar') : !f.endsWith('_ar')));
  const by = edited?.byName ? (typeof edited.byName === 'string' ? edited.byName : tx(edited.byName)) : '';

  return (
    <div className={cx('dl', editing && 'editing', className)}>
      <div className="dl-meta">
        <span className="muted">{t('To', 'إلى')}</span>
        <span dir="ltr" className="dl-to ellipsis" title={draft.to || undefined}>
          {draft.to || t('the recipient on file', 'المستلم المسجّل')}
        </span>
        {editing && (
          <span className="dl-lock" title={t('The recipient comes from the record and cannot be changed here.', 'يأتي المستلم من السجل ولا يمكن تغييره هنا.')}>
            <Icon name="lock" size={11} />
            {t('From the record', 'من السجل')}
          </span>
        )}
        <span className="grow" />
        {hasAr && (
          <span className="dl-langs" role="tablist" aria-label={t('Language', 'اللغة')} onKeyDown={tabArrows(['en', 'ar'] as const, which, setWhich)}>
            {(['en', 'ar'] as const).map((l) => (
              <button key={l} role="tab" aria-selected={which === l} tabIndex={which === l ? 0 : -1} className={cx(which === l && 'on')} onClick={() => setWhich(l)}>
                {l === 'en' ? 'EN' : 'ع'}
                {editing && tabChanged(l) && <i className="dl-dot" aria-label={t('changed', 'تغيّر')} />}
              </button>
            ))}
          </span>
        )}
        {status}
      </div>
      {draft.toNote && (
        <p className="dl-warn" role="note">
          <Icon name="triangle-alert" size={12} />
          <span dir="auto">{tx(draft.toNote)}</span>
        </p>
      )}

      {editing && edit ? (
        <div className="dl-form" lang={ar ? 'ar' : 'en'}>
          {can(sf) && (
            <input className="input dl-subj-in" dir={ar ? 'rtl' : 'auto'} value={edit.value[sf]} onChange={(e) => edit.set(sf, e.target.value)} aria-label={t('Subject', 'الموضوع')} placeholder={t('Subject', 'الموضوع')} maxLength={300} />
          )}
          {!can(sf) && subject && (
            <b className="dl-subj" dir="auto">
              {subject}
            </b>
          )}
          {can(bf) ? (
            <textarea
              className="textarea dl-body-in"
              dir={ar ? 'rtl' : 'auto'}
              value={edit.value[bf]}
              onChange={(e) => edit.set(bf, e.target.value)}
              rows={Math.min(16, Math.max(7, edit.value[bf].split('\n').length + 1))}
              aria-label={ar ? t('Arabic text', 'النص العربي') : t('Text', 'النص')}
              maxLength={20000}
              autoFocus={!ar}
            />
          ) : (
            <p className="dl-ro small muted">{t('This part of the letter cannot be edited here.', 'لا يمكن تعديل هذا الجزء من الرسالة هنا.')}</p>
          )}
          <div className="dl-hint">
            <Icon name="scroll-text" size={12} />
            <span className="grow">
              {edit.empty
                ? t('The subject and text cannot be empty.', 'لا يمكن ترك الموضوع أو النص فارغًا.')
                : hasAr && can('body_ar') && !(edit.edits.body_ar !== undefined) && edit.edits.body !== undefined
                  ? t('You changed the English. Check the Arabic version says the same.', 'غيّرت النص الإنجليزي. تأكد من أن النسخة العربية تقول الشيء نفسه.')
                  : t('Your changes are kept with the record and in the Ledger.', 'تُحفظ تعديلاتك مع السجل وفي السجل الموثّق.')}
            </span>
            {edit.changed && (
              <button className="dl-undo" onClick={edit.reset}>
                <Icon name="undo-2" size={12} />
                {t('Undo changes', 'التراجع عن التعديلات')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {subject && (
            <b className="dl-subj" dir="auto">
              {subject}
            </b>
          )}
          <div className={cx('dl-body', (all || paras.length <= lines) && 'all')} dir="auto" lang={ar ? 'ar' : undefined}>
            {(all ? paras : paras.slice(0, lines)).map((l, i) => (
              <p key={i}>{l}</p>
            ))}
          </div>
          {(paras.length > lines || by) && (
            <div className="dl-foot">
              {paras.length > lines && (
                <button className="dl-more" onClick={() => setAll((v) => !v)}>
                  {all ? t('Show less', 'عرض أقل') : t('Read all', 'قراءة الكل')}
                  <Icon name={all ? 'chevron-up' : 'chevron-down'} size={12} />
                </button>
              )}
              <span className="grow" />
              {by && (
                <span className="dl-edited">
                  <Icon name="pencil-line" size={11} />
                  {t(`Edited by ${by}`, `عدّله ${by}`)}
                  {edited?.at && (
                    <>
                      {' · '}
                      <RelTime at={edited.at} />
                    </>
                  )}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
