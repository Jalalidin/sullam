// Settings → Sign-in: single sign-on with the organisation's OpenID Connect provider (authorization
// code + PKCE), the sign-in button label, and the group rules that give new people their roles and
// clearance. The client secret is write-only; the screen only ever sees its last characters.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, ErrorNote, Icon, Loading, RelTime, Spinner, Switch, cx, toast } from '../../ui/index.tsx';
import { CLASS_TEXT, Callout, CardHead, ClassPicker, CodeLine, Head, SecretInput, enN, useLive } from './shared.tsx';

interface Rule {
  group: string;
  roles: string[];
  clearance?: DataClass | null;
}
interface Discovery {
  ok: boolean;
  at: string;
  error?: string;
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
  userinfo_endpoint?: string;
  pkce?: boolean;
}
interface OidcConfig {
  enabled: boolean;
  label: string;
  label_ar: string;
  issuer: string;
  clientId: string;
  scopes: string;
  authMethod: 'client_secret_post' | 'client_secret_basic' | 'none';
  groupsClaim: string;
  rules: Rule[];
  defaultRoles: string[];
  defaultClearance: DataClass;
  autoCreate: boolean;
  syncRoles: boolean;
  trustEmail: boolean;
  domains: string;
  discovery?: Discovery | null;
}
interface IdentityView {
  config: OidcConfig;
  hasSecret: boolean;
  secretHint: string;
  redirectUri: string;
  authMode: 'demo' | 'oidc' | 'both';
  ready: boolean;
  roles: { id: string; en: string; ar: string }[];
  ssoUsers: number;
  lastSignIn: { at: string; summary: string } | null;
  /** Sent when saving closed password sign-in: how to get back in if the provider stops answering (issue 415). */
  recovery?: { en: string; ar: string };
}

const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

export function Identity() {
  const { t, tx, num } = useI18n();
  const demo = !!useSession().me?.demo;
  const v = useApi<IdentityView>('admin/identity');
  const [form, setForm] = useState<OidcConfig | null>(null);
  const [secret, setSecret] = useState('');
  const [check, setCheck] = useState<Discovery | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (v.data && !form) setForm(v.data.config);
  }, [v.data, form]);
  useLive(['sso.changed'], () => !dirty && v.reload(true).then(() => setForm(null)));

  const base = v.data?.config;
  const dirty = !!form && !!base && (!same({ ...form, discovery: null }, { ...base, discovery: null }) || !!secret);
  const set = (patch: Partial<OidcConfig>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setErr('');
  };
  const roleName = (id: string) => {
    const r = v.data?.roles.find((x) => x.id === id);
    return r ? tx(r) : id;
  };

  const runCheck = async () => {
    if (!form?.issuer) return;
    setChecking(true);
    try {
      setCheck(await api<Discovery>('admin/identity/check', { body: { issuer: form.issuer } }));
    } catch (e) {
      setCheck({ ok: false, at: new Date().toISOString(), error: errorText(e) });
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setErr('');
    try {
      const r = await api<IdentityView>('admin/identity', { method: 'PUT', body: { ...form, discovery: undefined, clientSecret: secret || undefined } });
      v.setData(r);
      setForm(r.config);
      setSecret('');
      toast(t('Sign-in settings saved.', 'حُفظت إعدادات تسجيل الدخول.'), { tone: 'ok' });
      if (r.recovery) toast(t(r.recovery.en, r.recovery.ar), { ms: 12000 });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  if (!v.data || !form)
    return (
      <div className="admin-stack">
        <Head id="identity" />
        <div className="card pad">
          <Loading />
        </div>
      </div>
    );

  const d = v.data;
  const disc = check || form.discovery || null;
  const labelEn = form.label || 'Sign in with single sign-on';
  const labelAr = form.label_ar || 'تسجيل الدخول الموحّد';

  return (
    <div className="admin-stack">
      <Head id="identity" />

      <section className={cx('card', d.ready && 'accent')}>
        <CardHead
          icon="fingerprint"
          tone={d.ready ? 'ok' : undefined}
          title={d.ready ? t('Single sign-on is on', 'الدخول الموحّد مفعّل') : form.enabled ? t('Single sign-on is set up but not showing', 'الدخول الموحّد مُعدّ لكنه لا يظهر') : t('Single sign-on is off', 'الدخول الموحّد غير مفعّل')}
          sub={
            d.ready
              ? t(`People see "${labelEn}" on the sign-in screen. ${enN(d.ssoUsers, 'person has', 'people have')} signed in this way.`, `يرى الأشخاص "${labelAr}" في شاشة الدخول. سجّل ${num(d.ssoUsers)} أشخاص الدخول بهذه الطريقة.`)
              : t('People sign in with your identity provider (Entra ID, Okta, Keycloak, ADFS or any OpenID Connect provider). Sullam never sees their password.', 'يسجّل الأشخاص الدخول عبر مزوّد الهوية لديكم (Entra ID أو Okta أو Keycloak أو ADFS أو أي مزوّد OpenID Connect). لا يرى سُلّم كلمات مرورهم.')
          }
          extra={<Switch on={form.enabled} onChange={(on) => set({ enabled: on })} label={t('Single sign-on', 'الدخول الموحّد')} />}
        />
        {(d.authMode === 'demo' || d.lastSignIn) && (
          <div className="card-body col">
            {d.authMode === 'demo' && (
              <Callout tone="attention" title={demo ? t('This installation runs in demo sign-in mode', 'يعمل هذا التثبيت بوضع الدخول التجريبي') : t('Single sign-on is switched off on this server', 'الدخول الموحّد متوقف على هذا الخادم')}>
                {t('Settings are saved, but the sign-in button appears only when the server starts with SULLAM_AUTH_MODE=both or oidc.', 'تُحفظ الإعدادات، لكن زر الدخول يظهر فقط عند تشغيل الخادم مع SULLAM_AUTH_MODE=both أو oidc.')}
              </Callout>
            )}
            {d.lastSignIn && (
              <div className="small muted row gap-4">
                <Icon name="log-in" size={13} />
                {t('Last single sign-on', 'آخر دخول موحّد')}: <RelTime at={d.lastSignIn.at} />
              </div>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <CardHead icon="building-2" title={t('Your identity provider', 'مزوّد الهوية لديكم')} sub={t('Register Sullam as a web application with your provider, then copy its details here.', 'سجّلوا سُلّم بوصفه تطبيق ويب لدى المزوّد، ثم انسخوا بياناته هنا.')} />
        <div className="card-body col gap-16">
          <div className="field">
            <span className="label">{t('1. Give your provider this redirect address', '١. أعطوا المزوّد عنوان إعادة التوجيه هذا')}</span>
            <CodeLine text={d.redirectUri} />
          </div>
          <div className="field">
            <span className="label">{t('2. Issuer address', '٢. عنوان جهة الإصدار')}</span>
            <div className="row">
              <input className="input mono grow" dir="ltr" value={form.issuer} onChange={(e) => (set({ issuer: e.target.value }), setCheck(null))} placeholder="https://id.example.org/realms/staff" spellCheck={false} />
              <button className="btn" onClick={runCheck} disabled={!form.issuer || checking}>
                {checking ? <Spinner /> : <Icon name="radar" />}
                {t('Check', 'فحص')}
              </button>
            </div>
            {disc && (
              <div className={cx('admin-test', disc.ok ? 'ok' : 'bad')}>
                <Icon name={disc.ok ? 'circle-check' : 'circle-x'} />
                <div className="grow">
                  {disc.ok ? (
                    <>
                      <b>{t('Found the provider', 'تم العثور على المزوّد')}</b>
                      <div className="row wrap gap-4 admin-mt4">
                        {disc.pkce ? <Badge tone="ok">{t('PKCE supported', 'يدعم PKCE')}</Badge> : <Badge tone="attention">{t('PKCE not advertised', 'لا يعلن دعم PKCE')}</Badge>}
                        {disc.jwks_uri && <Badge tone="outline">{t('Signing keys published', 'مفاتيح التوقيع منشورة')}</Badge>}
                        {disc.userinfo_endpoint && <Badge tone="outline">userinfo</Badge>}
                        <span className="tiny muted">
                          <RelTime at={disc.at} />
                        </span>
                      </div>
                      {disc.authorization_endpoint && (
                        <div className="tiny muted mono ellipsis admin-mt4" dir="ltr">
                          {disc.authorization_endpoint}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <b>{t('Could not read the provider', 'تعذّرت قراءة بيانات المزوّد')}</b>
                      <div className="admin-mt4 wrap-any" title={disc.error}>
                        {errorText(disc.error)}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          <div className="admin-form">
            <label className="field">
              <span className="label">{t('3. Client id', '٣. معرّف العميل')}</span>
              <input className="input mono" dir="ltr" value={form.clientId} onChange={(e) => set({ clientId: e.target.value })} spellCheck={false} />
            </label>
            <label className="field">
              <span className="label">{t('Client authentication', 'مصادقة العميل')}</span>
              <select className="select admin-select" value={form.authMethod} onChange={(e) => set({ authMethod: e.target.value as OidcConfig['authMethod'] })}>
                <option value="client_secret_post">{t('Client secret (in the request body)', 'سر العميل (في متن الطلب)')}</option>
                <option value="client_secret_basic">{t('Client secret (HTTP Basic)', 'سر العميل (HTTP Basic)')}</option>
                <option value="none">{t('Public client (PKCE only)', 'عميل عام (PKCE فقط)')}</option>
              </select>
            </label>
            {form.authMethod !== 'none' && (
              <div className="field span2">
                <span className="label">{t('Client secret', 'سر العميل')}</span>
                <SecretInput label={t('Client secret', 'سر العميل')} value={secret} onChange={setSecret} hint={d.hasSecret ? d.secretHint : undefined} placeholder={t('Paste the secret from your provider', 'الصقوا السر من المزوّد')} />
              </div>
            )}
            <label className="field">
              <span className="label">{t('Scopes', 'النطاقات')}</span>
              <input className="input mono" dir="ltr" value={form.scopes} onChange={(e) => set({ scopes: e.target.value })} spellCheck={false} />
            </label>
            <label className="field">
              <span className="label">{t('Where groups are in the token', 'موضع المجموعات في الرمز')}</span>
              <input className="input mono" dir="ltr" value={form.groupsClaim} onChange={(e) => set({ groupsClaim: e.target.value })} placeholder="groups" spellCheck={false} />
              <span className="hint">{t('e.g. groups, roles or realm_access.roles', 'مثل groups أو roles أو realm_access.roles')}</span>
            </label>
          </div>
        </div>
      </section>

      <div className="grid c2 items-start">
        <section className="card">
          <CardHead icon="mouse-pointer-click" title={t('The sign-in button', 'زر تسجيل الدخول')} />
          <div className="card-body col gap-12">
            <label className="field">
              <span className="label">English</span>
              <input className="input" dir="ltr" value={form.label} onChange={(e) => set({ label: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">العربية</span>
              <input className="input" dir="rtl" lang="ar" value={form.label_ar} onChange={(e) => set({ label_ar: e.target.value })} />
            </label>
          </div>
        </section>
        <section className="card">
          <CardHead icon="eye" title={t('What people will see', 'ما سيراه الأشخاص')} />
          <div className="card-body">
            <div className="admin-signin-preview">
              <span className="tiny muted">{t('Sign-in screen', 'شاشة الدخول')}</span>
              <span className="btn primary lg" aria-hidden>
                <Icon name="key-round" />
                <span dir="ltr">{labelEn}</span>
              </span>
              <span className="btn lg" aria-hidden lang="ar" dir="rtl">
                <Icon name="key-round" />
                {labelAr}
              </span>
            </div>
          </div>
        </section>
      </div>

      <section className="card">
        <CardHead icon="users-round" title={t('Who gets in, and with what access', 'من يدخل، وبأي صلاحيات')} sub={t('Rules match the groups your provider sends. Matching rules add up; the highest clearance wins.', 'تطابق القواعد المجموعات التي يرسلها المزوّد. تتجمّع القواعد المطابقة، ويُعتمد أعلى مستوى اطلاع.')} />
        <div className="card-body pt-0">
          <div className="admin-switch-row">
            <Switch on={form.autoCreate} onChange={(on) => set({ autoCreate: on })} label={t('Create people', 'إنشاء الأشخاص')} />
            <div className="grow">
              <b>{t('Create an account the first time someone signs in', 'إنشاء حساب عند أول دخول')}</b>
              <div className="small muted">{t('Off: only people already in Sullam (matched by email) can sign in.', 'عند الإيقاف: لا يدخل إلا الأشخاص الموجودون في سُلّم مسبقًا (بالمطابقة عبر البريد).')}</div>
            </div>
          </div>
          <div className="admin-switch-row">
            <Switch on={form.syncRoles} onChange={(on) => set({ syncRoles: on })} label={t('Keep roles in step', 'مزامنة الأدوار')} />
            <div className="grow">
              <b>{t('Update roles from groups at every sign-in', 'تحديث الأدوار من المجموعات عند كل دخول')}</b>
              <div className="small muted">{t('Applies to people created by single sign-on. Changes made here by hand are replaced.', 'ينطبق على الأشخاص المُنشئين عبر الدخول الموحّد، وتُستبدل التغييرات اليدوية.')}</div>
            </div>
          </div>
          <div className="admin-switch-row">
            <Switch on={!!form.trustEmail} onChange={(on) => set({ trustEmail: on })} label={t('Trust the provider’s email', 'الوثوق ببريد المزوّد')} />
            <div className="grow">
              <b>{t('Use the email even when the provider does not say it checked it', 'استخدام البريد حتى إن لم يذكر المزوّد أنه تحقّق منه')}</b>
              <div className="small muted">
                {t(
                  'Off: a first sign-in joins an existing account, or passes the allowed email domains, only when the provider says the email is verified. Either way, an account with a password or administrator rights is linked only by its owner, from Settings → General.',
                  'عند الإيقاف: لا يُربط أول دخول بحساب موجود، ولا يُقبل ضمن نطاقات البريد المسموح بها، إلا إذا ذكر المزوّد أن البريد مُتحقَّق منه. وفي كل الأحوال، لا يربط الحساب الذي له كلمة مرور أو صلاحيات إدارية إلا صاحبه، من الإعدادات ← عام.',
                )}
              </div>
            </div>
          </div>
          <div className="admin-form pt-12">
            <label className="field span2">
              <span className="label">{t('Allowed email domains', 'نطاقات البريد المسموح بها')}</span>
              <input className="input mono" dir="ltr" value={form.domains} onChange={(e) => set({ domains: e.target.value })} placeholder="example.org" spellCheck={false} />
              <span className="hint">{t('Comma-separated. Leave blank to allow anyone your provider signs in.', 'مفصولة بفواصل. اتركوه فارغًا للسماح لكل من يسجّل المزوّد دخوله.')}</span>
            </label>
            <div className="field span2">
              <span className="label">{t('When no rule matches', 'عندما لا تطابق أي قاعدة')}</span>
              <RoleToggles roles={d.roles.filter((r) => r.id !== 'admin')} value={form.defaultRoles} onChange={(r) => set({ defaultRoles: r })} />
              <div className="admin-mt4">
                <ClassPicker value={form.defaultClearance} onChange={(c) => set({ defaultClearance: c })} />
              </div>
              <span className="hint">{tx(CLASS_TEXT[form.defaultClearance].text)}</span>
            </div>
          </div>
        </div>
        <div className="line-top">
          {form.rules.map((r, i) => (
            <div key={i} className="admin-rule">
              <label className="field">
                <span className="label">{t('Group', 'المجموعة')}</span>
                <input
                  className="input mono"
                  dir="ltr"
                  value={r.group}
                  placeholder="Finance-*"
                  onChange={(e) => set({ rules: form.rules.map((x, j) => (j === i ? { ...x, group: e.target.value } : x)) })}
                  spellCheck={false}
                />
              </label>
              <div className="field">
                <span className="label">{t('Roles', 'الأدوار')}</span>
                <RoleToggles roles={d.roles} value={r.roles} onChange={(roles) => set({ rules: form.rules.map((x, j) => (j === i ? { ...x, roles } : x)) })} />
              </div>
              <label className="field">
                <span className="label">{t('Clearance', 'مستوى الاطلاع')}</span>
                <select className="select admin-select" value={r.clearance || ''} onChange={(e) => set({ rules: form.rules.map((x, j) => (j === i ? { ...x, clearance: (e.target.value || null) as DataClass | null } : x)) })}>
                  <option value="">{t('Keep default', 'الافتراضي')}</option>
                  {(['public', 'internal', 'confidential', 'secret'] as DataClass[]).map((c) => (
                    <option key={c} value={c}>
                      {tx(CLASS_TEXT[c].label)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field">
                <span className="label" aria-hidden>
                  &nbsp;
                </span>
                <button className="btn icon ghost" onClick={() => set({ rules: form.rules.filter((_, j) => j !== i) })} aria-label={t('Remove rule', 'حذف القاعدة')}>
                  <Icon name="trash-2" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="card-foot">
          <button className="btn sm" onClick={() => set({ rules: [...form.rules, { group: '', roles: ['staff'], clearance: null }] })}>
            <Icon name="plus" />
            {t('Add a rule', 'إضافة قاعدة')}
          </button>
          <span className="tiny muted">{t('A trailing * matches the start of a group name.', 'النجمة * في النهاية تطابق بداية اسم المجموعة.')}</span>
        </div>
      </section>

      <TryIt form={form} roleName={roleName} />

      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      {dirty && (
        <div className="admin-savebar">
          <Icon className="attn-text" name="circle-dot" />
          <span className="grow small">{t('You have unsaved changes.', 'لديكم تغييرات غير محفوظة.')}</span>
          <button
            className="btn ghost"
            onClick={() => {
              setForm(base!);
              setSecret('');
              setErr('');
            }}
          >
            {t('Discard', 'تجاهل')}
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving && <Spinner />}
            {t('Save sign-in settings', 'حفظ إعدادات الدخول')}
          </button>
        </div>
      )}
    </div>
  );
}

function RoleToggles({ roles, value, onChange }: { roles: { id: string; en: string; ar: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const { tx } = useI18n();
  return (
    <div className="admin-rolechips">
      {roles.map((r) => {
        const on = value.includes(r.id);
        return (
          <button key={r.id} type="button" className={cx('admin-toggle', on && 'on')} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== r.id) : [...value, r.id])}>
            {on && <Icon name="check" />}
            {tx(r)}
          </button>
        );
      })}
    </div>
  );
}

/** "Try it": which roles and clearance a list of groups gets with the rules on screen (saved or not). */
function TryIt({ form, roleName }: { form: OidcConfig; roleName: (id: string) => string }) {
  const { t, tx } = useI18n();
  const [groups, setGroups] = useState('');
  const [res, setRes] = useState<{ roles: string[]; clearance: DataClass; matched: string[] } | null>(null);
  const [err, setErr] = useState('');
  const key = useMemo(() => JSON.stringify([groups, form.rules, form.defaultRoles, form.defaultClearance]), [groups, form]);
  useEffect(() => {
    if (!groups.trim()) return setRes(null);
    const h = setTimeout(async () => {
      try {
        setRes(await api('admin/identity/map', { body: { groups, rules: form.rules, defaultRoles: form.defaultRoles, defaultClearance: form.defaultClearance } }));
        setErr('');
      } catch (e) {
        setErr(errorText(e));
      }
    }, 300);
    return () => clearTimeout(h);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card tint">
      <CardHead icon="flask-conical" title={t('Try it', 'جرّبوا')} sub={t('Type the groups someone has, as your provider would send them.', 'اكتبوا مجموعات شخص ما كما يرسلها المزوّد.')} />
      <div className="card-body col">
        <input className="input mono" dir="ltr" value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="Staff, Finance-Approvers" spellCheck={false} />
        {err && <span className="small danger-text">{err}</span>}
        {res && (
          <div className="row wrap gap-4 rise">
            <span className="small muted">{t('Gets', 'يحصل على')}</span>
            {res.roles.map((r) => (
              <Badge key={r} tone="accent">
                {roleName(r)}
              </Badge>
            ))}
            <span className="small muted">{t('with clearance', 'بمستوى اطلاع')}</span>
            <span className={cx('cls', res.clearance)}>{tx(CLASS_TEXT[res.clearance].label)}</span>
            <span className="tiny muted">
              {res.matched.length ? t(`· matched ${res.matched.join(', ')}`, `· طابقت ${res.matched.join('، ')}`) : t('· no rule matched, defaults apply', '· لم تطابق أي قاعدة، تُطبّق القيم الافتراضية')}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
