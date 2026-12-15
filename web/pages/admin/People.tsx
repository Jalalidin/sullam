// Settings → Users and roles: everyone who can sign in, their roles and clearance (the most
// sensitive data they may see). Changes are ledgered and the person is told.
import { errorText } from '../../lib/errors.ts';
import { useMemo, useState } from 'react';
import { api, ApiError, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Avatar, Badge, Cls, Empty, ErrorNote, Icon, Loading, RelTime, Spinner, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { CLASS_TEXT, CardHead, ClassPicker, Head, PERM_TEXT, personName } from './shared.tsx';
import { PasswordInput } from '../../shell/Setup.tsx';

interface Role {
  id: string;
  en: string;
  ar: string;
  can: string[];
}
interface Person {
  id: string;
  name: string;
  name_ar?: string;
  email?: string;
  title?: string;
  title_ar?: string;
  roles: string[];
  groups: string[];
  clearance: DataClass;
  source: string;
  linked: boolean;
  hasPassword?: boolean;
  last_seen?: string;
  sessions: number;
  tokens: number;
  personal: number;
  /** Switched off (issue 414): kept with roles and history, and nothing lets them in. */
  disabled?: { at: string; by: string | null; by_ar?: string | null } | null;
}
interface UsersView {
  users: Person[];
  roles: Role[];
  me: string;
  canGrantAdmin: boolean;
  /** People can be added here (they sign in with email and password). */
  canAdd?: boolean;
}

export function People() {
  const { t, tx, lang, num } = useI18n();
  const v = useApi<UsersView>('admin/users');
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const d = v.data;
  const roleOf = (id: string) => d?.roles.find((r) => r.id === id);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (d?.users || []).filter((u) => (!role || u.roles.includes(role)) && (!s || [u.name, u.name_ar, u.email, u.title, u.title_ar, ...u.groups].some((x) => x?.toLowerCase().includes(s))));
  }, [d, q, role]);

  const add = () => d && openSheet({ title: <b>{t('Add a person', 'إضافة شخص')}</b>, width: 560, render: () => <AddPerson view={d} onSaved={() => v.reload(true)} /> });
  const edit = (u: Person) => d && openSheet({ title: <b>{personName(lang, u)}</b>, width: 560, render: () => <PersonForm person={u} view={d} onSaved={() => v.reload(true)} /> });

  return (
    <div className="admin-stack">
      <Head id="users" />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      <section className="card">
        <div className="card-head flex-wrap">
          <div className="row grow" style={{ minWidth: 200 }}>
            <Icon className="muted" name="search" />
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search by name, email or group', 'ابحثوا بالاسم أو البريد أو المجموعة')} />
          </div>
          <select className="select admin-select" style={{ width: 'auto', minWidth: 160 }} value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">{t('All roles', 'كل الأدوار')}</option>
            {d?.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {tx(r)}
              </option>
            ))}
          </select>
          <span className="small muted nowrap">{d && t(`${shown.length} of ${d.users.length}`, `${num(shown.length)} من ${num(d.users.length)}`)}</span>
          {d?.canAdd && (
            <button className="btn primary" onClick={add}>
              <Icon name="user-plus" />
              {t('Add a person', 'إضافة شخص')}
            </button>
          )}
        </div>
        {!d ? (
          <div className="card-body">
            <Loading lines={5} />
          </div>
        ) : shown.length ? (
          <div className="scroll-x">
            <table className="table admin-table">
              <thead>
                <tr>
                  <th>{t('Person', 'الشخص')}</th>
                  <th>{t('Roles', 'الأدوار')}</th>
                  <th className="admin-hide-xs">{t('May see up to', 'يطّلع حتى')}</th>
                  <th className="admin-hide-sm">{t('Signs in with', 'يدخل عبر')}</th>
                  <th className="admin-hide-sm">{t('Last seen', 'آخر ظهور')}</th>
                  <th className="admin-hide-xs" />
                </tr>
              </thead>
              <tbody>
                {shown.map((u) => (
                  <tr key={u.id} className="clickable" onClick={() => edit(u)}>
                    <td>
                      <div className="admin-cell-main">
                        <Avatar name={u.name} id={u.id} size="sm" />
                        <div className="min-w0">
                          <div className="row gap-4">
                            <button type="button" className="admin-person-open" onClick={(e) => (e.stopPropagation(), edit(u))}>
                              <b className="ellipsis">{personName(lang, u)}</b>
                            </button>
                            {u.id === d.me && <Badge tone="outline">{t('You', 'أنت')}</Badge>}
                            {u.disabled && (
                              <Badge tone="danger" icon="power-off">
                                {t('Switched off', 'موقوف')}
                              </Badge>
                            )}
                          </div>
                          <div className="tiny muted ellipsis">{(lang === 'ar' ? u.title_ar || u.title : u.title) || u.email}</div>
                          <div className="admin-show-xs admin-mt2">
                            <Cls c={u.clearance} always />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="admin-rolechips">
                        {u.roles.map((r) => (
                          <Badge key={r} tone={r === 'admin' ? 'accent' : r === 'security_admin' ? 'info' : undefined}>
                            {roleOf(r) ? tx(roleOf(r)!) : r}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="admin-hide-xs">
                      <Cls c={u.clearance} always />
                    </td>
                    <td className="admin-hide-sm small">
                      {u.source === 'oidc' || u.linked ? (
                        <span className="row gap-4">
                          <Icon name="fingerprint" size={13} />
                          {t('Single sign-on', 'الدخول الموحّد')}
                        </span>
                      ) : u.source === 'local' ? (
                        <span className="row gap-4">
                          <Icon name="key-round" size={13} />
                          {u.hasPassword ? t('Email and password', 'البريد وكلمة المرور') : t('This computer, no password', 'هذا الجهاز دون كلمة مرور')}
                        </span>
                      ) : (
                        <span className="muted">{t('Sample person', 'شخص نموذجي')}</span>
                      )}
                    </td>
                    <td className="admin-hide-sm small muted">{u.last_seen ? <RelTime at={u.last_seen} /> : '—'}</td>
                    <td className="actions admin-hide-xs">
                      <button className="btn sm ghost" onClick={(e) => (e.stopPropagation(), edit(u))} aria-label={t('Edit', 'تعديل')}>
                        <Icon name="pencil" />
                        <span className="admin-hide-sm">{t('Edit', 'تعديل')}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="search-x" title={t('Nobody matches', 'لا أحد مطابق')} />
        )}
      </section>

      {d && (
        <section className="card">
          <CardHead icon="badge-check" title={t('What each role can do', 'ما يستطيعه كل دور')} sub={t('Everyone can ask, run desks and approve their own work. Roles add the rights below.', 'يستطيع الجميع السؤال وتشغيل المكاتب واعتماد أعمالهم. وتضيف الأدوار الصلاحيات التالية.')} />
          <div className="card-body grid c3">
            {d.roles.map((r) => (
              <div key={r.id} className="col gap-4">
                <b className="small">{tx(r)}</b>
                <div className="admin-rolechips">
                  {r.can.length ? (
                    r.can.map((p) => (
                      <span key={p} className="badge outline">
                        {tx(PERM_TEXT[p], p)}
                      </span>
                    ))
                  ) : (
                    <span className="tiny muted">{t('Everyday work only', 'العمل اليومي فقط')}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function PersonForm({ person, view, onSaved }: { person: Person; view: UsersView; onSaved: () => void }) {
  const { t, tx, lang, num } = useI18n();
  const { me } = useSession();
  const myClearance = (me?.user?.clearance || 'internal') as DataClass;
  const [roles, setRoles] = useState<string[]>(person.roles);
  const [clearance, setClearance] = useState<DataClass>(person.clearance);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const changed = roles.slice().sort().join() !== person.roles.slice().sort().join() || clearance !== person.clearance;
  const self = person.id === view.me;

  const toggle = (id: string) => setRoles((r) => (r.includes(id) ? r.filter((x) => x !== id) : [...r, id]));

  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      await api(`admin/users/${person.id}`, { method: 'PATCH', body: { roles, clearance } });
      toast(t(`${person.name}'s access was updated. They have been told.`, `حُدّثت صلاحيات ${personName(lang, person)} وتم إبلاغه.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const [temp, setTemp] = useState('');
  const [resetting, setResetting] = useState(false);
  const local = person.source === 'local';
  const sso = person.source === 'oidc' || person.linked;
  const service = person.roles.includes('service');
  const [busy, setBusy] = useState(false);
  const resetPassword = async () => {
    setResetting(true);
    setErr('');
    try {
      await api(`admin/users/${person.id}/password`, { body: { password: temp } });
      toast(t(`Temporary password set. Give it to ${person.name}; they choose their own at next sign-in.`, `عُيّنت كلمة مرور مؤقتة. سلّموها إلى ${personName(lang, person)}، وسيختار كلمته عند الدخول التالي.`), { tone: 'ok' });
      setTemp('');
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setResetting(false);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: t(`Remove ${person.name}?`, `إزالة ${personName(lang, person)}؟`),
      body: sso
        ? t(
            'They can no longer sign in, and single sign-on refuses them here. Their past work keeps their name. This cannot be undone: to keep them for a while, switch them off instead. Remove them in your identity provider too.',
            'لن يتمكن من الدخول بعد الآن، ويرفضه الدخول الموحّد هنا. ويبقى عمله السابق باسمه. لا يمكن التراجع عن ذلك: للإبقاء عليه مدةً أوقفوا حسابه بدلًا من إزالته. وأزيلوه من مزوّد الهوية أيضًا.',
          )
        : t('They can no longer sign in. Their past work stays in the ledger under their name. This cannot be undone.', 'لن يتمكن من الدخول بعد الآن. ويبقى عمله السابق في السجل باسمه. لا يمكن التراجع عن ذلك.'),
      confirm: t('Remove', 'إزالة'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`admin/users/${person.id}`, { method: 'DELETE' });
      toast(t(`${person.name} was removed.`, `أُزيل ${personName(lang, person)}.`));
      onSaved();
      closeSheet();
    } catch (e) {
      toastError(e);
    }
  };

  // Switched off: everything that lets them in stops at once, and it can be undone (issue 414).
  const switchOff = async () => {
    const ok = await confirmDialog({
      title: t(`Switch ${person.name} off?`, `إيقاف حساب ${personName(lang, person)}؟`),
      body:
        t(
          'They are signed out everywhere and cannot sign in again: not by password, single sign-on, phone or API token. Their workflows and goals pause. Their roles, work and history stay, and you can switch them on again.',
          'يُسجَّل خروجه من كل مكان ولا يستطيع الدخول من جديد، لا بكلمة المرور ولا بالدخول الموحّد ولا بالهاتف ولا برمز وصول. وتتوقف مسارات عمله وأهدافه مؤقتًا. وتبقى أدواره وعمله وسجله، ويمكنكم إعادة تشغيل حسابه.',
        ) + (sso ? ' ' + t('Block them in your identity provider too.', 'وأوقفوه في مزوّد الهوية أيضًا.') : ''),
      confirm: t('Switch off', 'إيقاف'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ ended: string }>(`admin/users/${person.id}/disable`, { body: {} });
      toast(t(`${person.name} is switched off.${r.ended ? ` Ended: ${r.ended}.` : ''}`, `أُوقف حساب ${personName(lang, person)}.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const switchOn = async () => {
    setBusy(true);
    try {
      await api(`admin/users/${person.id}/enable`, { body: {} });
      toast(t(`${person.name} can sign in again. Workflows and goals that were paused stay paused until they turn them back on.`, `يستطيع ${personName(lang, person)} الدخول من جديد. وتبقى مسارات العمل والأهداف المتوقفة متوقفةً حتى يعيد تشغيلها.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    const ok = await confirmDialog({
      title: self ? t('Sign out your other sessions?', 'تسجيل الخروج من جلساتك الأخرى؟') : t(`Sign ${person.name} out everywhere?`, `تسجيل خروج ${personName(lang, person)} من كل مكان؟`),
      body: t('They will need to sign in again. Running work is not affected.', 'سيحتاج إلى تسجيل الدخول من جديد. لا يتأثر العمل الجاري.'),
      confirm: t('Sign out', 'تسجيل الخروج'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api<{ sessions: number }>(`admin/users/${person.id}/signout`, { body: {} });
      toast(t(`Ended ${r.sessions} sessions.`, `أُنهيت ${num(r.sessions)} جلسات.`));
      onSaved();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="col gap-16">
      <div className="admin-picked">
        <Avatar name={person.name} id={person.id} size="lg" />
        <div className="grow">
          <b>{personName(lang, person)}</b>
          <div className="small muted ellipsis">{[lang === 'ar' ? person.title_ar || person.title : person.title, person.email].filter(Boolean).join(' · ')}</div>
          {person.groups.length > 0 && (
            <div className="row wrap gap-4 admin-mt4">
              {person.groups.slice(0, 6).map((g) => (
                <span key={g} className="badge mono">
                  {g}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {person.disabled && (
        <div className="admin-test bad" role="status">
          <Icon name="power-off" />
          <span className="grow">
            {person.disabled.by
              ? t(`Switched off by ${person.disabled.by}`, `أُوقف هذا الحساب على يد ${person.disabled.by_ar || person.disabled.by}`)
              : t('Switched off at the server', 'أُوقف هذا الحساب من الخادم')}{' '}
            <RelTime at={person.disabled.at} />. {t('They cannot sign in, and no token, phone or workflow of theirs acts.', 'لا يمكن الدخول به، ولا يعمل أي رمز أو هاتف أو مسار عمل لصاحبه.')}
          </span>
          <button className="btn sm" onClick={switchOn} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="power" />}
            {t('Switch on', 'إعادة التشغيل')}
          </button>
        </div>
      )}

      <div className="field">
        <span className="label">{t('Roles', 'الأدوار')}</span>
        <div className="col gap-4">
          {view.roles.map((r) => {
            const on = roles.includes(r.id);
            const locked = r.id === 'admin' && !view.canGrantAdmin;
            return (
              <button key={r.id} type="button" className={cx('admin-role-opt', on && 'on')} onClick={() => toggle(r.id)} disabled={locked} aria-pressed={on}>
                <span className="box">{on && <Icon name="check" size={12} strokeWidth={3} />}</span>
                <span className="grow">
                  <b className="small">{tx(r)}</b>
                  <span className="tiny muted block">
                    {r.can.length ? r.can.map((p) => tx(PERM_TEXT[p], p)).join(' · ') : t('Everyday work only', 'العمل اليومي فقط')}
                  </span>
                </span>
                {locked && <Icon name="lock" size={13} />}
              </button>
            );
          })}
        </div>
        {!view.canGrantAdmin && <span className="hint">{t('Only a platform admin can grant the platform admin role.', 'لا يمنح دور مسؤول المنصة إلا مسؤول منصة.')}</span>}
      </div>

      <div className="field">
        <span className="label">{t('Most sensitive data they may see', 'أعلى فئة بيانات يجوز لهم الاطلاع عليها')}</span>
        <ClassPicker value={clearance} onChange={setClearance} ceiling={myClearance} ceilingWhy={t('You can grant up to your own clearance.', 'يمكنك المنح حتى مستوى اطلاعك فقط.')} />
        <span className="hint">{tx(CLASS_TEXT[clearance].text)}</span>
      </div>

      <div className="card flat tint pad small row wrap gap-12">
        <span>
          <Icon name="monitor-smartphone" size={13} /> {t(`${person.sessions} active sessions`, `${num(person.sessions)} جلسات نشطة`)}
        </span>
        <span>
          <Icon name="key-round" size={13} /> {t(`${person.tokens} API tokens`, `${num(person.tokens)} رموز وصول`)}
        </span>
        <span>
          <Icon name="user-round-cog" size={13} /> {t(`${person.personal} personal AI accounts`, `${num(person.personal)} حسابات ذكاء اصطناعي شخصية`)}
        </span>
      </div>

      {local && !self && view.canAdd && (
        <div className="field">
          <label className="label" htmlFor="person-temp">
            {person.hasPassword ? t('Forgot their password? Set a temporary one', 'نسي كلمة المرور؟ عيّنوا كلمة مؤقتة') : t('Set a temporary password', 'تعيين كلمة مرور مؤقتة')}
          </label>
          <div className="row gap-6">
            <div className="grow">
              <PasswordInput id="person-temp" value={temp} onChange={setTemp} autoComplete="new-password" />
            </div>
            <button className="btn" onClick={resetPassword} disabled={temp.length < 10 || resetting}>
              {resetting && <Spinner />}
              {t('Set', 'تعيين')}
            </button>
          </div>
          <span className="hint">{t('At least 10 characters. It signs them out everywhere, and they choose their own at next sign-in.', '10 أحرف على الأقل. يُسجَّل خروجه من كل مكان، ويختار كلمته عند الدخول التالي.')}</span>
        </div>
      )}

      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      <div className="row wrap">
        {(local || person.source === 'oidc') && !self && !service && (
          <button className="btn ghost danger" onClick={remove}>
            <Icon name="trash-2" />
            {t('Remove', 'إزالة')}
          </button>
        )}
        {!self && !service && !person.disabled && (
          <button className="btn ghost danger" onClick={switchOff} disabled={busy}>
            <Icon name="power-off" />
            {t('Switch off', 'إيقاف')}
          </button>
        )}
        <button className="btn danger" onClick={signOut} disabled={!person.sessions}>
          <Icon name="log-out" />
          {self ? t('Sign out other sessions', 'الخروج من الجلسات الأخرى') : t('Sign out everywhere', 'الخروج من كل مكان')}
        </button>
        <span className="grow" />
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={!changed || saving}>
          {saving && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}

function AddPerson({ view, onSaved }: { view: UsersView; onSaved: () => void }) {
  const { t, tx, lang } = useI18n();
  const { me } = useSession();
  const myClearance = (me?.user?.clearance || 'internal') as DataClass;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [title, setTitle] = useState('');
  const [roles, setRoles] = useState<string[]>(['staff']);
  const [clearance, setClearance] = useState<DataClass>('internal');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const toggle = (id: string) => setRoles((r) => (r.includes(id) ? r.filter((x) => x !== id) : [...r, id]));
  const ready = name.trim() && /^\S+@\S+\.\S+$/.test(email.trim()) && password.length >= 10;

  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      const body = { name: name.trim(), email: email.trim(), title: title.trim(), roles, clearance, password, locale: lang };
      try {
        await api('admin/users', { body });
      } catch (e) {
        // Someone here already has this name: say who, and add another only when the administrator says so.
        const same = e instanceof ApiError && e.status === 409 ? (e.data as any)?.sameName : null;
        if (!Array.isArray(same)) throw e;
        const ok = await confirmDialog({
          title: t(`Someone here is already called ${name.trim()}`, `يوجد هنا من اسمه ${name.trim()}`),
          body: (
            <div className="col gap-8">
              <p>{t('Add a new person with this name only if they are someone else. Lists and the activity record will show the two names alike.', 'أضيفوا شخصًا جديدًا بهذا الاسم فقط إن كان شخصًا آخر. ستظهر القوائم وسجل النشاط الاسمين متشابهين.')}</p>
              <ul className="tiny">
                {same.map((p: any, i: number) => (
                  <li key={i}>
                    <bdi>{lang === 'ar' && p.name_ar ? p.name_ar : p.name}</bdi> · <bdi dir="ltr">{p.email || t('no email', 'بلا بريد')}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          ),
          confirm: t('Add as a different person', 'إضافته شخصًا آخر'),
        });
        if (!ok) return;
        await api('admin/users', { body: { ...body, sameNameOk: true } });
      }
      toast(t(`${name.trim()} was added. Give them the temporary password; they choose their own at first sign-in.`, `أُضيف ${name.trim()}. سلّموه كلمة المرور المؤقتة، وسيختار كلمته عند أول دخول.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="col gap-16">
      <div className="field">
        <label className="label" htmlFor="add-name">
          {t('Name', 'الاسم')}
        </label>
        <input id="add-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" />
      </div>
      <div className="field">
        <label className="label" htmlFor="add-email">
          {t('Work email', 'بريد العمل')}
        </label>
        <input id="add-email" className="input" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" spellCheck={false} />
        <span className="hint">{t('They sign in with this email.', 'يدخل بهذا البريد.')}</span>
      </div>
      <div className="field">
        <label className="label" htmlFor="add-title">
          {t('Job title', 'المسمى الوظيفي')} <span className="muted">· {t('optional', 'اختياري')}</span>
        </label>
        <input id="add-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
      </div>
      <div className="field">
        <span className="label">{t('Roles', 'الأدوار')}</span>
        <div className="col gap-4">
          {view.roles
            .filter((r) => r.id !== 'service')
            .map((r) => {
              const on = roles.includes(r.id);
              const locked = r.id === 'admin' && !view.canGrantAdmin;
              return (
                <button key={r.id} type="button" className={cx('admin-role-opt', on && 'on')} onClick={() => toggle(r.id)} disabled={locked} aria-pressed={on}>
                  <span className="box">{on && <Icon name="check" size={12} strokeWidth={3} />}</span>
                  <span className="grow">
                    <b className="small">{tx(r)}</b>
                    <span className="tiny muted block">
                      {r.can.length ? r.can.map((p) => tx(PERM_TEXT[p], p)).join(' · ') : t('Everyday work only', 'العمل اليومي فقط')}
                    </span>
                  </span>
                  {locked && <Icon name="lock" size={13} />}
                </button>
              );
            })}
        </div>
      </div>
      <div className="field">
        <span className="label">{t('Most sensitive data they may see', 'أعلى فئة بيانات يجوز لهم الاطلاع عليها')}</span>
        <ClassPicker value={clearance} onChange={setClearance} ceiling={myClearance} ceilingWhy={t('You can grant up to your own clearance.', 'يمكنك المنح حتى مستوى اطلاعك فقط.')} />
        <span className="hint">{tx(CLASS_TEXT[clearance].text)}</span>
      </div>
      <div className="field">
        <label className="label" htmlFor="add-password">
          {t('Temporary password', 'كلمة مرور مؤقتة')}
        </label>
        <PasswordInput id="add-password" value={password} onChange={setPassword} autoComplete="new-password" />
        <span className="hint">{t('At least 10 characters. Give it to them yourself; they choose their own at first sign-in.', '10 أحرف على الأقل. سلّموها له بأنفسكم، وسيختار كلمته عند أول دخول.')}</span>
      </div>
      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      <div className="row wrap">
        <span className="grow" />
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={!ready || saving}>
          {saving && <Spinner />}
          {t('Add person', 'إضافة')}
        </button>
      </div>
    </div>
  );
}
