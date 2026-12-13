// Settings → API tokens: each token lets one outside tool act as one person, through MCP and/or A2A.
// The token itself is shown once, at creation; Sullam keeps only its hash.
import { errorText } from '../../lib/errors.ts';
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Avatar, Badge, CopyButton, Empty, ErrorNote, Icon, Loading, LoadError, Modal, RelTime, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { Callout, Head, personName, useLive } from './shared.tsx';

interface Token {
  id: string;
  name: string;
  userId: string;
  userName?: string;
  userName_ar?: string;
  scopes: string[];
  createdAt: string;
  lastUsed?: string | null;
}

const SCOPES: Record<string, { en: string; ar: string; sub: { en: string; ar: string } }> = {
  mcp: { en: 'MCP tools', ar: 'أدوات MCP', sub: { en: 'Assistants call Sullam tools and start jobs, each up to 8,000 characters.', ar: 'يستدعي المساعدون أدوات سُلّم ويبدؤون المهام، كلٌّ منها حتى 8,000 حرف.' } },
  a2a: { en: 'A2A hand-over', ar: 'التسليم عبر A2A', sub: { en: 'Other agents send work for Sullam to do: text up to 8,000 characters, no files.', ar: 'يرسل وكلاء آخرون عملًا لينجزه سُلّم: نص حتى 8,000 حرف، بلا ملفات.' } },
};

export function Tokens() {
  const { t, tx, lang } = useI18n();
  const v = useApi<{ tokens: Token[]; scopes: string[] }>('integrations/tokens');
  const [open, setOpen] = useState(false);
  useLive(['integrations.changed'], () => v.reload(true));

  const revoke = async (x: Token) => {
    const ok = await confirmDialog({
      title: t(`Revoke "${x.name}"?`, `إلغاء "${x.name}"؟`),
      body: t('The tool using it stops working at once. This cannot be undone.', 'تتوقف الأداة التي تستخدمه فورًا. لا يمكن التراجع عن ذلك.'),
      confirm: t('Revoke', 'إلغاء الرمز'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api<{ tokens: Token[] }>(`integrations/tokens/${x.id}`, { method: 'DELETE' });
      v.setData((p) => ({ ...(p as any), tokens: r.tokens }));
      toast(t('Token revoked.', 'أُلغي الرمز.'));
    } catch (e) {
      toastError(e);
    }
  };

  const tokens = v.data?.tokens || [];
  return (
    <div className="admin-stack">
      <Head
        id="tokens"
        actions={
          <button className="btn primary" onClick={() => setOpen(true)}>
            <Icon name="plus" />
            {t('Create token', 'إنشاء رمز')}
          </button>
        }
      />
      <ErrorNote error={v.data ? v.error : undefined} onRetry={() => v.reload()} />
      <Callout tone="info" icon="user-round-check">
        {t(
          "A token acts as one person and never sees more than that person may, within the limits set in Integrations. Make one per tool so you can revoke it on its own.",
          'يعمل الرمز باسم شخص واحد ولا يرى أكثر مما يحق لذلك الشخص، ضمن الحدود المحددة في التكاملات. أنشئوا رمزًا لكل أداة كي يمكن إلغاؤه وحده.',
        )}
      </Callout>
      <section className="card">
        {!v.data && v.error ? (
          <LoadError error={v.error} onRetry={v.reload} />
        ) : !v.data ? (
          <div className="card-body">
            <Loading />
          </div>
        ) : tokens.length ? (
          <div className="scroll-x">
            <table className="table admin-table">
              <thead>
                <tr>
                  <th>{t('Token', 'الرمز')}</th>
                  <th className="admin-hide-xs">{t('Acts as', 'يعمل باسم')}</th>
                  <th>{t('Can use', 'يمكنه استخدام')}</th>
                  <th className="admin-hide-sm">{t('Created', 'أُنشئ')}</th>
                  <th className="admin-hide-sm">{t('Last used', 'آخر استخدام')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <div className="admin-cell-main">
                        <Icon className="muted" name="key-round" />
                        <div className="min-w0">
                          <b className="ellipsis block">{x.name}</b>
                          <div className="admin-show-xs tiny muted ellipsis">
                            {t('Acts as', 'يعمل باسم')} {personName(lang, { name: x.userName || x.userId, name_ar: x.userName_ar })}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="admin-hide-xs">
                      <div className="admin-cell-main">
                        <Avatar name={x.userName || x.userId} id={x.userId} size="sm" />
                        <span className="small ellipsis">{personName(lang, { name: x.userName || x.userId, name_ar: x.userName_ar })}</span>
                      </div>
                    </td>
                    <td>
                      <div className="admin-rolechips">
                        {x.scopes.map((s) => (
                          <Badge key={s} tone="outline">
                            {SCOPES[s] ? tx(SCOPES[s]) : s}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="admin-hide-sm small muted">
                      <RelTime at={x.createdAt} />
                    </td>
                    <td className="admin-hide-sm small muted">{x.lastUsed ? <RelTime at={x.lastUsed} /> : t('Never', 'لم يُستخدم')}</td>
                    <td className="actions">
                      <button className="btn sm danger" onClick={() => revoke(x)}>
                        {t('Revoke', 'إلغاء')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="key-round" title={t('No tokens yet', 'لا توجد رموز بعد')} action={<button className="btn" onClick={() => setOpen(true)}><Icon name="plus" />{t('Create token', 'إنشاء رمز')}</button>} />
        )}
      </section>
      {open && <CreateToken onClose={() => setOpen(false)} onCreated={(tokens) => v.setData((p) => ({ ...(p as any), tokens }))} />}
    </div>
  );
}

function CreateToken({ onClose, onCreated }: { onClose: () => void; onCreated: (tokens: Token[]) => void }) {
  const { t, tx, lang } = useI18n();
  const { me } = useSession();
  const people = useApi<{ users: { id: string; name: string; name_ar?: string; roles: string[] }[] }>('admin/users');
  const [name, setName] = useState('');
  const [userId, setUserId] = useState(me?.user?.id || '');
  const [scopes, setScopes] = useState<string[]>(['mcp']);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [made, setMade] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ token: string; tokens: Token[] }>('integrations/tokens', { body: { name, userId, scopes } });
      setMade(r.token);
      onCreated(r.tokens);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={made ? t('Copy your token now', 'انسخوا الرمز الآن') : t('Create an API token', 'إنشاء رمز وصول')}
      icon={<Icon name="key-round" />}
      footer={
        made ? (
          <button className="btn primary" onClick={onClose}>
            {t('Done', 'تم')}
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              {t('Cancel', 'إلغاء')}
            </button>
            <button className="btn primary" onClick={create} disabled={busy || !name.trim() || !scopes.length || !userId}>
              {busy && <Spinner />}
              {t('Create', 'إنشاء')}
            </button>
          </>
        )
      }
    >
      {made ? (
        <div className="admin-reveal rise">
          <div className="row top gap-4">
            <Icon name="triangle-alert" className="attn-text icon-nudge" />
            <span className="small">{t('This is the only time it is shown. Sullam keeps only a fingerprint of it.', 'هذه هي المرة الوحيدة التي يُعرض فيها. يحتفظ سُلّم ببصمته فقط.')}</span>
          </div>
          <code dir="ltr">{made}</code>
          <div className="row">
            <CopyButton text={made} label={t('Copy token', 'نسخ الرمز')} />
          </div>
        </div>
      ) : (
        <>
          <label className="field">
            <span className="label">{t('Name it after the tool', 'سمّوه باسم الأداة')}</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Aisha's IDE assistant", 'مثل: مساعد بيئة التطوير لدى عائشة')} autoFocus maxLength={60} />
          </label>
          <label className="field">
            <span className="label">{t('Acts as', 'يعمل باسم')}</span>
            <select className="select admin-select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              {(people.data?.users || (me?.user ? [me.user] : [])).map((u) => (
                <option key={u.id} value={u.id}>
                  {personName(lang, u)}
                </option>
              ))}
            </select>
            <span className="hint">{t('It sees and does only what this person may.', 'يرى ويفعل فقط ما يحق لهذا الشخص.')}</span>
          </label>
          <div className="field">
            <span className="label">{t('Can use', 'يمكنه استخدام')}</span>
            <div className="col gap-4">
              {Object.entries(SCOPES).map(([id, s]) => {
                const on = scopes.includes(id);
                return (
                  <button key={id} type="button" className={cx('admin-role-opt', on && 'on')} aria-pressed={on} onClick={() => setScopes(on ? scopes.filter((x) => x !== id) : [...scopes, id])}>
                    <span className="box">{on && <Icon name="check" size={12} strokeWidth={3} />}</span>
                    <span className="grow">
                      <b className="small">{tx(s)}</b>
                      <span className="tiny muted block">
                        {tx(s.sub)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {err && (
            <div className="admin-test bad">
              <Icon name="circle-x" />
              <span className="grow">{err}</span>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
