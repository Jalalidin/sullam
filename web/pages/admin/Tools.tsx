// Settings → Tools and access: what Sullam may use beyond your own files and models. Folders on this
// computer the person shared (desktop app), then the web: searching it and reading pages, with the
// engines in the order they are tried, a test, and (for an administrator) a search key.
import { ApiError, errorText } from '../../lib/errors.ts';
import { useEffect, useState } from 'react';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { canPickFolder, canReveal, reveal, shareFolder, type FoldersView } from '../../lib/folders.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { ErrorNote, Icon, Loading, Seg, Spinner, Switch, cx, rungLabel, toast, toastError } from '../../ui/index.tsx';
import { actHeldWhy, useActLevel, type ActLevel } from '../../agent/useActLevel.ts';
import { CardHead, Head, useLive, type Bi2 } from './shared.tsx';
import { MacAccessCard, showMacAccess } from './MacAccess.tsx';
import { MacActCard } from './MacAct.tsx';
import { useSession } from '../../lib/session.tsx';

type Provider = 'brave' | 'tavily' | 'searxng';
interface WebView {
  enabled: boolean;
  engine: 'auto' | 'key' | 'model';
  engines: { id: string; kind: 'model' | 'key' | 'test'; label: Bi2 }[];
  key: { provider: Provider; hint: string; baseUrl: string | null } | null;
  providers: { id: Provider; label: Bi2; needsKey: boolean; needsUrl: boolean }[];
  /** Search words only from what people type: a search Sullam wrote waits for the person. */
  typedOnly: boolean;
  canEdit: boolean;
}
interface TestOut {
  ok: boolean;
  engine?: Bi2;
  ms: number;
  tried: string[];
  hits?: { title: string; url: string }[];
  error?: string;
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function Tools() {
  const personal = useSession().me?.workspace?.kind === 'personal';
  const v = useApi<WebView>('web');
  useLive(['models.changed'], () => v.reload(true));
  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  return (
    <div className="admin-stack">
      <Head id="tools" />
      {showMacAccess() && <MacAccessCard />}
      <ActLevelCard />
      <NeverCard />
      {personal && <MacActCard />}
      {personal && <LadderCard />}
      <FoldersCard />
      <CodeCard personal={personal} />
      {v.data ? (
        <WebCard d={v.data} onChange={v.setData} />
      ) : (
        <div className="card pad">
          <Loading />
        </div>
      )}
      <BrowserCard personal={personal} />
      <AlwaysCard />
      {!personal && <RulesCard />}
    </div>
  );
}

/**
 * How far Sullam goes in the person's own chats and tasks: Draft, or Act and report (server/agent/level.ts).
 * The switch in an assistant's details pane shows the same setting (agent/useActLevel.ts keeps the two in step). Shown only
 * where "Act and report" is offered. Under it: what stays the person's own decision at every level.
 */
function ActLevelCard() {
  const { t, lang } = useI18n();
  const { view, busy, error, choose } = useActLevel();
  if (!view?.offered) return null;
  const why = actHeldWhy(view, t);
  const lines: Record<ActLevel, string> = {
    draft: t(
      'Sullam prepares the work. Each step that changes or sends something waits for your OK, and you see exactly what will happen first.',
      'يُعدّ سُلّم العمل. كل خطوة تغيّر شيئًا أو ترسله تنتظر موافقتك، وترى قبلها ما سيحدث بالضبط.',
    ),
    act: t(
      'Sullam does the work and tells you afterwards what it did. A second check, done by another AI model, looks at each step that reaches outside: it allows the step, refuses it, or leaves it to you. A refused step is shown in the steps of the work, where you can still choose “Do it anyway”.',
      'ينفّذ سُلّم العمل ثم يخبرك بما فعل. يراجع الفحص الثاني، ويجريه نموذج ذكاء اصطناعي آخر، كل خطوة تصل إلى الخارج: فيسمح بها أو يرفضها أو يتركها لك. تظهر الخطوة المرفوضة ضمن خطوات العمل، ويمكنك هناك أن تختار «نفّذها على أي حال».',
    ),
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('How far Sullam goes in your own work', 'إلى أي حد يمضي سُلّم في عملك')}</b>
          <span>{lines[view.chosen]}</span>
          <span>
            {t(
              'You can choose Act and report only at the computer Sullam runs on. You can go back to Draft from anywhere, and that counts from the very next step.',
              'لا يمكن اختيار «تنفيذ وإبلاغ» إلا من الجهاز الذي يعمل عليه سُلّم. أما العودة إلى «مسودة» فممكنة من أي مكان، وتسري من الخطوة التالية مباشرة.',
            )}
          </span>
        </div>
        {/* On the phone Act cannot be chosen (the server refuses it), only left: so the choice shows only once it is Act. */}
        {(!onPhone() || view.chosen === 'act') && (
          <Seg<ActLevel>
            value={view.chosen}
            onChange={(l) => l !== view.chosen && void choose(l)}
            options={[
              { id: 'draft', label: rungLabel('draft', lang) },
              { id: 'act', label: rungLabel('act', lang) },
            ]}
          />
        )}
      </div>
      {(why || error) && (
        <div className="set-row">
          <div className="read-status bad grow" role={error ? 'alert' : 'status'}>
            <span className="dot attention" />
            <span className="grow">{error || why}</span>
            {!error && view.paused && !onPhone() && (
              <button type="button" className="btn sm" disabled={busy} onClick={() => void choose('act')}>
                {busy ? <Spinner /> : <Icon name="rotate-ccw" />}
                {t('Start it again', 'شغّله من جديد')}
              </button>
            )}
            {!error && !view.paused && (
              <Link to="/settings/me" className="btn sm">
                {t('Connect a model', 'اربط نموذجًا')}
              </Link>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * What stays the person's own at every level (server/agent/rules.ts NEVER, the same list the code enforces),
 * and what is off limits in their own words (server/agent/outbound.ts): a step that touches one waits for
 * them, and the instructions and the second check are told. The list is changed at the Mac only.
 */
function NeverCard() {
  const { t } = useI18n();
  const nv = useApi<{ never: { id: string; en: string; ar: string }[] }>('act/never');
  const ol = useApi<{ lines: string[]; max: number; maxLine: number }>('act/offlimits');
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = onPhone();
  const saved = (ol.data?.lines || []).join('\n');
  const draft = text ?? saved;
  const save = async () => {
    setBusy(true);
    try {
      ol.setData(await api<{ lines: string[]; max: number; maxLine: number }>('act/offlimits', { method: 'PUT', body: { lines: draft.split('\n') } }));
      setText(null);
      toast(t('Saved', 'تم الحفظ'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Always your own decision', 'قرارك أنت دائمًا')}</b>
          <span>{t('At every level, and even with your OK, Sullam never does these itself:', 'في كل المستويات، وحتى بموافقتك، لا يفعل سُلّم هذه الأمور بنفسه:')}</span>
          {nv.data ? (
            <ul className="tiny muted col gap-4 browser-rules">
              {nv.data.never.map((n) => (
                <li key={n.id}>{t(n.en, n.ar)}</li>
              ))}
            </ul>
          ) : (
            <Loading />
          )}
        </div>
      </div>
      <div className="set-row">
        <div className="set-txt grow">
          <b>{t('Off limits, in your words', 'خارج الحدود، بكلماتك')}</b>
          <span>
            {t(
              'One thing per line, such as “anything about my health” or “the Tax folder”. Sullam is told to stay away from them, and a step that touches one waits for you, whatever the level.',
              'شيء واحد في كل سطر، مثل «أي شيء عن صحتي» أو «مجلد الضرائب». يُطلب من سُلّم الابتعاد عنها، وتنتظرك أي خطوة تمسّ أحدها مهما كان المستوى.',
            )}
          </span>
          <textarea className="textarea" dir="auto" rows={4} value={draft} readOnly={phone} maxLength={(ol.data?.max || 20) * ((ol.data?.maxLine || 200) + 1)} onChange={(e) => setText(e.target.value)} aria-label={t('Off limits, in your words', 'خارج الحدود، بكلماتك')} />
          {phone ? (
            <span className="tiny muted">{t('You can change this list only at the computer Sullam runs on.', 'لا يمكن تغيير هذه القائمة إلا من الجهاز الذي يعمل عليه سُلّم.')}</span>
          ) : (
            <div className="row gap-8">
              <button type="button" className="btn sm primary" disabled={busy || draft === saved} onClick={() => void save()}>
                {busy ? <Spinner /> : <Icon name="check" />}
                {t('Save', 'حفظ')}
              </button>
              {text !== null && draft !== saved && (
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setText(null)}>
                  {t('Cancel', 'إلغاء')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

interface OrgRule {
  tool: string;
  site?: string;
  effect: 'deny' | 'ask';
  note?: string;
}
const RULE_TOOLS: { id: string; label: Bi2 }[] = [
  { id: '@change_files', label: { en: 'Change files in shared folders', ar: 'تغيير الملفات في المجلدات المشتركة' } },
  { id: '@run_code', label: { en: 'Run code', ar: 'تشغيل الشيفرة' } },
  { id: '@web', label: { en: 'Use the web', ar: 'استخدام الويب' } },
  { id: '@connectors', label: { en: 'Use connected apps', ar: 'استخدام التطبيقات المتصلة' } },
  { id: '@send_outside', label: { en: 'Send anything outside', ar: 'إرسال أي شيء إلى الخارج' } },
  { id: '@browser_act', label: { en: 'Act on websites', ar: 'التصرف في المواقع' } },
];

interface BrowserView {
  mode: 'off' | 'read' | 'act';
  chosen: 'off' | 'read' | 'act';
  ceiling: 'off' | 'read' | 'act';
  available: boolean;
  why: string;
  canShow: boolean;
  canEdit: boolean;
  /** Sites where Sullam only prepares: the last step is always the person's (server/browser/tools.ts). */
  prepareOnly: string[];
}

/** Sullam's own browser (stages 5C and 5D): off, reading pages, or reading and acting with approval. */
function BrowserCard({ personal }: { personal: boolean }) {
  const { t } = useI18n();
  const b = useApi<BrowserView>('browser/settings');
  const [busy, setBusy] = useState<string | null>(null);
  const [site, setSite] = useState('');
  const [prep, setPrep] = useState('');
  if (!b.data) return null;
  const d = b.data;
  const savePrep = async (sites: string[]) => {
    setBusy('prep');
    try {
      b.setData(await api<BrowserView>('browser/prepare-only', { method: 'PUT', body: { sites } }));
      setPrep('');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const signIn = async () => {
    if (!site.trim()) return;
    setBusy('window');
    try {
      const r = await api<{ site: string }>('browser/window', { body: { url: site.trim() } });
      setSite('');
      toast(t(`Sullam’s browser is open on ${r.site}. Sign in there, then close the window.`, `متصفح سُلّم مفتوح على ${r.site}. سجّل الدخول هناك ثم أغلق النافذة.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const set = async (mode: BrowserView['mode']) => {
    setBusy('mode');
    try {
      b.setData(await api<BrowserView>('browser/settings', { method: 'PUT', body: { mode } }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const forget = async () => {
    setBusy('forget');
    try {
      await api('browser/forget', { body: {} });
      toast(t('Sullam’s browser forgot its sign-ins and what sites stored.', 'نسي متصفح سُلّم تسجيلات الدخول وما خزّنته المواقع.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const capped = d.ceiling !== 'act';
  return (
    <section className="card">
      <CardHead
        icon="globe"
        tone={d.mode !== 'off' && d.available ? 'info' : undefined}
        title={t('Sullam’s own browser', 'متصفح سُلّم الخاص')}
        sub={
          personal
            ? t('A browser of its own, apart from yours, for pages that need a real browser: Sullam reads them as they appear and, if you allow it, clicks, fills in and sends forms within the level you set.', 'متصفح خاص به، منفصل عن متصفحك، للصفحات التي تحتاج متصفحًا حقيقيًا: يقرؤها سُلّم كما تظهر، وإن سمحت، ينقر ويملأ ويرسل النماذج ضمن المستوى الذي تحدده.')
            : t('A browser of Sullam’s own, apart from everyone’s, for pages that need a real browser. It reads pages as they appear and, if allowed, clicks, fills in and sends forms within each person’s level.', 'متصفح خاص بسُلّم، منفصل عن متصفحات الجميع، للصفحات التي تحتاج متصفحًا حقيقيًا. يقرأ الصفحات كما تظهر، وإن سُمح له، ينقر ويملأ ويرسل النماذج ضمن مستوى كل شخص.')
        }
      />
      <div className="card-body col gap-12">
        {!d.available ? (
          <div className="read-status bad">
            <span className="dot danger" />
            <span>{d.why}</span>
          </div>
        ) : (
          <>
            <Seg
              value={d.chosen}
              onChange={(m) => d.canEdit && !busy && void set(m)}
              options={[
                { id: 'off', label: t('Off', 'متوقف') },
                { id: 'read', label: t('Read pages', 'قراءة الصفحات') },
                { id: 'act', label: t('Read and act', 'القراءة والتصرف') },
              ]}
            />
            <ul className="tiny muted col gap-4 browser-rules">
              <li>{t('Every page it opens goes through the same checks as a link you paste: nothing inside your network, nothing your settings block.', 'كل صفحة يفتحها تمر بالفحوص نفسها التي يمر بها رابط تلصقه: لا شيء داخل شبكتك، ولا شيء تمنعه إعداداتك.')}</li>
              <li>{t('At “Draft”, acting asks you each time, unless you choose “Always allow” on that site. At “Act and report”, a second check looks at each step that sends, applies or accepts, and Sullam goes on without asking.', 'في مستوى «مسودة» يسألك التصرف في كل مرة، ما لم تختر «السماح دائمًا» على ذلك الموقع. وفي مستوى «تنفيذ وإبلاغ» ينظر فحص ثانٍ في كل خطوة ترسل أو تقدّم أو تقبل، ويمضي سُلّم دون سؤال.')}</li>
              <li>{t('At every level paying, signing in and deleting stay yours, and a check that a person is there is handed to you.', 'في كل مستوى يبقى الدفع وتسجيل الدخول والحذف لك، وأي تحقق من وجود إنسان يُسلَّم إليك.')}</li>
              <li>{d.canShow ? t('It never types passwords or card numbers: it shows you its window and you type them yourself.', 'لا يكتب كلمات المرور أو أرقام البطاقات أبدًا: يُظهر لك نافذته فتكتبها بنفسك.') : t('It never types passwords or card numbers. Sites that need you to sign in work in the Sullam app for Mac.', 'لا يكتب كلمات المرور أو أرقام البطاقات أبدًا. المواقع التي تحتاج تسجيل دخولك تعمل في تطبيق سُلّم لماك.')}</li>
            </ul>
            {capped && <span className="tiny muted">{t('Your IT team limits it on this computer.', 'يقيّده فريق التقنية على هذا الجهاز.')}</span>}
            {d.canShow && d.mode !== 'off' && !onPhone() && (
              <div className="col gap-4">
                <form
                  className="rules-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void signIn();
                  }}
                >
                  <input className="input" dir="ltr" value={site} onChange={(e) => setSite(e.target.value)} placeholder={t('A site to sign in to, e.g. example.com', 'موقع لتسجيل الدخول إليه، مثل example.com')} aria-label={t('A site to sign in to', 'موقع لتسجيل الدخول إليه')} />
                  <button className="btn sm" type="submit" disabled={!!busy || !site.trim()}>
                    {busy === 'window' ? <Spinner /> : <Icon name="log-in" />}
                    {t('Open it to sign in', 'افتحه لتسجيل الدخول')}
                  </button>
                </form>
                <span className="tiny muted">{t('Sullam’s browser opens on that site in a window and you sign in yourself. Sullam does not see what you type, and it stays signed in there for later work.', 'يفتح متصفح سُلّم ذلك الموقع في نافذة وتسجّل الدخول بنفسك. لا يرى سُلّم ما تكتبه، ويبقى مسجّلًا هناك للأعمال اللاحقة.')}</span>
              </div>
            )}
            {d.mode === 'act' && (
              <div className="col gap-4">
                <span className="small">
                  <b>{t('Prepare only', 'التجهيز فقط')}</b>
                </span>
                <span className="tiny muted">{t('These sites’ terms do not allow programs to apply or send for you. Sullam reads and fills in everything there, and the last step is always yours.', 'لا تسمح شروط هذه المواقع للبرامج بالتقديم أو الإرسال نيابةً عنك. يقرأ سُلّم ويملأ كل شيء فيها، وتبقى الخطوة الأخيرة لك دائمًا.')}</span>
                <div className="row gap-4 wrap">
                  {d.prepareOnly.map((x) => (
                    <span key={x} className="badge outline" dir="ltr">
                      {x}
                      {d.canEdit && !onPhone() && (
                        <button type="button" className="ag-link" disabled={!!busy} onClick={() => void savePrep(d.prepareOnly.filter((y) => y !== x))} aria-label={t(`Take ${x} off`, `إزالة ${x}`)} title={t('Take it off (at the computer Sullam runs on)', 'إزالته (من الجهاز الذي يعمل عليه سُلّم)')}>
                          <Icon name="x" size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                  {!d.prepareOnly.length && <span className="tiny muted">{t('No sites.', 'لا مواقع.')}</span>}
                </div>
                {d.canEdit && (
                  <form
                    className="rules-add"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (prep.trim()) void savePrep([...d.prepareOnly, prep.trim()]);
                    }}
                  >
                    <input className="input" dir="ltr" value={prep} onChange={(e) => setPrep(e.target.value)} placeholder={t('Add a site, e.g. example.com', 'أضف موقعًا، مثل example.com')} aria-label={t('A site where Sullam only prepares', 'موقع يكتفي فيه سُلّم بالتجهيز')} />
                    <button className="btn sm" type="submit" disabled={!!busy || !prep.trim()}>
                      {busy === 'prep' ? <Spinner /> : <Icon name="plus" />}
                      {t('Add', 'إضافة')}
                    </button>
                  </form>
                )}
              </div>
            )}
            <div className="row gap-8">
              <button className="btn sm" disabled={!!busy} onClick={() => void forget()}>
                {busy === 'forget' ? <Spinner /> : <Icon name="rotate-ccw" />}
                {t('Forget its sign-ins', 'نسيان تسجيلات دخوله')}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** The organisation's rules: a kind of action never done, or always asked about, for everyone (an administrator). */
function RulesCard() {
  const { t, tx } = useI18n();
  const r = useApi<{ rules: OrgRule[]; canEdit: boolean; rev?: string }>('tools/policy');
  const [tool, setTool] = useState(RULE_TOOLS[0].id);
  const [effect, setEffect] = useState<'deny' | 'ask'>('ask');
  const [site, setSite] = useState('');
  const [busy, setBusy] = useState(false);
  if (!r.data) return null;
  const { rules, canEdit } = r.data;
  if (!canEdit && !rules.length) return null;
  // The whole list goes back with the revision it was shown at: if someone else changed it meanwhile, the
  // server refuses, and the page shows their list to change again.
  const save = async (next: OrgRule[]) => {
    setBusy(true);
    try {
      r.setData(await api<{ rules: OrgRule[]; canEdit: boolean; rev?: string }>('tools/policy', { method: 'PUT', body: { rules: next, rev: r.data?.rev ?? '' } }));
      setSite('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.data?.rules)) r.setData(e.data);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const name = (id: string) => tx(RULE_TOOLS.find((x) => x.id === id)?.label || { en: id, ar: id });
  return (
    <section className="card">
      <CardHead
        icon="shield-half"
        title={t('Rules for everyone', 'قواعد للجميع')}
        sub={t('Set by an administrator. They come before anyone’s own “Always allow”: an action set to Never is not done, and one set to Always ask is asked about every time.', 'يضعها المسؤول، وتسبق «السماح دائمًا» لدى أي شخص: ما وُضع على «أبدًا» لا يُنفَّذ، وما وُضع على «اسأل دائمًا» يُسأل عنه في كل مرة.')}
      />
      <div className="card-body">
        {rules.length ? (
          <ul className="web-engines">
            {rules.map((x, i) => (
              <li key={`${x.tool}|${x.site || ''}|${i}`}>
                <Icon name={x.effect === 'deny' ? 'ban' : 'message-circle-question'} size={14} />
                <span className="grow ellipsis">
                  <b>{x.effect === 'deny' ? t('Never', 'أبدًا') : t('Always ask', 'اسأل دائمًا')}</b> · {name(x.tool)}
                  {x.site && <span className="muted"> · {t(`on ${x.site}`, `على ${x.site}`)}</span>}
                </span>
                {canEdit && (
                  <button className="btn sm ghost" disabled={busy} onClick={() => void save(rules.filter((_, j) => j !== i))} aria-label={t('Remove this rule', 'احذف هذه القاعدة')}>
                    <Icon name="x" size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">{t('No rules yet: each person decides what Sullam may do on its own, within the desk’s rung.', 'لا قواعد بعد: يقرر كل شخص ما يفعله سُلّم دون سؤال، ضمن درجة المكتب.')}</p>
        )}
        {canEdit && (
          <div className="rules-add">
            <select className="select" value={tool} onChange={(e) => setTool(e.target.value)} aria-label={t('Kind of action', 'نوع الإجراء')}>
              {RULE_TOOLS.map((x) => (
                <option key={x.id} value={x.id}>
                  {tx(x.label)}
                </option>
              ))}
            </select>
            <Seg<'deny' | 'ask'> value={effect} onChange={setEffect} options={[{ id: 'ask', label: t('Always ask', 'اسأل دائمًا') }, { id: 'deny', label: t('Never', 'أبدًا') }]} />
            {tool === '@web' && <input className="input" dir="ltr" value={site} onChange={(e) => setSite(e.target.value)} placeholder={t('On one site (optional), e.g. example.com', 'على موقع واحد (اختياري)، مثل example.com')} />}
            <button className="btn sm primary" disabled={busy} onClick={() => void save([...rules, { tool, effect, ...(tool === '@web' && site.trim() ? { site: site.trim() } : {}) }])}>
              {busy ? <Spinner /> : <Icon name="plus" />}
              {t('Add the rule', 'أضف القاعدة')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

type LadderId = 'read_folders' | 'change_files' | 'run_code' | 'web' | 'connectors' | 'send_outside';
interface AlwaysView {
  ladder: { id: LadderId; state: 'always' | 'ask'; fixed: boolean }[];
  tools: { name: string; title: Bi2; source: string | null; available: boolean; place?: Bi2 }[];
}

/** The ladder: Sullam asks first, and the person lets it do more, one kind of action at a time. */
function LadderCard() {
  const { t } = useI18n();
  const a = useApi<AlwaysView>('always');
  // "Free" on this Mac turns rows on (MacAct.tsx): the ladder shows it at once.
  useEffect(() => {
    const again = () => a.reload(true);
    window.addEventListener('sullam:ladder', again);
    return () => window.removeEventListener('sullam:ladder', again);
  }, []);
  const [busy, setBusy] = useState<LadderId | null>(null);
  const ROWS: Record<LadderId, { icon: string; title: string; ask: string; always: string }> = {
    read_folders: { icon: 'folder-open', title: t('Read folders you shared', 'قراءة المجلدات التي شاركتها'), ask: '', always: t('Sharing a folder is the permission. Stop sharing it below.', 'مشاركة المجلد هي الإذن. أوقف مشاركته أدناه.') },
    change_files: { icon: 'file-pen-line', title: t('Change files in those folders', 'تغيير الملفات في تلك المجلدات'), ask: t('Shows each change and asks before saving it.', 'يعرض كل تغيير ويسألك قبل حفظه.'), always: t('Saves changes and lists them in the chat.', 'يحفظ التغييرات ويعرضها في المحادثة.') },
    run_code: { icon: 'square-terminal', title: t('Run code', 'تشغيل الشيفرة'), ask: t('Shows each program and asks before running it.', 'يعرض كل برنامج ويسألك قبل تشغيله.'), always: t('Runs programs in a closed box with no internet.', 'يشغّل البرامج في صندوق مغلق بلا إنترنت.') },
    web: { icon: 'globe', title: t('Search the web', 'البحث في الويب'), ask: t('Asks before each search; the search words leave this computer.', 'يسألك قبل كل بحث، فكلمات البحث تغادر هذا الحاسوب.'), always: t('Searches and reads public pages when a question needs them.', 'يبحث ويقرأ الصفحات العامة حين يحتاج السؤال إليها.') },
    connectors: { icon: 'plug', title: t('Use a connector', 'استخدام موصِّل'), ask: t('Asks before each use of an app you connected.', 'يسألك قبل كل استخدام لتطبيق ربطته.'), always: t('Uses the apps you connected; sending still asks.', 'يستخدم التطبيقات التي ربطتها، ويبقى الإرسال بإذنك.') },
    send_outside: { icon: 'send', title: t('Send anything outside', 'إرسال أي شيء إلى الخارج'), ask: t('Emails, messages and posts. Sullam always asks first.', 'الرسائل والبريد والمنشورات. يسألك سُلّم أولًا دائمًا.'), always: '' },
  };
  const set = async (id: LadderId, state: 'always' | 'ask') => {
    setBusy(id);
    try {
      a.setData(await api<AlwaysView>('always/ladder', { body: { id, state } }));
      toast(state === 'always' ? t(`Sullam may now ${ROWS[id].title.toLowerCase()} on its own.`, `أصبح بإمكان سُلّم الآن: ${ROWS[id].title}، دون سؤالك.`) : t(`Sullam will ask before it does this: ${ROWS[id].title.toLowerCase()}.`, `سيسألك سُلّم قبل: ${ROWS[id].title}.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card">
      <CardHead icon="shield-check" title={t('What Sullam may do on its own', 'ما يفعله سُلّم دون أن يسألك')} sub={t('Sullam asks first. Let it do more, one kind of action at a time.', 'يسألك سُلّم أولًا. اسمح له بالمزيد، نوعًا واحدًا في كل مرة.')} />
      <div className="card-body">
        {!a.data ? (
          <Loading />
        ) : (
          <ul className="ladder">
            {a.data.ladder.map((r) => {
              const row = ROWS[r.id];
              return (
                <li key={r.id} className={cx('ladder-row', r.state === 'always' && 'on')}>
                  <Icon name={row.icon} size={16} className="ladder-icon" />
                  <span className="grow ladder-text">
                    <b>{row.title}</b>
                    <span className="small muted">{r.state === 'always' ? row.always : row.ask}</span>
                  </span>
                  {r.fixed ? (
                    <span className="ladder-fixed small muted">
                      <Icon name="lock" size={13} />
                      {r.state === 'always' ? t('Allowed', 'مسموح') : t('Always asks', 'يسأل دائمًا')}
                    </span>
                  ) : busy === r.id ? (
                    <Spinner />
                  ) : (
                    <Seg
                      value={r.state}
                      onChange={(v) => v !== r.state && void set(r.id, v)}
                      options={[
                        { id: 'ask', label: t('Ask every time', 'اسأل كل مرة') },
                        { id: 'always', label: t('Always allow', 'السماح دائمًا') },
                      ]}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Tools the person chose "Always allow" for on an approval card (running code has its own switch above). */
function AlwaysCard() {
  const { t, tx } = useI18n();
  const a = useApi<AlwaysView>('always');
  const [busy, setBusy] = useState<string | null>(null);
  const tools = (a.data?.tools || []).filter((x) => x.name !== 'run_code');
  if (!tools.length) return null;
  const ask = async (name: string, title: string) => {
    setBusy(name);
    try {
      a.setData(await api<AlwaysView>('always', { body: { tool: name, on: false } }));
      toast(t(`Sullam will ask before ${title} again.`, `سيسأل سُلّم مجددًا قبل ${title}.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card">
      <CardHead
        icon="check-check"
        title={t('Allowed without asking', 'مسموح بلا سؤال')}
        sub={t('You chose "Always allow" for these on an approval card. Sullam uses them without asking you first.', 'اخترت «السماح دائمًا» لهذه الأدوات في بطاقة موافقة، فيستخدمها سُلّم دون أن يسألك أولًا.')}
      />
      <div className="card-body">
        <ul className="web-engines">
          {tools.map((x) => (
            <li key={x.name}>
              <Icon name={x.source === 'mcp' ? 'plug' : 'wrench'} size={14} />
              <span className="grow ellipsis">
                <b>{tx(x.title)}</b>
                {x.place && <span className="muted"> · {tx(x.place)}</span>}
                {!x.available && <span className="muted"> · {t('not connected now', 'غير متصلة الآن')}</span>}
              </span>
              <button className="btn sm" disabled={busy === x.name} onClick={() => void ask(x.name, tx(x.title))}>
                {busy === x.name ? <Spinner /> : <Icon name="message-circle-question" />}
                {t('Ask every time', 'اسأل كل مرة')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

interface CodeView {
  place: boolean;
  ready: boolean;
  box: string | null;
  why: string | null;
  on: boolean;
  always: boolean;
  limits: { seconds: number; maxSeconds: number; memoryMb: number };
  languages: { lang: 'python' | 'javascript'; version: string; packages: string[] }[];
}

/** Running code: on or off, what languages this computer has, and "Always allow" with a way back to asking. */
function CodeCard({ personal }: { personal: boolean }) {
  const { t, num } = useI18n();
  const { can } = useSession();
  const c = useApi<CodeView>('code');
  const [busy, setBusy] = useState<string | null>(null);
  const post = async (id: string, body: any, done?: string) => {
    setBusy(id);
    try {
      c.setData(await api<CodeView>('code', { method: 'POST', body }));
      if (done) toast(done, { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  if (c.error && !c.data) return <ErrorNote error={c.error} onRetry={() => c.reload()} />;
  const d = c.data;
  if (d && !d.place) return null;
  const admin = can('admin');
  const usable = !!d?.box && !!d.languages.length;
  return (
    <section className="card">
      <CardHead
        icon="square-terminal"
        tone={d?.on && usable ? 'info' : undefined}
        title={t('Run code for analysis', 'تشغيل الشيفرة للتحليل')}
        sub={t(
          `Sullam writes and runs short programs to work things out exactly: totals over a spreadsheet, a chart, a cleaned-up table. Each runs in a closed box: no internet, it sees only its own folder, and it stops after ${num(d?.limits.seconds || 60)} seconds unless Sullam asks for longer (at most ${num(d?.limits.maxSeconds || 300)}). What it makes comes back as files in the conversation.`,
          `يكتب سُلّم برامج قصيرة ويشغّلها ليحسب الأمور بدقة: مجاميع جدول بيانات، أو رسمًا بيانيًا، أو جدولًا مرتبًا. يعمل كل برنامج في صندوق مغلق: بلا إنترنت، ولا يرى إلا مجلده، ويتوقف بعد ${num(d?.limits.seconds || 60)} ثانية ما لم يطلب سُلّم وقتًا أطول (حتى ${num(d?.limits.maxSeconds || 300)}). وما ينتجه يعود ملفات في المحادثة.`,
        )}
        extra={d && usable ? <Switch on={d.on} disabled={!admin || !!busy} onChange={(on) => void post('on', { on }, on ? t('Running code is on.', 'تشغيل الشيفرة مفعّل.') : t('Running code is off.', 'تشغيل الشيفرة متوقف.'))} label={t('Run code', 'تشغيل الشيفرة')} /> : undefined}
      />
      {!d ? (
        <div className="card-body">
          <Loading />
        </div>
      ) : !usable ? (
        <div className="card-body col gap-8">
          <div className="read-status bad">
            <span className="dot danger" />
            <span>
              {!d.box
                ? t('This computer has no closed box to run code in, so Sullam does not run code here.', 'لا يوجد على هذا الجهاز صندوق مغلق لتشغيل الشيفرة، لذلك لا يشغّل سُلّم الشيفرة هنا.')
                : t('No language to run code with was found. Install Python 3, then look again.', 'لم تُعثر على لغة لتشغيل الشيفرة. ثبّت Python 3 ثم ابحث مجددًا.')}
            </span>
          </div>
          <div className="row gap-8">
            <button className="btn sm" disabled={!!busy} onClick={() => void post('look', { look: true })}>
              {busy === 'look' ? <Spinner /> : <Icon name="refresh-cw" />}
              {t('Look again', 'ابحث مجددًا')}
            </button>
          </div>
        </div>
      ) : (
        d.on && (
          <div className="card-body col gap-12">
            <div className="field">
              <span className="label">{t('Languages on this computer', 'اللغات على هذا الجهاز')}</span>
              <ul className="web-engines">
                {d.languages.map((l) => (
                  <li key={l.lang}>
                    <Icon name={l.lang === 'python' ? 'code' : 'braces'} size={14} />
                    <span>
                      <b>{l.lang === 'python' ? 'Python' : 'JavaScript'}</b> <span className="muted">{l.version}</span>
                    </span>
                    {l.lang === 'python' && (
                      <span className="muted tiny grow text-end" dir="ltr">
                        {l.packages.length ? l.packages.join(' · ') : t('standard library only', 'المكتبة القياسية فقط')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <span className="hint">
                {d.languages.some((l) => l.lang === 'python')
                  ? t('Packages installed for this Python are used as they are; Sullam installs nothing.', 'تُستخدم الحزم المثبّتة لهذا الإصدار من Python كما هي؛ ولا يثبّت سُلّم شيئًا.')
                  : t('Install Python 3 for charts and data work, then press Look again.', 'ثبّت Python 3 للرسوم البيانية وتحليل البيانات، ثم اضغط «ابحث مجددًا».')}
              </span>
            </div>
            <div className="row gap-12 wrap items-center">
              <span className="grow small">
                {d.always
                  ? t('Sullam runs code without asking you first.', 'يشغّل سُلّم الشيفرة دون أن يسألك أولًا.')
                  : t('Sullam shows you each program and asks before running it.', 'يعرض عليك سُلّم كل برنامج ويسألك قبل تشغيله.')}
              </span>
              {!personal && <Seg
                value={d.always ? 'always' : 'ask'}
                onChange={(v) => void post('always', { always: v === 'always' }, v === 'always' ? t('Sullam will run code without asking.', 'سيشغّل سُلّم الشيفرة دون أن يسأل.') : t('Sullam will ask before running code.', 'سيسأل سُلّم قبل تشغيل الشيفرة.'))}
                options={[
                  { id: 'ask', label: t('Ask every time', 'اسأل كل مرة') },
                  { id: 'always', label: t('Always allow', 'السماح دائمًا') },
                ]}
              />}
              <button className="btn sm ghost" disabled={!!busy} onClick={() => void post('look', { look: true }, t('Looked again.', 'تم البحث مجددًا.'))} title={t('Look again for languages and packages', 'ابحث مجددًا عن اللغات والحزم')}>
                {busy === 'look' ? <Spinner /> : <Icon name="refresh-cw" />}
              </button>
            </div>
          </div>
        )
      )}
    </section>
  );
}

function FoldersCard() {
  const { t } = useI18n();
  const f = useApi<FoldersView>('folders');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const words = { title: t('Share a folder with Sullam', 'شارك مجلدًا مع سُلّم'), button: t('Share', 'مشاركة') };
  const run = async (id: string, fn: () => Promise<FoldersView | null>, done?: string) => {
    setBusy(id);
    try {
      const v = await fn();
      if (v) {
        f.setData(v);
        if (done) toast(done, { tone: 'ok' });
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const add = () =>
    run('add', async () => {
      const r = await shareFolder(words, canPickFolder ? undefined : typed);
      if (!r) return null;
      setTyped('');
      toast(t(`Sullam can now read "${r.folder?.name}". Ask about the files in it.`, `يستطيع سُلّم الآن قراءة «${r.folder?.name}». اسأل عن الملفات فيه.`), { tone: 'ok' });
      return r.view;
    });
  if (f.error && !f.data) return <ErrorNote error={f.error} onRetry={() => f.reload()} />;
  const d = f.data;
  return (
    <section className="card">
      <CardHead
        icon="folder-open"
        tone={d?.folders.length ? 'info' : undefined}
        title={t('Folders on this computer', 'المجلدات على هذا الجهاز')}
        sub={t(
          'Sullam lists, finds and reads the files in folders you share (PDF, Word, Excel, slides, images, recordings and text), and saves or moves files there only when you approve each change. Folders that hold keys or passwords, system folders and Sullam’s own data are never opened.',
          'يستعرض سُلّم الملفات في المجلدات التي تشاركها ويبحث فيها ويقرؤها (PDF وWord وExcel والعروض والصور والتسجيلات والنصوص)، ولا يحفظ ملفات فيها أو ينقلها إلا بعد موافقتك على كل تغيير. لا تُفتح أبدًا المجلدات التي تحوي مفاتيح أو كلمات مرور، ولا مجلدات النظام، ولا بيانات سُلّم نفسه.',
        )}
      />
      <div className="card-body col gap-12">
        {!d ? (
          <Loading />
        ) : !d.available ? (
          <p className="small muted">{t('Folders can be shared in the Sullam desktop app, where Sullam runs on your own computer.', 'يمكن مشاركة المجلدات في تطبيق سُلّم لسطح المكتب، حيث يعمل سُلّم على جهازك.')}</p>
        ) : (
          <>
            {d.folders.length ? (
              <ul className="fold-list">
                {d.folders.map((g) => (
                  <li key={g.id} className="fold-row">
                    <Icon name="folder" size={18} />
                    <div className="col grow">
                      <b dir="auto">{g.name}</b>
                      <span className="tiny muted fold-path" dir="ltr" title={g.path}>
                        {g.path}
                      </span>
                    </div>
                    <span className="tiny muted fold-mode">{g.canWrite ? t('Can change files, with your approval', 'يغيّر الملفات بموافقتك') : t('Read only', 'قراءة فقط')}</span>
                    <Switch
                      on={g.canWrite}
                      disabled={!!busy}
                      label={t('May save and move files here (asks you each time)', 'يجوز له حفظ الملفات ونقلها هنا (يسألك في كل مرة)')}
                      onChange={(on) => void run(g.id, () => api<FoldersView>(`folders/${g.id}`, { method: 'PATCH', body: { canWrite: on } }), on ? t(`Sullam may change files in "${g.name}" when you approve.`, `يجوز لسُلّم تغيير الملفات في «${g.name}» بعد موافقتك.`) : t(`"${g.name}" is read-only for Sullam.`, `«${g.name}» للقراءة فقط لسُلّم.`))}
                    />
                    {canReveal && (
                      <button type="button" className="btn ghost sm icon-only" onClick={() => reveal(g.path)} aria-label={t('Show in Finder', 'إظهار في Finder')} title={t('Show in Finder', 'إظهار في Finder')}>
                        <Icon name="folder-search" size={14} />
                      </button>
                    )}
                    <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => void run(g.id, () => api<FoldersView>(`folders/${g.id}`, { method: 'DELETE' }), t(`Stopped sharing "${g.name}". Its files are unchanged.`, `أُوقفت مشاركة «${g.name}». ملفاته لم تتغير.`))}>
                      {busy === g.id ? <Spinner /> : null}
                      {t('Stop sharing', 'إيقاف المشاركة')}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small muted">{t('No folder shared yet. Share one, then ask things like "what changed in my reports folder this week?"', 'لم تُشارَك أي مجلدات بعد. شارك مجلدًا، ثم اسأل مثلًا: «ما الذي تغيّر في مجلد التقارير هذا الأسبوع؟»')}</p>
            )}
            <div className="row gap-8 wrap">
              {!canPickFolder && (
                <input className="input grow" dir="ltr" value={typed} placeholder={t('Full path, e.g. /Users/you/Documents', 'المسار الكامل، مثل /Users/you/Documents')} aria-label={t('Folder path', 'مسار المجلد')} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed.trim() && add()} />
              )}
              <button type="button" className="btn" disabled={!!busy || (!canPickFolder && !typed.trim())} onClick={add}>
                {busy === 'add' ? <Spinner /> : <Icon name="folder-plus" />}
                {t('Add a folder', 'إضافة مجلد')}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function WebCard({ d, onChange }: { d: WebView; onChange: (d: WebView) => void }) {
  const { t, tx, num } = useI18n();
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<TestOut | 'running' | null>(null);
  const put = async (body: any, done?: string) => {
    setBusy(true);
    try {
      onChange(await api<WebView>('web', { method: 'PUT', body }));
      if (done) toast(done, { tone: 'ok' });
      setTest(null);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const runTest = async () => {
    setTest('running');
    try {
      setTest(await api<TestOut>('web/test', { method: 'POST', body: {} }));
    } catch (e) {
      setTest({ ok: false, ms: 0, tried: [], error: errorText(e) });
    }
  };

  return (
    <section className="card">
      <CardHead
        icon="globe"
        tone={d.enabled ? 'info' : undefined}
        title={t('Search the web and read pages', 'البحث في الويب وقراءة الصفحات')}
        sub={t(
          'Sullam searches the web for news, prices and anything outside your own files, opens the best pages and cites them. Only the search words and page addresses leave this computer, never the conversation. It does not go to the web from a conversation that holds confidential material.',
          'يبحث سُلّم في الويب عن الأخبار والأسعار وكل ما هو خارج ملفاتك، ويفتح أفضل الصفحات ويستشهد بها. لا يغادر هذا الجهاز إلا كلمات البحث وعناوين الصفحات، لا المحادثة نفسها. ولا يذهب إلى الويب من محادثة فيها مواد سرية.',
        )}
        extra={<Switch on={d.enabled} disabled={!d.canEdit || busy} onChange={(on) => void put({ enabled: on }, on ? t('Web search is on.', 'البحث في الويب مفعّل.') : t('Web search is off.', 'البحث في الويب متوقف.'))} label={t('Web search', 'البحث في الويب')} />}
      />
      {d.enabled && (
        <div className="card-body col gap-12">
          <div className="field">
            <span className="label">{t('Searches with, in this order', 'يبحث عبر، بهذا الترتيب')}</span>
            {d.engines.length ? (
              <ol className="web-engines">
                {d.engines.map((e) => (
                  <li key={e.id}>
                    <Icon name={e.kind === 'key' ? 'key-round' : 'cpu'} size={14} />
                    <span dir="auto">{upper(tx(e.label))}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="read-status bad">
                <span className="dot danger" />
                <span>
                  {t('Nothing can search yet. Connect a model that can search, by key or with the AI app signed in on this computer, or add a search key below.', 'لا شيء يستطيع البحث بعد. اربط نموذجًا يمكنه البحث، بمفتاح أو بتطبيق الذكاء الاصطناعي المسجّل دخوله على هذا الجهاز، أو أضف مفتاح بحث أدناه.')}{' '}
                  <Link to="/settings/me">{t('Connect your AI account', 'اربط حسابك للذكاء الاصطناعي')}</Link>
                </span>
              </div>
            )}
            <span className="hint">{t('If one does not answer, the next one is tried.', 'إن لم يُجب أحدها، يُجرَّب التالي.')}</span>
          </div>

          <div className="row gap-8 wrap">
            <button className="btn" onClick={runTest} disabled={test === 'running' || !d.engines.length}>
              {test === 'running' ? <Spinner /> : <Icon name="flask-conical" />}
              {test === 'running' ? t('Searching… (up to a minute with an AI app)', 'جارٍ البحث… (حتى دقيقة مع تطبيق ذكاء اصطناعي)') : t('Try a search', 'جرّب بحثًا')}
            </button>
          </div>
          {test && test !== 'running' && (
            <div className={cx('read-status', test.ok ? 'ok' : 'bad')} role="status">
              <span className={cx('dot', test.ok ? 'ok' : 'danger')} />
              <div className="col gap-4 grow">
                <span>
                  {test.ok && test.engine
                    ? t(`Worked in ${num(Math.round(test.ms / 100) / 10)} s with ${test.engine.en}.`, `نجح خلال ${num(Math.round(test.ms / 100) / 10)} ث عبر ${test.engine.ar}.`)
                    : test.error || t('The search found nothing.', 'لم يجد البحث شيئًا.')}
                </span>
                {test.hits?.map((h) => (
                  <a key={h.url} className="tiny web-hit" href={h.url} target="_blank" rel="noopener noreferrer" dir="auto">
                    {h.title}
                  </a>
                ))}
                {!!test.tried.length && <span className="tiny muted">{t(`Tried first: ${test.tried.join('; ')}`, `جُرّب أولًا: ${test.tried.join('؛ ')}`)}</span>}
              </div>
            </div>
          )}

          <div className="row gap-12">
            <div className="field grow">
              <span className="label">{t('Search words only from what people type', 'كلمات البحث مما يكتبه الناس فقط')}</span>
              <span className="hint">
                {t(
                  'A search Sullam writes itself waits for the person’s OK. The search before answering, with the words of their own question, goes as before.',
                  'ينتظر البحثُ الذي يكتبه سُلّم بنفسه موافقةَ الشخص. أما البحث قبل الإجابة، بكلمات سؤاله نفسه، فيمضي كما كان.',
                )}
              </span>
            </div>
            <Switch
              on={d.typedOnly}
              disabled={!d.canEdit || busy}
              label={t('Search words only from what people type', 'كلمات البحث مما يكتبه الناس فقط')}
              onChange={(on) => void put({ typedOnly: on }, on ? t('Search words now come only from what people type.', 'صارت كلمات البحث مما يكتبه الناس فقط.') : t('Sullam may write its own search words again.', 'يجوز لسُلّم أن يكتب كلمات البحث بنفسه من جديد.'))}
            />
          </div>

          <KeyBlock d={d} busy={busy} put={put} />
        </div>
      )}
    </section>
  );
}

function KeyBlock({ d, busy, put }: { d: WebView; busy: boolean; put: (body: any, done?: string) => Promise<boolean> }) {
  const { t, tx } = useI18n();
  const [provider, setProvider] = useState<Provider>(d.key?.provider || 'brave');
  const [key, setKey] = useState('');
  const [url, setUrl] = useState(d.key?.baseUrl || '');
  const p = d.providers.find((x) => x.id === provider)!;
  const savedHere = d.key?.provider === provider;
  if (!d.canEdit)
    return d.key ? (
      <p className="small muted">{t(`Search key: ${d.providers.find((x) => x.id === d.key!.provider)?.label.en}, set by an administrator.`, `مفتاح البحث: ${d.providers.find((x) => x.id === d.key!.provider)?.label.ar}، أعدّه مسؤول.`)}</p>
    ) : null;
  const ready = p.needsUrl ? /^https?:\/\/\S+$/.test(url.trim()) : !!key.trim() || savedHere;
  const save = async () => {
    if (await put({ key: { provider, ...(key.trim() ? { key: key.trim() } : {}), ...(p.needsUrl ? { baseUrl: url.trim() } : {}) } }, t('Search key saved.', 'حُفظ مفتاح البحث.'))) setKey('');
  };
  return (
    <div className="web-key col gap-8">
      <div className="set-txt">
        <b>{t('Search key', 'مفتاح البحث')}</b>
        <span>{t('Only needed when no connected model can search, or to search without using a model. The key is stored sealed on this computer.', 'لا يلزم إلا إذا لم يكن هناك نموذج مرتبط يستطيع البحث، أو للبحث دون استخدام نموذج. يُحفظ المفتاح مختومًا على هذا الجهاز.')}</span>
      </div>
      <Seg<Provider> value={provider} onChange={setProvider} options={d.providers.map((x) => ({ id: x.id, label: tx(x.label) }))} />
      {p.needsUrl ? (
        <label className="field">
          <span className="label">{t('Server address', 'عنوان الخادم')}</span>
          <input className="input" dir="ltr" value={url} placeholder="https://search.example.org" onChange={(e) => setUrl(e.target.value)} />
          <span className="hint">{t('A SearXNG server your organisation runs, with JSON answers switched on.', 'خادم SearXNG تشغّله جهتك، مع تفعيل إجابات JSON.')}</span>
        </label>
      ) : (
        <label className="field">
          <span className="label">{t(`${p.label.en} key`, `مفتاح ${p.label.ar}`)}</span>
          <input className="input" type="password" dir="ltr" autoComplete="off" value={key} placeholder={savedHere && d.key?.hint ? t(`Saved: ${d.key.hint}`, `محفوظ: ${d.key.hint}`) : t('Paste the key', 'الصق المفتاح')} onChange={(e) => setKey(e.target.value)} />
        </label>
      )}
      <div className="row gap-8 wrap">
        <button className="btn primary" onClick={save} disabled={busy || !ready || (savedHere && !key.trim() && !p.needsUrl)}>
          {busy && <Spinner />}
          {t('Save key', 'حفظ المفتاح')}
        </button>
        {d.key && (
          <button className="btn ghost" disabled={busy} onClick={() => void put({ key: null }, t('Search key removed.', 'أُزيل مفتاح البحث.'))}>
            {t('Remove key', 'إزالة المفتاح')}
          </button>
        )}
      </div>
      {d.key && (
        <div className="field">
          <span className="label">{t('Try first', 'جرّب أولًا')}</span>
          <Seg<'auto' | 'model'>
            value={d.engine === 'model' ? 'model' : 'auto'}
            onChange={(engine) => void put({ engine })}
            options={[
              { id: 'auto', label: t('The search key (fastest)', 'مفتاح البحث (الأسرع)'), icon: 'key-round' },
              { id: 'model', label: t('A model that can search', 'نموذج يستطيع البحث'), icon: 'cpu' },
            ]}
          />
        </div>
      )}
    </div>
  );
}
