// /settings/me, for every signed-in person: their own AI accounts, used only for their own work and
// only up to Internal data. API keys are listed here; subscription sign-in (ChatGPT plan, and the
// providers' own tools signed in on this computer) lives in SignInCards.
import { errorText } from '../../lib/errors.ts';
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, Dropdown, ErrorNote, Icon, Loading, Spinner, Switch, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import type { ConnView } from './ConnectionSheet.tsx';
import { SignInCards } from './SignInCards.tsx';
import { Models } from './Models.tsx';
import type { Route } from '../../lib/router.tsx';
import { CLASS_TEXT, Callout, CardHead, Head, ModelBrowser, ResidencyChip, SecretInput, StatusLine, TestLine, Tile, providerOf, useCatalog, useLive, type Catalog, type TestResult } from './shared.tsx';

type Account = ConnView & { aliases: { id: string; name: string; model: string }[] };
interface Mine {
  policy: { userPicker: boolean; personalKeys: boolean };
  kinds: string[];
  ceiling: DataClass;
  accounts: Account[];
}

export function MyAccounts({ route }: { route: Route }) {
  const { t, tx } = useI18n();
  const { me, can } = useSession();
  // One person's own assistant: this page is "AI models", and its connections and model names follow.
  const personal = me?.workspace?.kind === 'personal';
  const cat = useCatalog();
  const v = useApi<Mine>('models/mine');
  const [busy, setBusy] = useState<string | null>(null);
  useLive(['models.changed'], () => v.reload(true), `user:${me?.user?.id}`);
  useLive(['models.changed'], () => v.reload(true));

  const d = v.data;
  const add = (kind?: string) => cat && d && openSheet({ title: <SheetTitle />, width: 600, render: () => <AccountForm cat={cat} kinds={d.kinds} initialKind={kind} onSaved={() => v.reload(true)} /> });
  const edit = (a: Account) => cat && d && openSheet({ title: <SheetTitle editing />, width: 600, render: () => <AccountForm cat={cat} kinds={d.kinds} existing={a} onSaved={() => v.reload(true)} /> });

  const test = async (a: Account) => {
    setBusy(a.id);
    try {
      const r = await api<TestResult>(`models/connections/${a.id}/test`, { body: {} });
      toast(r.ok ? t(`Working: replied in ${r.latencyMs} ms.`, `يعمل: ردّ خلال ${r.latencyMs} ملّي ثانية.`) : r.error || t('Failed', 'فشل'), { tone: r.ok ? 'ok' : 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      v.reload(true);
    }
  };
  const toggle = async (a: Account, enabled: boolean) => {
    try {
      await api(`models/mine/${a.id}`, { method: 'PATCH', body: { enabled } });
      v.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (a: Account) => {
    if (!(await confirmDialog({ title: t(`Remove ${a.name}?`, `إزالة ${a.name}؟`), body: t('Your key is deleted from this server.', 'يُحذف مفتاحك من هذا الخادم.'), confirm: t('Remove', 'إزالة'), danger: true }))) return;
    try {
      await api(`models/mine/${a.id}`, { method: 'DELETE' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="admin-stack">
      <Head
        id="me"
        actions={
          d?.policy.personalKeys && (
            <button className="btn primary" onClick={() => add()} disabled={!cat}>
              <Icon name="plus" />
              {t('Add an API key', 'إضافة مفتاح')}
            </button>
          )
        }
      />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />

      <Callout tone="accent" icon="shield-check">
        {personal
          ? t('Your sign-ins and keys are stored encrypted on this computer and never shown again.', 'تُحفظ عمليات دخولك ومفاتيحك مشفّرة على هذا الحاسوب ولا تُعرض مرة أخرى.')
          : t(
              `Only you use these, only when you pick them, and only for ${tx(CLASS_TEXT[d?.ceiling || 'internal'].label)} or Public work. Keys and sign-ins are stored encrypted and never shown again.`,
              `تستخدمونها وحدكم، وحين تختارونها فقط، وللعمل ${tx(CLASS_TEXT[d?.ceiling || 'internal'].label)} أو العام فقط. تُحفظ المفاتيح وعمليات الدخول مشفّرة ولا تُعرض مرة أخرى.`,
            )}
      </Callout>

      {d && !d.policy.personalKeys && (
        <Callout tone="attention" icon="lock" title={t('Personal accounts are turned off', 'الحسابات الشخصية متوقفة')}>
          {t('Your administrator has turned off personal AI accounts for this organisation.', 'أوقف المسؤول الحسابات الشخصية للذكاء الاصطناعي في جهتكم.')}
        </Callout>
      )}
      {!personal && d && d.policy.personalKeys && d.accounts.length > 0 && (
        <Callout tone="info" icon="info">
          {t('To use one of your own accounts, pick it from the model menu in the Ask box. "Auto" keeps using your organisation’s models.', 'لاستخدام أحد حساباتك، اختره من قائمة النماذج في مربع السؤال. ويواصل "تلقائي" استخدام نماذج جهتكم.')}
        </Callout>
      )}

      <SignInCards personalKeys={!!d?.policy.personalKeys} onAddKey={(k) => add(k)} />

      <section className="card">
        <CardHead icon="key-round" title={t('Your API keys', 'مفاتيحكم')} sub={t('For any provider, or a model server you can reach.', 'لأي مزوّد، أو لخادم نماذج يمكنكم الوصول إليه.')} />
        {!d ? (
          <div className="card-body">
            <Loading />
          </div>
        ) : d.accounts.length ? (
          d.accounts.map((a) => {
            const p = providerOf(cat, a.kind);
            const alias = a.aliases[0];
            return (
              <div key={a.id} className={cx('admin-account', !a.enabled && 'off')}>
                <Tile icon={p?.icon || 'cpu'} tone={a.enabled ? (a.status?.ok === false ? 'danger' : 'accent') : undefined} />
                <div className="min-w0">
                  <div className="row wrap gap-4">
                    <span className="admin-conn-name">{alias?.name || a.name}</span>
                    {!a.enabled && <Badge>{t('Off', 'متوقف')}</Badge>}
                  </div>
                  <div className="admin-conn-meta">
                    <span className="small muted">{p?.label || a.kind}</span>
                    {alias && (
                      <span className="badge mono" dir="ltr">
                        {alias.model}
                      </span>
                    )}
                    <ResidencyChip r={a.residency} />
                    {a.hasKey && (
                      <span className="tiny muted mono" dir="ltr">
                        <Icon name="key-round" size={11} /> {a.keyHint}
                      </span>
                    )}
                  </div>
                  <div className="admin-mt4">
                    <StatusLine status={a.status} />
                  </div>
                </div>
                <div className="admin-conn-side">
                  <button className="btn icon sm ghost" onClick={() => test(a)} disabled={busy === a.id || !a.enabled} title={t('Test this account', 'اختبار هذا الحساب')} aria-label={t('Test this account', 'اختبار هذا الحساب')}>
                    {busy === a.id ? <Spinner /> : <Icon name="activity" />}
                  </button>
                  <Switch on={a.enabled} onChange={(on) => toggle(a, on)} label={t('Turn on or off', 'تشغيل أو إيقاف')} />
                  <Dropdown
                    trigger={(_, tg) => (
                      <button className="btn icon sm ghost" onClick={tg} aria-label={t('More', 'المزيد')}>
                        <Icon name="ellipsis" />
                      </button>
                    )}
                    items={[
                      { label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: () => edit(a) },
                      { divider: true },
                      { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: () => remove(a) },
                    ]}
                  />
                </div>
              </div>
            );
          })
        ) : (
          <div className="card-body row gap-12 wrap">
            <span className="small muted grow">{me?.workspace?.kind === 'personal'
                ? t("No keys yet. You don't need one while an AI plan above or another model is connected.", 'لا مفاتيح بعد. ولا تحتاج إليها ما دامت خطة ذكاء اصطناعي أعلاه أو نموذج آخر مربوطًا.')
                : t("No keys yet. You don't need one: your organisation's models are always available.", 'لا مفاتيح بعد. ولا تحتاجون إليها: نماذج جهتكم متاحة دائمًا.')}</span>
            {d.policy.personalKeys && (
              <button className="btn sm" onClick={() => add()} disabled={!cat}>
                <Icon name="plus" />
                {t('Add a key', 'إضافة مفتاح')}
              </button>
            )}
          </div>
        )}
      </section>

      {personal && can('models') && <Models route={route} embedded />}
    </div>
  );
}

function SheetTitle({ editing }: { editing?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row">
      <Tile icon="user-round-cog" tone="accent" size="sm" />
      <h2 className="fs-read">{editing ? t('Edit your account', 'تعديل حسابك') : t('Add your AI account', 'إضافة حسابك للذكاء الاصطناعي')}</h2>
    </div>
  );
}

function AccountForm({ cat, kinds, existing, initialKind, onSaved }: { cat: Catalog; kinds: string[]; existing?: Account; initialKind?: string; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const [kind, setKind] = useState(existing?.kind || (initialKind && kinds.includes(initialKind) ? initialKind : kinds[0]) || 'openai');
  const p = providerOf(cat, kind)!;
  const alias = existing?.aliases[0];
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(alias?.model || p?.models[0] || '');
  const [name, setName] = useState(alias?.name || '');
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl || '');
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const pick = (k: string) => {
    setKind(k);
    setModel(providerOf(cat, k)?.models[0] || '');
    setBaseUrl('');
    setTest(null);
    setErr('');
  };
  const draft = () => ({ id: existing?.id, kind, apiKey: apiKey.trim() || undefined, baseUrl: baseUrl.trim(), extra: { ...(existing?.extra || {}), model } });
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api<TestResult>('models/draft/test', { body: { ...draft(), model } }));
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
      if (existing) await api(`models/mine/${existing.id}`, { method: 'PATCH', body: { name: name.trim() || undefined, model, apiKey: apiKey.trim() || undefined, baseUrl: baseUrl.trim() || undefined } });
      else await api('models/mine', { body: { kind, apiKey: apiKey.trim(), model, name: name.trim(), baseUrl: baseUrl.trim() } });
      toast(t('Saved. Pick it in the Ask box when you want to use it.', 'تم الحفظ. اختروه في مربع السؤال متى أردتم استخدامه.'), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const needsKey = !existing && p?.key === 'required' && !apiKey.trim();
  const needsUrl = !!p?.baseUrlRequired && !baseUrl.trim();
  return (
    <div className="col gap-16">
      {!existing ? (
        <div className="field">
          <span className="label">{t('Provider', 'المزوّد')}</span>
          <div className="admin-kind-seg" role="radiogroup">
            {kinds.map((k) => {
              const info = providerOf(cat, k);
              return (
                <button key={k} type="button" role="radio" aria-checked={k === kind} className={cx('admin-toggle', k === kind && 'on')} onClick={() => pick(k)}>
                  <Icon name={info?.icon || 'cpu'} />
                  {info?.label || k}
                </button>
              );
            })}
          </div>
          {p && <span className="hint">{tx(p.blurb)}</span>}
        </div>
      ) : (
        <div className="admin-picked">
          <Tile icon={p?.icon || 'cpu'} tone="accent" />
          <div className="grow">
            <b>{p?.label || kind}</b>
            <div className="small muted">{tx(p?.blurb)}</div>
          </div>
        </div>
      )}
      {(p?.baseUrlRequired || kind === 'openai-compatible') && (
        <label className="field">
          <span className="label">{t('Address', 'العنوان')}</span>
          <input className="input mono" dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={p?.baseUrl || 'https://openrouter.ai/api/v1'} spellCheck={false} />
          <span className="hint">{p?.baseUrlHint ? tx(p.baseUrlHint) : t('For OpenRouter or a model server in your network.', 'لـ OpenRouter أو لخادم نماذج داخل شبكتكم.')}</span>
        </label>
      )}
      {p?.key !== 'none' && (
        <div className="field">
          <span className="label">{t('Your API key', 'مفتاحك')}</span>
          <SecretInput label={t('Your API key', 'مفتاحك')} value={apiKey} onChange={setApiKey} hint={existing?.hasKey ? existing.keyHint : undefined} placeholder={t('Paste the key from the provider’s console', 'الصقوا المفتاح من منصة المزوّد')} autoFocus={!existing} />
        </div>
      )}
      <div className="field">
        <span className="label">{t('Model', 'النموذج')}</span>
        <input className="input mono" dir="ltr" value={model} onChange={(e) => setModel(e.target.value)} placeholder="model-id" spellCheck={false} />
        <ModelBrowser key={`${kind}:${baseUrl}`} load={() => api('models/draft/models', { body: draft() })} value={model} onPick={setModel} suggestions={(p?.models || []).slice(0, 5)} />
      </div>
      <label className="field">
        <span className="label">
          {t('Name in the model list', 'الاسم في قائمة النماذج')} <span className="muted">· {t('optional', 'اختياري')}</span>
        </span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={`${p?.label || kind} · ${model || 'model'}`} />
      </label>
      <TestLine r={test} busy={testing} />
      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      <div className="row wrap">
        <button className="btn" onClick={runTest} disabled={testing || needsKey || needsUrl || !model.trim()}>
          {testing ? <Spinner /> : <Icon name="activity" />}
          {t('Test', 'اختبار')}
        </button>
        <span className="grow" />
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={saving || needsKey || needsUrl || !model.trim()}>
          {saving && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}
