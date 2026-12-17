// "Connect a model": pick a provider (or a ready preset such as Ollama or Azure in UAE North), then
// say where it runs and the most sensitive data it may receive, test it before saving, and give its
// first model a name people will see. Also used to edit a saved connection.
import { ApiError, errorText } from '../../lib/errors.ts';
import { useMemo, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, Icon, Spinner, Switch, closeSheet, cx, openSheet, toast } from '../../ui/index.tsx';
import { useSession } from '../../lib/session.tsx';
import { navigate } from '../../lib/router.tsx';
import {
  CLASS_TEXT,
  ClassPicker,
  ModelBrowser,
  ResidencyChip,
  SecretInput,
  TestLine,
  Tile,
  classRank,
  type Catalog,
  type Preset,
  type ProviderInfo,
  type Residency,
  type TestResult,
} from './shared.tsx';

export interface ConnView {
  id: string;
  kind: string;
  name: string;
  name_ar?: string;
  baseUrl: string;
  resolvedUrl: string;
  residency: Residency;
  maxClass: DataClass;
  enabled: boolean;
  extra: Record<string, any>;
  headerNames: string[];
  hasKey: boolean;
  keyHint: string;
  status: { ok?: boolean; message?: string; at?: string; latencyMs?: number; tools?: boolean | null } | null;
  owner: string | null;
  builtIn: boolean;
  adapter: boolean;
  egress: { ok: boolean; reason: string };
}

/** `only: 'local'` starts the list on the models that run on this computer; the rest is one click away. */
export function openConnectionSheet(p: { catalog: Catalog; existing?: ConnView; onSaved: () => void; only?: 'local'; kind?: string }) {
  openSheet({ title: <SheetTitle editing={!!p.existing} />, width: 640, render: () => <ConnectionForm {...p} /> });
}

function SheetTitle({ editing }: { editing: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row">
      <Tile icon={editing ? 'pencil' : 'plug'} tone="accent" size="sm" />
      <h2 className="fs-read">{editing ? t('Edit connection', 'تعديل الاتصال') : t('Connect a model', 'ربط نموذج')}</h2>
    </div>
  );
}

interface Draft {
  kind: string;
  presetId?: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  residency: Residency;
  maxClass: DataClass;
  extra: Record<string, any>;
  model: string;
  aliasName: string;
  isDefault: boolean;
}

const defaults = (p: ProviderInfo) => Object.fromEntries(p.fields.filter((f) => f.default != null).map((f) => [f.id, f.default]));

function fromProvider(p: ProviderInfo): Draft {
  return { kind: p.kind, name: p.label, baseUrl: '', apiKey: '', residency: p.residency, maxClass: p.maxClass, extra: defaults(p), model: p.models[0] || '', aliasName: '', isDefault: false };
}

function fromPreset(pr: Preset, p: ProviderInfo): Draft {
  return { kind: pr.kind, presetId: pr.id, name: pr.name, baseUrl: pr.baseUrl || '', apiKey: '', residency: pr.residency, maxClass: pr.maxClass, extra: { ...defaults(p), ...(pr.extra || {}) }, model: pr.models[0] || '', aliasName: '', isDefault: false };
}

function ConnectionForm({ catalog: cat, existing, onSaved, only, kind }: { catalog: Catalog; existing?: ConnView; onSaved: () => void; only?: 'local'; kind?: string }) {
  const { t, tx } = useI18n();
  // `kind`: straight to one provider's form (Settings → Voice opens Gemini or xAI for a call's key).
  const [d, setD] = useState<Draft | null>(() => {
    if (existing) return { kind: existing.kind, name: existing.name, baseUrl: existing.baseUrl, apiKey: '', residency: existing.residency, maxClass: existing.maxClass, extra: { ...existing.extra }, model: '', aliasName: '', isDefault: false };
    const p = kind ? cat.providers.find((x) => x.kind === kind && x.addable) : undefined;
    return p ? fromProvider(p) : null;
  });
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  // A connection may take work up to the clearance of whoever sets it up, no higher (as with people).
  const mine = (useSession().me?.user?.clearance || 'secret') as DataClass;
  // An address Sullam cannot place on this server or inside the network, for a model said to run there: typed to confirm.
  const [outside, setOutside] = useState<{ host: string; typed: string } | null>(null);

  if (!d) return <ProviderPicker cat={cat} only={only} onPick={(x) => setD(x)} />;

  const p = cat.providers.find((x) => x.kind === d.kind)!;
  const preset = cat.presets.find((x) => x.id === d.presetId);
  const keyMode = preset?.key || p.key;
  const placeCeiling = cat.ceilings[d.residency];
  const aboveMine = classRank(placeCeiling) > classRank(mine);
  const ceiling = aboveMine ? mine : placeCeiling;
  const maxClass = classRank(d.maxClass) > classRank(ceiling) ? ceiling : d.maxClass;
  const set = (patch: Partial<Draft>) => {
    setD({ ...d, ...patch });
    setTest(null);
    setErr('');
    setOutside(null);
  };
  const setExtra = (k: string, v: string) => set({ extra: { ...d.extra, [k]: v } });
  const setResidency = (r: Residency) => {
    const c = classRank(cat.ceilings[r]) > classRank(mine) ? mine : cat.ceilings[r];
    set({ residency: r, maxClass: classRank(d.maxClass) > classRank(c) ? c : d.maxClass });
  };
  const modelFor = () => d.model.trim() || (d.kind === 'azure-openai' ? String(d.extra.deployment || '') : '');
  const wire = () => ({ id: existing?.id, kind: d.kind, name: d.name.trim(), baseUrl: d.baseUrl.trim(), apiKey: d.apiKey.trim() || undefined, residency: d.residency, maxClass, extra: d.extra, ...(outside?.typed.trim() ? { confirmAddress: outside.typed.trim() } : {}) });

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api<TestResult>('models/draft/test', { body: { ...wire(), model: modelFor() || undefined } }));
    } catch (e) {
      setTest({ ok: false, error: errorText(e) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      if (existing) {
        await api(`models/connections/${existing.id}`, { method: 'PATCH', body: wire() });
        toast(t(`${d.name} saved.`, `حُفظ ${d.name}.`), { tone: 'ok' });
      } else {
        const model = modelFor();
        await api('models/connections', { body: { ...wire(), alias: model ? { name: d.aliasName.trim() || d.name.trim(), model, purpose: 'agent', isDefault: d.isDefault } : undefined } });
        toast(model ? t(`${d.name} connected. People can now use "${d.aliasName.trim() || d.name.trim()}".`, `تم ربط ${d.name}. يمكن للأشخاص الآن استخدام "${d.aliasName.trim() || d.name.trim()}".`) : t(`${d.name} connected.`, `تم ربط ${d.name}.`), { tone: 'ok' });
      }
      onSaved();
      closeSheet();
    } catch (e) {
      // Said to run here, at an address Sullam cannot place here: the server asks for the address to be typed.
      if (e instanceof ApiError && typeof e.data?.confirmAddress === 'string') setOutside({ host: e.data.confirmAddress, typed: outside?.typed || '' });
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const unconfirmed = !!outside && outside.typed.trim().toLowerCase() !== outside.host;

  const needsUrl = p.baseUrlRequired && !d.baseUrl.trim();
  const needsKey = !existing && keyMode === 'required' && !d.apiKey.trim();
  const missingField = p.fields.find((f) => f.required && !String(d.extra[f.id] || '').trim());

  return (
    <div className="col gap-16">
      <div className="admin-picked">
        <Tile icon={preset?.icon || p.icon} tone="accent" />
        <div className="grow">
          <b>{preset?.label || p.label}</b>
          <div className="small muted">{tx(preset?.blurb || p.blurb)}</div>
        </div>
        {!existing && (
          <button className="btn sm ghost" onClick={() => setD(null)}>
            {t('Change', 'تغيير')}
          </button>
        )}
      </div>

      <div className="admin-form">
        <label className="field span2">
          <span className="label">{t('Connection name', 'اسم الاتصال')}</span>
          <input className="input" value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="field span2">
          <span className="label">
            {t('Address', 'العنوان')}
            {!p.baseUrlRequired && <span className="muted"> · {t('optional', 'اختياري')}</span>}
          </span>
          <input className="input mono" dir="ltr" value={d.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder={p.baseUrl || 'https://'} spellCheck={false} />
          <span className="hint">{p.baseUrlHint ? tx(p.baseUrlHint) : p.baseUrl ? t("Leave blank to use the provider's standard address.", 'اتركوه فارغًا لاستخدام العنوان المعتاد للمزوّد.') : null}</span>
        </label>
        {keyMode !== 'none' && (
          <div className="field span2">
            <span className="label">
              {tx(p.keyLabel, t('API key', 'مفتاح الواجهة'))}
              {keyMode === 'optional' && <span className="muted"> · {t('optional', 'اختياري')}</span>}
            </span>
            <SecretInput label={tx(p.keyLabel, t('API key', 'مفتاح الواجهة'))} autoFocus={!existing && keyMode === 'required'} value={d.apiKey} onChange={(v) => set({ apiKey: v })} hint={existing?.hasKey ? existing.keyHint : undefined} placeholder={keyMode === 'optional' ? t('Only if your server asks for one', 'فقط إذا طلبه الخادم') : ''} />
            <span className="hint">
              <Icon name="lock" size={11} /> {t('Stored encrypted on this server. It is never shown again, only its last characters.', 'يُحفظ مشفّرًا على هذا الخادم ولا يُعرض مرة أخرى، بل آخر أحرفه فقط.')}
            </span>
          </div>
        )}
        {p.fields.filter((f) => !f.showIf || f.showIf.is.includes(String(d.extra[f.showIf.field] ?? p.fields.find((x) => x.id === f.showIf!.field)?.default ?? ''))).map((f) =>
          f.multiline ? (
            <label key={f.id} className="field span2">
              <span className="label">{tx(f.label)}</span>
              <textarea className="textarea admin-template" dir="ltr" rows={f.multiline} value={d.extra[f.id] ?? ''} placeholder={f.placeholder} onChange={(e) => setExtra(f.id, e.target.value)} spellCheck={false} />
              {f.hint && <span className="hint" dir="auto">{tx(f.hint)}</span>}
            </label>
          ) : f.options ? (
            <label key={f.id} className="field">
              <span className="label">{tx(f.label)}</span>
              <select className="select admin-select" value={d.extra[f.id] ?? f.default ?? ''} onChange={(e) => setExtra(f.id, e.target.value)}>
                {f.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {tx(o.label)}
                  </option>
                ))}
              </select>
              {f.hint && <span className="hint">{tx(f.hint)}</span>}
            </label>
          ) : (
            <label key={f.id} className="field">
              <span className="label">
                {tx(f.label)}
                {!f.required && <span className="muted"> · {t('optional', 'اختياري')}</span>}
              </span>
              <input className="input mono" dir="ltr" value={d.extra[f.id] ?? ''} placeholder={f.placeholder} onChange={(e) => setExtra(f.id, e.target.value)} spellCheck={false} />
              {f.hint && <span className="hint">{tx(f.hint)}</span>}
            </label>
          ),
        )}
      </div>

      <div className="field">
        <span className="label">{t('Where does this model run?', 'أين يعمل هذا النموذج؟')}</span>
        <div className="admin-res-grid" role="radiogroup">
          {(Object.keys(cat.residency) as Residency[]).map((r) => {
            const info = cat.residency[r];
            return (
              <button key={r} type="button" role="radio" aria-checked={d.residency === r} className={cx('radio-card', d.residency === r && 'on')} onClick={() => setResidency(r)}>
                <span className="ring" />
                <span className="grow">
                  <b>
                    <Icon name={info.icon} size={14} />
                    {tx(info.label)}
                  </b>
                  <span className="small muted block">
                    {tx(info.text)}
                  </span>
                  <span className="tiny muted row gap-4 admin-mt4">
                    {t('Allows up to', 'يسمح حتى')} <Cls2 c={info.ceiling} />
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <span className="hint">{t('Choose what is true, not what you hope. Sullam enforces it on every step.', 'اختاروا ما هو صحيح فعلًا لا ما تأملونه. يطبّقه سُلّم في كل خطوة.')}</span>
      </div>

      <div className="field">
        <span className="label">{t('Most sensitive data it may receive', 'أعلى فئة بيانات يجوز أن يتلقاها')}</span>
        <ClassPicker
          value={maxClass}
          onChange={(c) => set({ maxClass: c })}
          ceiling={ceiling}
          ceilingWhy={aboveMine ? t('Above your own clearance.', 'أعلى من مستوى اطلاعكم.') : t(`Not allowed for "${tx(cat.residency[d.residency].label)}".`, `غير مسموح لـ "${tx(cat.residency[d.residency].label)}".`)}
        />
        <span className="hint">
          {tx(CLASS_TEXT[maxClass].text)} {maxClass !== 'public' && t('Everything below it is allowed too.', 'وكل ما دونها مسموح أيضًا.')}
        </span>
      </div>

      {!existing && (
        <div className="card flat tint pad col gap-12">
          <div>
            <b>{t('First model name', 'اسم النموذج الأول')}</b>
            <div className="small muted">{t('What people will see in Sullam for this connection. You can add more later.', 'ما سيراه الأشخاص في سُلّم لهذا الاتصال. يمكنكم إضافة المزيد لاحقًا.')}</div>
          </div>
          <div className="field">
            <span className="label">
              {d.kind === 'azure-openai' ? t('Deployment to use', 'النشر المستخدم') : t('Model id', 'معرّف النموذج')}
              {d.kind === 'custom-http' && <span className="muted"> · {t('sent as {{model}}', 'يُرسل في {{model}}')}</span>}
            </span>
            <input className="input mono" dir="ltr" aria-label={d.kind === 'azure-openai' ? t('Deployment to use', 'النشر المستخدم') : t('Model id', 'معرّف النموذج')} value={d.model} onChange={(e) => set({ model: e.target.value })} placeholder={d.kind === 'azure-openai' ? String(d.extra.deployment || 'deployment-name') : preset?.models[0] || p.models[0] || 'model-id'} spellCheck={false} />
            <ModelBrowser
              key={`${d.kind}:${d.baseUrl}`}
              load={() => api('models/draft/models', { body: wire() })}
              value={d.model}
              onPick={(id) => set({ model: id })}
              suggestions={(preset?.models.length ? preset.models : p.models).slice(0, 6)}
              canList={p.listModels}
            />
          </div>
          <div className="admin-form">
            <label className="field">
              <span className="label">{t('Name people see', 'الاسم الذي يراه الأشخاص')}</span>
              <input className="input" value={d.aliasName} onChange={(e) => set({ aliasName: e.target.value })} placeholder={d.name} />
            </label>
            <div className="field">
              <span className="label">{t('Default for agent work', 'افتراضي لعمل الوكيل')}</span>
              <div className="row h-36">
                <Switch on={d.isDefault} onChange={(v) => set({ isDefault: v })} label={t('Default', 'افتراضي')} />
                <span className="small muted">{d.isDefault ? t('Becomes "Auto" where data allows', 'يصبح "تلقائي" حيث تسمح البيانات') : t('Keep the current default', 'إبقاء الافتراضي الحالي')}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      <TestLine r={test} busy={testing} />
      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      {outside && (
        <label className="field">
          <span className="label">{t(`Type ${outside.host} to confirm where it runs`, `اكتبوا ${outside.host} لتأكيد مكان عمله`)}</span>
          <input className="input mono" dir="ltr" value={outside.typed} onChange={(e) => setOutside({ ...outside, typed: e.target.value })} placeholder={outside.host} spellCheck={false} autoComplete="off" />
        </label>
      )}

      <div className="row wrap sheet-foot">
        <button className="btn" onClick={runTest} disabled={testing || needsUrl || needsKey || !!missingField}>
          {testing ? <Spinner /> : <Icon name="activity" />}
          {t('Test connection', 'اختبار الاتصال')}
        </button>
        <span className="grow" />
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={saving || unconfirmed || !d.name.trim() || needsUrl || needsKey || !!missingField}>
          {saving && <Spinner />}
          {existing ? t('Save', 'حفظ') : t('Connect', 'ربط')}
        </button>
      </div>
    </div>
  );
}

/** Data-class chip that never wraps, for inline sentences. */
function Cls2({ c }: { c: DataClass }) {
  const { tx } = useI18n();
  return <span className={cx('cls', c)}>{tx(CLASS_TEXT[c].label)}</span>;
}

function ProviderPicker({ cat, onPick, only }: { cat: Catalog; onPick: (d: Draft) => void; only?: 'local' }) {
  const { t, tx } = useI18n();
  const [q, setQ] = useState('');
  // "On this computer": the model servers that run beside Sullam, until the person asks for the rest.
  const [local, setLocal] = useState(only === 'local');
  // One person's own assistant: no classification labels, and their own subscriptions live on another page.
  const personal = useSession().me?.workspace?.kind === 'personal';
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const presets = useMemo(() => cat.presets.filter((x) => (!local || x.residency === 'on-box') && match(`${x.label} ${x.name} ${x.kind}`)), [cat, q, local]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(
    () =>
      (['cloud', 'network'] as const).map((g) => ({
        g,
        items: local ? [] : cat.providers.filter((x) => x.addable && x.group === g && match(`${x.label} ${x.kind} ${tx(x.blurb)}`)),
      })),
    [cat, q, local], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The two services that can also carry a voice call (Settings → Voice).
  const calls = (kind: string) => kind === 'gemini' || kind === 'xai';
  const card = (key: string, icon: string, label: string, blurb: any, residency: Residency, maxClass: DataClass, onClick: () => void, extra?: string, call?: boolean) => (
    <button key={key} type="button" className="admin-prov" onClick={onClick}>
      <Tile icon={icon} tone="accent" />
      <span className="grow">
        <b>{label}</b>
        <span className="small muted block">
          {tx(blurb)}
        </span>
        <span className="admin-prov-badges">
          <ResidencyChip r={residency} />
          {!personal && <span className={cx('cls', maxClass)}>{tx(CLASS_TEXT[maxClass].label)}</span>}
          {extra && <Badge tone="outline">{extra}</Badge>}
          {call && (
            <Badge tone="outline">
              <Icon name="phone" size={12} />
              {t('Calls', 'مكالمات')}
            </Badge>
          )}
        </span>
      </span>
    </button>
  );
  return (
    <div className="col gap-16">
      <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search providers: Ollama, Azure, Gemini…', 'ابحثوا عن مزوّد: Ollama أو Azure أو Gemini…')} autoFocus />
      {presets.length > 0 && (
        <div className="col">
          <div className="caps">{local ? t('On this computer', 'على هذا الحاسوب') : t('Quick start', 'بداية سريعة')}</div>
          <div className="admin-prov-grid stagger">
            {presets.map((pr) => {
              const p = cat.providers.find((x) => x.kind === pr.kind)!;
              return card(pr.id, pr.icon, pr.label, pr.blurb, pr.residency, pr.maxClass, () => onPick(fromPreset(pr, p)), pr.key === 'none' ? t('No key', 'دون مفتاح') : undefined, calls(pr.kind));
            })}
          </div>
        </div>
      )}
      {groups.map(
        ({ g, items }) =>
          items.length > 0 && (
            <div key={g} className="col">
              <div className="caps">{g === 'cloud' ? t('Cloud providers', 'مزوّدون سحابيون') : t('Any compatible server or gateway', 'أي خادم أو بوابة متوافقة')}</div>
              <div className="admin-prov-grid">{items.map((p) => card(p.kind, p.icon, p.label, p.blurb, p.residency, p.maxClass, () => onPick(fromProvider(p)), undefined, calls(p.kind)))}</div>
            </div>
          ),
      )}
      {local && (
        <div className="col gap-6">
          <p className="small muted m-0">
            {t('Start the model server first (Ollama or LM Studio), then pick it here. Sullam talks to it on this computer only.', 'شغّل خادم النماذج أولًا (Ollama أو LM Studio) ثم اختره هنا. يتصل به سُلّم على هذا الحاسوب فقط.')}
          </p>
          <button type="button" className="btn sm self-start" onClick={() => setLocal(false)}>
            {t('Show every provider', 'عرض كل المزوّدين')}
          </button>
        </div>
      )}
      {!presets.length && groups.every((x) => !x.items.length) && <div className="small muted">{t('No provider matches. Most servers work as "OpenAI-compatible".', 'لا يوجد مزوّد مطابق. معظم الخوادم تعمل بوصفها "متوافقة مع OpenAI".')}</div>}
{personal ? (
        <p className="tiny muted">
          {t('A subscription you are signed in to on this computer is not added here. ', 'الاشتراك الذي سجّلت الدخول إليه على هذا الحاسوب لا يُضاف من هنا. ')}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              closeSheet();
              navigate('/settings/me');
            }}
          >
            {t('Open My AI accounts', 'افتح حساباتي للذكاء الاصطناعي')}
          </button>
        </p>
      ) : (
              <p className="tiny muted">
          {t(
            'Signing in with a personal ChatGPT, Claude, Grok or Gemini subscription is not offered: providers do not allow a shared server to use one person\'s plan. Use an API key or your organisation\'s cloud account.',
            'لا يتوفر تسجيل الدخول باشتراك شخصي في ChatGPT أو Claude أو Grok أو Gemini، لأن المزوّدين لا يسمحون لخادم مشترك باستخدام اشتراك شخص واحد. استخدموا مفتاح واجهة أو حساب جهتكم السحابي.',
          )}
        </p>
      )}
    </div>
  );
}
