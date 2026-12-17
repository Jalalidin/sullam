// Apps home: installed apps with counts, the catalogue (install / uninstall live) and the AI app
// builder ("Describe the app you need" → draft preview → Install).
import { ApiError, errorText } from '../../lib/errors.ts';
import { Fragment, useEffect, useState } from 'react';
import { api } from '../../lib/api.ts';
import { textLang, useI18n } from '../../lib/i18n.tsx';
import { navigate, setQuery, type Route } from '../../lib/router.tsx';
import { Badge, Cls, Dropdown, Empty, ErrorNote, Icon, PageHead, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { ClassPick } from '../../ui/class-pick.tsx';
import type { DataClass } from '../../lib/types.ts';
import { TypeChip } from './fields.tsx';
import { SOURCE_TEXT, badgeTone, bySection, toneFor, useModules, type Bi, type Manifest, type ModuleSummary } from './shared.tsx';

// ---- install / uninstall -------------------------------------------------------------------------
export async function installApp(m: ModuleSummary, t: (en: string, ar?: string) => string, tx: (v: any) => string) {
  const lists = m.entities.map((e) => tx(e.plural)).join(t(', ', '، '));
  const ok = await confirmDialog({
    title: t(`Install ${m.name.en}?`, `تثبيت «${m.name.ar || m.name.en}»؟`),
    confirm: t('Install', 'تثبيت'),
    body: (
      <div className="col gap-12">
        <p className="subtle">{tx(m.description)}</p>
        <ul className="apps-bullets">
          <li>
            <Icon name="table-2" size={15} />
            {t(`Adds ${m.entities.length === 1 ? 'one list' : `${m.entities.length} lists`}: ${lists}.`, `يضيف القوائم: ${lists}.`)}
          </li>
          <li>
            <Icon name="wrench" size={15} />
            {t(`Sullam gains ${m.tools.length} tools to search, read and update them. Changes still follow each desk's approval rules.`, `يكتسب سُلّم ${m.tools.length} أداة للبحث فيها وقراءتها وتحديثها، مع بقاء التغييرات خاضعة لقواعد الموافقة في كل مكتب.`)}
          </li>
          <li>
            <Icon name={m.archived ? 'archive-restore' : 'database'} size={15} />
            {m.archived ? t(`Restores ${m.archived} archived records.`, `يستعيد ${m.archived} سجلًا مؤرشفًا.`) : t('Adds a few fictional sample records so you can try it straight away.', 'يضيف بعض السجلات التجريبية الوهمية لتجربته مباشرة.')}
          </li>
          <li>
            <Icon name="scroll-text" size={15} />
            {t('The installation is recorded in the Ledger.', 'يُسجَّل التثبيت في السجل الموثّق.')}
          </li>
        </ul>
      </div>
    ),
  });
  if (!ok) return false;
  try {
    const r = await api<{ module: ModuleSummary; seeded: number; restored: number; resume?: { id: string; name: Bi }[] }>(`modules/${m.id}/install`, { method: 'POST' });
    toast(
      r.restored
        ? t(`${m.name.en} is back with ${r.restored} records.`, `عاد «${m.name.ar || m.name.en}» مع ${r.restored} سجلًا.`)
        : t(`${m.name.en} installed${r.seeded ? ` with ${r.seeded} sample records` : ''}. Sullam can use it now.`, `ثُبّت «${m.name.ar || m.name.en}»${r.seeded ? ` مع ${r.seeded} سجلًا تجريبيًا` : ''}، ويمكن لسُلّم استخدامه الآن.`),
      { tone: 'ok' },
    );
    // Workflows paused when the app was removed stay paused until someone asks to resume them (issue 696).
    if (r.resume?.length) {
      const yes = await confirmDialog({
        title: t('These were paused when the app was removed.', 'أُوقفت عند إزالة التطبيق.'),
        confirm: t('Resume them', 'استئنافها'),
        body: (
          <ul className="apps-bullets">
            {r.resume.map((w) => (
              <li key={w.id}>
                <Icon name="workflow" size={15} />
                <span {...textLang(tx(w.name))}>{tx(w.name)}</span>
              </li>
            ))}
          </ul>
        ),
      });
      if (yes) {
        try {
          await api(`modules/${m.id}/install`, { method: 'POST', body: { resume: true } });
          toast(t('They are running again.', 'عادت إلى العمل.'), { tone: 'ok' });
        } catch (e) {
          toastError(e);
        }
      }
    }
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

interface Deps {
  workflows?: { id: string; name: Bi }[];
  imports?: { id: string; name: Bi }[];
  links?: { app: string; field: string; name?: Bi }[];
  reviews?: { id: string; name: Bi }[];
  connectors?: { id: string; name: Bi }[];
  desks?: { id: string; name: Bi }[];
}

/** What uses an app, one line each, so the confirm can name them before anything is removed (issue 696). */
function depItems(d: Deps | null | undefined, t: (en: string, ar?: string) => string, tx: (v: Bi) => string) {
  if (!d) return [];
  const rows: { key: string; icon: string; en: string; ar: string; name: string }[] = [];
  const push = (kind: string, icon: string, en: string, ar: string, list: { id?: string; field?: string; name?: Bi }[] | undefined) => {
    for (const item of list || []) {
      const name = item.name ? tx(item.name) : item.id || item.field || '';
      rows.push({ key: `${kind}:${item.id || item.field || name}`, icon, en, ar, name });
    }
  };
  push('workflow', 'workflow', 'Workflow', 'سير العمل', d.workflows);
  push('import', 'file-up', 'Files read into it', 'ملفات تُقرأ إليه', d.imports);
  push('link', 'link', 'Links from other apps', 'روابط من تطبيقات أخرى', d.links);
  push('review', 'scroll-text', 'Document checks', 'فحوصات المستندات', d.reviews);
  push('connector', 'unplug', 'Connected systems', 'أنظمة متصلة', d.connectors);
  push('desk', 'building', 'Desks', 'مكاتب', d.desks);
  return rows;
}

function DepList({ d, t, tx }: { d: Deps | null | undefined; t: (en: string, ar?: string) => string; tx: (v: Bi) => string }) {
  const rows = depItems(d, t, tx);
  if (!rows.length) return null;
  return (
    <div className="col">
      <p>{t('These use it. Their workflows pause until it is installed again.', 'هذه تستخدمه. يُوقَف سير العمل الذي يستخدمه حتى يُثبَّت من جديد.')}</p>
      <ul className="apps-bullets">
        {rows.map((r) => (
          <li key={r.key}>
            <Icon name={r.icon} size={15} />
            <span {...textLang(`${t(r.en, r.ar)}: ${r.name}`)}>
              {t(r.en, r.ar)}: {r.name}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export async function uninstallApp(m: ModuleSummary, t: (en: string, ar?: string) => string, tx: (v: Bi) => string) {
  const total = m.entities.reduce((n, e) => n + (e.count || 0), 0);
  let deps: Deps | null = null;
  try {
    deps = (await api<{ dependents: Deps }>(`modules/${m.id}/dependents`)).dependents;
  } catch {
    deps = null;
  }
  const named = depItems(deps, t, tx).length > 0;
  const ok = await confirmDialog({
    title: t(`Uninstall ${m.name.en}?`, `إلغاء تثبيت «${m.name.ar || m.name.en}»؟`),
    confirm: t('Uninstall', 'إلغاء التثبيت'),
    danger: true,
    body: (
      <div className="col gap-12">
        <ul className="apps-bullets">
          <li>
            <Icon name="archive" size={15} />
            {t(`Its ${total} records are archived, not deleted. Installing it again brings them back.`, `تُؤرشف سجلاته (${total}) ولا تُحذف، وتعود عند إعادة تثبيته.`)}
          </li>
          <li>
            <Icon name="unplug" size={15} />
            {t(`Sullam loses its ${m.tools.length} tools at once, including in running chats.`, `يفقد سُلّم أدواته (${m.tools.length}) فورًا، بما في ذلك في المحادثات الجارية.`)}
          </li>
          <li>
            <Icon name="scroll-text" size={15} />
            {t('The change is recorded in the Ledger.', 'يُسجَّل التغيير في السجل الموثّق.')}
          </li>
        </ul>
        <DepList d={deps} t={t} tx={tx} />
      </div>
    ),
  });
  if (!ok) return false;
  const finish = () => {
    toast(t(`${m.name.en} uninstalled. Its records are archived.`, `أُلغي تثبيت «${m.name.ar || m.name.en}» وأُرشفت سجلاته.`));
    return true;
  };
  try {
    await api(`modules/${m.id}/uninstall`, { method: 'POST', body: named ? { confirm: true } : {} });
    return finish();
  } catch (e) {
    // Something started using it after the list was read: ask again with the list the server just sent (issue 696).
    if (e instanceof ApiError && e.status === 409 && e.data?.needsConfirm) {
      const again = await confirmDialog({
        title: t(`Uninstall ${m.name.en}?`, `إلغاء تثبيت «${m.name.ar || m.name.en}»؟`),
        confirm: t('Uninstall', 'إلغاء التثبيت'),
        danger: true,
        body: <DepList d={e.data.dependents} t={t} tx={tx} />,
      });
      if (!again) return false;
      try {
        await api(`modules/${m.id}/uninstall`, { method: 'POST', body: { confirm: true } });
        return finish();
      } catch (e2) {
        toastError(e2);
        return false;
      }
    }
    toastError(e);
    return false;
  }
}

// ---- cards ---------------------------------------------------------------------------------------
function AppCard({ m, canInstall, onChanged }: { m: ModuleSummary; canInstall: boolean; onChanged: () => void }) {
  const { t, tx, num } = useI18n();
  const src = SOURCE_TEXT[m.source] || SOURCE_TEXT.installed;
  const first = m.entities.find((e) => e.visible);
  const open = () => m.installed && m.access && navigate(`/apps/${m.id}${first ? `/${first.id}` : ''}`);
  return (
    <article
      className={cx('card apps-card', m.installed && m.access && 'clickable', !m.installed && 'available')}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open()}
      tabIndex={m.installed && m.access ? 0 : undefined}
      aria-label={tx(m.name)}
    >
      <div className="apps-card-top">
        <span className={cx('apps-tile', `c-${m.category}`)}>
          <Icon name={m.icon} size={20} />
        </span>
        <div className="grow">
          <h3 className="apps-card-title">{tx(m.name)}</h3>
          <div className="tiny muted row gap-4">
            <Icon name={src.icon} size={12} />
            {t(src.en, src.ar)}
            <span aria-hidden>·</span>
            <span className="mono">v{m.version}</span>
          </div>
        </div>
        {m.installed && canInstall && m.uninstallable && (
          <span onClick={(e) => e.stopPropagation()}>
            <Dropdown
              trigger={(_, toggle) => (
                <button className="btn icon sm ghost" onClick={toggle} aria-label={t('App options', 'خيارات التطبيق')}>
                  <Icon name="ellipsis" />
                </button>
              )}
              items={[{ label: t('Uninstall', 'إلغاء التثبيت'), icon: <Icon name="archive" />, danger: true, onClick: async () => (await uninstallApp(m, t, tx)) && onChanged() }]}
            />
          </span>
        )}
      </div>
      {m.description && <p className="apps-card-desc">{tx(m.description)}</p>}
      <div className="apps-card-lists">
        {m.entities.map((e) => (
          <span key={e.id} className={cx('apps-count', !e.visible && 'locked')} title={!e.visible ? t('Your access does not include this list', 'صلاحياتك لا تشمل هذه القائمة') : undefined}>
            {m.installed && e.visible ? <b>{num(e.count || 0)}</b> : <Icon name={e.visible ? 'table-2' : 'lock'} size={12} />}
            {tx(e.plural)}
          </span>
        ))}
      </div>
      <div className="apps-card-foot">
        <span className="apps-tools" title={m.tools.join('\n')}>
          <Icon name="wrench" size={13} />
          {t(`${m.tools.length} Sullam tools`, `${m.tools.length} أداة لسُلّم`)}
        </span>
        <span className="grow" />
        {m.installed ? (
          m.access ? (
            <span className="apps-open">
              {t('Open', 'فتح')}
              <Icon name="arrow-right" size={14} />
            </span>
          ) : (
            <Badge icon="lock">{t('No access', 'لا صلاحية')}</Badge>
          )
        ) : canInstall ? (
          <button
            className="btn sm"
            onClick={async (e) => {
              e.stopPropagation();
              if (await installApp(m, t, tx)) {
                onChanged();
                navigate(`/apps/${m.id}`);
              }
            }}
          >
            <Icon name="download" />
            {m.archived ? t('Reinstall', 'إعادة التثبيت') : t('Install', 'تثبيت')}
          </button>
        ) : (
          <span className="tiny muted">{t('Ask an admin to install', 'اطلب من المسؤول تثبيته')}</span>
        )}
      </div>
      {!m.installed && m.archived > 0 && (
        <div className="apps-archived">
          <Icon name="archive" size={13} />
          {t(`${m.archived} archived records come back when reinstalled`, `يعود ${m.archived} سجلًا مؤرشفًا عند إعادة التثبيت`)}
        </div>
      )}
    </article>
  );
}

// ---- builder ---------------------------------------------------------------------------------------
interface Draft {
  draftId: string;
  manifest: Manifest;
  model: { kind: 'demo' | 'model' | 'rules'; name: string; reason: string };
  notes: { en: string; ar?: string }[];
  samples: Record<string, number>;
  tools: string[];
}

const EXAMPLES = [
  { en: 'Track vendor contracts with renewal dates and the person responsible', ar: 'تتبّع عقود الموردين ومواعيد تجديدها والموظف المسؤول' },
  { en: 'Log site inspections with findings, photos and follow-up dates', ar: 'تسجيل زيارات التفتيش الميدانية ونتائجها والصور ومواعيد المتابعة' },
  { en: 'Book meeting rooms and shared spaces, with approval', ar: 'حجز قاعات الاجتماعات والمساحات المشتركة مع الاعتماد' },
];
const STAGES = [
  { en: 'Reading your description', ar: 'قراءة الوصف' },
  { en: 'Choosing lists and fields', ar: 'اختيار القوائم والحقول' },
  { en: 'Writing the Arabic and English labels', ar: 'كتابة التسميات بالعربية والإنجليزية' },
  { en: 'Preparing Sullam tools', ar: 'تجهيز أدوات سُلّم' },
];

function ModelLine({ model }: { model: Draft['model'] }) {
  const { t } = useI18n();
  const text =
    model.kind === 'model'
      ? t(`Drafted by ${model.name}`, `صاغه ${model.name}`)
      : model.kind === 'demo'
        ? t(`Drafted by built-in rules · the demo model (${model.name}) is connected`, `صاغته القواعد المدمجة · النموذج التجريبي (${model.name}) هو المتصل`)
        : t('Drafted by built-in rules · no model connected for drafting', 'صاغته القواعد المدمجة · لا يوجد نموذج متصل للصياغة');
  return (
    <span className={cx('apps-model', model.kind)} title={model.reason}>
      <Icon name={model.kind === 'model' ? 'sparkles' : 'cpu'} size={13} />
      {text}
    </span>
  );
}

function Builder({ canInstall, onInstalled }: { canInstall: boolean; onInstalled: () => void }) {
  const { t, tx, lang } = useI18n();
  const [text, setText] = useState('');
  // How sensitive the description is: only a model allowed that class drafts it.
  const [cls, setCls] = useState<DataClass>('internal');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState({ en: '', ar: '' });
  const [error, setError] = useState<string | undefined>();
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (!busy) return;
    setStage(0);
    const i = setInterval(() => setStage((s) => Math.min(STAGES.length - 1, s + 1)), 650);
    return () => clearInterval(i);
  }, [busy]);

  const run = async (input = text) => {
    if (input.trim().length < 4) return;
    setBusy(true);
    setError(undefined);
    setDraft(null);
    try {
      const [d] = await Promise.all([api<Draft>('modules/draft', { body: { prompt: input, dataClass: cls } }), new Promise((r) => setTimeout(r, 1300))]);
      setDraft(d);
      setName({ en: d.manifest.name.en, ar: d.manifest.name.ar || '' });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!draft) return;
    setInstalling(true);
    try {
      const manifest = { ...draft.manifest, name: { en: name.en.trim() || draft.manifest.name.en, ar: name.ar.trim() || draft.manifest.name.ar } };
      const r = await api<{ module: ModuleSummary; seeded: number }>(`modules/drafts/${draft.draftId}/install`, { body: { manifest } });
      toast(t(`${manifest.name.en} installed${r.seeded ? ` with ${r.seeded} sample records` : ''}. Sullam gained ${r.module.tools.length} tools.`, `ثُبّت «${manifest.name.ar || manifest.name.en}»${r.seeded ? ` مع ${r.seeded} سجلًا تجريبيًا` : ''}، واكتسب سُلّم ${r.module.tools.length} أداة.`), { tone: 'ok' });
      onInstalled();
      navigate(`/apps/${r.module.id}`);
    } catch (e) {
      toastError(e);
    } finally {
      setInstalling(false);
    }
  };

  const samples = draft ? Object.values(draft.samples).reduce((a, b) => a + b, 0) : 0;
  return (
    <section className="apps-builder" id="builder">
      <div className="apps-builder-head">
        <span className="apps-builder-mark">
          <Icon name="sparkles" size={18} />
        </span>
        <div className="grow">
          <h2>{t('Describe the app you need', 'صِف التطبيق الذي تحتاجه')}</h2>
          <p className="small muted">{t('Sullam drafts the lists, fields and states. You check the preview before anything is installed.', 'يصوغ سُلّم القوائم والحقول والحالات، وتراجع المعاينة قبل تثبيت أي شيء.')}</p>
        </div>
      </div>
      <form
        className="apps-builder-input"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <textarea
          className="textarea"
          rows={2}
          dir="auto"
          value={text}
          placeholder={t('For example: track vendor contracts with renewal dates', 'مثال: تتبّع عقود الموردين ومواعيد تجديدها')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run();
          }}
          aria-label={t('Describe the app you need', 'صِف التطبيق الذي تحتاجه')}
        />
        <div className="apps-builder-acts">
          <ClassPick value={cls} onChange={setCls} disabled={busy} />
          <button className="btn primary" disabled={busy || text.trim().length < 4}>
            {busy ? <Spinner /> : <Icon name="wand-sparkles" />}
            {t('Draft the app', 'صياغة التطبيق')}
          </button>
        </div>
      </form>
      {!draft && !busy && (
        <div className="apps-examples">
          {EXAMPLES.map((x) => (
            <button
              key={x.en}
              type="button"
              className="apps-chip"
              onClick={() => {
                const v = lang === 'ar' ? x.ar : x.en;
                setText(v);
                run(v);
              }}
            >
              <Icon name="corner-down-right" size={13} />
              {t(x.en, x.ar)}
            </button>
          ))}
        </div>
      )}
      {busy && (
        <ol className="apps-stages" aria-live="polite">
          {STAGES.map((s, i) => (
            <li key={s.en} className={cx(i < stage && 'done', i === stage && 'on')}>
              {i < stage ? <Icon name="check" size={14} /> : i === stage ? <Spinner /> : <span className="apps-stage-dot" />}
              {t(s.en, s.ar)}
            </li>
          ))}
        </ol>
      )}
      <ErrorNote error={error} onRetry={() => run()} />
      {draft && (
        <div className="apps-draft rise">
          <div className="apps-draft-head">
            <span className="apps-tile c-custom lg">
              <Icon name={draft.manifest.icon} size={22} />
            </span>
            <div className="grow col" style={{ gap: 6 }}>
              <div className="apps-name-edit">
                <input className="input" value={name.en} onChange={(e) => setName((n) => ({ ...n, en: e.target.value }))} aria-label={t('App name in English', 'اسم التطبيق بالإنجليزية')} dir="ltr" lang="en" />
                <input className="input" value={name.ar} onChange={(e) => setName((n) => ({ ...n, ar: e.target.value }))} aria-label={t('App name in Arabic', 'اسم التطبيق بالعربية')} dir="rtl" lang="ar" />
              </div>
              {draft.manifest.description && <p className="small subtle">{tx(draft.manifest.description)}</p>}
              <ModelLine model={draft.model} />
            </div>
          </div>
          {draft.notes.length > 0 && (
            <ul className="apps-notes">
              {draft.notes.map((n, i) => (
                <li key={i}>
                  <Icon name="info" size={14} />
                  {tx(n)}
                </li>
              ))}
            </ul>
          )}
          <div className="apps-draft-ents stagger">
            {draft.manifest.entities.map((e) => {
              const sf = e.fields.find((f) => f.id === e.statusField);
              return (
                <div key={e.id} className="apps-draft-ent">
                  <div className="row wrap">
                    <Icon name={e.icon || 'table-2'} size={16} />
                    <b>{tx(e.plural)}</b>
                    <span className="tiny muted">
                      {t(`${e.fields.length} fields`, `${e.fields.length} حقلًا`)}
                      {draft.samples[e.id] ? t(` · ${draft.samples[e.id]} sample records`, ` · ${draft.samples[e.id]} سجلات تجريبية`) : ''}
                    </span>
                    <span className="grow" />
                    <Cls c={e.classification} />
                  </div>
                  {sf?.options?.length ? (
                    <div className="apps-flow" aria-label={t('States', 'الحالات')}>
                      {sf.options.map((o, i) => (
                        <span key={o.id} className="row" style={{ gap: 4 }}>
                          {i > 0 && <Icon name="chevron-right" size={12} className="muted" />}
                          <Badge tone={badgeTone(toneFor(sf, o.id))}>{tx(o)}</Badge>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <ul className="apps-draft-fields">
                    {e.fields
                      .filter((f) => f.id !== e.statusField)
                      .map((f) => (
                        <li key={f.id}>
                          <span className="grow ellipsis">
                            {tx(f.label)}
                            {f.required && <span className="apps-req">*</span>}
                            {f.id === e.titleField && <span className="tiny muted"> · {t('title', 'العنوان')}</span>}
                          </span>
                          <TypeChip type={f.type} extra={f.options?.length && f.type !== 'status' ? <span className="muted">{f.options.length}</span> : null} />
                        </li>
                      ))}
                  </ul>
                </div>
              );
            })}
          </div>
          <div className="apps-draft-tools">
            <span className="caps">{t('Sullam tools it adds', 'أدوات سُلّم المضافة')}</span>
            <div className="row wrap gap-4">
              {draft.tools.map((n) => (
                <code key={n} className="apps-tool">
                  {n}
                </code>
              ))}
            </div>
            <p className="tiny muted">{t('Search and read run freely; create and update follow each desk’s approval rules.', 'البحث والقراءة متاحان مباشرة؛ أما الإنشاء والتحديث فيخضعان لقواعد الموافقة في كل مكتب.')}</p>
          </div>
          <div className="apps-draft-foot">
            <button className="btn ghost" onClick={() => setDraft(null)}>
              {t('Discard', 'تجاهل')}
            </button>
            <button className="btn" onClick={() => run()} disabled={busy}>
              <Icon name="refresh-cw" />
              {t('Draft again', 'إعادة الصياغة')}
            </button>
            <span className="grow" />
            {samples > 0 && <span className="tiny muted">{t(`Installs with ${samples} fictional sample records`, `يُثبَّت مع ${samples} سجلًا تجريبيًا وهميًا`)}</span>}
            {canInstall ? (
              <button className="btn primary" onClick={install} disabled={installing}>
                {installing ? <Spinner /> : <Icon name="download" />}
                {t('Install app', 'تثبيت التطبيق')}
              </button>
            ) : (
              <Badge icon="lock">{t('Ask an admin to install it', 'اطلب من المسؤول تثبيته')}</Badge>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

// ---- page ----------------------------------------------------------------------------------------
export function AppsHome({ route }: { route: Route }) {
  const { t, tx } = useI18n();
  const s = useModules();
  const d = s.data;
  const deep = route.query.get('install');

  // ?install=<id> (from ⌘K or a desk) opens the install dialog once.
  useEffect(() => {
    if (!deep || !d) return;
    const m = d.available.find((x) => x.id === deep);
    setQuery('install', null);
    if (m && d.canInstall) installApp(m, t, tx).then((ok) => ok && (s.reload(true), navigate(`/apps/${m.id}`)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deep, !!d]);

  const tools = d ? d.installed.reduce((n, m) => n + m.tools.length, 0) : 0;
  return (
    <div className="page apps-home">
      <PageHead
        title={t('Apps', 'التطبيقات')}
        sub={t('The lists Sullam can search, read and update, under the same rules as people.', 'القوائم التي يبحث فيها سُلّم ويقرؤها ويحدّثها، وفق القواعد نفسها التي يخضع لها الموظفون.')}
      >
        {d && (
          <div className="apps-head-stats">
            <span>
              <b>{d.installed.length}</b> {t('installed', 'مثبّت')}
            </span>
            <span>
              <b>{tools}</b> {t('Sullam tools', 'أداة لسُلّم')}
            </span>
            <span>
              <b>{d.available.length}</b> {t('in the catalogue', 'في الكتالوج')}
            </span>
          </div>
        )}
      </PageHead>

      <Builder canInstall={!!d?.canInstall} onInstalled={() => s.reload(true)} />

      <ErrorNote error={s.error} onRetry={() => s.reload()} />

      {!d && s.loading ? (
        <>
          <div className="section-title">
            <h2>{t('Installed', 'المثبّتة')}</h2>
          </div>
          <div className="apps-grid">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card apps-card skeleton" style={{ height: 178 }} />
            ))}
          </div>
        </>
      ) : !d ? null : d.installed.length ? (
        bySection(d.installed).map((g, gi) => (
          <Fragment key={gi}>
            <div className="section-title">
              <h2>{g.label ? tx(g.label) : t('Installed', 'المثبّتة')}</h2>
            </div>
            <div className="apps-grid stagger">
              {g.mods.map((m) => (
                <AppCard key={m.id} m={m} canInstall={d.canInstall} onChanged={() => s.reload(true)} />
              ))}
            </div>
          </Fragment>
        ))
      ) : (
        <>
          <div className="section-title">
            <h2>{t('Installed', 'المثبّتة')}</h2>
          </div>
          <Empty icon="blocks" title={t('No apps installed yet', 'لا توجد تطبيقات مثبّتة بعد')} />
        </>
      )}

      {d && d.available.length > 0 && (
        <>
          <div className="section-title">
            <h2>{t('Catalogue', 'الكتالوج')}</h2>
            <span className="small muted">{t('Ready-made apps. Install in one step; nothing is rebuilt.', 'تطبيقات جاهزة تُثبَّت بخطوة واحدة دون إعادة بناء.')}</span>
          </div>
          <div className="apps-grid stagger">
            {d.available.map((m) => (
              <AppCard key={m.id} m={m} canInstall={d.canInstall} onChanged={() => s.reload(true)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

