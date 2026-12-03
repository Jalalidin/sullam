// Skills area (/skills): ready-made instructions anyone can call with "/" in the chat box. The
// organisation's skills come with the installation or are added by an admin; people keep their own.
import { errorText } from '../../lib/errors.ts';
import './skills.css';
import { useMemo, useRef, useState } from 'react';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { navigate, useRoute } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { SkillView } from '../../agent/composer-menus.tsx';
import { lineDiff } from '../../lib/folders.ts';
import { Badge, Dropdown, Empty, ErrorNote, Field, Icon, Modal, PageHead, Spinner, Switch, Tabs, confirmDialog, cx, toast, type MenuItem, toastError } from '../../ui/index.tsx';

interface SkillsResp {
  skills: SkillView[];
  canShare: boolean;
  limits: { instructions: number; perMessage: number; personal: number };
}
type Tab = 'all' | 'org' | 'mine';
const ICONS = ['wand-sparkles', 'stamp', 'scale', 'newspaper', 'notebook', 'notebook-pen', 'message-square-reply', 'list-checks', 'file-text', 'mail', 'calendar-check', 'map-pin', 'gavel', 'clipboard-check', 'languages', 'search'];

function SkillsPage() {
  const { t, tx, num } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const s = useApi<SkillsResp>('skills?all=1');
  const proposals = useApi<{ proposals: Proposal[] }>('skills/proposals');
  const desks = useApi<{ desks: { id: string; name: any; member: boolean }[] }>('desks');
  const [tab, setTab] = useState<Tab>('all');
  // ?q= comes from an answer's "Drew on" line (stage 7D): the skill it followed, found.
  const route = useRoute();
  const [q, setQ] = useState(() => route.query.get('q') || '');
  const [editing, setEditing] = useState<{ skill: Partial<SkillView> | null; copy?: boolean } | null>(null);
  const [importing, setImporting] = useState(false);
  const deskName = (id: string | null) => (id ? tx(desks.data?.desks.find((d) => d.id === id)?.name) || id : null);

  const all = s.data?.skills || [];
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return all
      .filter((x) => (tab === 'mine' ? x.source === 'personal' : tab === 'org' ? x.source !== 'personal' : true))
      .filter((x) => !n || [x.slug, tx(x.name), tx(x.description)].some((v) => v.toLowerCase().includes(n)))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.uses - a.uses);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, tab, q]);

  const toggle = async (x: SkillView) => {
    try {
      await api(`skills/${x.id}`, { method: 'PATCH', body: { enabled: !x.enabled } });
      toast(x.enabled ? t(`/${x.slug} is off. Nobody can use it until it is switched back on.`, `أُوقفت /${x.slug} ولن يستخدمها أحد حتى تُعاد.`) : t(`/${x.slug} is on.`, `فُعّلت /${x.slug}.`), { tone: 'ok' });
      s.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  // A skill as a zip in the open SKILL.md format, for another installation or another product.
  const exportSkill = async (x: SkillView) => {
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(x.id)}/export`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as any)?.error || res.statusText);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = `${x.slug}.zip`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast(t(`Exported /${x.slug} as a SKILL.md folder.`, `صُدّرت /${x.slug} كمجلد SKILL.md.`));
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (x: SkillView) => {
    const ok = await confirmDialog({ title: t(`Delete /${x.slug}?`, `حذف /${x.slug}؟`), body: t('Past conversations keep their answers. This cannot be undone.', 'تبقى المحادثات السابقة كما هي. لا يمكن التراجع عن الحذف.'), confirm: t('Delete', 'حذف'), danger: true });
    if (!ok) return;
    try {
      await api(`skills/${x.id}`, { method: 'DELETE' });
      toast(t(`Deleted /${x.slug}.`, `حُذفت /${x.slug}.`));
      s.reload(true);
    } catch (e) {
      toastError(e);
    }
  };

  const counts = { all: all.length, org: all.filter((x) => x.source !== 'personal').length, mine: all.filter((x) => x.source === 'personal').length };
  return (
    <div className="page sk-page">
      <PageHead
        title={t('Skills', 'المهارات')}
        sub={t('Ready-made ways of working. Sullam picks one by itself when it fits, or type / in a message to choose.', 'طرق عمل جاهزة. يختار سُلّم إحداها بنفسه حين تناسب الطلب، أو اكتب / في الرسالة لتختار.')}
        actions={
          <>
            <button className="btn" onClick={() => setImporting(true)}>
              <Icon name="upload" />
              {t('Import', 'استيراد')}
            </button>
            <button className="btn primary" onClick={() => setEditing({ skill: null })}>
              <Icon name="plus" />
              {t('New skill', 'مهارة جديدة')}
            </button>
          </>
        }
      />
      <div className="sk-bar">
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as Tab)}
          tabs={[
            { id: 'all', label: t('All', 'الكل'), count: counts.all },
            { id: 'org', label: personal ? t('Installed', 'مثبّتة') : t('Organisation', 'المؤسسة'), count: counts.org },
            { id: 'mine', label: t('Yours', 'خاصتك'), count: counts.mine },
          ]}
        />
        <span className="grow" />
        <label className="sk-search">
          <Icon name="search" size={15} />
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search skills', 'ابحث في المهارات')} />
        </label>
      </div>
      {!!proposals.data?.proposals.length && <ToReview list={proposals.data.proposals} onChanged={() => (proposals.reload(true), s.reload(true))} />}
      {s.error && <ErrorNote error={s.error} onRetry={() => s.reload()} />}
      {!s.data && !s.error && (
        <div className="sk-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton sk-skel" />
          ))}
        </div>
      )}
      {s.data && !shown.length && (
        <Empty
          icon="wand-sparkles"
          title={q.trim() ? t('No skills match this search', 'لا مهارات تطابق هذا البحث') : tab === 'mine' ? t('No skills of your own yet', 'لا مهارات خاصة بك بعد') : t('No skills yet', 'لا مهارات بعد')}
          action={
            !q.trim() && (
              <button className="btn" onClick={() => setEditing({ skill: null })}>
                <Icon name="plus" />
                {t('New skill', 'مهارة جديدة')}
              </button>
            )
          }
        />
      )}
      <div className="sk-grid">
        {shown.map((x, i) => {
          const items: MenuItem[] = [
            ...(x.canEdit ? [{ label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: () => setEditing({ skill: x }) }] : []),
            { label: t('Duplicate as mine', 'نسخ كمهارة خاصة'), icon: <Icon name="copy" />, onClick: () => setEditing({ skill: x, copy: true }) },
            { label: t('Export', 'تصدير'), icon: <Icon name="download" />, onClick: () => exportSkill(x) },
            ...(x.canToggle ? [{ label: x.enabled ? t('Turn off', 'إيقاف') : t('Turn on', 'تفعيل'), icon: <Icon name={x.enabled ? 'circle-pause' : 'circle-play'} />, onClick: () => toggle(x) }] : []),
            ...(x.canEdit ? [{ divider: true } as MenuItem, { label: t('Delete', 'حذف'), icon: <Icon name="trash-2" />, danger: true, onClick: () => remove(x) } as MenuItem] : []),
          ];
          return (
            <article key={x.id} className={cx('sk-card', !x.enabled && 'off')} style={{ animationDelay: `${Math.min(i, 10) * 35}ms` }}>
              <div className="sk-card-top">
                <span className={cx('sk-tile', `s-${x.source}`)}>
                  <Icon name={x.icon} size={20} />
                </span>
                <div className="sk-card-titles">
                  <h3>{tx(x.name)}</h3>
                  <code dir="ltr">/{x.slug}</code>
                </div>
                <Dropdown
                  items={items}
                  trigger={(open, tg) => (
                    <button className={cx('btn icon sm ghost', open && 'on')} onClick={tg} aria-label={t('More', 'المزيد')}>
                      <Icon name="ellipsis" />
                    </button>
                  )}
                />
              </div>
              <p className="sk-desc">{tx(x.description)}</p>
              <div className="sk-card-foot">
                <Badge tone={x.source === 'personal' ? 'accent' : x.source === 'org' ? 'info' : 'outline'} icon={x.source === 'personal' ? 'user-round' : x.source === 'org' ? 'building-2' : 'package'}>
                  {x.source === 'personal' ? t('Yours', 'خاصتك') : x.source === 'org' ? (personal ? t('Shared', 'مشتركة') : t('Organisation', 'المؤسسة')) : t('Installed', 'مثبّتة')}
                </Badge>
                {x.desk_id && (
                  <span className="sk-meta desk" title={(x.desk_name ? tx(x.desk_name) : deskName(x.desk_id)) || undefined}>
                    <Icon name="briefcase-business" size={13} />
                    <span>{x.desk_name ? tx(x.desk_name) : deskName(x.desk_id)}</span>
                  </span>
                )}
                <span className="sk-meta">{t(`${num(x.uses)} uses`, `${num(x.uses)} استخدام`)}</span>
                {!!x.files?.length && (
                  <span className="sk-meta" title={x.files.map((f) => f.path).join('\n')}>
                    <Icon name="paperclip" size={13} />
                    <span>{x.files.length === 1 ? t('1 file', 'ملف واحد') : t(`${num(x.files.length)} files`, `${num(x.files.length)} ملفات`)}</span>
                  </span>
                )}
                <span className="grow" />
                {x.enabled ? (
                  <button className="btn sm" onClick={() => navigate(`/?skill=${x.id}&focus=1`)}>
                    <Icon name="arrow-up-right" />
                    {t('Use', 'استخدم')}
                  </button>
                ) : (
                  <Badge tone="mono">{t('Off', 'متوقفة')}</Badge>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {s.data && (
        <p className="sk-note small muted">
          <Icon name="info" size={14} />
          {personal
            ? t('Built-in skills stay as they are; copy one to make your own version.', 'تبقى المهارات المدمجة كما هي؛ انسخ إحداها لتصنع نسختك الخاصة.')
            : t(
                `Skills that come with the installation are changed in its pack, so every copy stays the same. You can keep up to ${s.data.limits.personal} of your own; one message can use ${s.data.limits.perMessage}.`,
                `تُعدَّل المهارات المثبّتة في حزمة التثبيت لتبقى موحّدة. يمكنك الاحتفاظ بما يصل إلى ${s.data.limits.personal} مهارة خاصة، وتستخدم الرسالة الواحدة ${s.data.limits.perMessage} كحدّ أقصى.`,
              )}
        </p>
      )}
      {importing && <ImportDialog canShare={!!s.data?.canShare && !personal} onClose={() => setImporting(false)} onDone={() => s.reload(true)} />}
      {editing && <SkillEditor start={editing.skill} copy={!!editing.copy} canShare={!!s.data?.canShare && !personal} limit={s.data?.limits.instructions || 4000} desks={(desks.data?.desks || []).filter((d) => d.member)} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), s.reload(true))} />}
    </div>
  );
}

function SkillEditor({ start, copy, canShare, limit, desks, onClose, onSaved }: { start: Partial<SkillView> | null; copy: boolean; canShare: boolean; limit: number; desks: { id: string; name: any }[]; onClose: () => void; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const editing = !!start?.id && !copy;
  const bi = (v: any) => (typeof v === 'string' ? { en: v, ar: v } : { en: v?.en || '', ar: v?.ar || '' });
  const [f, setF] = useState(() => ({
    slug: start?.slug ? (copy ? `${start.slug}-mine` : start.slug) : '',
    name: bi(start?.name),
    description: bi(start?.description),
    prompt: bi(start?.prompt),
    example: start?.example || '',
    icon: start?.icon || 'wand-sparkles',
    desk_id: start?.desk_id || '',
    instructions: start?.instructions || '',
    shared: false,
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const save = async () => {
    setBusy(true);
    setErr(null);
    const body: any = { slug: f.slug, name: f.name, description: f.description, prompt: f.prompt.en || f.prompt.ar ? f.prompt : null, example: f.example || null, icon: f.icon, desk_id: f.desk_id || null, instructions: f.instructions };
    try {
      if (editing) await api(`skills/${start!.id}`, { method: 'PATCH', body });
      else await api('skills', { body: { ...body, shared: f.shared } });
      toast(editing ? t('Saved.', 'حُفظت.') : t(`/${f.slug} is ready. Type it in any message.`, `‏/${f.slug} جاهزة. اكتبها في أي رسالة.`), { tone: 'ok' });
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      wide
      onClose={onClose}
      icon={<Icon name="wand-sparkles" />}
      title={editing ? t('Edit skill', 'تعديل المهارة') : copy ? t('Duplicate as your own skill', 'نسخ كمهارة خاصة') : t('New skill', 'مهارة جديدة')}
      footer={
        <>
          {err && <span className="small sk-err grow">{err}</span>}
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy || !f.slug || !f.name.en || !f.instructions.trim()}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {editing ? t('Save', 'حفظ') : t('Create', 'إنشاء')}
          </button>
        </>
      }
    >
      <div className="sk-form">
        <div className="sk-row">
          <Field label={t('Name', 'الاسم')}>
            <input className="input" value={f.name.en} onChange={(e) => set({ name: { ...f.name, en: e.target.value } })} placeholder="Weekly note" />
          </Field>
          <Field label={t('Name in Arabic', 'الاسم بالعربية')}>
            <input className="input" dir="rtl" value={f.name.ar} onChange={(e) => set({ name: { ...f.name, ar: e.target.value } })} placeholder="ملاحظة أسبوعية" />
          </Field>
        </div>
        <div className="sk-row">
          <Field label={t('Short name', 'الاسم المختصر')} hint={t('What people type after /', 'ما يُكتب بعد /')}>
            <span className="sk-slug">
              <span>/</span>
              <input className="input" dir="ltr" value={f.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 64) })} placeholder="weekly-note" />
            </span>
          </Field>
          <Field label={t('Desk', 'المكتب')} hint={t('Optional. The desk this work belongs to', 'اختياري. المكتب الذي يتبع له العمل')}>
            <select className="input" value={f.desk_id} onChange={(e) => set({ desk_id: e.target.value })}>
              <option value="">{t('Any desk', 'أي مكتب')}</option>
              {desks.map((d) => (
                <option key={d.id} value={d.id}>
                  {tx(d.name)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={t('Icon', 'الأيقونة')}>
          <div className="sk-icons" role="radiogroup">
            {ICONS.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={f.icon === n} className={cx(f.icon === n && 'on')} onClick={() => set({ icon: n })} aria-label={n}>
                <Icon name={n} size={16} />
              </button>
            ))}
          </div>
        </Field>
        <div className="sk-row">
          <Field label={t('What it does', 'ما الذي تفعله')}>
            <input className="input" value={f.description.en} onChange={(e) => set({ description: { ...f.description, en: e.target.value } })} />
          </Field>
          <Field label={t('What it does, in Arabic', 'ما الذي تفعله، بالعربية')}>
            <input className="input" dir="rtl" value={f.description.ar} onChange={(e) => set({ description: { ...f.description, ar: e.target.value } })} />
          </Field>
        </div>
        <div className="sk-row">
          <Field label={t('Request template', 'قالب الطلب')} hint={t('Optional. {input} is replaced by what the person types', 'اختياري. يُستبدل {input} بما يكتبه الشخص')}>
            <input className="input" value={f.prompt.en} onChange={(e) => set({ prompt: { ...f.prompt, en: e.target.value } })} placeholder="Write my weekly note for {input}" />
          </Field>
          <Field label={t('Example input', 'مثال على المدخل')}>
            <input className="input" value={f.example} onChange={(e) => set({ example: e.target.value })} placeholder={t('this week', 'هذا الأسبوع')} />
          </Field>
        </div>
        <Field label={t('Instructions Sullam follows', 'التعليمات التي يتبعها سُلّم')} hint={`${f.instructions.length.toLocaleString('en')} / ${limit.toLocaleString('en')}`}>
          <textarea className="input sk-instr" dir="auto" value={f.instructions} maxLength={limit} onChange={(e) => set({ instructions: e.target.value })} placeholder={t('Steps, the order of the answer, what to check, what never to do…', 'الخطوات وترتيب الإجابة وما يجب التحقق منه وما لا يجوز فعله…')} />
        </Field>
        {!!start?.files?.length && !copy && (
          <Field label={t('Files that come with it', 'الملفات المرفقة بها')} hint={t('From its SKILL.md folder. Sullam reads them when the instructions point to them.', 'من مجلد SKILL.md الخاص بها. يقرؤها سُلّم حين تشير إليها التعليمات.')}>
            <ul className="sk-files">
              {start.files.map((x) => (
                <li key={x.path}>
                  <Icon name={/^scripts\//.test(x.path) ? 'code-xml' : 'file-text'} size={14} />
                  <code dir="ltr">{x.path}</code>
                  <span className="small muted">{x.size < 1024 ? `${x.size} B` : `${Math.round(x.size / 1024)} KB`}</span>
                </li>
              ))}
            </ul>
          </Field>
        )}
        {canShare && !editing && (
          <label className="sk-share">
            <Switch on={f.shared} onChange={(v) => set({ shared: v })} />
            <span>
              <b>{t('Share with the organisation', 'مشاركة مع المؤسسة')}</b>
              <span className="small muted">{t('Everyone can use it. Recorded in the Ledger.', 'يستطيع الجميع استخدامها، ويُسجَّل ذلك في السجل الموثّق.')}</span>
            </span>
          </label>
        )}
      </div>
    </Modal>
  );
}

// ---- what Sullam proposes (stage 4D) ------------------------------------------------------------------
interface Proposal {
  id: string;
  kind: 'new' | 'change' | 'retire';
  slug: string;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  instructions: string;
  before: { name: { en: string; ar: string }; description: { en: string; ar: string }; instructions: string } | null;
  reason: string;
  source: { jobId?: string; threadId?: string | null; title?: string } | null;
  origin: 'tool' | 'work' | 'tidy';
  outside: boolean;
  created_at: string;
}

/** Skills Sullam proposes from your work, each with what would change in full; nothing changes until you say yes. */
function ToReview({ list, onChanged }: { list: Proposal[]; onChanged: () => void }) {
  const { t, tx, num } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (p: Proposal, yes: boolean) => {
    setBusy(p.id);
    try {
      await api(`skills/proposals/${p.id}/${yes ? 'accept' : 'decline'}`, { body: {} });
      toast(
        yes
          ? p.kind === 'new'
            ? t(`/${p.slug} is ready. Sullam uses it when it fits, or type it in a message.`, `‏/${p.slug} جاهزة. يستخدمها سُلّم حين تناسب، أو اكتبها في رسالة.`)
            : p.kind === 'change'
              ? t(`/${p.slug} is changed.`, `عُدّلت /${p.slug}.`)
              : t(`/${p.slug} is off. Switch it back on from its ⋯ menu.`, `أُوقفت /${p.slug}. يمكنك إعادتها من قائمة ⋯ الخاصة بها.`)
          : t('Declined. Sullam will not propose it again for a month.', 'رُفض. لن يقترحه سُلّم مجددًا قبل شهر.'),
        { tone: yes ? 'ok' : undefined },
      );
      onChanged();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="sk-review" aria-label={t('To review', 'للمراجعة')}>
      <div className="sk-review-head">
        <h2>{t('To review', 'للمراجعة')}</h2>
        <span className="sk-count">{num(list.length)}</span>
      </div>
      <p className="small muted">{t('Sullam proposes these from your work. Nothing changes until you say yes.', 'يقترح سُلّم هذه من عملك. لا يتغيّر شيء حتى توافق.')}</p>
      <ul className="sk-props">
        {list.map((p) => (
          <li key={p.id} className="sk-prop">
            <div className="sk-prop-top">
              <span className={cx('sk-tile', 's-personal')}>
                <Icon name={p.kind === 'new' ? 'sparkles' : p.kind === 'change' ? 'pencil-line' : 'archive'} size={18} />
              </span>
              <div className="sk-card-titles">
                <h3 dir="auto">{p.kind === 'new' ? t(`New skill: ${tx(p.name)}`, `مهارة جديدة: ${tx(p.name)}`) : p.kind === 'change' ? t(`A change to ${tx(p.name)}`, `تعديل على ${tx(p.name)}`) : t(`Set aside ${tx(p.name)}`, `إيقاف ${tx(p.name)}`)}</h3>
                <code dir="ltr">/{p.slug}</code>
              </div>
            </div>
            <p className="sk-prop-why" dir="auto">
              {p.reason}
            </p>
            <div className="sk-prop-meta tiny muted">
              {p.source?.title && (
                <button type="button" className="ag-link" onClick={() => navigate(p.source?.threadId ? `/chat/${p.source.threadId}` : `/activity?job=${p.source?.jobId}`)}>
                  <Icon name="message-square-text" size={12} />
                  <span dir="auto">{t(`From: ${p.source.title}`, `من: ${p.source.title}`)}</span>
                </button>
              )}
              {p.origin === 'tidy' && <span>{t('From the overnight tidy', 'من الترتيب الليلي')}</span>}
              {p.outside && (
                <span className="sk-warn">
                  <Icon name="triangle-alert" size={12} />
                  {t('Written after outside content was read: check it carefully', 'كُتب بعد قراءة محتوى خارجي: راجعه بعناية')}
                </span>
              )}
            </div>
            {p.kind === 'new' && <Instructions text={p.instructions} />}
            {p.kind === 'change' && p.before && <Changes before={p.before.instructions} after={p.instructions} />}
            {p.kind === 'retire' && <p className="small muted">{t('It will be switched off, not deleted. You can switch it back on at any time.', 'ستُوقف ولن تُحذف. يمكنك إعادة تشغيلها متى شئت.')}</p>}
            <div className="sk-prop-foot">
              <button className="btn ghost sm" disabled={busy === p.id} onClick={() => void decide(p, false)}>
                {t('No, thanks', 'لا، شكرًا')}
              </button>
              <button className="btn primary sm" disabled={busy === p.id} onClick={() => void decide(p, true)}>
                {busy === p.id ? <Spinner /> : <Icon name="check" />}
                {p.kind === 'new' ? t('Add the skill', 'أضف المهارة') : p.kind === 'change' ? t('Make the change', 'نفّذ التعديل') : t('Switch it off', 'أوقفها')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Instructions({ text }: { text: string }) {
  const { t, num } = useI18n();
  const [open, setOpen] = useState(false);
  const lines = text.split('\n');
  const long = lines.length > 10;
  return (
    <>
      <pre className="sk-instr-view" dir="auto">
        {open || !long ? text : lines.slice(0, 10).join('\n')}
      </pre>
      {long && (
        <button type="button" className="ag-link" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} /> {open ? t('Show less', 'عرض أقل') : t(`Show all ${num(lines.length)} lines`, `عرض كل الأسطر (${num(lines.length)})`)}
        </button>
      )}
    </>
  );
}

/** The instructions before and after, line by line. */
function Changes({ before, after }: { before: string; after: string }) {
  const { t, num } = useI18n();
  const rows = useMemo(() => lineDiff(before, after), [before, after]);
  const added = rows.filter((r) => r.op === '+').length;
  const removed = rows.filter((r) => r.op === '-').length;
  return (
    <div className="sk-change">
      <div className="tiny muted sk-change-head">
        {added > 0 && <span className="fc-n add">+{num(added)}</span>}
        {removed > 0 && <span className="fc-n del">−{num(removed)}</span>}
        <span>{t('Lines added and removed', 'أسطر مضافة ومحذوفة')}</span>
      </div>
      <div className="sk-diff" role="table" aria-label={t('Instructions before and after', 'التعليمات قبل وبعد')}>
        {rows.map((r, i) => (
          <div key={i} className={cx('sk-diff-row', r.op === '+' && 'add', r.op === '-' && 'del')} role="row">
            <span className="sk-diff-op" aria-hidden>
              {r.op === ' ' ? '' : r.op === '+' ? '+' : '−'}
            </span>
            <span dir="auto">{r.text || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Skills from a .zip of SKILL.md folders or one SKILL.md. They arrive switched off, to be read first. */
function ImportDialog({ canShare, onClose, onDone }: { canShare: boolean; onClose: () => void; onDone: () => void }) {
  const { t, tx } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ imported: SkillView[]; errors: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    if (!file) return;
    setBusy(true);
    setErr(null);
    const form = new FormData();
    form.append('file', file);
    if (shared) form.append('shared', '1');
    try {
      const r = await api<{ imported: SkillView[]; errors: string[] }>('skills/import', { body: form });
      setResult(r);
      if (r.imported.length) onDone();
    } catch (e) {
      const data = (e as any)?.data;
      if (data?.errors?.length) setResult({ imported: [], errors: data.errors });
      else setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      icon={<Icon name="upload" />}
      title={t('Import skills', 'استيراد مهارات')}
      footer={
        result ? (
          <button className="btn primary" onClick={onClose}>
            {t('Done', 'تم')}
          </button>
        ) : (
          <>
            {err && <span className="small sk-err grow">{err}</span>}
            <button className="btn ghost" onClick={onClose}>
              {t('Cancel', 'إلغاء')}
            </button>
            <button className="btn primary" onClick={send} disabled={!file || busy}>
              {busy ? <Spinner /> : <Icon name="upload" />}
              {t('Import', 'استيراد')}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="sk-form">
          {!!result.imported.length && (
            <>
              <p>{t('Imported and switched off. Read each one, then turn it on from its ⋯ menu.', 'استُوردت وهي متوقفة. اقرأ كل واحدة ثم فعّلها من قائمة ⋯ الخاصة بها.')}</p>
              <ul className="sk-files">
                {result.imported.map((x) => (
                  <li key={x.id}>
                    <Icon name={x.icon} size={14} />
                    <b>{tx(x.name)}</b>
                    <code dir="ltr">/{x.slug}</code>
                    {!!x.files?.length && <span className="small muted">{x.files.length === 1 ? t('1 file', 'ملف واحد') : t(`${x.files.length} files`, `${x.files.length} ملفات`)}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!result.errors.length && (
            <>
              <p className="sk-err">{result.imported.length ? t('Not imported:', 'لم تُستورد:') : t('Nothing was imported:', 'لم يُستورد شيء:')}</p>
              <ul className="sk-errors small">
                {result.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <div className="sk-form">
          <p className="muted">
            {t(
              'A .zip of skill folders, each with a SKILL.md (the open Agent Skills format used by many AI products), or a single SKILL.md. Skills arrive switched off, so you can read them before anyone uses them.',
              'ملف zip يضم مجلدات مهارات في كل منها SKILL.md (صيغة المهارات المفتوحة التي تستخدمها منتجات ذكاء اصطناعي كثيرة)، أو ملف SKILL.md واحد. تصل المهارات متوقفة لتقرأها قبل أن يستخدمها أحد.',
            )}
          </p>
          <input ref={input} type="file" accept=".zip,.md,application/zip,text/markdown" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <button type="button" className="btn sk-pick" onClick={() => input.current?.click()}>
            <Icon name={file ? 'package' : 'folder-open'} />
            <span dir="auto">{file ? file.name : t('Choose a file', 'اختر ملفًا')}</span>
          </button>
          {canShare && (
            <label className="sk-share">
              <Switch on={shared} onChange={setShared} />
              <span>
                <b>{t('Share with the organisation', 'مشاركة مع المؤسسة')}</b>
                <span className="small muted">{t('Everyone here can use them once they are switched on.', 'يستطيع الجميع هنا استخدامها بعد تفعيلها.')}</span>
              </span>
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = AREA.skills;

export const routes: PageRoute[] = [{ path: '/skills', area: 'skills', render: () => <SkillsPage /> }];
