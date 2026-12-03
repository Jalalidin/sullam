// Connecting a model, the same three ways wherever it is offered: the second step of first-run setup,
// and under an answer that came from the built-in offline model.
//   1. AI tools already signed in on this computer. Sullam starts the provider's own tool and never
//      reads its sign-in.
//   2. An API key.
//   3. A model that runs on this computer.
import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { cx, Icon, Spinner, toast, toastError } from '../ui/index.tsx';
import './connect.css';

interface FoundTool {
  id: string;
  name: string;
  plan: string;
  verified: boolean;
  installed: boolean;
  signedIn: boolean | null;
  canSignIn: boolean;
  signIn: { running: boolean; failed: boolean; message: string } | null;
  connection: { id: string } | null;
}
interface Tools {
  allowed: boolean;
  tools: FoundTool[];
}
interface UseReady {
  ok: boolean;
  aliasId: string;
  results: { id: string; name: string; plan: string; ok: boolean; error: string }[];
  /** Tools still giving their first answer; they join the model list when it arrives. */
  pending?: { id: string; name: string; plan: string }[];
}

/** "Still checking: B and C." for tools that had not answered yet when the first one did. */
export function stillChecking(pending: string[], lang: 'en' | 'ar', t: (en: string, ar: string) => string) {
  return pending.length ? ' ' + t(`Still checking: ${nameList(pending, lang)}.`, `جارٍ التحقق من: ${nameList(pending, lang)}.`) : '';
}

/** The message box remembers its model on this device; start it on the one that just answered. */
export function rememberModel(aliasId: string) {
  try {
    const prefs = JSON.parse(localStorage.getItem('sullam.composer') || '{}');
    localStorage.setItem('sullam.composer', JSON.stringify({ ...prefs, aliasId: aliasId || null }));
  } catch {
    /* storage is off: the box falls back to the first of the person's own models */
  }
}

/** "A, B and C" in the page's language. */
export function nameList(names: string[], lang: 'en' | 'ar') {
  const and = lang === 'ar' ? ' و' : ' and ';
  const sep = lang === 'ar' ? '، ' : ', ';
  return names.length <= 1 ? names[0] || '' : `${names.slice(0, -1).join(sep)}${and}${names[names.length - 1]}`;
}

export function ConnectModel({
  variant,
  admin,
  go,
  onConnected,
  onSkip,
}: {
  variant: 'setup' | 'card';
  /** May add a model for everyone: an API key or a model on this computer. */
  admin: boolean;
  /** Opens a settings page. */
  go: (to: string) => void;
  /** At least one tool gave a first answer. */
  onConnected: (plans: string[], pending: string[]) => void;
  /** Setup only: carry on without a model. */
  onSkip?: () => void;
}) {
  const { t, lang } = useI18n();
  const tools = useApi<Tools>('accounts/tools');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<UseReady['results']>([]);
  const [waiting, setWaiting] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const stopWaiting = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setWaiting(null);
  };
  useEffect(() => stopWaiting, []);

  const found = (tools.data?.tools || []).filter((x) => x.verified && x.installed);
  const ready = found.filter((x) => x.signedIn === true && !x.connection);
  const signedOut = found.filter((x) => x.signedIn === false && x.canSignIn);
  const looking = !tools.data && !tools.error;

  // The tool's own sign-in finished, or was closed.
  const asked = found.find((x) => x.id === waiting);
  useEffect(() => {
    if (!asked) return;
    if (asked.signedIn === true) {
      stopWaiting();
      toast(t(`Signed in to ${asked.name}.`, `تم الدخول إلى ${asked.name}.`), { tone: 'ok' });
    } else if (asked.signIn && !asked.signIn.running && asked.signIn.failed) {
      stopWaiting();
      toast(asked.signIn.message || t(`${asked.name} did not finish signing in.`, `لم يكتمل الدخول إلى ${asked.name}.`), { tone: 'danger' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked?.signedIn, asked?.signIn?.running, asked?.signIn?.failed]);

  const useThem = async () => {
    setBusy(true);
    setFailed([]);
    try {
      const r = await api<UseReady>('accounts/tools/use-ready', { body: {} });
      setFailed(r.results.filter((x) => !x.ok));
      if (r.ok) {
        rememberModel(r.aliasId);
        onConnected(
          r.results.filter((x) => x.ok).map((x) => x.plan),
          (r.pending || []).map((x) => x.plan),
        );
      } else await tools.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (tool: FoundTool) => {
    try {
      await api(`accounts/tools/${tool.id}/signin`, { body: {} });
      setWaiting(tool.id);
      if (timer.current) window.clearInterval(timer.current);
      const started = Date.now();
      timer.current = window.setInterval(() => {
        // The tool gives up on a sign-in nobody finishes after ten minutes; so does the waiting.
        if (Date.now() - started > 600_000) return stopWaiting();
        api<Tools>('accounts/tools?fresh=1').then(tools.setData, () => {});
      }, 2500);
    } catch (e) {
      toastError(e);
    }
  };

  const useLabel = busy ? t('Asking for a first answer…', 'نطلب إجابة أولى…') : ready.length > 1 ? t(`Use all ${ready.length}`, `استخدام الكل (${ready.length})`) : t(`Use ${ready[0]?.name || ''}`, `استخدام ${ready[0]?.name || ''}`);
  const keyTo = admin ? '/settings/models?add=1' : '/settings/me';

  if (variant === 'card')
    return (
      <div className="connect-card" role="group" aria-label={t('Connect a model', 'ربط نموذج')}>
        <span className="connect-card-ico">
          <Icon name="cpu" size={18} />
        </span>
        <div className="connect-card-txt">
          <b>{t('This answer came from the built-in offline model', 'هذه الإجابة من النموذج المدمج الذي يعمل دون اتصال')}</b>
          <span>
            {ready.length
              ? t(`It can only quote your documents. ${nameList(ready.map((x) => x.name), lang)} ${ready.length === 1 ? 'is' : 'are'} signed in on this computer and can answer in full.`, `لا يستطيع إلا الاقتباس من مستنداتك. ${nameList(ready.map((x) => x.name), lang)}: تسجيل الدخول موجود على هذا الحاسوب ويمكنها الإجابة كاملةً.`)
              : looking
                ? t('It can only quote your documents. Looking for AI tools you are signed in to on this computer…', 'لا يستطيع إلا الاقتباس من مستنداتك. نبحث عن أدوات ذكاء اصطناعي سجّلت الدخول إليها على هذا الحاسوب…')
                : t('It can only quote your documents. Connect a model for full answers.', 'لا يستطيع إلا الاقتباس من مستنداتك. اربط نموذجًا للحصول على إجابات كاملة.')}
          </span>
          {failed.map((f) => (
            <span key={f.id} className="connect-err" dir="auto">
              {f.error || t(`${f.name} could not answer.`, `تعذّر على ${f.name} الإجابة.`)}
            </span>
          ))}
          <div className="connect-card-acts">
            {/* The first button keeps its place while the tools are being looked for, so nothing jumps under the pointer. */}
            {looking ? (
              <button type="button" className="btn primary sm" disabled>
                <Spinner />
                {t('Looking…', 'نبحث…')}
              </button>
            ) : (
              ready.length > 0 && (
                <button type="button" className="btn primary sm connect-card-use" onClick={useThem} disabled={busy}>
                  {busy && <Spinner />}
                  {useLabel}
                </button>
              )
            )}
            <button type="button" className={cx('btn sm', !looking && !ready.length && 'primary')} onClick={() => go(keyTo)} disabled={busy}>
              <Icon name="key-round" />
              {t('Paste an API key', 'لصق مفتاح API')}
            </button>
            {admin && (
              <button type="button" className="btn sm" onClick={() => go('/settings/models?add=local')} disabled={busy}>
                <Icon name="monitor-cog" />
                {t('Use a model on this computer', 'استخدام نموذج على هذا الحاسوب')}
              </button>
            )}
          </div>
        </div>
      </div>
    );

  return (
    <div className="connect">
      {(looking || found.length > 0) && (
        <section className="connect-found" aria-label={t('AI tools on this computer', 'أدوات الذكاء الاصطناعي على هذا الحاسوب')}>
          <div className="connect-head">{t('Already on this computer', 'موجودة على هذا الحاسوب')}</div>
          {looking ? (
            <div className="connect-row" role="status">
              <Spinner />
              <span className="grow">{t('Looking for AI tools you are signed in to…', 'نبحث عن أدوات ذكاء اصطناعي سجّلت الدخول إليها…')}</span>
            </div>
          ) : (
            found.map((x) => {
              const failure = failed.find((f) => f.id === x.id);
              return (
                <div key={x.id} className="connect-row">
                  <span className={cx('connect-dot', x.connection ? 'on' : x.signedIn === true ? 'ready' : 'off')} aria-hidden />
                  <div className="grow">
                    <b>{x.name}</b>
                    <span className={cx('connect-state', failure && 'connect-err')} dir="auto">
                      {failure
                        ? failure.error || t('Could not answer.', 'تعذّرت الإجابة.')
                        : x.connection
                          ? t('In use', 'قيد الاستخدام')
                          : x.signedIn === true
                            ? t('Signed in', 'تم تسجيل الدخول')
                            : waiting === x.id
                              ? t('Finish signing in in your browser…', 'أكمل تسجيل الدخول في المتصفح…')
                              : x.signedIn === false
                                ? t('Signed out', 'غير مسجّل')
                                : t('Installed', 'مثبّتة')}
                    </span>
                  </div>
                  {x.connection ? (
                    <Icon name="circle-check" size={17} className="connect-ok" />
                  ) : waiting === x.id ? (
                    <Spinner />
                  ) : (
                    signedOut.includes(x) && (
                      <button type="button" className="btn sm" onClick={() => signIn(x)} disabled={busy || !!waiting}>
                        <Icon name="log-in" className="flip-rtl" />
                        {t('Sign in', 'دخول')}
                      </button>
                    )
                  )}
                </div>
              );
            })
          )}
          {ready.length > 0 && (
            <>
              <button type="button" className="btn primary lg connect-use" onClick={useThem} disabled={busy}>
                {busy && <Spinner />}
                {useLabel}
              </button>
              <p className="tiny muted connect-note">
                {t(
                  `Sullam runs ${ready.length === 1 ? 'it' : 'them'} for you with ${ready.length === 1 ? 'its' : 'their'} own sign-in and never reads the sign-in files. About 10 seconds.`,
                  'يشغّلها سُلّم لك بتسجيل دخولها نفسه ولا يقرأ ملفات تسجيل الدخول أبدًا. نحو 10 ثوانٍ.',
                )}
              </p>
            </>
          )}
        </section>
      )}

      <div className="setup-choices">
        <button type="button" className={cx('setup-choice', !looking && !ready.length && 'primary')} onClick={() => go(keyTo)} disabled={busy}>
          <span className="setup-choice-icon">
            <Icon name="key-round" size={20} />
          </span>
          <span className="setup-choice-text">
            <b>{t('Paste an API key', 'لصق مفتاح API')}</b>
            <span>{t('From any provider, or your organisation’s cloud account.', 'من أي مزوّد، أو من حساب جهتك السحابي.')}</span>
          </span>
          <Icon name="arrow-right" className="flip-rtl" />
        </button>
        {admin && (
          <button type="button" className="setup-choice" onClick={() => go('/settings/models?add=local')} disabled={busy}>
            <span className="setup-choice-icon">
              <Icon name="monitor-cog" size={20} />
            </span>
            <span className="setup-choice-text">
              <b>{t('Use a model on this computer', 'استخدام نموذج على هذا الحاسوب')}</b>
              <span>{t('Ollama or LM Studio. Nothing leaves this computer.', 'Ollama أو LM Studio. لا يغادر هذا الحاسوب شيء.')}</span>
            </span>
            <Icon name="arrow-right" className="flip-rtl" />
          </button>
        )}
      </div>

      {onSkip && (
        <button type="button" className="connect-skip" onClick={onSkip} disabled={busy}>
          {t('Skip for now', 'تخطٍّ الآن')}
          <span className="muted"> · {t('answers will only quote your documents', 'ستقتصر الإجابات على الاقتباس من مستنداتك')}</span>
        </button>
      )}
    </div>
  );
}
