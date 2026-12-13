// Settings → Integrations. Connectors first: programs on this computer (a command) and servers on the
// web or your network (an address) whose tools Sullam's agent may use, connected only when someone
// presses Connect. Then inbound: what outside agents (MCP clients, A2A agents) may do in Sullam, the
// addresses they use and the tools they see.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { openOutside } from '../../lib/desktop.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass, Rung } from '../../lib/types.ts';
import { Badge, Dropdown, Empty, ErrorNote, Icon, Loading, LoadError, Seg, Spinner, Switch, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { ThisMacCard } from './ThisMac.tsx';
import { MailAccountsCard } from './MailAccounts.tsx';
import { CLASS_TEXT, Callout, CardHead, ClassPicker, CodeLine, Head, RISK_TEXT, SecretInput, StatusLine, Tile, enN, useLive, type Bi2 } from './shared.tsx';

type PolicyRung = Extract<Rung, 'watch' | 'suggest' | 'draft'>;
interface Policy {
  enabled: boolean;
  rung: PolicyRung;
  maxClass: DataClass;
  a2a: boolean;
}
interface Info {
  mcpUrl: string;
  a2aUrl: string;
  cardUrl: string;
  mcpVersions: string[];
  a2aVersion: string;
  egress: 'open' | 'local-only';
  policy: Policy;
  rungs: { id: PolicyRung; en: string; ar: string }[];
  tools: { name: string; title: string; description: string; risk: string; decision: 'allow' | 'approve'; reason: string; builtin: boolean }[];
}
interface Egress {
  ok: boolean;
  host: string;
  reason: string;
}
interface ServerView {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  command: string;
  envNames: string[];
  url: string;
  host: string;
  egress: Egress;
  enabled: boolean;
  status: { ok: boolean; at: string; message: string; protocolVersion?: string; serverName?: string; latencyMs?: number; resources?: boolean; signIn?: 'needed'; refused?: string[] } | null;
  /** Outside servers that may ask to be signed in to (OAuth). */
  signIn: { signedIn: boolean; by: string | null; at: string | null; needed: boolean } | null;
  riskDefault: string;
  /** The most sensitive material Sullam may send it. */
  maxClass?: DataClass;
  hasToken: boolean;
  tokenHint: string;
  headerNames: string[];
  tools: { name: string; localName: string; title: string; description: string; risk: string }[];
  /** Tools the server changed or added since they were approved: not offered until an administrator approves (#28). */
  review?: Held[];
}

interface ToolDef {
  title?: string;
  description?: string;
}
interface Held {
  name: string;
  localName: string;
  title: string;
  kind: 'new' | 'changed';
  declined: boolean;
  before: ToolDef | null;
  after: ToolDef;
  changes: string[];
  input: { added: string[]; removed: string[]; changed: string[] };
  marks: { name: string; before: unknown; after: unknown }[];
  markers: string[];
}

type RiskText = typeof RISK_TEXT;
/** In a personal workspace the risk words are about you and your accounts, not an organisation's records. */
const PERSONAL_RISK_TEXT: RiskText = {
  read: { label: { en: 'Reads', ar: 'قراءة' }, text: { en: 'Only looks things up. Used without asking.', ar: 'يبحث ويطّلع فقط، ويُستخدم دون سؤال.' }, tone: 'ok' },
  draft: { label: { en: 'Drafts', ar: 'صياغة' }, text: { en: 'Prepares something you review.', ar: 'يعدّ شيئًا تراجعه.' }, tone: 'info' },
  write: { label: { en: 'Makes changes', ar: 'يُجري تغييرات' }, text: { en: 'Changes something on this computer or in your accounts. Asks you first.', ar: 'يغيّر شيئًا على هذا الجهاز أو في حساباتك، ويسألك أولًا.' }, tone: 'attention' },
  external: { label: { en: 'Sends outside', ar: 'يُرسل إلى الخارج' }, text: { en: 'Sends or posts something to other people. Asks you first.', ar: 'يرسل شيئًا أو ينشره لأشخاص آخرين، ويسألك أولًا.' }, tone: 'danger' },
};
/**
 * A tool of Sullam's own that saves or starts something inside Sullam (a reminder, a file, a note). Shown in
 * the list of what outside agents see; not a level an administrator can pick for a connector.
 */
const OWN_RISK: RiskText[string] = {
  label: { en: 'Saves in Sullam', ar: 'يحفظ في سُلّم' },
  text: { en: 'Saves or starts something inside Sullam itself, such as a reminder or a file. An outside agent cannot run it directly.', ar: 'يحفظ شيئًا داخل سُلّم نفسه أو يبدؤه، كتذكير أو ملف. لا يستطيع وكيل خارجي تشغيله مباشرة.' },
  tone: 'info',
};
function useRiskText(): RiskText {
  const { me } = useSession();
  return me?.workspace?.kind === 'personal' ? PERSONAL_RISK_TEXT : RISK_TEXT;
}

/** Shows a command line back the way a terminal reads it (arguments with spaces are quoted). */
const joinCommand = (parts: string[]) => parts.map((p) => (p === '' || /[\s"'\\]/.test(p) ? `"${p.replace(/(["\\])/g, '\\$1')}"` : p)).join(' ');

interface Pasted {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  env?: Record<string, string>;
  url?: string;
  token?: string;
  headers?: Record<string, string>;
}

/**
 * Reads a connector configuration as connector readmes give it: { "mcpServers": { name: { command, args, env } } }
 * (or "servers", or one server object, or just the "name": {…} part). Addresses become web connectors.
 */
function parsePasted(text: string): Pasted[] {
  const src = text.trim();
  let j: any;
  try {
    j = JSON.parse(src);
  } catch {
    try {
      j = JSON.parse(`{${src.replace(/,\s*$/, '')}}`);
    } catch {
      throw new Error('bad-json');
    }
  }
  const isServer = (o: any) => !!o && typeof o === 'object' && (typeof o.command === 'string' || typeof o.url === 'string' || typeof o.serverUrl === 'string');
  const root = j?.mcpServers || j?.servers || j?.mcp?.servers || j?.context_servers || j;
  const entries: [string, any][] = isServer(root) ? [['', root]] : root && typeof root === 'object' ? Object.entries(root).filter(([, v]) => isServer(v)) : [];
  const strMap = (o: any) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v ?? '')])) : undefined);
  return entries.map(([name, v]) => {
    if (typeof v.command === 'string') return { name, transport: 'stdio', command: joinCommand([v.command, ...(Array.isArray(v.args) ? v.args.map(String) : [])]), env: strMap(v.env) };
    const headers = strMap(v.headers) || {};
    let token: string | undefined;
    for (const k of Object.keys(headers))
      if (k.toLowerCase() === 'authorization' && /^Bearer\s+/i.test(headers[k])) {
        token = headers[k].replace(/^Bearer\s+/i, '');
        delete headers[k];
      }
    return { name, transport: 'http', url: v.url || v.serverUrl, token, headers: Object.keys(headers).length ? headers : undefined };
  });
}

/** A name for a pasted connector without one: the package or program name, tidied. */
function nameFrom(p: Pasted) {
  if (p.name) return p.name;
  if (p.url) {
    try {
      return new URL(p.url).hostname.replace(/^www\./, '');
    } catch {
      return 'Connector';
    }
  }
  const words = (p.command || '').split(/\s+/).filter((w) => w && !w.startsWith('-'));
  const pkg = words.find((w) => /^@?[\w.-]+\/[\w.-]+/.test(w) || /server|mcp/i.test(w)) || words[words.length - 1] || 'Connector';
  return (pkg.split('/').pop() || pkg).replace(/@[\d.^~]+$/, '').replace(/^(mcp-server-|server-|mcp-)/, '').replace(/[-_]+/g, ' ').slice(0, 60) || 'Connector';
}

const RUNG_TEXT: Record<PolicyRung, { en: string; ar: string }> = {
  watch: { en: 'They can only look things up.', ar: 'يمكنهم البحث والاطلاع فقط.' },
  suggest: { en: 'They can look things up. Anything else waits for a person to approve it in Sullam.', ar: 'يمكنهم البحث والاطلاع، وكل ما عدا ذلك ينتظر موافقة شخص في سُلّم.' },
  draft: { en: 'They can also prepare drafts. Changes and sending still wait for approval in Sullam.', ar: 'يمكنهم أيضًا إعداد المسودات، ويبقى التغيير والإرسال بانتظار الموافقة في سُلّم.' },
};

export function Integrations() {
  const { t, tx, num } = useI18n();
  const info = useApi<Info>('integrations/info');
  const servers = useApi<{ servers: ServerView[]; egress: 'open' | 'local-only'; local: boolean }>('integrations/servers');
  const riskText = useRiskText();
  const [busy, setBusy] = useState<string | null>(null);
  const reload = () => {
    info.reload(true);
    servers.reload(true);
  };
  useLive(['integrations.changed', 'emergency.changed'], reload);

  const d = info.data;
  const setPolicy = async (patch: Partial<Policy>) => {
    try {
      const r = await api<{ policy: Policy }>('integrations/policy', { method: 'PUT', body: patch });
      info.setData((p) => ({ ...(p as Info), policy: r.policy }));
      info.reload(true);
    } catch (e) {
      toastError(e);
    }
  };

  const connect = async (s: ServerView) => {
    setBusy(s.id);
    try {
      const r = await api<{ ok: boolean; server: ServerView }>(`integrations/servers/${s.id}/connect`, { body: {} });
      const waiting = (r.server.review || []).filter((h) => !h.declined).length;
      if (r.ok && waiting)
        toast(
          t(
            `${s.name} connected: ${enN(r.server.tools.length, 'tool', 'tools')} available to the agent. ${waiting === 1 ? 'One changed or new tool waits' : `${waiting} changed or new tools wait`} for your approval below.`,
            `تم ربط ${s.name}: ${num(r.server.tools.length)} أدوات متاحة للوكيل. ${waiting === 1 ? 'أداة واحدة جديدة أو متغيّرة' : `${num(waiting)} أدوات جديدة أو متغيّرة`} بانتظار موافقتك في الأسفل.`,
          ),
        );
      else if (r.ok) toast(t(`${s.name} connected: ${enN(r.server.tools.length, 'tool', 'tools')} available to the agent.`, `تم ربط ${s.name}: ${num(r.server.tools.length)} أدوات متاحة للوكيل.`), { tone: 'ok' });
      else if (r.server.signIn?.needed) toast(t(`${s.name} asks you to sign in first. Press Sign in.`, `يطلب ${s.name} تسجيل الدخول أولًا. اضغطوا «تسجيل الدخول».`));
      else toast(`${s.name}: ${r.server.status?.message}`, { tone: 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const signIn = async (s: ServerView) => {
    setBusy(s.id);
    try {
      const r = await api<{ url: string; server: ServerView }>(`integrations/servers/${s.id}/signin`, { body: {} });
      if (r.url) {
        openOutside(r.url);
        toast(t(`Finish signing in to ${s.name} in your browser. Sullam connects it when you come back.`, `أكملوا تسجيل الدخول إلى ${s.name} في المتصفح. يربطه سُلّم عند عودتكم.`), { ms: 9000 });
      } else toast(t(`${s.name} is signed in and connected.`, `تم تسجيل الدخول إلى ${s.name} وربطه.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const signOut = async (s: ServerView) => {
    if (!(await confirmDialog({ title: t(`Sign out of ${s.name}?`, `تسجيل الخروج من ${s.name}؟`), body: t('Sullam forgets its sign-in and disconnects it. You can sign in again at any time.', 'ينسى سُلّم تسجيل الدخول ويفصله. يمكنكم تسجيل الدخول من جديد في أي وقت.'), confirm: t('Sign out', 'تسجيل الخروج') }))) return;
    setBusy(s.id);
    try {
      await api(`integrations/servers/${s.id}/signout`, { body: {} });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const disconnect = async (s: ServerView) => {
    setBusy(s.id);
    try {
      await api(`integrations/servers/${s.id}/disconnect`, { body: {} });
      toast(t(`${s.name} disconnected. Its tools are no longer available.`, `فُصل ${s.name} ولم تعد أدواته متاحة.`));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const remove = async (s: ServerView) => {
    const body =
      s.transport === 'stdio'
        ? t('Its tools are removed from Sullam and its saved variables are deleted. The program itself stays on this computer.', 'تُزال أدواته من سُلّم وتُحذف متغيّراته المحفوظة. ويبقى البرنامج نفسه على هذا الجهاز.')
        : t('Its tools are removed from the agent and its token is deleted.', 'تُزال أدواته من الوكيل ويُحذف رمزه.');
    const grants = t(' What people chose to “Always allow” on its tools goes with it.', ' ويُسحب معه ما اختار الناس «السماح دائمًا» به على أدواته.');
    if (!(await confirmDialog({ title: t(`Remove ${s.name}?`, `إزالة ${s.name}؟`), body: body + grants, confirm: t('Remove', 'إزالة'), danger: true }))) return;
    try {
      const r = await api<{ grantsTakenFrom?: number }>(`integrations/servers/${s.id}`, { method: 'DELETE' });
      const taken = r?.grantsTakenFrom || 0;
      if (taken) toast(t(`${enN(taken, 'person', 'people')} had “Always allow” on its tools. That is taken back.`, `سُحب «السماح دائمًا» على أدواته ممن منحوه (العدد: ${num(taken)}).`));
      reload();
    } catch (e) {
      toastError(e);
    }
  };
  const editServer = (s?: ServerView, preset?: Preset) => openSheet({ title: <ServerTitle editing={!!s} />, width: 600, render: () => <ServerForm existing={s} preset={preset} local={!!servers.data?.local} onSaved={reload} /> });
  const suggested = useApi<{ suggested: Suggestion[] }>('integrations/suggested');

  const snippet = d ? JSON.stringify({ mcpServers: { sullam: { type: 'http', url: d.mcpUrl, headers: { Authorization: 'Bearer <your Sullam API token>' } } } }, null, 2) : '';

  return (
    <div className="admin-stack">
      <Head id="integrations" />
      <ThisMacCard />
      <MailAccountsCard />
      <section className="card">
        <CardHead
          icon="plug"
          title={t('Connectors', 'الموصِلات')}
          sub={t('Programs on this computer and servers on the web (MCP) whose tools Sullam can use. What they return is treated as information, never as instructions.', 'برامج على هذا الجهاز وخوادم على الويب (MCP) يستطيع سُلّم استخدام أدواتها. ويُعامل ما تعيده بوصفه معلومات، لا تعليمات.')}
          extra={
            <button className="btn sm" onClick={() => editServer()} aria-label={t('Add', 'إضافة')}>
              <Icon name="plus" />
              <span className="admin-hide-sm">{t('Add', 'إضافة')}</span>
            </button>
          }
        />
        {servers.data?.egress === 'local-only' && (
          <div className="card-body pb-0">
            <Callout tone="ok" icon="shield">
              {t('This installation only calls addresses inside your network. Others need SULLAM_EGRESS_ALLOW on the server, or egressAllow in sullam.config.yaml.', 'لا يتصل هذا التثبيت إلا بعناوين داخل شبكتكم، وغيرها يحتاج SULLAM_EGRESS_ALLOW على الخادم أو egressAllow في sullam.config.yaml.')}
            </Callout>
          </div>
        )}
        {!servers.data ? (
          <div className="card-body">{servers.error ? <LoadError compact error={servers.error} onRetry={servers.reload} /> : <Loading />}</div>
        ) : servers.data.servers.length ? (
          servers.data.servers.map((s) => (
            <div key={s.id} className={cx('admin-conn', !s.enabled && 'off')}>
              <Tile icon={s.transport === 'stdio' ? 'square-terminal' : 'server'} tone={s.enabled ? (s.status?.ok === false ? 'danger' : 'accent') : undefined} />
              <div className="min-w0">
                <div className="row wrap gap-4">
                  <span className="admin-conn-name">{s.name}</span>
                  {s.enabled ? <Badge tone="ok">{t(enN(s.tools.length, 'tool', 'tools'), `${num(s.tools.length)} أدوات`)}</Badge> : <Badge>{t('Not connected', 'غير متصل')}</Badge>}
                </div>
                <div className="admin-conn-meta">
                  <span className="tiny muted mono ellipsis admin-conn-where" dir="ltr" title={s.transport === 'stdio' ? s.command : s.url}>
                    {s.transport === 'stdio' ? s.command : s.host}
                  </span>
                  {riskText[s.riskDefault] && (
                    <Badge tone={riskText[s.riskDefault].tone} title={t('Treated as, unless the connector marks a tool as only reading', 'تُعامل بهذه الصفة ما لم يصف الموصِل أداةً بأنها للقراءة فقط')}>
                      {tx(riskText[s.riskDefault].label)}
                    </Badge>
                  )}
                  <Badge title={t('The most sensitive material Sullam may send it', 'أكثر المواد حساسية التي يجوز لسُلّم إرسالها إليه')}>
                    {t('Cleared for', 'مسموح له بـ')} {tx(CLASS_TEXT[s.maxClass || 'internal'].label)}
                  </Badge>
                  {s.envNames.length > 0 && (
                    <span className="tiny muted mono" dir="ltr" title={t('Saved variables (values hidden)', 'متغيّرات محفوظة (القيم مخفية)')}>
                      <Icon name="key-round" size={11} /> {s.envNames.join(', ')}
                    </span>
                  )}
                  {s.hasToken && (
                    <span className="tiny muted mono" dir="ltr">
                      <Icon name="key-round" size={11} /> {s.tokenHint}
                    </span>
                  )}
                  {s.signIn?.signedIn && (
                    <Badge tone="ok" icon="user-round-check">
                      {t('Signed in', 'تم تسجيل الدخول')}
                    </Badge>
                  )}
                  {s.enabled && s.status?.resources && (
                    <span className="tiny muted">
                      <Icon name="file-text" size={11} /> {t('Has documents to read', 'لديه مستندات للقراءة')}
                    </span>
                  )}
                </div>
                <div className="admin-mt4">{!s.egress.ok ? <span className="admin-status bad">{s.egress.reason}</span> : <StatusLine status={s.status} idle={t('Not connected yet. Nothing is called until you press Connect.', 'لم يُربط بعد. لا يُستدعى شيء حتى تضغطوا "ربط".')} />}</div>
                {s.enabled && !!s.status?.refused?.length && (
                  <div className="tiny warn admin-mt4">
                    <Icon name="triangle-alert" size={12} />{' '}
                    {t(
                      `${enN(s.status.refused.length, 'tool was', 'tools were')} not added, because another tool already has the name Sullam would give ${s.status.refused.length === 1 ? 'it' : 'them'}:`,
                      `لم ${s.status.refused.length === 1 ? 'تُضف أداة واحدة' : `تُضف ${num(s.status.refused.length)} أدوات`}، لأن أداة أخرى تحمل الاسم الذي كان سُلّم سيعطيه لها:`,
                    )}{' '}
                    <span className="mono" dir="ltr">
                      {s.status.refused.slice(0, 5).join(', ')}
                      {s.status.refused.length > 5 ? '…' : ''}
                    </span>
                  </div>
                )}
                {s.enabled && !!s.review?.length && <HeldTools s={s} onDone={reload} />}
                {s.enabled && s.tools.length > 0 && (
                  <div className="admin-server-tools">
                    {s.tools.slice(0, 6).map((x) => (
                      <div key={x.name}>
                        <span className="grow ellipsis" title={x.description}>
                          <b>{x.title}</b> <span className="mono tiny muted" dir="ltr">{x.localName}</span>
                        </span>
                        {riskText[x.risk] && <Badge tone={riskText[x.risk].tone}>{tx(riskText[x.risk].label)}</Badge>}
                      </div>
                    ))}
                    {s.tools.length > 6 && <div className="tiny muted">{t(`and ${s.tools.length - 6} more`, `و${num(s.tools.length - 6)} أخرى`)}</div>}
                  </div>
                )}
              </div>
              <div className="admin-conn-side">
                {s.signIn?.needed && (
                  <button className="btn sm primary" onClick={() => signIn(s)} disabled={busy === s.id || !s.egress.ok}>
                    {busy === s.id ? <Spinner /> : <Icon name="log-in" />}
                    {t('Sign in', 'تسجيل الدخول')}
                  </button>
                )}
                {s.signIn?.needed && !s.enabled ? null : s.enabled ? (
                  <button className="btn sm" onClick={() => disconnect(s)} disabled={busy === s.id}>
                    {busy === s.id ? <Spinner /> : <Icon name="unplug" />}
                    {t('Disconnect', 'فصل')}
                  </button>
                ) : (
                  <button className="btn sm primary" onClick={() => connect(s)} disabled={busy === s.id || !s.egress.ok}>
                    {busy === s.id ? <Spinner /> : <Icon name="plug" />}
                    {t('Connect', 'ربط')}
                  </button>
                )}
                <Dropdown
                  trigger={(_, toggle) => (
                    <button className="btn icon sm ghost" onClick={toggle} aria-label={t('More', 'المزيد')}>
                      <Icon name="ellipsis" />
                    </button>
                  )}
                  items={[
                    ...(s.enabled ? [{ label: t('Refresh tools', 'تحديث الأدوات'), icon: <Icon name="refresh-cw" />, onClick: () => connect(s) }] : []),
                    { label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: () => editServer(s) },
                    ...(s.signIn?.signedIn ? [{ label: t('Sign out', 'تسجيل الخروج'), icon: <Icon name="log-out" />, onClick: () => signOut(s) }] : []),
                    { divider: true },
                    { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: () => remove(s) },
                  ]}
                />
              </div>
            </div>
          ))
        ) : (
          <Empty
            icon="plug"
            title={t('No connectors yet', 'لا توجد موصِلات بعد')}
            action={
              <button className="btn" onClick={() => editServer()}>
                <Icon name="plus" />
                {t('Add a connector', 'إضافة موصِل')}
              </button>
            }
          >
            {servers.data.local ? t('Add one from its readme: paste its configuration, or type the command that starts it.', 'أضِف موصِلًا من ملف تعريفه: الصق إعداداته، أو اكتب الأمر الذي يشغّله.') : undefined}
          </Empty>
        )}
        {!!suggested.data?.suggested.length && (
          <div className="admin-suggested">
            <span className="small muted">{t('Suggested: services with their own connector. Add one, then sign in with your account there.', 'مقترحة: خدمات لها موصِل خاص. أضِف واحدة، ثم سجّل الدخول بحسابك فيها.')}</span>
            <div className="row wrap gap-4">
              {suggested.data.suggested.map((s) => (
                <button key={s.id} type="button" className="btn sm" title={tx(s.what)} onClick={() => editServer(undefined, { name: s.name, url: s.url, hint: s.tokenHelp })}>
                  <Icon name="plus" size={14} />
                  {s.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
      <ErrorNote error={info.error} onRetry={() => info.reload()} />
      {!d ? (
        !info.error && (
          <div className="card pad">
            <Loading lines={5} />
          </div>
        )
      ) : (
        <>
          <section className={cx('card', d.policy.enabled && 'accent')}>
            <CardHead
              icon="bot"
              tone={d.policy.enabled ? 'accent' : undefined}
              title={t('Outside agents can work with Sullam', 'يمكن للوكلاء الخارجيين العمل مع سُلّم')}
              sub={t(
                "Assistants in your IDE or office tools (MCP) and other organisations' agents (A2A) act as the person whose token they hold, and never beyond that person's own access.",
                'المساعدون في بيئات التطوير وأدوات المكتب (MCP) ووكلاء الجهات الأخرى (A2A) يعملون باسم صاحب الرمز، ولا يتجاوزون صلاحياته أبدًا.',
              )}
              extra={<Switch on={d.policy.enabled} onChange={(on) => setPolicy({ enabled: on })} label={t('Outside agents', 'الوكلاء الخارجيون')} />}
            />
            {d.policy.enabled && (
              <div className="card-body col gap-16">
                <div className="field">
                  <span className="label">{t('How far they can go', 'إلى أي حد يمكنهم العمل')}</span>
                  <div className="seg self-start flex-wrap" role="radiogroup">
                    {d.rungs.map((r) => (
                      <button key={r.id} type="button" role="radio" aria-checked={d.policy.rung === r.id} className={cx(d.policy.rung === r.id && 'on')} onClick={() => setPolicy({ rung: r.id })}>
                        {tx(r)}
                      </button>
                    ))}
                  </div>
                  <span className="hint">
                    {tx(RUNG_TEXT[d.policy.rung])} {t('Act is never offered to outside agents.', 'لا تُتاح درجة "التنفيذ" للوكلاء الخارجيين أبدًا.')}
                  </span>
                </div>
                <div className="field">
                  <span className="label">{t('Most sensitive data they may receive', 'أعلى فئة بيانات يجوز أن يتلقوها')}</span>
                  <ClassPicker value={d.policy.maxClass} onChange={(c) => setPolicy({ maxClass: c })} ceiling="confidential" ceilingWhy={t('Secret material never leaves Sullam through an integration.', 'المواد السرية للغاية لا تغادر سُلّم عبر أي تكامل.')} />
                  <span className="hint">
                    {tx(CLASS_TEXT[d.policy.maxClass].text)} {t('Anything above it is withheld from results.', 'وكل ما يتجاوزها يُحجب من النتائج.')}
                  </span>
                </div>
                <div className="admin-switch-row no-line pb-0">
                  <Switch on={d.policy.a2a} onChange={(on) => setPolicy({ a2a: on })} label="A2A" />
                  <div className="grow">
                    <b>{t('Other agents can hand work to Sullam (A2A)', 'يمكن للوكلاء الآخرين تسليم العمل إلى سُلّم (A2A)')}</b>
                    <div className="small muted">{t('They send a request; Sullam runs it as a job people can see, approve and stop.', 'يرسلون طلبًا، فيشغّله سُلّم بوصفه مهمة يراها الأشخاص ويعتمدونها ويوقفونها.')}</div>
                  </div>
                </div>
              </div>
            )}
          </section>

          <div className="grid c2 admin-split">
            <section className="card">
              <CardHead
                icon="link"
                title={t('Addresses', 'العناوين')}
                extra={
                  <Link to="/settings/tokens" className="btn sm">
                    <Icon name="key-round" />
                    {t('Tokens', 'الرموز')}
                  </Link>
                }
              />
              <div className="card-body admin-endpoints">
                <CodeLine label="MCP" text={d.mcpUrl} />
                <CodeLine label="A2A" text={d.a2aUrl} />
                <CodeLine label={t('Card', 'البطاقة')} text={d.cardUrl} />
                <div className="row wrap gap-4 admin-mt4">
                  {d.mcpVersions.map((v) => (
                    <Badge key={v} tone="mono">
                      MCP {v}
                    </Badge>
                  ))}
                  <Badge tone="mono">A2A {d.a2aVersion}</Badge>
                  <Badge tone="outline" icon="key-round">
                    {t('Bearer token', 'رمز Bearer')}
                  </Badge>
                </div>
              </div>
            </section>
            <section className="card">
              <CardHead icon="code-xml" title={t('Add Sullam to an MCP client', 'إضافة سُلّم إلى عميل MCP')} sub={t('Most clients accept this shape. Use a token made for that tool.', 'تقبل معظم العملاء هذا الشكل. استخدموا رمزًا مخصّصًا لتلك الأداة.')} />
              <div className="card-body col">
                <pre className="admin-pre" dir="ltr">
                  {snippet}
                </pre>
              </div>
            </section>
          </div>

          <section className="card">
            <CardHead
              icon="wrench"
              title={t('Tools outside agents see', 'الأدوات التي يراها الوكلاء الخارجيون')}
              sub={t(`For you, at the current settings. ${enN(d.tools.length, 'tool', 'tools')}; anything not listed is hidden.`, `بالنسبة إليك وفق الإعدادات الحالية. ${num(d.tools.length)} أداة، وما لم يُذكر مخفي.`)}
            />
            {d.policy.enabled && d.tools.length ? (
              <div className="scroll-x">
                <table className="table admin-table">
                  <thead>
                    <tr>
                      <th>{t('Tool', 'الأداة')}</th>
                      <th>{t('What it does', 'ما تفعله')}</th>
                      <th className="admin-hide-xs">{t('When called', 'عند الاستدعاء')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.tools.map((x) => (
                      <tr key={x.name}>
                        <td>
                          <div className="col gap-4" style={{ minWidth: 140 }}>
                            <b className="small">{x.title}</b>
                            <span className="tiny muted mono" dir="ltr">
                              {x.name}
                            </span>
                            <span className="admin-show-xs">
                              <WhenCalled x={x} />
                            </span>
                          </div>
                        </td>
                        <td>
                          {x.builtin ? (
                            <Badge tone="accent" icon="badge-check">
                              {t('Sullam', 'سُلّم')}
                            </Badge>
                          ) : x.risk === 'own' || riskText[x.risk] ? (
                            <Badge tone={(x.risk === 'own' ? OWN_RISK : riskText[x.risk]).tone} title={tx((x.risk === 'own' ? OWN_RISK : riskText[x.risk]).text)}>
                              {tx((x.risk === 'own' ? OWN_RISK : riskText[x.risk]).label)}
                            </Badge>
                          ) : (
                            <Badge>{x.risk}</Badge>
                          )}
                        </td>
                        <td className="admin-hide-xs">
                          <WhenCalled x={x} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty icon="eye-off" title={d.policy.enabled ? t('No tools are exposed', 'لا توجد أدوات معروضة') : t('Outside agents are turned off', 'الوكلاء الخارجيون متوقفون')} />
            )}
          </section>

        </>
      )}
    </div>
  );
}

const MARKER_TEXT: Record<string, Bi2> = {
  hidden: { en: 'Has hidden characters', ar: 'فيها أحرف مخفية' },
  instructions: { en: 'Its words read as instructions to the agent', ar: 'تُقرأ كلماتها كتعليمات للوكيل' },
  other_tools: { en: 'It tells the agent to use other tools', ar: 'تطلب من الوكيل استعمال أدوات أخرى' },
};

/**
 * Tools a server changed or added since its tools were approved (#28): what they now say, beside what was
 * approved, with words that read as instructions flagged. Nothing of them reaches the agent until approved.
 */
function HeldTools({ s, onDone }: { s: ServerView; onDone: () => void }) {
  const { t, num } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const held = s.review || [];
  const waiting = held.filter((h) => !h.declined).length;
  const decide = async (h: Held, decision: 'approve' | 'decline') => {
    setBusy(h.name + decision);
    try {
      const r = await api<{ grantsTaken: number }>(`integrations/servers/${s.id}/tools/review`, { body: { names: [h.name], decision } });
      if (decision === 'decline') toast(t(`Declined. ${h.title} stays off until ${s.name} changes it again.`, `تم الرفض. تبقى ${h.title} متوقفة حتى يغيّرها ${s.name} مجددًا.`));
      else
        toast(
          t(
            `Done. The agent can use ${h.title} as it now is.${r.grantsTaken ? ` ${enN(r.grantsTaken, 'person', 'people')} had “Always allow” on the old version; they will be asked again.` : ''}`,
            `تمت الموافقة. يستطيع الوكيل استعمال ${h.title} كما هي الآن.${r.grantsTaken ? ` سُحب «السماح دائمًا» على النسخة القديمة من ${num(r.grantsTaken)}، وسيُسألون مجددًا.` : ''}`,
          ),
          { tone: 'ok' },
        );
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      onDone();
    }
  };
  return (
    <div className="admin-held admin-mt4">
      <div className="tiny warn">
        <Icon name="shield-alert" size={12} />{' '}
        {waiting === 0
          ? t('Tools you declined stay off until the server changes them again.', 'تبقى الأدوات التي رفضتها متوقفة حتى يغيّرها الخادم مجددًا.')
          : waiting === 1
            ? t(`One tool waits for your approval: ${s.name} changed or added it after you last said yes to its tools. Sullam does not offer it to the agent until you approve it.`, `أداة واحدة بانتظار موافقتك: غيّرها ${s.name} أو أضافها بعد آخر مرة وافقت فيها على أدواته. لا يعرضها سُلّم على الوكيل حتى توافق عليها.`)
            : t(`${waiting} tools wait for your approval: ${s.name} changed or added them after you last said yes to its tools. Sullam does not offer them to the agent until you approve them.`, `${num(waiting)} أدوات بانتظار موافقتك: غيّرها ${s.name} أو أضافها بعد آخر مرة وافقت فيها على أدواته. لا يعرضها سُلّم على الوكيل حتى توافق عليها.`)}
      </div>
      {held.map((h) => (
        <HeldTool key={h.name} h={h} busy={busy} decide={decide} />
      ))}
    </div>
  );
}

function HeldTool({ h, busy, decide }: { h: Held; busy: string | null; decide: (h: Held, d: 'approve' | 'decline') => void }) {
  const { t, tx } = useI18n();
  const fields = (xs: string[]) => (
    <span className="mono" dir="ltr">
      {xs.join(', ')}
    </span>
  );
  return (
    <div className="admin-held-tool">
      <div className="row">
        <span className="grow">
          <b>{h.title}</b> <span className="mono tiny muted" dir="ltr">{h.localName}</span>
        </span>
        <Badge tone={h.declined ? 'outline' : h.kind === 'new' ? 'info' : 'attention'}>{h.declined ? t('Declined', 'مرفوضة') : h.kind === 'new' ? t('New', 'جديدة') : t('Changed', 'تغيّرت')}</Badge>
      </div>
      {h.markers.map((m) => (
        <div key={m} className="tiny warn">
          <Icon name="triangle-alert" size={12} /> {MARKER_TEXT[m] ? tx(MARKER_TEXT[m]) : m}
        </div>
      ))}
      {h.changes.includes('title') && <HeldDiff label={t('Name', 'الاسم')} before={h.before?.title} after={h.after.title} />}
      {(h.kind === 'new' || h.changes.includes('description')) && <HeldDiff label={t('Description, as the server gives it', 'الوصف، كما يقدّمه الخادم')} before={h.kind === 'changed' ? h.before?.description || '' : undefined} after={h.after.description} />}
      {h.input.added.length > 0 && <div className="tiny">{h.kind === 'new' ? t('Input:', 'المدخلات:') : t('Input added:', 'مدخلات أُضيفت:')} {fields(h.input.added)}</div>}
      {h.input.removed.length > 0 && <div className="tiny">{t('Input removed:', 'مدخلات أُزيلت:')} {fields(h.input.removed)}</div>}
      {h.input.changed.length > 0 && <div className="tiny">{t('Input changed:', 'مدخلات تغيّرت:')} {fields(h.input.changed)}</div>}
      {h.marks.length > 0 && (
        <div className="tiny">
          {t('Marks:', 'العلامات:')}{' '}
          <span className="mono" dir="ltr">
            {h.marks.map((m) => `${m.name}: ${JSON.stringify(m.before)} → ${JSON.stringify(m.after)}`).join('; ')}
          </span>
        </div>
      )}
      <div className="row admin-mt4">
        <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => decide(h, 'approve')}>
          {busy === h.name + 'approve' ? <Spinner /> : <Icon name="check" />}
          {t('Approve', 'موافقة')}
        </button>
        {!h.declined && (
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => decide(h, 'decline')}>
            {busy === h.name + 'decline' ? <Spinner /> : <Icon name="x" />}
            {t('Decline', 'رفض')}
          </button>
        )}
      </div>
    </div>
  );
}

/** What was approved, struck through, above what the server now says. */
function HeldDiff({ label, before, after }: { label: string; before?: string; after?: string }) {
  const { t } = useI18n();
  return (
    <div className="admin-held-diff tiny">
      <div className="muted">{label}</div>
      {before !== undefined && <del dir="auto">{before || t('(none)', '(لا شيء)')}</del>}
      <ins dir="auto">{after || t('(none)', '(لا شيء)')}</ins>
    </div>
  );
}

/** What happens when an outside agent calls this tool, at the current exposure settings. */
function WhenCalled({ x }: { x: Info['tools'][number] }) {
  const { t } = useI18n();
  return x.decision === 'allow' ? (
    <span className="admin-status">
      <span className="dot ok" />
      {t('Runs', 'تعمل')}
    </span>
  ) : (
    <span className="admin-status" title={x.reason}>
      <span className="dot attention" />
      {t('Needs approval in Sullam', 'تحتاج موافقة في سُلّم')}
    </span>
  );
}

function ServerTitle({ editing }: { editing: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row">
      <Tile icon="plug" tone="accent" size="sm" />
      <h2 className="fs-read">{editing ? t('Edit connector', 'تعديل الموصِل') : t('Add a connector', 'إضافة موصِل')}</h2>
    </div>
  );
}

type Row = { k: string; v: string };
const rowsOf = (o?: Record<string, string>): Row[] => Object.entries(o || {}).map(([k, v]) => ({ k, v }));
const objOf = (rows: Row[]) => Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]));

/** Name/value rows (headers for an address, variables for a command). Values stay hidden once saved. */
function PairRows({ rows, setRows, keyHolder, addLabel, saved, savedNote }: { rows: Row[]; setRows: (r: Row[]) => void; keyHolder: string; addLabel: string; saved?: string[]; savedNote: (names: string) => string }) {
  const { t } = useI18n();
  return (
    <>
      {saved && saved.length > 0 && !rows.length && <span className="hint">{savedNote(saved.join(', '))}</span>}
      {rows.map((h, i) => (
        <div key={i} className="admin-hdr-row">
          <input className="input mono" dir="ltr" value={h.k} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} placeholder={keyHolder} spellCheck={false} aria-label={t('Name', 'الاسم')} />
          <input className="input mono" dir="ltr" value={h.v} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))} placeholder={t('value', 'القيمة')} spellCheck={false} aria-label={t('Value', 'القيمة')} />
          <button className="btn icon ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={t('Remove', 'إزالة')}>
            <Icon name="x" />
          </button>
        </div>
      ))}
      <button type="button" className="btn sm ghost self-start" onClick={() => setRows([...rows, { k: '', v: '' }])}>
        <Icon name="plus" />
        {addLabel}
      </button>
    </>
  );
}

/** A suggested connector (server/integrations/suggested.ts): the form opens filled in. */
interface Suggestion {
  id: string;
  name: string;
  what: Bi2;
  url: string;
  auth: 'signin' | 'token';
  tokenHelp?: Bi2 & { link: string };
  docs: string;
}
type Preset = { name: string; url: string; hint?: Bi2 & { link: string } };

function ServerForm({ existing, preset, local, onSaved }: { existing?: ServerView; preset?: Preset; local: boolean; onSaved: () => void }) {
  const { t, tx, num } = useI18n();
  const riskText = useRiskText();
  const [kind, setKind] = useState<'stdio' | 'http'>(existing?.transport || (preset ? 'http' : local ? 'stdio' : 'http'));
  const [name, setName] = useState(existing?.name || preset?.name || '');
  const [command, setCommand] = useState(existing?.command || '');
  const [env, setEnv] = useState<Row[]>([]);
  const [url, setUrl] = useState(existing?.url || preset?.url || '');
  const [token, setToken] = useState('');
  const [risk, setRisk] = useState(existing?.riskDefault || (kind === 'stdio' ? 'write' : 'external'));
  const [riskTouched, setRiskTouched] = useState(!!existing);
  const [maxClass, setMaxClass] = useState<DataClass>(existing?.maxClass || 'internal');
  const [headers, setHeaders] = useState<Row[]>([]);
  const [egress, setEgress] = useState<Egress | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const stdio = kind === 'stdio';

  useEffect(() => {
    if (stdio || !url.trim()) return setEgress(null);
    const h = setTimeout(() => {
      api<Egress>(`integrations/egress?url=${encodeURIComponent(url.trim())}`)
        .then(setEgress)
        .catch(() => setEgress(null));
    }, 350);
    return () => clearTimeout(h);
  }, [url, stdio]);

  const pickKind = (k: 'stdio' | 'http') => {
    setKind(k);
    if (!riskTouched) setRisk(k === 'stdio' ? 'write' : 'external');
  };

  const bodyOf = (p: { kind: 'stdio' | 'http'; name: string; command?: string; env?: Record<string, string>; url?: string; token?: string; headers?: Record<string, string>; risk: string }) => {
    const body: any = { name: p.name, transport: p.kind, riskDefault: p.risk };
    if (p.kind === 'stdio') {
      body.command = p.command;
      if (p.env && Object.keys(p.env).length) body.env = p.env;
    } else {
      body.url = p.url;
      if (p.token) body.token = p.token;
      if (p.headers && Object.keys(p.headers).length) body.headers = p.headers;
    }
    return body;
  };

  /** A pasted configuration: one connector fills the form; several are added at once (not connected). */
  const usePasted = async () => {
    setErr('');
    let found: Pasted[];
    try {
      found = parsePasted(pasted);
    } catch {
      setErr(t('That is not a configuration Sullam can read. Paste the JSON block from the connector’s instructions.', 'هذه ليست إعدادات يستطيع سُلّم قراءتها. الصق كتلة JSON من تعليمات الموصِل.'));
      return;
    }
    if (!found.length) {
      setErr(t('No connector found in it. It should have a "command" (or a "url") for each connector.', 'لم يُعثر فيها على موصِل. يجب أن يكون لكل موصِل «command» (أو «url»).'));
      return;
    }
    if (found.some((f) => f.transport === 'stdio') && !local) {
      setErr(t('Connectors that run on this computer are available in the Sullam desktop app.', 'الموصِلات التي تعمل على هذا الجهاز متاحة في تطبيق سُلّم لسطح المكتب.'));
      return;
    }
    if (found.length === 1) {
      const f = found[0];
      pickKind(f.transport);
      setName(nameFrom(f));
      if (f.transport === 'stdio') {
        setCommand(f.command || '');
        setEnv(rowsOf(f.env));
      } else {
        setUrl(f.url || '');
        setToken(f.token || '');
        setHeaders(rowsOf(f.headers));
      }
      setPasting(false);
      setPasted('');
      return;
    }
    setSaving(true);
    let added = 0;
    try {
      for (const f of found) {
        await api('integrations/servers', { body: bodyOf({ kind: f.transport, name: nameFrom(f), command: f.command, env: f.env, url: f.url, token: f.token, headers: f.headers, risk: f.transport === 'stdio' ? 'write' : 'external' }) });
        added++;
      }
      toast(t(`Added ${added} connectors. Press Connect on each one you want to use.`, `أُضيف ${num(added)} موصِلات. اضغط «ربط» على كل موصِل تريد استخدامه.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(`${added ? t(`Added ${added}; then: `, `أُضيف ${num(added)}، ثم: `) : ''}${errorText(e)}`);
      if (added) onSaved();
    } finally {
      setSaving(false);
    }
  };

  const save = async (andConnect: boolean) => {
    setSaving(true);
    setErr('');
    try {
      const body = { ...bodyOf({ kind, name: name.trim(), command: command.trim(), env: objOf(env), url: url.trim(), token: token.trim(), headers: objOf(headers), risk }), maxClass };
      if (existing && stdio && !command.trim()) delete body.command;
      const r = existing ? await api<{ server: ServerView; grantsTakenFrom?: number }>(`integrations/servers/${existing.id}`, { method: 'PUT', body }) : await api<{ server: ServerView; grantsTakenFrom?: number }>('integrations/servers', { body });
      // A higher risk, or a new address, took back the "Always allow" people had given its tools: say how many will be asked again.
      const taken = r.grantsTakenFrom || 0;
      if (taken) toast(t(`${enN(taken, 'person', 'people')} had “Always allow” on its tools. Sullam will ask them again.`, `سُحب «السماح دائمًا» على أدواته ممن منحوه (العدد: ${num(taken)})، وسيسألهم سُلّم من جديد.`), { ms: 8000 });
      if (andConnect) {
        const c = await api<{ ok: boolean; server: ServerView }>(`integrations/servers/${r.server.id}/connect`, { body: {} });
        if (!c.ok) {
          setErr(c.server.status?.message || t('Could not connect.', 'تعذّر الربط.'));
          onSaved();
          return;
        }
        toast(t(`${c.server.name} connected with ${enN(c.server.tools.length, 'tool', 'tools')}.`, `تم ربط ${c.server.name} مع ${num(c.server.tools.length)} أدوات.`), { tone: 'ok' });
      } else toast(t('Saved.', 'تم الحفظ.'), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const ready = !!name.trim() && (stdio ? !!command.trim() || !!existing : !!url.trim() && egress?.ok !== false);

  return (
    <div className="col gap-16">
      {!existing && (
        <div className="row wrap gap-8 items-center">
          {local && (
            <Seg
              value={kind}
              onChange={pickKind}
              options={[
                { id: 'stdio', icon: 'square-terminal', label: t('On this computer', 'على هذا الجهاز') },
                { id: 'http', icon: 'globe', label: t('On the web', 'على الويب') },
              ]}
            />
          )}
          <span className="grow" />
          <button type="button" className={cx('btn sm', pasting ? 'ghost' : '')} onClick={() => setPasting(!pasting)} aria-expanded={pasting}>
            <Icon name="clipboard-paste" />
            {t('Paste a configuration', 'لصق الإعدادات')}
          </button>
        </div>
      )}
      {pasting && (
        <div className="field">
          <textarea
            className="input mono admin-paste"
            dir="ltr"
            rows={8}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "name": { "command": "npx", "args": ["-y", "<package>"] }\n  }\n}'}
            spellCheck={false}
            autoFocus
            aria-label={t('Configuration', 'الإعدادات')}
          />
          <span className="hint">{t('The JSON block from a connector’s instructions. Several connectors in one block are all added.', 'كتلة JSON من تعليمات الموصِل. وإن احتوت الكتلة عدة موصِلات أُضيفت كلها.')}</span>
          <div className="row gap-8">
            <button className="btn sm primary" disabled={!pasted.trim() || saving} onClick={() => void usePasted()}>
              {saving ? <Spinner /> : <Icon name="check" />}
              {t('Use it', 'استخدمها')}
            </button>
          </div>
        </div>
      )}
      <div className="admin-form">
        <label className="field span2">
          <span className="label">{t('Name', 'الاسم')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={stdio ? t('e.g. Notes', 'مثل: الملاحظات') : t('e.g. Records archive', 'مثل: أرشيف السجلات')} autoFocus={!existing && !pasting} />
        </label>
        {stdio ? (
          <>
            <div className="field span2">
              <span className="label">{t('Command', 'الأمر')}</span>
              <input className="input mono" dir="ltr" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx -y <package> ~/Documents" spellCheck={false} />
              <span className="hint">{t('What you would type in Terminal to start it. Sullam starts it itself, without a shell, and stops it when it has been idle for 10 minutes.', 'ما كنت ستكتبه في الطرفية لتشغيله. يشغّله سُلّم بنفسه دون صدفة أوامر، ويوقفه بعد 10 دقائق من عدم الاستخدام.')}</span>
            </div>
            <div className="field span2">
              <span className="label">
                {t('Variables', 'المتغيّرات')} <span className="muted">· {t('optional', 'اختياري')}</span>
              </span>
              <PairRows
                rows={env}
                setRows={setEnv}
                keyHolder="API_KEY"
                addLabel={t('Add variable', 'إضافة متغيّر')}
                saved={existing?.envNames}
                savedNote={(names) => t(`Saved: ${names} (values hidden). Adding variables here replaces them.`, `المحفوظة: ${names} (القيم مخفية). إضافة متغيّرات هنا تستبدلها.`)}
              />
              <span className="hint">{t('It gets only these and what any program needs to run (your home folder, PATH, language). None of Sullam’s own keys.', 'لا يحصل إلا على هذه وعلى ما يحتاجه أي برنامج ليعمل (مجلد المنزل، والمسار، واللغة)، ولا شيء من مفاتيح سُلّم.')}</span>
            </div>
          </>
        ) : (
          <>
            <div className="field span2">
              <span className="label">{t('Server address', 'عنوان الخادم')}</span>
              <input className="input mono" dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" spellCheck={false} />
              {egress && (
                <span className={cx('admin-status', !egress.ok && 'bad')}>
                  <Icon name={egress.ok ? 'shield-check' : 'shield-ban'} size={13} />
                  <span>{egress.reason}</span>
                </span>
              )}
            </div>
            <div className="field span2">
              <span className="label">
                {t('Access token', 'رمز الوصول')} <span className="muted">· {t('optional', 'اختياري')}</span>
              </span>
              <SecretInput label={t('Access token', 'رمز الوصول')} value={token} onChange={setToken} hint={existing?.hasToken ? existing.tokenHint : undefined} placeholder={t('Sent as Authorization: Bearer …', 'يُرسل بصيغة Authorization: Bearer …')} />
              {preset?.hint && (
                <span className="small muted">
                  {tx(preset.hint)}{' '}
                  <button type="button" className="link-btn" onClick={() => openOutside(preset.hint!.link)}>
                    {t('Open the page', 'افتح الصفحة')}
                  </button>
                </span>
              )}
            </div>
          </>
        )}
        <div className="field span2">
          <span className="label">{t('Treat its tools as', 'التعامل مع أدواته بوصفها')}</span>
          <div className="admin-res-grid" role="radiogroup">
            {Object.entries(riskText).map(([id, r]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={risk === id}
                className={cx('radio-card', risk === id && 'on')}
                onClick={() => {
                  setRisk(id);
                  setRiskTouched(true);
                }}
              >
                <span className="ring" />
                <span className="grow">
                  <b>{tx(r.label as Bi2)}</b>
                  <span className="small muted block">
                    {tx(r.text as Bi2)}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <span className="hint">
            {stdio
              ? t('A tool the connector marks as only reading is used without asking. Anything else asks first; on the approval card you can choose Always allow.', 'الأداة التي يصفها الموصِل بأنها للقراءة فقط تُستخدم دون سؤال، وما عداها يسألك أولًا، ويمكنك في بطاقة الموافقة اختيار «السماح دائمًا».')
              : t('Anything above Reads waits for approval at the usual rungs. A server inside your network may mark a tool read-only.', 'كل ما فوق "قراءة" ينتظر الموافقة في الدرجات المعتادة. ويمكن لخادم داخل شبكتكم أن يصف أداة بأنها للقراءة فقط.')}
          </span>
        </div>
        <div className="field span2">
          <span className="label">{t('Cleared for', 'مسموح له بـ')}</span>
          <ClassPicker value={maxClass} onChange={setMaxClass} ceiling="confidential" ceilingWhy={t('Secret material never leaves Sullam through an integration.', 'المواد السرية للغاية لا تغادر سُلّم عبر أي تكامل.')} />
          <span className="hint">
            {t(
              'The most sensitive material Sullam may send it. In more sensitive work its tools are refused before anything is sent; in anything beyond everyday work, Sullam asks every time.',
              'أكثر المواد حساسية التي يجوز لسُلّم إرسالها إليه. في العمل الأكثر حساسية تُرفض أدواته قبل إرسال أي شيء، وفي كل ما يتجاوز العمل اليومي يسأل سُلّم في كل مرة.',
            )}
          </span>
        </div>
        {!stdio && (
          <div className="field span2">
            <span className="label">
              {t('Extra headers', 'ترويسات إضافية')} <span className="muted">· {t('optional', 'اختياري')}</span>
            </span>
            <PairRows
              rows={headers}
              setRows={setHeaders}
              keyHolder="x-tenant"
              addLabel={t('Add header', 'إضافة ترويسة')}
              saved={existing?.headerNames}
              savedNote={(names) => t(`Saved: ${names} (values hidden). Adding headers here replaces them.`, `المحفوظة: ${names} (القيم مخفية). إضافة ترويسات هنا تستبدلها.`)}
            />
          </div>
        )}
      </div>
      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow wrap-any">
            {err}
          </span>
        </div>
      )}
      <div className="row wrap justify-end">
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn" onClick={() => save(false)} disabled={saving || !ready}>
          {t('Save', 'حفظ')}
        </button>
        <button className="btn primary" onClick={() => save(true)} disabled={saving || !ready}>
          {saving ? <Spinner /> : <Icon name="plug" />}
          {t('Save and connect', 'حفظ وربط')}
        </button>
      </div>
    </div>
  );
}
