// Workflow editor: the When (trigger), Check (conditions) and Do (steps) forms. Each step shows the
// sentence it produces as you edit, so people change the meaning rather than settings. Steps sit in
// one vertical list with "+" between them; any step can carry an "only when" rule.
import { useState, type ReactNode } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { useExamples } from '../../lib/session.tsx';
import { Dropdown, Field, Icon, Seg, Switch, cx } from '../../ui/index.tsx';
import { STEP_TYPES, type ApprovalMode, type Op } from '../../../server/routines/types.ts';
import { approvalRuleOn, cronValid } from '../../../server/routines/describe.ts';
import { workingDaysCron } from '../../../server/workweek.ts';
import { STEP_TEXT, TRIGGER_TEXT, entKey, findEntity, readableFields, useDescribe, type Bi, type Condition, type Meta, type MetaEntity, type MetaField, type Step, type StepType, type Trigger, type TriggerType } from './shared.tsx';

const asBi = (v: Bi | string | undefined | null): Bi => (typeof v === 'string' ? { en: v } : v || { en: '' });
const newId = () => `s_${Math.random().toString(36).slice(2, 10)}`;
const isTrue = (v: any) => v === true || v === 'true' || v === 1 || v === 'yes';

/** A labelled block for controls that are buttons (a <label> would forward clicks to them). */
function Block({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx('field', className)}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** English and Arabic side by side; either may be left empty. */
export function BiText({ value, onChange, rows = 0, placeholder }: { value: Bi | string | undefined | null; onChange: (v: Bi) => void; rows?: number; placeholder?: { en: string; ar: string } }) {
  const v = asBi(value);
  const set = (k: 'en' | 'ar', s: string) => onChange({ ...v, [k]: s });
  return (
    <div className="rt-bi">
      {(['en', 'ar'] as const).map((k) => (
        <label key={k} className="rt-bi-row">
          <span className="rt-lang" aria-hidden>
            {k === 'en' ? 'EN' : 'ع'}
          </span>
          {rows ? (
            <textarea className="textarea" rows={rows} dir={k === 'ar' ? 'rtl' : 'ltr'} lang={k} value={v[k] || ''} placeholder={placeholder?.[k]} onChange={(e) => set(k, e.target.value)} aria-label={k === 'en' ? 'English' : 'العربية'} />
          ) : (
            <input className="input" dir={k === 'ar' ? 'rtl' : 'ltr'} lang={k} value={v[k] || ''} placeholder={placeholder?.[k]} onChange={(e) => set(k, e.target.value)} aria-label={k === 'en' ? 'English' : 'العربية'} />
          )}
        </label>
      ))}
    </div>
  );
}

function ListSelect({ meta, value, onChange, optional }: { meta: Meta; value: string; onChange: (module?: string, entity?: string) => void; optional?: boolean }) {
  const { t, tx } = useI18n();
  return (
    <select
      className="select"
      value={value}
      onChange={(e) => {
        const [m, en] = e.target.value.split('/');
        onChange(m || undefined, en || undefined);
      }}
    >
      {(optional || !value) && <option value="">{optional ? t('No particular list', 'دون قائمة محددة') : t('Choose a list…', 'اختر قائمة…')}</option>}
      {meta.entities.map((x) => (
        <option key={entKey(x.module, x.entity)} value={entKey(x.module, x.entity)}>
          {tx(x.moduleName)} · {tx(x.plural)}
        </option>
      ))}
    </select>
  );
}

// ---- When -------------------------------------------------------------------------------------
/** The repeat choices offered; the first is every working day of the calendar's week, and it is the default. */
const presetsFor = (weekend?: number[]) => [`0 8 * * ${workingDaysCron(weekend)}`, '0 7 * * *', '0 7 * * 0', '0 9 1 * *', '0 * * * *'];

export function TriggerEditor({ value, onChange, meta }: { value: Trigger; onChange: (t: Trigger) => void; meta: Meta }) {
  const { t, tx } = useI18n();
  const sample = JSON.stringify({ ref: useExamples().reference || 'REF-0001' });
  const d = useDescribe(meta);
  const ent = findEntity(meta, value.module, value.entity);
  const sf = ent?.fields.find((f) => f.id === (ent.statusField || 'status'));
  const presets = presetsFor(meta.weekend);
  const set = (patch: Partial<Trigger>) => {
    const next: any = { ...value, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === '') delete next[k];
    onChange(next);
  };
  const switchType = (type: TriggerType) => {
    if (type === value.type) return;
    const first = meta.entities[0];
    const base = { module: value.module || (type === 'event' ? first?.module : undefined), entity: value.entity || (type === 'event' ? first?.entity : undefined) };
    if (type === 'event') onChange({ type, ...base, on: 'created' });
    else if (type === 'schedule') onChange({ type, ...base, cron: value.cron || presets[0] });
    else onChange({ type, ...base });
  };
  const valid = cronValid(value.cron);
  return (
    <div className="rt-form">
      <div className="rt-trig-types" role="radiogroup" aria-label={t('What starts it', 'ما الذي يبدأ سير العمل')}>
        {(['event', 'schedule', 'webhook', 'manual'] as TriggerType[]).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={value.type === k} className={cx('rt-trig-opt', value.type === k && 'on')} onClick={() => switchType(k)}>
            <Icon name={TRIGGER_TEXT[k].icon} size={18} />
            <b>{t(TRIGGER_TEXT[k].en, TRIGGER_TEXT[k].ar)}</b>
            <span className="tiny">{tx(TRIGGER_TEXT[k].help)}</span>
          </button>
        ))}
      </div>

      {value.type === 'event' && (
        <div className="rt-form-grid">
          <Field label={t('List', 'القائمة')}>
            <ListSelect meta={meta} value={entKey(value.module, value.entity)} onChange={(module, entity) => set({ module, entity, to: undefined, field: undefined })} />
          </Field>
          <Field label={t('When a record', 'عندما')}>
            <select className="select" value={value.on || 'created'} onChange={(e) => set({ on: e.target.value as any, to: undefined, field: undefined })}>
              <option value="created">{t('is added', 'يُضاف سجل')}</option>
              <option value="status_changed">{t('moves to a new state', 'تتغيّر حالة سجل')}</option>
              <option value="updated">{t('is updated', 'يُعدَّل سجل')}</option>
            </select>
          </Field>
          {value.on === 'status_changed' && sf?.options && (
            <Field label={t('New state', 'الحالة الجديدة')}>
              <select className="select" value={value.to || ''} onChange={(e) => set({ to: e.target.value || undefined })}>
                <option value="">{t('Any state', 'أي حالة')}</option>
                {sf.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {tx(o)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {value.on === 'updated' && ent && (
            <Field label={t('Only when this field changes', 'فقط عند تغيّر هذا الحقل')}>
              <select className="select" value={value.field || ''} onChange={(e) => set({ field: e.target.value || undefined })}>
                <option value="">{t('Any field', 'أي حقل')}</option>
                {ent.fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {tx(f.label)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      )}

      {value.type === 'schedule' && (
        <>
          <Block label={t('Repeat', 'التكرار')}>
            <div className="rt-chips">
              {presets.map((p) => (
                <button key={p} type="button" className={cx('rt-chip', value.cron === p && 'on')} onClick={() => set({ cron: p })}>
                  {d.cron(p)}
                </button>
              ))}
            </div>
          </Block>
          <div className="rt-form-grid">
            <Field
              label={t('Exact schedule (cron, Dubai time)', 'الجدول الدقيق (صيغة cron بتوقيت دبي)')}
              hint={valid ? <span className="rt-ok-line">{d.cron(value.cron)}</span> : <span className="rt-err">{t('Five parts: minute, hour, day of month, month, day of week.', 'خمسة أجزاء: الدقيقة، الساعة، يوم الشهر، الشهر، يوم الأسبوع.')}</span>}
            >
              <input className="input mono" dir="ltr" value={value.cron || ''} onChange={(e) => set({ cron: e.target.value })} spellCheck={false} />
            </Field>
            <Field label={t('About which list (optional)', 'القائمة المعنية (اختياري)')}>
              <ListSelect meta={meta} optional value={entKey(value.module, value.entity)} onChange={(module, entity) => set({ module, entity, ...(module ? {} : { each: undefined }) })} />
            </Field>
          </div>
          {ent && (
            <Block label={t('Each time it runs', 'في كل مرة يعمل')} hint={value.each ? t('One run per record that passes the check and has no run in progress.', 'تشغيل واحد لكل سجل يجتاز الفحص وليس له تشغيل جارٍ.') : t('One run that looks at the list as a whole, such as a digest.', 'تشغيل واحد يتناول القائمة كلها، مثل الملخص.')}>
              <div className="row gap-8">
                <Switch on={!!value.each} onChange={(on) => set({ each: on || undefined })} label={t('Run for each record', 'التشغيل لكل سجل')} />
                <span className="small">{value.each ? t(`Run for each ${tx(ent.label).toLowerCase()} that qualifies`, `التشغيل لكل ${tx(ent.label)} ينطبق عليه الشرط`) : t('Run once', 'التشغيل مرة واحدة')}</span>
              </div>
            </Block>
          )}
        </>
      )}

      {(value.type === 'webhook' || value.type === 'manual') && (
        <div className="rt-form-grid">
          <Field
            label={t('Works on records from (optional)', 'يعمل على سجلات من (اختياري)')}
            hint={value.type === 'webhook' ? t(`The caller sends the record reference, e.g. ${sample}. The address and secret token appear after saving.`, `يرسل النظام المستدعي مرجع السجل، مثل ${sample}. يظهر العنوان والرمز السري بعد الحفظ.`) : t('When run by hand, you pick the record.', 'عند التشغيل اليدوي تختار السجل بنفسك.')}
          >
            <ListSelect meta={meta} optional value={entKey(value.module, value.entity)} onChange={(module, entity) => set({ module, entity })} />
          </Field>
        </div>
      )}
    </div>
  );
}

// ---- Check ------------------------------------------------------------------------------------
function opsFor(type: string): Op[] {
  if (type === 'boolean') return ['eq'];
  if (type === 'select' || type === 'status') return ['eq', 'neq', 'in', 'not_in', 'empty', 'not_empty'];
  if (type === 'number' || type === 'money') return ['gt', 'lt', 'eq', 'neq', 'empty', 'not_empty'];
  if (type === 'date' || type === 'datetime') return ['within_days', 'older_than_days', 'empty', 'not_empty'];
  if (type === 'user' || type === 'person') return ['eq', 'neq', 'empty', 'not_empty'];
  return ['contains', 'starts_with', 'eq', 'neq', 'empty', 'not_empty'];
}
const OP_TEXT: Record<Op, { en: string; ar: string }> = {
  eq: { en: 'is', ar: 'يساوي' },
  neq: { en: 'is not', ar: 'لا يساوي' },
  empty: { en: 'is empty', ar: 'فارغ' },
  not_empty: { en: 'is filled in', ar: 'مُعبّأ' },
  gt: { en: 'is more than', ar: 'أكبر من' },
  lt: { en: 'is less than', ar: 'أقل من' },
  contains: { en: 'contains', ar: 'يحتوي على' },
  in: { en: 'is one of', ar: 'أحد الخيارات' },
  not_in: { en: 'is none of', ar: 'ليس أيًا من' },
  starts_with: { en: 'starts with', ar: 'يبدأ بـ' },
  within_days: { en: 'falls within the next', ar: 'يحل خلال' },
  older_than_days: { en: 'was more than … ago', ar: 'مضى عليه أكثر من' },
};
const defaultValue = (f: MetaField | undefined, op: Op) => {
  if (!f || op === 'empty' || op === 'not_empty') return undefined;
  if (f.type === 'boolean') return false;
  if (op === 'within_days' || op === 'older_than_days') return 5;
  if (op === 'in' || op === 'not_in') return f.options?.slice(0, 1).map((o) => o.id) || [];
  if (f.options?.length) return f.options[0].id;
  return '';
};

function ValueInput({ f, op, value, onChange, meta }: { f: MetaField | undefined; op: Op; value: any; onChange: (v: any) => void; meta: Meta }) {
  const { t, tx } = useI18n();
  if (!f || op === 'empty' || op === 'not_empty') return null;
  if (f.type === 'boolean')
    return (
      <Seg
        options={[
          { id: 'true', label: t('Yes', 'نعم') },
          { id: 'false', label: t('No', 'لا') },
        ]}
        value={isTrue(value) ? 'true' : 'false'}
        onChange={(v) => onChange(v === 'true')}
      />
    );
  if (op === 'within_days' || op === 'older_than_days')
    return (
      <span className="rt-num">
        <input className="input" type="number" min={0} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} aria-label={t('Days', 'الأيام')} />
        <span className="small muted">{t('days', 'يوم')}</span>
      </span>
    );
  if (f.options?.length && (op === 'in' || op === 'not_in')) {
    const list: string[] = Array.isArray(value) ? value : String(value || '').split(',').filter(Boolean);
    return (
      <div className="rt-chips">
        {f.options.map((o) => {
          const on = list.includes(o.id);
          return (
            <button key={o.id} type="button" className={cx('rt-chip sm', on && 'on')} aria-pressed={on} onClick={() => onChange(on ? list.filter((x) => x !== o.id) : [...list, o.id])}>
              {on && <Icon name="check" size={12} />}
              {tx(o)}
            </button>
          );
        })}
      </div>
    );
  }
  if (f.options?.length)
    return (
      <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {f.options.map((o) => (
          <option key={o.id} value={o.id}>
            {tx(o)}
          </option>
        ))}
      </select>
    );
  if (f.type === 'user' || f.type === 'person')
    return (
      <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('Choose a person…', 'اختر شخصًا…')}</option>
        {meta.people.map((p) => (
          <option key={p.id} value={p.id}>
            {tx(p.name)}
          </option>
        ))}
      </select>
    );
  if (f.type === 'number' || f.type === 'money')
    return <input className="input" type="number" dir="ltr" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} aria-label={tx(f.label)} />;
  return <input className="input" dir="auto" value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label={tx(f.label)} />;
}

export function ConditionsEditor({ list, onChange, entity, meta }: { list: Condition[]; onChange: (l: Condition[]) => void; entity: MetaEntity | undefined; meta: Meta }) {
  const { t, tx } = useI18n();
  const fields = readableFields(entity).filter((f) => f.type !== 'file');
  if (!entity) return <p className="small muted rt-hint-box">{t('Choose a list under When to add conditions.', 'اختر قائمة في قسم «عندما» لإضافة الشروط.')}</p>;
  const put = (i: number, c: Condition) => onChange(list.map((x, j) => (j === i ? c : x)));
  return (
    <div className="rt-conds">
      {list.map((c, i) => {
        const f = fields.find((x) => x.id === c.field);
        const ops = opsFor(f?.type || 'text');
        return (
          <div key={i} className="rt-cond">
            <span className="rt-cond-join">{i === 0 ? t('If', 'إذا') : t('and', 'و')}</span>
            <select
              className="select rt-cond-field"
              value={c.field}
              aria-label={t('Field', 'الحقل')}
              onChange={(e) => {
                const nf = fields.find((x) => x.id === e.target.value);
                const op = opsFor(nf?.type || 'text')[0];
                put(i, { field: e.target.value, op, value: defaultValue(nf, op) });
              }}
            >
              {!f && <option value={c.field}>{c.field}</option>}
              {fields.map((x) => (
                <option key={x.id} value={x.id}>
                  {tx(x.label)}
                </option>
              ))}
            </select>
            {ops.length > 1 ? (
              <select className="select rt-cond-opsel" value={c.op} aria-label={t('Condition', 'الشرط')} onChange={(e) => put(i, { ...c, op: e.target.value as Op, value: defaultValue(f, e.target.value as Op) })}>
                {ops.map((o) => (
                  <option key={o} value={o}>
                    {t(OP_TEXT[o].en, OP_TEXT[o].ar)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="small subtle rt-cond-op rt-cond-opsel">{t(OP_TEXT[c.op].en, OP_TEXT[c.op].ar)}</span>
            )}
            <div className="rt-cond-val">
              <ValueInput f={f} op={c.op} value={c.value} onChange={(v) => put(i, { ...c, value: v })} meta={meta} />
            </div>
            <button type="button" className="btn icon sm ghost rt-cond-del" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label={t('Remove condition', 'حذف الشرط')} title={t('Remove condition', 'حذف الشرط')}>
              <Icon name="x" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="btn sm ghost rt-add-cond"
        onClick={() => {
          const f = fields.find((x) => x.type === 'boolean') || fields[0];
          const op = opsFor(f?.type || 'text')[0];
          onChange([...list, { field: f?.id || '', op, value: defaultValue(f, op) }]);
        }}
      >
        <Icon name="plus" />
        {list.length ? t('Add another condition', 'إضافة شرط آخر') : t('Add a condition', 'إضافة شرط')}
      </button>
    </div>
  );
}

// ---- Do ---------------------------------------------------------------------------------------
function TargetSelect({ value, onChange, meta, fallback }: { value: string | undefined; onChange: (v: string) => void; meta: Meta; fallback: 'assignee' | 'owner' }) {
  const { t, tx } = useI18n();
  const d = useDescribe(meta);
  const roles = ['section_head', 'director', 'officer', 'desk_owner', 'admin'].filter((r) => meta.roles.some((x) => x.id === r));
  const label = (id: string) => d.target(id, fallback);
  return (
    <select className="select" value={value || fallback} onChange={(e) => onChange(e.target.value)}>
      <optgroup label={t('From the workflow', 'من سير العمل')}>
        <option value="assignee">{label('assignee')}</option>
        <option value="owner">{label('owner')}</option>
      </optgroup>
      <optgroup label={t('Teams', 'الفرق')}>
        {meta.desks.map((x) => (
          <option key={x.id} value={`group:${x.id}`}>
            {label(`group:${x.id}`)}
          </option>
        ))}
      </optgroup>
      <optgroup label={t('Everyone with a role', 'كل من يحمل دورًا')}>
        {roles.map((r) => (
          <option key={r} value={`role:${r}`}>
            {label(`role:${r}`)}
          </option>
        ))}
      </optgroup>
      <optgroup label={t('A person', 'شخص محدد')}>
        {meta.people.map((p) => (
          <option key={p.id} value={p.id}>
            {tx(p.name)}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

const PLACEHOLDER_HINT = { en: 'Use {{field}} to insert a value from the record, for example {{ref}} or {{applicant_name}}.', ar: 'استخدم {{field}} لإدراج قيمة من السجل، مثل {{ref}} أو {{applicant_name}}.' };

/** Who signs off, how they decide, the deadline and who it goes to when late, and what they see. */
function ApprovalForm({ s, set, ent, meta }: { s: Step; set: (p: Partial<Step>) => void; ent: MetaEntity | undefined; meta: Meta }) {
  const { t, tx } = useI18n();
  const list = s.approvers?.length ? s.approvers : ['role:section_head'];
  const many = list.length > 1 || list.some((x) => x.startsWith('role:') || x.startsWith('group:'));
  const shown = new Set(s.show || []);
  const showable = (ent?.fields || []).filter((f) => !['longtext', 'file'].includes(f.type));
  const decline = s.on_reject?.field ? showable.find((f) => f.id === s.on_reject!.field) : undefined;
  return (
    <div className="rt-approval-form">
      <Block label={t('Who signs off', 'مَن يعتمد')} hint={list.length > 1 && s.mode === 'sequence' ? t('In this order, top to bottom.', 'بهذا الترتيب من الأعلى إلى الأسفل.') : undefined}>
        <ol className="rt-approvers">
          {list.map((a, i) => (
            <li key={i}>
              <span className="rt-approver-n">{i + 1}</span>
              <TargetSelect value={a} onChange={(v) => set({ approvers: list.map((x, j) => (j === i ? v : x)) })} meta={meta} fallback="owner" />
              {list.length > 1 && (
                <button type="button" className="btn icon sm ghost" onClick={() => set({ approvers: list.filter((_, j) => j !== i) })} aria-label={t('Remove approver', 'إزالة المعتمد')} title={t('Remove approver', 'إزالة المعتمد')}>
                  <Icon name="x" />
                </button>
              )}
            </li>
          ))}
        </ol>
        {list.length < 5 && (
          <button type="button" className="btn sm ghost rt-add-approver" onClick={() => set({ approvers: [...list, 'owner'] })}>
            <Icon name="plus" />
            {t('Add an approver', 'إضافة معتمد')}
          </button>
        )}
      </Block>
      {many && (
        <Block label={t('How they decide', 'طريقة القرار')}>
          <Seg<ApprovalMode>
            value={s.mode || 'any'}
            onChange={(mode) => set({ mode, min: mode === 'any' ? s.min : undefined })}
            options={[
              { id: 'any', label: t('Any one', 'أيٌّ منهم'), icon: 'user-check' },
              { id: 'all', label: t('Everyone', 'الجميع'), icon: 'users' },
              ...(list.length > 1 ? [{ id: 'sequence' as const, label: t('In turn', 'بالتتابع'), icon: 'list-ordered' }] : []),
            ]}
          />
          {(s.mode || 'any') === 'any' && (
            <label className="row gap-8 small rt-quorum">
              {t('Approvals needed', 'عدد الموافقات المطلوبة')}
              <select className="input sm" value={s.min || 1} onChange={(e) => set({ min: Number(e.target.value) > 1 ? Number(e.target.value) : undefined })}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? t('One is enough', 'يكفي واحد') : t(`Any ${n}`, `أي ${n}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </Block>
      )}
      <div className="rt-form-grid">
        <Field label={t('Answer within (hours)', 'الرد خلال (ساعات)')} hint={t('Leave empty for no deadline.', 'اتركه فارغًا دون موعد نهائي.')}>
          <input className="input" type="number" min={0} step={1} dir="ltr" value={s.sla_hours ?? ''} onChange={(e) => set({ sla_hours: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) || undefined })} />
        </Field>
        <Block label={t('If late, pass it to', 'إن تأخر يُحال إلى')}>
          <div className="row gap-8">
            <Switch on={!!s.escalate_to} onChange={(on) => set({ escalate_to: on ? 'role:director' : undefined })} label={t('Escalate when late', 'التصعيد عند التأخر')} />
            {s.escalate_to ? <TargetSelect value={s.escalate_to} onChange={(escalate_to) => set({ escalate_to })} meta={meta} fallback="owner" /> : <span className="small muted">{t('Only remind the owner', 'تذكير المالك فقط')}</span>}
          </div>
        </Block>
      </div>
      {showable.length > 0 && (
        <Block label={t('Show on the sign-off card', 'يظهر في بطاقة الاعتماد')}>
          <div className="rt-show-chips">
            {showable.map((f) => {
              const on = shown.has(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  className={cx('rt-chip sm', on && 'on')}
                  aria-pressed={on}
                  disabled={!on && shown.size >= 8}
                  onClick={() => set({ show: on ? (s.show || []).filter((x) => x !== f.id) : [...(s.show || []), f.id] })}
                >
                  {on && <Icon name="check" size={12} />}
                  {tx(f.label)}
                </button>
              );
            })}
          </div>
        </Block>
      )}
      <div className="rt-form-grid">
        <Field label={t('When declined, also set (optional)', 'عند الرفض، عيّن أيضًا (اختياري)')}>
          <select className="select" value={s.on_reject?.field || ''} onChange={(e) => set({ on_reject: e.target.value ? { field: e.target.value, value: showable.find((f) => f.id === e.target.value)?.options?.[0]?.id ?? '' } : null })}>
            <option value="">{t('Nothing else', 'لا شيء آخر')}</option>
            {showable.map((f) => (
              <option key={f.id} value={f.id}>
                {tx(f.label)}
              </option>
            ))}
          </select>
        </Field>
        {decline && (
          <Block label={t('To', 'إلى')}>
            <ValueInput f={decline} op="eq" value={s.on_reject?.value} onChange={(value) => set({ on_reject: { field: decline.id, value } })} meta={meta} />
          </Block>
        )}
      </div>
      <p className="tiny muted rt-inline-note">
        <Icon name="shield-check" size={13} />
        {t('Only a person can approve. Declining needs a reason, which goes on the record. A missed deadline escalates; it never approves by itself.', 'لا يعتمد إلا شخص. يحتاج الرفض إلى سبب يُسجَّل في السجل. تجاوز الموعد يُصعِّد ولا يعتمد تلقائيًا أبدًا.')}
      </p>
      {(approvalRuleOn(s, ent) || s.maker_checker === false) && (
        <Block
          label={t('Four-eyes rule', 'قاعدة الاعتماد المزدوج')}
          hint={
            s.maker_checker === false
              ? t('One person may raise this and sign it off. Say why.', 'يجوز لشخص واحد أن يرفع هذا الطلب ويعتمده. اذكر السبب.')
              : t('The person who raised this, the person it is for, anyone who changed the amount or the bank details, and anyone who signed an earlier step cannot approve it.', 'لا يعتمد الطلب من رفعه، ولا صاحبه، ولا من غيّر المبلغ أو بيانات الحساب، ولا من اعتمد خطوة سابقة.')
          }
        >
          <div className="row gap-8">
            <Switch on={s.maker_checker !== false} onChange={(on) => set(on ? { maker_checker: true, maker_checker_reason: undefined } : { maker_checker: false })} label={t('Four-eyes rule', 'قاعدة الاعتماد المزدوج')} />
            <span className="small">{s.maker_checker === false ? t('Off for this sign-off', 'موقفة لهذا الاعتماد') : t('On for this sign-off', 'مفعّلة لهذا الاعتماد')}</span>
          </div>
          {s.maker_checker === false && (
            <Field label={t('Why one person may do both', 'سبب جمع الواجبين لشخص واحد')} hint={t('This reason is kept with the workflow.', 'يُحفظ هذا السبب مع سير العمل.')}>
              <textarea className="textarea" rows={2} dir="auto" value={s.maker_checker_reason || ''} onChange={(e) => set({ maker_checker_reason: e.target.value })} />
            </Field>
          )}
        </Block>
      )}
    </div>
  );
}

function StepForm({ step: s, onChange, trigger, meta, prior }: { step: Step; onChange: (s: Step) => void; trigger: Trigger; meta: Meta; prior: Step[] }) {
  const { t, tx } = useI18n();
  const examples = useExamples();
  const ent = findEntity(meta, trigger.module, trigger.entity);
  const set = (patch: Partial<Step>) => onChange({ ...s, ...patch });
  const writable = (ent?.fields || []).filter((f) => f.type !== 'file');
  const longtext = (ent?.fields || []).filter((f) => f.type === 'longtext');
  const outputs = prior.filter((p) => p.type === 'run_agent' && p.output).map((p) => p.output!);
  switch (s.type) {
    case 'check':
      return <ConditionsEditor list={s.conditions || []} onChange={(conditions) => set({ conditions })} entity={ent} meta={meta} />;
    case 'approval':
      return <ApprovalForm s={s} set={set} ent={ent} meta={meta} />;
    case 'set_field': {
      const links = (ent?.fields || []).filter((f) => f.type === 'ref' && f.entity);
      const via = links.find((f) => f.id === s.target);
      const onEnt = via ? findEntity(meta, via.module || trigger.module, via.entity) : ent;
      const fieldsHere = via ? (onEnt?.fields || []).filter((f) => f.type !== 'file') : writable;
      const f = fieldsHere.find((x) => x.id === s.field);
      return (
        <div className="rt-form-grid">
          {links.length > 0 && (
            <Field label={t('On', 'على')}>
              <select className="select" value={s.target || ''} onChange={(e) => set({ target: e.target.value || undefined, field: undefined, value: '' })}>
                <option value="">{t('This record', 'هذا السجل')}</option>
                {links.map((x) => (
                  <option key={x.id} value={x.id}>
                    {t('The linked ', 'المرتبط: ')}
                    {tx(x.label)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label={t('Field', 'الحقل')}>
            <select className="select" value={s.field || ''} onChange={(e) => set({ field: e.target.value, value: defaultValue(fieldsHere.find((x) => x.id === e.target.value), 'eq') })}>
              {!s.field && <option value="">{t('Choose a field…', 'اختر حقلًا…')}</option>}
              {fieldsHere.map((x) => (
                <option key={x.id} value={x.id}>
                  {tx(x.label)}
                </option>
              ))}
            </select>
          </Field>
          {f && (f.type === 'date' || f.type === 'datetime') && (
            <Field label={t('Value', 'القيمة')}>
              <Seg value={s.value === '{{today}}' ? 'today' : 'pick'} onChange={(v) => set({ value: v === 'today' ? '{{today}}' : '' })} options={[{ id: 'today', label: t('The day it runs', 'يوم التشغيل') }, { id: 'pick', label: t('A fixed date', 'تاريخ محدد') }]} />
            </Field>
          )}
          {f && s.value !== '{{today}}' && (
            <Block label={t('New value', 'القيمة الجديدة')}>
              <ValueInput f={f} op="eq" value={s.value} onChange={(value) => set({ value })} meta={meta} />
            </Block>
          )}
        </div>
      );
    }
    case 'add_note':
      return (
        <Block label={t('Note', 'الملاحظة')} hint={tx(PLACEHOLDER_HINT)}>
          <BiText value={s.text} onChange={(text) => set({ text })} rows={3} />
        </Block>
      );
    case 'draft_message': {
      const emails = (ent?.fields || []).filter((f) => f.type === 'email');
      const known = ['contact', 'applicant', 'citizen', 'customer', ...emails.map((f) => f.id)];
      const custom = !!s.to && !known.includes(s.to);
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('To', 'إلى')}>
              <select className="select" value={custom ? '__custom' : s.to || 'applicant'} onChange={(e) => set({ to: e.target.value === '__custom' ? 'name@example.ae' : e.target.value })}>
                <option value="contact">{t('The contact on file', 'جهة الاتصال المسجلة')}</option>
                <option value="applicant">{t('The applicant', 'مقدم الطلب')}</option>
                <option value="citizen">{t('The citizen', 'المتعامل')}</option>
                <option value="customer">{t('The customer', 'العميل')}</option>
                {emails.map((f) => (
                  <option key={f.id} value={f.id}>
                    {tx(f.label)}
                  </option>
                ))}
                <option value="__custom">{t('Another address…', 'عنوان آخر…')}</option>
              </select>
            </Field>
            {custom && (
              <Field label={t('Email address', 'البريد الإلكتروني')}>
                <input className="input" dir="ltr" type="email" value={s.to || ''} onChange={(e) => set({ to: e.target.value })} />
              </Field>
            )}
            <Field label={t('Template', 'النموذج')}>
              <select className="select" value={s.template || ''} onChange={(e) => set({ template: e.target.value || undefined })}>
                <option value="">{t('No template: write the text', 'دون نموذج: كتابة النص')}</option>
                {meta.templates.map((x) => (
                  <option key={x.id} value={x.id}>
                    {tx(x.title)}
                  </option>
                ))}
              </select>
            </Field>
            {longtext.length > 0 && (
              <Field label={t('Also save the draft in', 'حفظ المسودة أيضًا في')}>
                <select className="select" value={s.write_to || ''} onChange={(e) => set({ write_to: e.target.value || undefined })}>
                  <option value="">{t('Messages on the record only', 'رسائل السجل فقط')}</option>
                  {longtext.map((f) => (
                    <option key={f.id} value={f.id}>
                      {tx(f.label)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {!s.template && (
            <Block label={t('Message', 'نص الرسالة')} hint={tx(PLACEHOLDER_HINT)}>
              <BiText value={s.text} onChange={(text) => set({ text })} rows={4} />
            </Block>
          )}
          <p className="tiny muted rt-inline-note">
            <Icon name="shield-check" size={13} />
            {t('Drafts are saved on the record for a person to review. Nothing is sent from here.', 'تُحفظ المسودات في السجل ليراجعها موظف، ولا يُرسل شيء من هنا.')}
          </p>
        </>
      );
    }
    case 'wait':
      return (
        <div className="rt-wait-grid">
          {(
            [
              ['days', t('Days', 'أيام')],
              ['hours', t('Hours', 'ساعات')],
              ['minutes', t('Minutes', 'دقائق')],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <input className="input" type="number" min={0} dir="ltr" value={s[k] ?? ''} onChange={(e) => set({ [k]: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) } as any)} />
            </Field>
          ))}
        </div>
      );
    case 'remind':
      return (
        <>
          <Field label={t('Who', 'مَن')}>
            <TargetSelect value={s.to} onChange={(to) => set({ to })} meta={meta} fallback="assignee" />
          </Field>
          <Block label={t('Extra words (optional)', 'نص إضافي (اختياري)')}>
            <BiText value={s.text} onChange={(text) => set({ text })} />
          </Block>
          <p className="tiny muted rt-inline-note">
            <Icon name="info" size={13} />
            {t('The reminder is skipped if the record no longer matches the check.', 'يُتخطّى التذكير إن لم يعد السجل مطابقًا للشروط.')}
          </p>
        </>
      );
    case 'notify':
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('Who', 'مَن')}>
              <TargetSelect value={s.to} onChange={(to) => set({ to })} meta={meta} fallback="owner" />
            </Field>
            {(outputs.length > 0 || s.content) && (
              <Field label={t('Include', 'المحتوى')}>
                <select className="select" value={s.content || ''} onChange={(e) => set({ content: e.target.value || undefined })}>
                  <option value="">{t('The text below', 'النص أدناه')}</option>
                  {[...new Set([...outputs, ...(s.content ? [s.content] : [])])].map((o) => (
                    <option key={o} value={o}>
                      {o === 'digest' ? t('The summary Sullam wrote', 'الملخص الذي كتبه سُلّم') : o}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {!s.content && (
            <Block label={t('Message', 'نص الإشعار')} hint={tx(PLACEHOLDER_HINT)}>
              <BiText value={s.text} onChange={(text) => set({ text })} rows={2} />
            </Block>
          )}
        </>
      );
    case 'run_agent': {
      const mode = s.write_to ? 'field' : s.output ? 'var' : 'none';
      return (
        <>
          <Field label={t('Instruction for Sullam', 'التكليف الموجّه إلى سُلّم')}>
            <textarea className="textarea" rows={3} dir="auto" value={s.prompt || ''} onChange={(e) => set({ prompt: e.target.value })} placeholder={tx(examples.stepPrompt)} />
          </Field>
          <Block label={t('Keep the answer', 'الاحتفاظ بالإجابة')}>
            <Seg
              value={mode}
              onChange={(m) => set(m === 'field' ? { write_to: longtext[0]?.id, output: undefined } : m === 'var' ? { output: 'digest', write_to: undefined } : { output: undefined, write_to: undefined })}
              options={[
                { id: 'none', label: t('In the job', 'في المهمة') },
                ...(longtext.length ? [{ id: 'field' as const, label: t('On the record', 'في السجل') }] : []),
                { id: 'var', label: t('For a later step', 'لخطوة لاحقة') },
              ]}
            />
          </Block>
          {mode === 'field' && (
            <Field label={t('Field', 'الحقل')}>
              <select className="select" value={s.write_to || ''} onChange={(e) => set({ write_to: e.target.value })}>
                {longtext.map((f) => (
                  <option key={f.id} value={f.id}>
                    {tx(f.label)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {mode === 'var' && (
            <Field label={t('Name for later steps', 'اسم للخطوات اللاحقة')} hint={t('A Notify step can then send it, e.g. the weekly summary.', 'يمكن لخطوة الإشعار إرساله لاحقًا، مثل الملخص الأسبوعي.')}>
              <input className="input mono" dir="ltr" value={s.output || ''} onChange={(e) => set({ output: e.target.value.replace(/[^a-z0-9_]/gi, '').toLowerCase() })} />
            </Field>
          )}
          <p className="tiny muted rt-inline-note">
            <Icon name="shield-check" size={13} />
            {t(
              "Runs as a background job under the workflow owner's authority, at the desk's Trust Ladder rung. When its answer reaches other people, it reads only the notes shared with everyone, never its owner’s own memory or conversations.",
              'يعمل مهمةً في الخلفية بصلاحيات مالك سير العمل وعلى درجة سلّم الثقة الخاصة بالمكتب. وحين تصل إجابته إلى آخرين، لا يقرأ إلا الملاحظات المشتركة مع الجميع، لا ذاكرة مالكه الخاصة ولا محادثاته.',
            )}
          </p>
        </>
      );
    }
    case 'create_record': {
      const target = findEntity(meta, s.module, s.entity);
      const data = Object.entries(s.data || {});
      const fields = (target?.fields || []).filter((f) => f.type !== 'file');
      const setData = (rows: [string, any][]) => set({ data: Object.fromEntries(rows.filter(([k]) => k)) });
      return (
        <>
          <Field label={t('Add to the list', 'الإضافة إلى القائمة')}>
            <ListSelect meta={meta} value={entKey(s.module, s.entity)} onChange={(module, entity) => set({ module, entity, data: {} })} />
          </Field>
          {target && (
            <Block label={t('Values', 'القيم')} hint={tx(PLACEHOLDER_HINT)}>
              <div className="rt-kv-edit">
                {data.map(([k, v], i) => (
                  <div key={i} className="rt-kv-row">
                    <select className="select" value={k} onChange={(e) => setData(data.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} aria-label={t('Field', 'الحقل')}>
                      {fields.map((f) => (
                        <option key={f.id} value={f.id} disabled={f.id !== k && data.some(([x]) => x === f.id)}>
                          {tx(f.label)}
                        </option>
                      ))}
                    </select>
                    <input className="input" dir="auto" value={String(v ?? '')} onChange={(e) => setData(data.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} aria-label={t('Value', 'القيمة')} />
                    <button type="button" className="btn icon sm ghost" onClick={() => setData(data.filter((_, j) => j !== i))} aria-label={t('Remove', 'حذف')}>
                      <Icon name="x" />
                    </button>
                  </div>
                ))}
                {fields.some((f) => !data.some(([x]) => x === f.id)) && (
                  <button type="button" className="btn sm ghost rt-add-cond" onClick={() => setData([...data, [fields.find((f) => !data.some(([x]) => x === f.id))!.id, '']])}>
                    <Icon name="plus" />
                    {t('Add a value', 'إضافة قيمة')}
                  </button>
                )}
              </div>
            </Block>
          )}
        </>
      );
    }
    case 'create_series': {
      const target = findEntity(meta, s.module, s.entity);
      const links = (target?.fields || []).filter((f) => f.type === 'ref' && f.entity === trigger.entity && (f.module || s.module) === trigger.module);
      const data = Object.entries(s.data || {});
      const fields = (target?.fields || []).filter((f) => f.type !== 'file' && f.id !== s.link);
      const setData = (rows: [string, any][]) => set({ data: Object.fromEntries(rows.filter(([k]) => k)) });
      const nums = (ent?.fields || []).filter((f) => f.type === 'number');
      const dates = (ent?.fields || []).filter((f) => f.type === 'date');
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('Create in the list', 'الإنشاء في القائمة')}>
              <ListSelect meta={meta} value={entKey(s.module, s.entity)} onChange={(module, entity) => set({ module, entity, data: {}, link: undefined })} />
            </Field>
            <Field label={t('Linked back through', 'الربط عبر')} hint={links.length ? undefined : t('This list has no field that points to the record starting the workflow.', 'لا يوجد في هذه القائمة حقل يشير إلى السجل الذي يبدأ سير العمل.')}>
              <select className="select" value={s.link || ''} onChange={(e) => set({ link: e.target.value })}>
                {!s.link && <option value="">{t('Choose a field…', 'اختر حقلًا…')}</option>}
                {links.map((x) => (
                  <option key={x.id} value={x.id}>
                    {tx(x.label)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="rt-form-grid">
            <Field label={t('How many', 'العدد')} hint={t('A number, or a field such as {{instalments}}.', 'رقم، أو حقل مثل {{instalments}}.')}>
              <input className="input mono" dir="ltr" list="rt-series-count" value={String(s.count ?? '')} onChange={(e) => set({ count: /^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value })} />
              <datalist id="rt-series-count">
                {nums.map((f) => (
                  <option key={f.id} value={`{{${f.id}}}`}>
                    {tx(f.label)}
                  </option>
                ))}
              </datalist>
            </Field>
            <Field label={t('First date', 'التاريخ الأول')}>
              <select className="select" value={s.start || '{{today}}'} onChange={(e) => set({ start: e.target.value })}>
                <option value="{{today}}">{t('The day it runs', 'يوم التشغيل')}</option>
                {dates.map((f) => (
                  <option key={f.id} value={`{{${f.id}}}`}>
                    {tx(f.label)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('Every', 'كل')}>
              <select className="select" value={s.every_months || 1} onChange={(e) => set({ every_months: Number(e.target.value) })}>
                {[1, 2, 3, 6, 12].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? t('Month', 'شهر') : n === 12 ? t('Year', 'سنة') : t(`${n} months`, `${n} أشهر`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {target && (
            <Block label={t('Values for each one', 'القيم لكل بند')} hint={t('{{n}} is its number, {{due}} its date, {{parent.field}} reads the record that started it. Start with = for a formula, e.g. =round(annual_rent / 4, 2).', '‏{{n}} رقم البند، و{{due}} تاريخه، و{{parent.field}} يقرأ السجل الأصلي. ابدأ بـ = لكتابة صيغة.')}>
              <div className="rt-kv-edit">
                {data.map(([k, v], i) => (
                  <div key={i} className="rt-kv-row">
                    <select className="select" value={k} onChange={(e) => setData(data.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} aria-label={t('Field', 'الحقل')}>
                      {fields.map((f) => (
                        <option key={f.id} value={f.id} disabled={f.id !== k && data.some(([x]) => x === f.id)}>
                          {tx(f.label)}
                        </option>
                      ))}
                    </select>
                    <input className="input mono" dir="ltr" value={String(v ?? '')} onChange={(e) => setData(data.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} aria-label={t('Value', 'القيمة')} />
                    <button type="button" className="btn icon sm ghost" onClick={() => setData(data.filter((_, j) => j !== i))} aria-label={t('Remove', 'حذف')}>
                      <Icon name="x" />
                    </button>
                  </div>
                ))}
                {fields.some((f) => !data.some(([x]) => x === f.id)) && (
                  <button type="button" className="btn sm ghost rt-add-cond" onClick={() => setData([...data, [fields.find((f) => !data.some(([x]) => x === f.id))!.id, '']])}>
                    <Icon name="plus" />
                    {t('Add a value', 'إضافة قيمة')}
                  </button>
                )}
              </div>
            </Block>
          )}
          <p className="tiny muted rt-inline-note">
            <Icon name="shield-check" size={13} />
            {t('Runs once per record: if linked records already exist, nothing is added.', 'يعمل مرة واحدة لكل سجل: إن وُجدت سجلات مرتبطة لا يُضاف شيء.')}
          </p>
        </>
      );
    }
    case 'update_related': {
      const linking = meta.entities.filter((x) => x.fields.some((f) => f.type === 'ref' && f.entity === trigger.entity && (f.module || x.module) === trigger.module));
      const target = findEntity(meta, s.module || trigger.module, s.entity);
      const links = (target?.fields || []).filter((f) => f.type === 'ref' && f.entity === trigger.entity && (f.module || target!.module) === trigger.module);
      const data = Object.entries(s.data || {});
      const fields = (target?.fields || []).filter((f) => f.type !== 'file' && f.id !== s.link);
      const setData = (rows: [string, any][]) => set({ data: Object.fromEntries(rows.filter(([k]) => k)) });
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('Linked list', 'القائمة المرتبطة')} hint={linking.length ? undefined : t('No list links to the record that starts this workflow.', 'لا توجد قائمة ترتبط بالسجل الذي يبدأ سير العمل.')}>
              <select
                className="select"
                value={target ? entKey(target.module, target.entity) : ''}
                onChange={(e) => {
                  const x = linking.find((l) => entKey(l.module, l.entity) === e.target.value);
                  const link = x?.fields.find((f) => f.type === 'ref' && f.entity === trigger.entity)?.id;
                  set({ module: x?.module, entity: x?.entity, link, conditions: [], data: {} });
                }}
              >
                {!target && <option value="">{t('Choose a list…', 'اختر قائمة…')}</option>}
                {linking.map((x) => (
                  <option key={entKey(x.module, x.entity)} value={entKey(x.module, x.entity)}>
                    {tx(x.moduleName)} · {tx(x.plural)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('Linked through', 'الربط عبر')}>
              <select className="select" value={s.link || ''} onChange={(e) => set({ link: e.target.value })}>
                {!s.link && <option value="">{t('Choose a field…', 'اختر حقلًا…')}</option>}
                {links.map((x) => (
                  <option key={x.id} value={x.id}>
                    {tx(x.label)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {target && (
            <Block label={t('Only the ones where', 'فقط السجلات التي')} hint={t('Leave empty to change every linked record.', 'اتركه فارغًا لتغيير كل السجلات المرتبطة.')}>
              <ConditionsEditor list={s.conditions || []} onChange={(conditions) => set({ conditions })} entity={target} meta={meta} />
            </Block>
          )}
          {target && (
            <Block label={t('Set', 'تعيين')} hint={tx(PLACEHOLDER_HINT)}>
              <div className="rt-kv-edit">
                {data.map(([k, v], i) => (
                  <div key={i} className="rt-kv-row">
                    <select className="select" value={k} onChange={(e) => setData(data.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} aria-label={t('Field', 'الحقل')}>
                      {fields.map((f) => (
                        <option key={f.id} value={f.id} disabled={f.id !== k && data.some(([x]) => x === f.id)}>
                          {tx(f.label)}
                        </option>
                      ))}
                    </select>
                    <input className="input" dir="auto" value={String(v ?? '')} onChange={(e) => setData(data.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} aria-label={t('Value', 'القيمة')} />
                    <button type="button" className="btn icon sm ghost" onClick={() => setData(data.filter((_, j) => j !== i))} aria-label={t('Remove', 'حذف')}>
                      <Icon name="x" />
                    </button>
                  </div>
                ))}
                {fields.some((f) => !data.some(([x]) => x === f.id)) && (
                  <button type="button" className="btn sm ghost rt-add-cond" onClick={() => setData([...data, [fields.find((f) => !data.some(([x]) => x === f.id))!.id, '']])}>
                    <Icon name="plus" />
                    {t('Add a value', 'إضافة قيمة')}
                  </button>
                )}
              </div>
            </Block>
          )}
          <p className="tiny muted rt-inline-note">
            <Icon name="shield-check" size={13} />
            {t('Each changed record runs its own workflows, so a status change can draft its own letter.', 'يشغّل كل سجل متغيّر إجراءاته الخاصة، فتغيير الحالة قد يُعدّ خطابه بنفسه.')}
          </p>
        </>
      );
    }
    case 'call_system': {
      const systems = meta.systems || [];
      const sys = systems.find((x) => x.id === s.connector);
      const op = sys?.operations.find((o) => o.id === s.operation);
      const fits = !op?.input || (op.input.module === trigger.module && op.input.entity === trigger.entity);
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('System', 'النظام')}>
              <select className="select" value={s.connector || ''} onChange={(e) => set({ connector: e.target.value, operation: systems.find((x) => x.id === e.target.value)?.operations[0]?.id })}>
                {!s.connector && <option value="">{t('Choose a system…', 'اختر نظامًا…')}</option>}
                {systems.map((x) => (
                  <option key={x.id} value={x.id}>
                    {tx(x.name)}
                    {x.mode === 'simulate' ? t(' (simulated)', ' (محاكاة)') : ''}
                  </option>
                ))}
              </select>
            </Field>
            {sys && (
              <Field label={t('Ask it to', 'المطلوب')}>
                <select className="select" value={s.operation || ''} onChange={(e) => set({ operation: e.target.value })}>
                  {sys.operations.map((o) => (
                    <option key={o.id} value={o.id}>
                      {tx(o.name)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {!systems.length && <p className="tiny muted">{t('No systems are connected yet.', 'لا توجد أنظمة مرتبطة بعد.')}</p>}
          {op && !fits && (
            <p className="tiny rt-inline-note warn">
              <Icon name="shield-alert" size={13} />
              {t('This operation is about a different kind of record than the one starting the workflow.', 'هذه العملية تخص نوعًا مختلفًا من السجلات عن الذي يبدأ سير العمل.')}
            </p>
          )}
          <p className="tiny muted rt-inline-note">
            <Icon name={sys?.mode === 'live' ? 'globe' : 'flask-conical'} size={13} />
            {sys?.mode === 'live'
              ? t('Live: the call goes to the real system. Each call and its answer are logged.', 'فعلي: يذهب الاستدعاء إلى النظام الحقيقي، ويُسجَّل كل استدعاء وإجابته.')
              : t('Simulated until an admin connects the real system. The answer comes from the setup, and each call is logged.', 'محاكاة حتى يربط المسؤول النظام الحقيقي. تأتي الإجابة من الإعداد، ويُسجَّل كل استدعاء.')}
          </p>
        </>
      );
    }
    case 'webhook':
      return (
        <>
          <div className="rt-form-grid">
            <Field label={t('Address (https)', 'العنوان (https)')}>
              <input className="input mono" dir="ltr" value={s.url || ''} onChange={(e) => set({ url: e.target.value })} placeholder="https://" spellCheck={false} />
            </Field>
            <Field label={t('Method', 'الطريقة')}>
              <select className="select" value={s.method || 'POST'} onChange={(e) => set({ method: e.target.value })}>
                <option>POST</option>
                <option>PUT</option>
              </select>
            </Field>
          </div>
          <p className={cx('tiny rt-inline-note', !meta.egressAllowed && 'warn')}>
            <Icon name={meta.egressAllowed ? 'globe' : 'shield-alert'} size={13} />
            {meta.egressAllowed
              ? t('Outside sending is allowed here. Each call is recorded.', 'الإرسال الخارجي مسموح هنا، وتُسجَّل كل عملية.')
              : t('Outside sending is off here, so Sullam records the request it would send instead. An admin can allow it.', 'الإرسال الخارجي معطّل هنا، لذا يسجّل سُلّم الطلب الذي كان سيرسله بدلًا من إرساله. ويمكن للمسؤول السماح به.')}
          </p>
        </>
      );
    default:
      return null;
  }
}

function newStep(type: StepType, trigger: Trigger, meta: Meta): Step {
  const ent = findEntity(meta, trigger.module, trigger.entity);
  const id = newId();
  switch (type) {
    case 'check':
      return { id, type, conditions: [] };
    case 'approval':
      return { id, type, approvers: ['role:section_head'], mode: 'any', sla_hours: 8, show: (ent?.fields || []).filter((f) => f.type === 'money' || f.id === ent?.statusField).map((f) => f.id).slice(0, 3) };
    case 'set_field': {
      const f = ent?.fields.find((x) => x.id === ent.statusField) || ent?.fields[0];
      return { id, type, field: f?.id, value: f?.options?.[0]?.id ?? '' };
    }
    case 'add_note':
      return { id, type, text: { en: '', ar: '' } };
    case 'draft_message':
      return { id, type, to: 'contact' };
    case 'wait':
      return { id, type, days: 3 };
    case 'remind':
      return { id, type, to: 'assignee' };
    case 'notify':
      return { id, type, to: 'owner', text: { en: '{{title}} needs your attention.', ar: '{{title}} بحاجة إلى اطلاعك.' } };
    case 'run_agent':
      return { id, type, prompt: '' };
    case 'create_record': {
      const e = meta.entities[0];
      return { id, type, module: e?.module, entity: e?.entity, data: {} };
    }
    case 'create_series': {
      const e = meta.entities.find((x) => x.fields.some((f) => f.type === 'ref' && f.entity === trigger.entity && (f.module || x.module) === trigger.module));
      const link = e?.fields.find((f) => f.type === 'ref' && f.entity === trigger.entity)?.id;
      return { id, type, module: e?.module, entity: e?.entity, link, count: 4, start: '{{today}}', every_months: 3, data: {} };
    }
    case 'update_related': {
      const e = meta.entities.find((x) => x.fields.some((f) => f.type === 'ref' && f.entity === trigger.entity && (f.module || x.module) === trigger.module));
      const link = e?.fields.find((f) => f.type === 'ref' && f.entity === trigger.entity)?.id;
      return { id, type, module: e?.module, entity: e?.entity, link, conditions: [], data: {} };
    }
    case 'call_system': {
      const sys = meta.systems?.find((x) => x.operations.some((o) => o.input?.module === trigger.module && o.input?.entity === trigger.entity)) || meta.systems?.[0];
      const op = sys?.operations.find((o) => o.input?.module === trigger.module && o.input?.entity === trigger.entity) || sys?.operations[0];
      return { id, type, connector: sys?.id, operation: op?.id };
    }
    case 'webhook':
      return { id, type, url: 'https://', method: 'POST' };
  }
}

/** The step types as menu items; picking one inserts it at `at`. */
function useStepMenu(onPick: (k: StepType) => void) {
  const { t } = useI18n();
  return STEP_TYPES.map((k) => ({
    icon: <Icon name={STEP_TEXT[k].icon} />,
    label: (
      <span className="rt-menu-step">
        <b>{t(STEP_TEXT[k].en, STEP_TEXT[k].ar)}</b>
        <span className="tiny muted">{t(STEP_TEXT[k].help.en, STEP_TEXT[k].help.ar)}</span>
      </span>
    ),
    onClick: () => onPick(k),
  }));
}

function InsertPoint({ onPick }: { onPick: (k: StepType) => void }) {
  const { t } = useI18n();
  const items = useStepMenu(onPick);
  return (
    <li className="rt-insert" aria-hidden={false}>
      <Dropdown
        align="start"
        trigger={(_, toggle) => (
          <button type="button" className="rt-insert-btn" onClick={toggle} aria-label={t('Insert a step here', 'إدراج خطوة هنا')} title={t('Insert a step here', 'إدراج خطوة هنا')}>
            <Icon name="plus" size={13} />
          </button>
        )}
        items={items}
      />
    </li>
  );
}

/** "Only when…": a rule that skips this one step (the run goes on) unless the record matches. */
function OnlyWhen({ s, onChange, ent, meta }: { s: Step; onChange: (s: Step) => void; ent: MetaEntity | undefined; meta: Meta }) {
  const { t } = useI18n();
  const [show, setShow] = useState(!!s.when?.length);
  if (s.type === 'check' || !ent) return null;
  if (!show)
    return (
      <button type="button" className="btn sm ghost rt-only-when-add" onClick={() => setShow(true)}>
        <Icon name="split" />
        {t('Only when…', 'فقط عندما…')}
      </button>
    );
  return (
    <div className="rt-only-when">
      <div className="row gap-8">
        <Icon name="split" size={14} />
        <b className="small grow">{t('Only do this step when', 'نفّذ هذه الخطوة فقط عندما')}</b>
        <button
          type="button"
          className="btn sm ghost"
          onClick={() => {
            setShow(false);
            const { when: _w, ...rest } = s;
            onChange(rest);
          }}
        >
          {t('Always do it', 'نفّذها دائمًا')}
        </button>
      </div>
      <ConditionsEditor list={s.when || []} onChange={(when) => onChange({ ...s, when })} entity={ent} meta={meta} />
      <p className="tiny muted">{t('Otherwise this step is passed over and the workflow carries on.', 'وإلا تُتخطّى هذه الخطوة ويتابع سير العمل.')}</p>
    </div>
  );
}

export function StepsEditor({ steps, onChange, trigger, meta }: { steps: Step[]; onChange: (s: Step[]) => void; trigger: Trigger; meta: Meta }) {
  const { t } = useI18n();
  const d = useDescribe(meta);
  const ent = findEntity(meta, trigger.module, trigger.entity);
  const [open, setOpen] = useState<string | null>(null);
  const move = (i: number, by: number) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s);
    onChange(next);
  };
  const insert = (at: number) => (k: StepType) => {
    const s = newStep(k, trigger, meta);
    const next = [...steps];
    next.splice(at, 0, s);
    onChange(next);
    setOpen(s.id);
  };
  const endItems = useStepMenu(insert(steps.length));
  return (
    <div className="rt-steps-edit">
      {steps.length === 0 && <p className="small muted rt-hint-box">{t('No steps yet. Add what the workflow should do.', 'لا توجد خطوات بعد. أضف ما ينبغي أن يفعله سير العمل.')}</p>}
      <ol>
        {steps.map((s, i) => {
          const key = s.id || String(i);
          const isOpen = open === key;
          return [
            i > 0 && <InsertPoint key={`ins-${key}`} onPick={insert(i)} />,
            <li key={key} className={cx('rt-step-edit', isOpen && 'open', s.when?.length && 'conditional')}>
              <div className="rt-step-edit-head">
                <span className={cx('rt-step-ico', s.type)}>
                  <Icon name={STEP_TEXT[s.type].icon} size={15} />
                </span>
                <button type="button" className="rt-step-edit-sum" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}>
                  <span className="tiny muted">
                    {i + 1} · {t(STEP_TEXT[s.type].en, STEP_TEXT[s.type].ar)}
                  </span>
                  <span className="rt-step-edit-text">{d.step(s, trigger)}</span>
                </button>
                <div className="rt-step-tools">
                  <button type="button" className="btn icon sm ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('Move up', 'نقل لأعلى')} title={t('Move up', 'نقل لأعلى')}>
                    <Icon name="arrow-up" />
                  </button>
                  <button type="button" className="btn icon sm ghost" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={t('Move down', 'نقل لأسفل')} title={t('Move down', 'نقل لأسفل')}>
                    <Icon name="arrow-down" />
                  </button>
                  <button type="button" className="btn icon sm ghost" onClick={() => setOpen(isOpen ? null : key)} aria-label={t('Edit step', 'تعديل الخطوة')} title={t('Edit step', 'تعديل الخطوة')}>
                    <Icon name={isOpen ? 'chevron-up' : 'pencil'} />
                  </button>
                  <button type="button" className="btn icon sm ghost rt-del" onClick={() => onChange(steps.filter((_, j) => j !== i))} aria-label={t('Remove step', 'حذف الخطوة')} title={t('Remove step', 'حذف الخطوة')}>
                    <Icon name="trash-2" />
                  </button>
                </div>
              </div>
              {isOpen && (
                <div className="rt-step-edit-body rise">
                  <StepForm step={s} onChange={(ns) => onChange(steps.map((x, j) => (j === i ? ns : x)))} trigger={trigger} meta={meta} prior={steps.slice(0, i)} />
                  <OnlyWhen s={s} onChange={(ns) => onChange(steps.map((x, j) => (j === i ? ns : x)))} ent={ent} meta={meta} />
                </div>
              )}
            </li>,
          ];
        })}
      </ol>
      <div className="rt-add">
        <Dropdown
          align="start"
          trigger={(_, toggle) => (
            <button type="button" className="btn sm" onClick={toggle}>
              <Icon name="plus" />
              {t('Add a step', 'إضافة خطوة')}
            </button>
          )}
          items={endItems}
        />
      </div>
    </div>
  );
}
