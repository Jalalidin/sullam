// "Use your AI subscriptions" on /settings/me. Four provider cards, each honest about what that
// provider allows another app to do:
// - ChatGPT: "Continue with ChatGPT" signs the person in with OpenAI and uses their plan.
// - Claude, Grok, ChatGPT and Google plans also work through the provider's own tool on this computer
//   (Claude Code, Grok Build, Codex, Antigravity CLI): the person signs in to the tool, and the plan
//   becomes a model in the Ask box. Sullam starts the tool; it never sees the tool's sign-in.
// - An API key is always the other way in.
import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { openOutside } from '../../lib/desktop.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Badge, Dropdown, Icon, Modal, Spinner, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { StatusLine, useLive } from './shared.tsx';

interface PlanAccount { id: string; email: string; model: string; plan: boolean; signedIn: boolean; needsSignIn: boolean; signedOut: boolean; welcomed: boolean; enabled: boolean }
interface Tool { id: string; name: string; description: string; signIn: string; download: { package: string; version: string; allowed: boolean } | null; agent: { id: string; enabled: boolean; ok: boolean | null; message: string } | null }
interface PlanTool {
  id: string;
  name: string;
  vendor: string;
  plan: string;
  verified: boolean;
  signInCommand: string;
  canSignIn: boolean;
  models: { id: string; label: string }[];
  defaultModel: string;
  installed: boolean;
  signedIn: boolean | null;
  account?: string;
  planName?: string;
  version?: string;
  signIn: { running: boolean; url: string | null; failed: boolean; message: string } | null;
  connection: { id: string; model: string; enabled: boolean; status: { ok: boolean; message: string } | null } | null;
}
interface Tools { allowed: boolean; tools: PlanTool[] }
interface Accounts {
  desktop: boolean;
  plan: { allowed: boolean; usageUrl: string; agentName: string; callback: string };
  chatgpt: PlanAccount[];
  thisComputer: Tool[];
  canManageAgents: boolean;
}
type Bi = { en: string; ar: string };
interface Provider { id: string; name: string; by: string; mark: string; plan: string; tool: string; toolName: string; signIn: string; key: string; keyLabel: Bi; note?: Bi }

const PROVIDERS: Provider[] = [
  { id: 'chatgpt', name: 'ChatGPT', by: 'OpenAI', mark: 'sparkles', plan: 'codex', tool: 'this-computer-codex', toolName: 'Codex', signIn: 'codex login', key: 'openai', keyLabel: { en: 'Use an OpenAI API key', ar: 'استخدام مفتاح OpenAI' } },
  {
    id: 'claude',
    name: 'Claude',
    by: 'Anthropic',
    mark: 'asterisk',
    plan: 'claude',
    tool: 'this-computer-claude',
    toolName: 'Claude Code',
    signIn: 'claude',
    key: 'anthropic',
    keyLabel: { en: 'Use an Anthropic API key', ar: 'استخدام مفتاح Anthropic' },
    note: { en: 'Your Claude plan works through Claude Code, Anthropic’s own tool, signed in on this computer. For a whole organisation, Anthropic asks for an API key or your cloud (Bedrock, Vertex AI or Foundry).', ar: 'يعمل اشتراك Claude عبر Claude Code، أداة Anthropic نفسها، المسجّلة على هذا الجهاز. وللجهة كلها تطلب Anthropic مفتاح واجهة أو سحابة جهتكم (Bedrock أو Vertex AI أو Foundry).' },
  },
  {
    id: 'grok',
    name: 'Grok',
    by: 'xAI',
    mark: 'zap',
    plan: 'grok',
    tool: 'this-computer-grok',
    toolName: 'Grok Build',
    signIn: 'grok login',
    key: 'xai',
    keyLabel: { en: 'Use an xAI API key', ar: 'استخدام مفتاح xAI' },
    note: { en: 'Your Grok plan works through Grok Build, xAI’s own tool, with its own “Sign in with Grok”.', ar: 'يعمل اشتراك Grok عبر Grok Build، أداة xAI نفسها، وبتسجيل الدخول الخاص بها.' },
  },
  {
    id: 'gemini',
    name: 'Gemini',
    by: 'Google',
    mark: 'gem',
    plan: 'google',
    tool: 'this-computer-gemini',
    toolName: 'Gemini CLI',
    signIn: 'gemini',
    key: 'gemini',
    keyLabel: { en: 'Use a Gemini API key', ar: 'استخدام مفتاح Gemini' },
    note: { en: 'A Google AI Pro or Ultra plan works through Antigravity CLI, Google’s own tool, signed in on this computer.', ar: 'يعمل اشتراك Google AI Pro أو Ultra عبر Antigravity CLI، أداة Google نفسها، المسجّلة على هذا الجهاز.' },
  },
];

export function SignInCards({ personalKeys, onAddKey }: { personalKeys: boolean; onAddKey: (kind: string) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const v = useApi<Accounts>('accounts');
  const tools = useApi<Tools>('accounts/tools');
  // fresh = ask each tool again now instead of using the answer from a few seconds ago.
  const reloadPlan = (fresh?: boolean) => {
    if (!fresh) return void tools.reload(true);
    api<Tools>('accounts/tools?fresh=1').then(tools.setData, () => {});
  };
  useLive(['models.changed'], () => tools.reload(true), `user:${me?.user?.id}`);
  useLive(['models.changed', 'agents.changed', 'accounts.chatgpt'], () => v.reload(true), `user:${me?.user?.id}`);
  useLive(['agents.changed', 'models.changed'], () => v.reload(true));
  const d = v.data;
  const known = new Set(PROVIDERS.map((p) => p.tool));
  const others = d?.thisComputer.filter((x) => !known.has(x.id)) || [];
  const welcome = d?.chatgpt.find((a) => a.signedIn && !a.welcomed);

  return (
    <section className="col subs">
      <div className="subs-intro">
        <h2>{t('Use your AI subscriptions', 'استخدام اشتراكاتكم في الذكاء الاصطناعي')}</h2>
        <p className="small muted">
          {d?.desktop && me?.workspace?.kind === 'personal'
            ? t('Sign in, or let Sullam use the AI tool already signed in on this computer.', 'سجّل الدخول، أو دع سُلّم يستخدم أداة الذكاء الاصطناعي المسجّلة على هذا الحاسوب.')
            : d?.desktop
            ? t('Sign in where the provider allows it, or let Sullam work through the provider’s own tool on this computer. Either way it is yours: only you use it, for Internal or Public work.', 'سجّلوا الدخول حيث يسمح المزوّد، أو دعوا سُلّم يعمل عبر أداة المزوّد نفسها على هذا الجهاز. وفي الحالتين هو لكم: تستخدمونه وحدكم، للعمل الداخلي أو العام.')
            : t('Sign in where the provider allows it. Tools already signed in on a computer show up in the Sullam desktop app.', 'سجّلوا الدخول حيث يسمح المزوّد. أما الأدوات المسجّلة على جهاز ما فتظهر في تطبيق سُلّم لسطح المكتب.')}
        </p>
      </div>
      <div className="subs-grid">
        {PROVIDERS.map((p) => (
          <ProviderCard key={p.id} p={p} d={d} plan={tools.data?.allowed ? tools.data.tools.find((x) => x.id === p.plan) : undefined} reloadPlan={reloadPlan} personalKeys={personalKeys} onAddKey={onAddKey} reload={() => v.reload(true)} />
        ))}
      </div>
      {d?.desktop && others.length > 0 && (
        <div className="subs-card subs-wide">
          <div className="subs-card-head">
            <span className="subs-mark">
              <Icon name="terminal" size={18} />
            </span>
            <div className="grow">
              <b>{t('Other agents on this computer', 'وكلاء آخرون على هذا الجهاز')}</b>
              <div className="tiny muted">{t('Each uses the model it is set up with.', 'يستخدم كلٌّ منهم النموذج المضبوط عليه.')}</div>
            </div>
          </div>
          {others.map((x) => (
            <ToolRow key={x.id} tool={x} name={x.name} signIn={x.signIn} canManage={!!d.canManageAgents} reload={() => v.reload(true)} />
          ))}
        </div>
      )}
      {welcome && d && <WelcomeModal account={welcome} usageUrl={d.plan.usageUrl} onDone={() => v.reload(true)} />}
    </section>
  );
}

function ProviderCard({ p, d, plan, reloadPlan, personalKeys, onAddKey, reload }: { p: Provider; d?: Accounts; plan?: PlanTool; reloadPlan: (fresh?: boolean) => void; personalKeys: boolean; onAddKey: (kind: string) => void; reload: () => void }) {
  const { t, tx } = useI18n();
  const tool = d?.thisComputer.find((x) => x.id === p.tool);
  return (
    <div className={cx('subs-card', p.id)}>
      <div className="subs-card-head">
        <span className={cx('subs-mark', p.id)}>
          <Icon name={p.mark} size={18} />
        </span>
        <div className="grow">
          <b>{p.name}</b>
          <div className="tiny muted">{p.by}</div>
        </div>
        {p.id === 'chatgpt' && d?.chatgpt.some((a) => a.signedIn) && (
          <Badge tone="ok" icon="circle-check">
            {t('Signed in', 'تم الدخول')}
          </Badge>
        )}
        {plan?.connection?.enabled && !(p.id === 'chatgpt' && d?.chatgpt.some((a) => a.signedIn)) && (
          <Badge tone="ok" icon="circle-check">
            {t('In use', 'قيد الاستخدام')}
          </Badge>
        )}
      </div>

      {p.id === 'chatgpt' && d && <ChatGptBlock d={d} reload={reload} />}
      {p.note && <p className="small muted subs-note">{tx(p.note)}</p>}
      {plan && <PlanBlock tool={plan} reload={reloadPlan} />}

      {d?.desktop && tool && <ToolRow tool={tool} name={t(`${p.toolName} on this computer`, `${p.toolName} على هذا الجهاز`)} signIn={p.signIn} canManage={!!d.canManageAgents} reload={reload} />}

      {personalKeys && (
        <div className="subs-foot">
          <button className="btn sm ghost" onClick={() => onAddKey(p.key)}>
            <Icon name="key-round" />
            {tx(p.keyLabel)}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- a plan through the provider's own tool ----------------------------------------

function PlanBlock({ tool, reload }: { tool: PlanTool; reload: (fresh?: boolean) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<'use' | 'signin' | 'check' | null>(null);
  const [model, setModel] = useState(tool.connection?.model || tool.defaultModel);
  const [waiting, setWaiting] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setWaiting(false);
  };
  useEffect(() => stop, []);
  // The tool's own sign-in finished (or was closed): stop waiting.
  useEffect(() => {
    if (waiting && tool.signedIn === true) {
      stop();
      toast(t(`Signed in to ${tool.name}.`, `تم الدخول إلى ${tool.name}.`), { tone: 'ok' });
    } else if (waiting && tool.signIn && !tool.signIn.running && tool.signIn.failed) {
      stop();
      toast(tool.signIn.message || t(`${tool.name} did not finish signing in.`, `لم يكتمل الدخول إلى ${tool.name}.`), { tone: 'danger' });
    }
  }, [tool.signedIn, tool.signIn?.running, tool.signIn?.failed, waiting]);

  const use = async (m = model) => {
    setBusy('use');
    try {
      const r = await api<{ ok: boolean; error: string; latencyMs: number | null }>(`accounts/tools/${tool.id}/use`, { body: { model: m } });
      toast(r.ok ? t(`Your ${tool.plan} is ready. Pick it in the Ask box.`, `اشتراككم جاهز. اختاروه في مربع السؤال.`) : r.error, { tone: r.ok ? 'ok' : 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload(true);
    }
  };
  const signIn = async () => {
    setBusy('signin');
    try {
      await api(`accounts/tools/${tool.id}/signin`, { body: {} });
      setWaiting(true);
      if (timer.current) window.clearInterval(timer.current);
      timer.current = window.setInterval(() => reload(true), 2500);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: t(`Stop using your ${tool.plan}?`, `إيقاف استخدام اشتراككم؟`), body: t(`Sullam stops using it. ${tool.name} stays signed in on this computer for your other work.`, `يتوقف سُلّم عن استخدامه. ويبقى ${tool.name} مسجّلًا على هذا الجهاز لأعمالكم الأخرى.`), confirm: t('Stop using', 'إيقاف'), danger: true }))) return;
    try {
      await api(`accounts/tools/${tool.id}`, { method: 'DELETE' });
    } catch (e) {
      toastError(e);
    } finally {
      reload();
    }
  };
  const check = () => {
    setBusy('check');
    reload(true);
    window.setTimeout(() => setBusy(null), 1200);
  };
  const picker = tool.models.length > 1 && (
    <select
      className="select subs-model"
      value={model}
      disabled={busy === 'use'}
      aria-label={t('Model', 'النموذج')}
      onChange={(e) => {
        setModel(e.target.value);
        if (tool.connection) use(e.target.value);
      }}
    >
      {tool.models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  );
  const untested = !tool.verified && (
    <span className="tiny muted">{t(`Not tested with ${tool.name} in this version; “Test” shows what it answers.`, `لم يُختبر مع ${tool.name} في هذا الإصدار؛ زر "اختبار" يُظهر ما يجيب به.`)}</span>
  );

  if (!tool.installed)
    return (
      <div className="subs-plan missing">
        <div className="grow">
          <div className="small subs-tool-name">{t(`Use your ${tool.plan}`, `استخدام اشتراككم`)}</div>
          <span className="tiny muted">{t(`Needs ${tool.name} on this computer. Install it, then check again.`, `يتطلب ${tool.name} على هذا الجهاز. ثبّتوه ثم أعيدوا التحقق.`)}</span>
        </div>
        <button className="btn sm" onClick={check} disabled={busy === 'check'}>
          {busy === 'check' && <Spinner />}
          {t('Check again', 'تحقق مجددًا')}
        </button>
      </div>
    );

  if (tool.connection)
    return (
      <div className="col gap-6">
        <div className="subs-account">
          <span className="subs-avatar">
            <Icon name="circle-check" size={15} />
          </span>
          <div className="grow">
            <div className="ellipsis subs-email">{t(`Using your ${tool.plan}`, `يستخدم اشتراككم`)}</div>
            {tool.signedIn === false ? (
              <span className="subs-state warn">
                <span className="dot attention" />
                {t(`${tool.name} is signed out`, `${tool.name} غير مسجّل`)}
              </span>
            ) : (
              <StatusLine status={tool.connection.status} idle={t(`Through ${tool.name} on this computer`, `عبر ${tool.name} على هذا الجهاز`)} />
            )}
          </div>
          {busy === 'use' ? <Spinner /> : picker}
          {tool.signedIn === false && (
            <button className="btn sm" onClick={signIn} disabled={waiting || busy === 'signin'}>
              {t('Sign in', 'دخول')}
            </button>
          )}
          <Dropdown
            trigger={(_, tg) => (
              <button className="btn icon sm ghost" onClick={tg} aria-label={t('More', 'المزيد')}>
                <Icon name="ellipsis" />
              </button>
            )}
            items={[
              { label: t('Test', 'اختبار'), icon: <Icon name="refresh-cw" />, onClick: () => use() },
              { divider: true },
              { label: t('Stop using', 'إيقاف الاستخدام'), icon: <Icon name="trash-2" />, danger: true, onClick: remove },
            ]}
          />
        </div>
        {untested}
        {waiting && <SignInWait tool={tool} onCancel={stop} />}
      </div>
    );

  return (
    <div className="col gap-6">
      {waiting ? (
        <SignInWait tool={tool} onCancel={stop} />
      ) : tool.signedIn === false ? (
        <>
          <button className="btn-plan" onClick={signIn} disabled={busy === 'signin' || !tool.canSignIn}>
            {busy === 'signin' ? <Spinner /> : <Icon name="log-in" size={16} />}
            {t(`Sign in to ${tool.name}`, `الدخول إلى ${tool.name}`)}
          </button>
          <span className="tiny muted subs-center">
            {t('Your browser opens to finish. Or run', 'يفتح المتصفح للإكمال. أو شغّلوا')} <code dir="ltr">{tool.signInCommand}</code> {t('in Terminal, then', 'في الطرفية، ثم')}{' '}
            <button className="subs-inline" onClick={check}>
              {t('check again', 'تحققوا مجددًا')}
            </button>
            .
          </span>
        </>
      ) : (
        <>
          <div className="row gap-6">
            <button className="btn-plan grow" onClick={() => use()} disabled={busy === 'use'}>
              {busy === 'use' ? <Spinner /> : <Icon name="circle-check" size={16} />}
              {busy === 'use' ? t('Checking it answers…', 'يتحقق من الرد…') : t(`Use my ${tool.plan}`, `استخدام اشتراكي`)}
            </button>
            {picker}
          </div>
          <span className="tiny muted subs-center">
            {tool.signedIn === null
              ? t(`${tool.name} is installed. Sign in to it first if you have not.`, `${tool.name} مثبّت. سجّلوا الدخول إليه أولًا إن لم تفعلوا.`)
              : t(`${tool.name} is signed in on this computer${tool.account ? ` (${tool.account})` : ''}.`, `${tool.name} مسجّل على هذا الجهاز${tool.account ? ` (${tool.account})` : ''}.`)}
          </span>
        </>
      )}
      {untested}
    </div>
  );
}

function SignInWait({ tool, onCancel }: { tool: PlanTool; onCancel: () => void }) {
  const { t } = useI18n();
  return (
    <div className="subs-pending" role="status">
      <Spinner />
      <div className="grow">
        <b className="small">{t('Finish signing in in your browser', 'أكملوا الدخول في المتصفح')}</b>
        <div className="tiny muted">{t(`${tool.name} opened it. Sullam is waiting.`, `فتحه ${tool.name}. سُلّم ينتظر.`)}</div>
      </div>
      {tool.signIn?.url && (
        <button className="btn sm ghost" onClick={() => openOutside(tool.signIn!.url!)}>
          {t('Open again', 'فتح مجددًا')}
        </button>
      )}
      <button className="btn sm ghost" onClick={onCancel}>
        {t('Cancel', 'إلغاء')}
      </button>
    </div>
  );
}

// ---- ChatGPT ----------------------------------------------------------------------

function ChatGptBlock({ d, reload }: { d: Accounts; reload: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [pending, setPending] = useState<{ state: string; url: string; connectionId?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const stop = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setPending(null);
  };
  useEffect(() => stop, []);

  const check = async (state: string) => {
    try {
      const r = await api<{ status: string; message: string; result: { email: string; first: boolean; plan: boolean } | null }>(`accounts/chatgpt/attempt/${encodeURIComponent(state)}`);
      if (r.status === 'waiting') return;
      stop();
      reload();
      if (r.status === 'done') toast(r.result?.plan === false ? t('Signed in, but this ChatGPT account has no plan Sullam can use.', 'تم الدخول، لكن حساب ChatGPT هذا لا يملك اشتراكًا يمكن لسُلّم استخدامه.') : t(`Signed in as ${r.result?.email || 'your ChatGPT account'}.`, `تم الدخول باسم ${r.result?.email || 'حسابك في ChatGPT'}.`), { tone: r.result?.plan === false ? undefined : 'ok' });
      else if (r.status === 'expired') toast(t('The sign-in took too long. Start again.', 'استغرق الدخول وقتًا طويلًا. ابدؤوا من جديد.'));
      else toast(r.message || t('ChatGPT sign-in did not finish.', 'لم يكتمل الدخول بحساب ChatGPT.'), { tone: 'danger' });
    } catch {
      /* keep waiting; the next tick tries again */
    }
  };
  useLive(['accounts.chatgpt'], () => pending && check(pending.state), `user:${me?.user?.id}`);

  const start = async (connectionId?: string) => {
    try {
      const r = await api<{ url: string; state: string }>('accounts/chatgpt/start', { body: connectionId ? { connectionId } : {} });
      setPending({ ...r, connectionId });
      openOutside(r.url);
      if (timer.current) window.clearInterval(timer.current);
      timer.current = window.setInterval(() => check(r.state), 1500);
    } catch (e) {
      toastError(e);
    }
  };
  const signOut = async (a: PlanAccount) => {
    setBusy(a.id);
    try {
      const r = await api<{ revoked: boolean }>(`accounts/chatgpt/${a.id}/signout`, { body: {} });
      toast(r.revoked ? t('Signed out of ChatGPT.', 'تم الخروج من ChatGPT.') : t('Signed out here. OpenAI did not confirm, so you can also end the session at chatgpt.com.', 'تم الخروج هنا. لم تؤكد OpenAI ذلك، لذا يمكنكم أيضًا إنهاء الجلسة من chatgpt.com.'));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const remove = async (a: PlanAccount) => {
    if (!(await confirmDialog({ title: t('Remove this ChatGPT account?', 'إزالة حساب ChatGPT هذا؟'), body: t('Sullam signs it out and deletes its tokens from this computer.', 'يُخرجه سُلّم ويحذف رموزه من هذا الجهاز.'), confirm: t('Remove', 'إزالة'), danger: true }))) return;
    setBusy(a.id);
    try {
      await api(`accounts/chatgpt/${a.id}`, { method: 'DELETE' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };

  if (!d.plan.allowed)
    return (
      <div className="subs-off small">
        <Icon name="lock" size={14} />
        {t('Signing in with a ChatGPT plan is turned off here. Ask your administrator.', 'الدخول باشتراك ChatGPT متوقف هنا. اسألوا المسؤول.')}
      </div>
    );

  return (
    <div className="col gap-8">
      {d.chatgpt.map((a) => (
        <div key={a.id} className={cx('subs-account', !a.signedIn && 'off')}>
          <span className="subs-avatar">{(a.email || '?').slice(0, 1).toUpperCase()}</span>
          <div className="grow">
            <div className="ellipsis subs-email" dir="ltr">
              {a.email || t('ChatGPT account', 'حساب ChatGPT')}
            </div>
            <div className="row wrap gap-4">
              {a.signedIn ? (
                a.plan ? (
                  <span className="subs-state ok">
                    <span className="dot ok" />
                    {t('Using ChatGPT plan', 'يستخدم اشتراك ChatGPT')}
                  </span>
                ) : (
                  <span className="subs-state warn">
                    <span className="dot attention" />
                    {t('No plan on this account', 'لا اشتراك في هذا الحساب')}
                  </span>
                )
              ) : (
                <span className="subs-state warn">
                  <span className="dot attention" />
                  {a.signedOut ? t('Signed out', 'تم الخروج') : t('Sign in again', 'سجّلوا الدخول مجددًا')}
                </span>
              )}
              {a.model && (
                <span className="badge mono" dir="ltr">
                  {a.model}
                </span>
              )}
            </div>
          </div>
          {busy === a.id ? (
            <Spinner />
          ) : !a.signedIn ? (
            <button className="btn sm" onClick={() => start(a.id)} disabled={!!pending}>
              {t('Sign in', 'دخول')}
            </button>
          ) : null}
          <Dropdown
            trigger={(_, tg) => (
              <button className="btn icon sm ghost" onClick={tg} aria-label={t('More', 'المزيد')}>
                <Icon name="ellipsis" />
              </button>
            )}
            items={[
              { label: t('Manage usage', 'إدارة الاستخدام'), icon: <Icon name="external-link" />, onClick: () => openOutside(d.plan.usageUrl) },
              ...(a.signedIn ? [{ label: t('Sign in again', 'الدخول مجددًا'), icon: <Icon name="refresh-cw" />, onClick: () => start(a.id) }, { label: t('Sign out', 'الخروج'), icon: <Icon name="log-out" />, onClick: () => signOut(a) }] : []),
              { divider: true },
              { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: () => remove(a) },
            ]}
          />
        </div>
      ))}

      {pending ? (
        <div className="subs-pending" role="status">
          <Spinner />
          <div className="grow">
            <b className="small">{t('Finish signing in in your browser', 'أكملوا الدخول في المتصفح')}</b>
            <div className="tiny muted">{t('Sullam is waiting for ChatGPT to send you back.', 'ينتظر سُلّم أن يعيدكم ChatGPT.')}</div>
          </div>
          <button className="btn sm ghost" onClick={() => openOutside(pending.url)}>
            {t('Open again', 'فتح مجددًا')}
          </button>
          <button className="btn sm ghost" onClick={stop}>
            {t('Cancel', 'إلغاء')}
          </button>
        </div>
      ) : (
        <button className="btn-chatgpt" onClick={() => start()}>
          <Icon name="sparkles" size={16} />
          {d.chatgpt.length ? t('Add another ChatGPT account', 'إضافة حساب ChatGPT آخر') : t('Continue with ChatGPT', 'المتابعة باستخدام ChatGPT')}
        </button>
      )}
      <button className="subs-link tiny" onClick={() => openOutside(d.plan.usageUrl)}>
        {t('Manage usage', 'إدارة الاستخدام')}
        <Icon name="arrow-up-right" size={12} />
      </button>
    </div>
  );
}

function WelcomeModal({ account, usageUrl, onDone }: { account: PlanAccount; usageUrl: string; onDone: () => void }) {
  const { t } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const [open, setOpen] = useState(true);
  const done = async () => {
    setOpen(false);
    try {
      await api(`accounts/chatgpt/${account.id}/welcomed`, { body: {} });
    } finally {
      onDone();
    }
  };
  return (
    <Modal
      open={open}
      onClose={done}
      icon={
        <span className="subs-mark chatgpt">
          <Icon name="sparkles" size={18} />
        </span>
      }
      title={t('You’re using your ChatGPT plan', 'أنتم تستخدمون اشتراك ChatGPT')}
      footer={
        <>
          <button className="btn ghost" onClick={() => openOutside(usageUrl)}>
            {t('Manage usage', 'إدارة الاستخدام')}
          </button>
          <button className="btn primary" onClick={done} autoFocus>
            {t('Got it', 'فهمت')}
          </button>
        </>
      }
    >
      <div className="col gap-8 small">
        <p>{t(`When you pick “ChatGPT plan” in the Ask box, Sullam’s work for you counts toward ${account.email || 'your account'}’s ChatGPT usage limits.`, `عندما تختارون "اشتراك ChatGPT" في مربع السؤال، يُحتسب عمل سُلّم لكم ضمن حدود استخدام ${account.email || 'حسابكم'} في ChatGPT.`)}</p>
        <p className="muted">{personal ? t('Sullam keeps the sign-in on this computer, encrypted, and you can sign out at any time.', 'يحفظ سُلّم الدخول على هذا الحاسوب مشفّرًا، ويمكنك الخروج في أي وقت.') : t('Only you can use it, and only for Internal or Public work. Sullam keeps the tokens on this computer, encrypted, and you can sign out at any time.', 'لا يستخدمه أحد غيركم، وللعمل الداخلي أو العام فقط. يحفظ سُلّم الرموز على هذا الجهاز مشفّرة، ويمكنكم الخروج في أي وقت.')}</p>
      </div>
    </Modal>
  );
}

// ---- tools already signed in on this computer ------------------------------------

function ToolRow({ tool, name, signIn, canManage, reload }: { tool?: Tool; name: string; signIn: string; canManage: boolean; reload: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  const use = async () => {
    if (!tool) return;
    // A tool whose adapter npx downloads first: name the package and version and ask once.
    const dl = tool.download && !tool.download.allowed ? tool.download : null;
    if (dl) {
      const ok = await confirmDialog({
        title: t(`Download ${dl.package} ${dl.version}?`, `تنزيل ${dl.package} ${dl.version}؟`),
        body: t(`To use ${name}, Sullam needs the small program that lets it talk to the tool. It downloads this exact version from npm once, and asks again before a different one.`, `لاستخدام ${name}، يحتاج سُلّم البرنامج الصغير الذي يتيح له التحدث مع الأداة. ينزّل هذا الإصدار بعينه من npm مرة واحدة، ويسأل من جديد قبل أي إصدار آخر.`),
        confirm: t('Download and use', 'التنزيل والاستخدام'),
      });
      if (!ok) return;
    }
    const allowDownload = dl ? `${dl.package}@${dl.version}` : undefined;
    setBusy(true);
    try {
      if (tool.agent?.id && allowDownload) await api(`agents/${tool.agent.id}`, { method: 'PUT', body: { allowDownload } });
      const id = tool.agent?.id || (await api<{ agent: { id: string } }>('agents', { body: { kind: 'acp', localId: tool.id, name: tool.name, residency: 'cloud', maxClass: 'internal', risk: 'draft', askFirst: true, allowDownload } })).agent.id;
      await api(`agents/${id}/enable`, { body: { enabled: true } });
      reload();
      const r = await api<{ ok: boolean; message: string }>(`agents/${id}/test`, { body: {} });
      toast(r.ok ? t(`${tool.name} is ready.`, `${tool.name} جاهز.`) : r.message, { tone: r.ok ? 'ok' : 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      reload();
    }
  };

  const hint = (
    <span className="tiny muted">
      {t('Signed out? Run', 'خرجتم؟ شغّلوا')} <code dir="ltr">{signIn}</code> {t('in Terminal.', 'في الطرفية.')}
    </span>
  );

  return (
    <div className={cx('subs-tool', !tool && 'missing')}>
      <span className="subs-tool-icon">
        <Icon name="square-terminal" size={15} />
      </span>
      <div className="grow">
        <div className="small subs-tool-name">{name}</div>
        {!tool ? (
          <span className="tiny muted">{t('Not found on this computer. Install it, then reopen Sullam.', 'غير موجود على هذا الجهاز. ثبّتوه ثم أعيدوا فتح سُلّم.')}</span>
        ) : tool.agent?.enabled ? (
          <div className="col">
            <StatusLine status={tool.agent.ok === null ? null : { ok: !!tool.agent.ok, message: tool.agent.message }} idle={t('In use by Sullam', 'يستخدمه سُلّم')} />
            {hint}
          </div>
        ) : (
          <span className="tiny muted">{tool.agent ? t('Added, but turned off.', 'مُضاف لكنه متوقف.') : t('Found on this computer.', 'موجود على هذا الجهاز.')}</span>
        )}
      </div>
      {tool && (!tool.agent?.enabled || (tool.download && !tool.download.allowed)) &&
        (canManage ? (
          <button className="btn sm" onClick={use} disabled={busy}>
            {busy && <Spinner />}
            {t('Use it', 'استخدامه')}
          </button>
        ) : (
          <span className="tiny muted nowrap">{t('Ask your admin', 'اسألوا المسؤول')}</span>
        ))}
      {busy && tool?.agent?.enabled && <Spinner />}
    </div>
  );
}
