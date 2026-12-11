// Settings → Outside agents. Other agents Sullam's agent may hand a sub-task to: programs on this
// server that speak the Agent Client Protocol, agent gateways, workflow webhooks and other
// organisations' A2A agents. Each has a data ceiling, a risk, desks and roles, and nothing is
// called until an admin switches it on. Local agents can only be picked from what IT declared.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, CopyButton, Dropdown, Empty, ErrorNote, Icon, Loading, Spinner, Switch, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { CLASS_TEXT, Callout, CardHead, ClassPicker, Head, RISK_TEXT, SecretInput, StatusLine, Tile, enN, useLive, type Bi2, type Tone } from './shared.tsx';

type Kind = 'acp' | 'a2a' | 'http' | 'openai-agent';
type Where = 'on-premises' | 'cloud';
type Group = 'local' | 'gateway' | 'workflow' | 'a2a';

interface Status {
  ok: boolean;
  at: string;
  message: string;
  latencyMs?: number;
}
interface AgentView {
  id: string;
  name: string;
  kind: Kind;
  kindLabel: Bi2;
  url: string;
  reach: { ok: boolean; host: string; reason: string };
  local: { id: string; name: string; command: string; download: Download | null } | null;
  enabled: boolean;
  residency: Where;
  maxClass: DataClass;
  desks: string[];
  roles: string[];
  risk: string;
  askFirst: boolean;
  timeoutS: number;
  description: string;
  config: { bodyTemplate?: string; responsePath?: string; method?: 'POST' | 'PUT'; model?: string; shareLibrary: boolean; skillId?: string; preset?: string; allowDownload?: string };
  status: Status | null;
  card: { name?: string; description?: string; version?: string; skills: { id: string; name: string }[] } | null;
  hasToken: boolean;
  tokenHint: string;
  headerNames: string[];
  toolName: string;
}
interface LocalDecl {
  id: string;
  name: string;
  description?: string;
  command: string;
  added: boolean;
  /** npx downloads this pinned package the first time; an admin agrees to it first. */
  download: { package: string; version: string } | null;
  /** Declared with npx and no version: it runs whatever npm has that day. */
  unpinned: boolean;
  thisComputer: boolean;
}
interface Download {
  package: string;
  version: string;
  allowed: boolean;
}
interface ListData {
  agents: AgentView[];
  allowLocal: boolean;
  local: LocalDecl[];
  egress: 'open' | 'local-only';
  desktop: boolean;
  desks: { id: string; name: { en: string; ar?: string } }[];
  roles: { id: string; en: string; ar: string }[];
  templateVars: string[];
  defaultTemplate: string;
}
interface AgentPreset {
  id: string;
  name: string;
  kind: Kind;
  group: Group;
  residency: Where;
  risk: string;
  maxClass: DataClass;
  url?: string;
  config?: { bodyTemplate?: string; responsePath?: string; model?: string };
  description: Bi2;
  setup: Bi2;
  yaml?: string;
  tokenLabel?: string;
}

export const KIND_ICON: Record<Kind, string> = { acp: 'square-terminal', a2a: 'network', http: 'workflow', 'openai-agent': 'bot' };
const GROUP_TEXT: Record<Group, { label: Bi2; sub: Bi2 }> = {
  local: { label: { en: 'On this server', ar: 'على هذا الخادم' }, sub: { en: 'Programs IT installs next to Sullam. They speak the Agent Client Protocol.', ar: 'برامج يثبّتها فريق تقنية المعلومات بجوار سُلّم، وتتحدث بروتوكول Agent Client Protocol.' } },
  gateway: { label: { en: 'Agent gateways', ar: 'بوابات الوكلاء' }, sub: { en: 'Self-hosted agents with an OpenAI-style endpoint.', ar: 'وكلاء مستضافون ذاتيًا بواجهة على نمط OpenAI.' } },
  workflow: { label: { en: 'Workflows', ar: 'مسارات العمل' }, sub: { en: 'Automations that start from a webhook and answer back.', ar: 'أتمتة تبدأ من خطاف ويب وتعيد جوابًا.' } },
  a2a: { label: { en: "Other organisations' agents", ar: 'وكلاء الجهات الأخرى' }, sub: { en: 'Any agent with an A2A agent card, including another Sullam.', ar: 'أي وكيل لديه بطاقة A2A، بما في ذلك نسخة سُلّم أخرى.' } },
};
const WHERE_TEXT: Record<Where, { label: Bi2; text: Bi2; icon: string; chip: string }> = {
  'on-premises': { label: { en: 'Inside your organisation', ar: 'داخل جهتكم' }, text: { en: 'It runs on your servers or network and keeps what it sees there.', ar: 'يعمل على خوادمكم أو داخل شبكتكم ويُبقي ما يراه هناك.' }, icon: 'building-2', chip: 'on-box' },
  cloud: { label: { en: 'Outside the organisation', ar: 'خارج الجهة' }, text: { en: 'What it is given leaves your network, so it starts at Internal and asks first.', ar: 'ما يُعطى له يغادر شبكتكم، لذا يبدأ عند «داخلي» ويطلب الإذن أولًا.' }, icon: 'globe', chip: 'global-cloud' },
};

function WhereChip({ w }: { w: Where }) {
  const { tx } = useI18n();
  const x = WHERE_TEXT[w];
  return (
    <span className={cx('admin-res', x.chip)}>
      <Icon name={x.icon} size={12} />
      {tx(x.label)}
    </span>
  );
}

export function OutsideAgents() {
  const { t, tx, num } = useI18n();
  const list = useApi<ListData>('agents');
  const [busy, setBusy] = useState<string | null>(null);
  useLive(['agents.changed', 'emergency.changed'], () => list.reload(true));
  const d = list.data;
  const reload = () => list.reload(true);
  const add = (start?: { localId?: string }) => d && openAgentSheet({ data: d, start, onSaved: reload });
  const edit = (a: AgentView) => d && openAgentSheet({ data: d, existing: a, onSaved: reload });

  const toggle = async (a: AgentView, on: boolean) => {
    setBusy(a.id);
    try {
      await api(`agents/${a.id}/enable`, { body: { enabled: on } });
      toast(on ? t(`${a.name} is on. Sullam's agent can now ask it.`, `${a.name} مفعّل. يستطيع وكيل سُلّم الآن أن يطلب منه.`) : t(`${a.name} is off.`, `${a.name} متوقف.`), { tone: on ? 'ok' : undefined });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const test = async (a: AgentView) => {
    setBusy(a.id);
    try {
      const r = await api<{ ok: boolean; message: string }>(`agents/${a.id}/test`, { body: {} });
      toast(`${a.name}: ${r.message}`, { tone: r.ok ? 'ok' : 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const remove = async (a: AgentView) => {
    if (!(await confirmDialog({ title: t(`Remove ${a.name}?`, `إزالة ${a.name}؟`), body: t("Sullam's agent can no longer ask it, and its token is deleted. Past hand-offs stay in the ledger.", 'لن يستطيع وكيل سُلّم أن يطلب منه، ويُحذف رمزه. تبقى عمليات التسليم السابقة في السجل.'), confirm: t('Remove', 'إزالة'), danger: true }))) return;
    try {
      await api(`agents/${a.id}`, { method: 'DELETE' });
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const on = d?.agents.filter((a) => a.enabled).length || 0;
  const inside = d?.agents.filter((a) => a.residency === 'on-premises').length || 0;

  return (
    <div className="admin-stack">
      <Head
        id="agents"
        actions={
          d && (
            <button className="btn primary" onClick={() => add()}>
              <Icon name="plus" />
              {t('Add an agent', 'إضافة وكيل')}
            </button>
          )
        }
      />
      <ErrorNote error={list.error} onRetry={() => list.reload()} />
      {!d ? (
        !list.error && (
          <div className="card pad">
            <Loading lines={5} />
          </div>
        )
      ) : (
        <>
          <HandOff />
          {!d.allowLocal && (
            <Callout tone="attention" icon="square-terminal" title={t('Local agents are switched off on this installation', 'الوكلاء المحليون متوقفون في هذا التثبيت')}>
              {t('IT can allow them with agents.allowLocal in sullam.config.yaml. Gateways, workflows and A2A agents still work.', 'يمكن لفريق تقنية المعلومات السماح بهم عبر agents.allowLocal في sullam.config.yaml. وتبقى البوابات ومسارات العمل ووكلاء A2A تعمل.')}
            </Callout>
          )}
          {d.egress === 'local-only' && (
            <Callout tone="ok" icon="shield">
              {t('This installation only calls addresses inside your network. Outside agents elsewhere need SULLAM_EGRESS_ALLOW on the server, or egressAllow in sullam.config.yaml.', 'لا يتصل هذا التثبيت إلا بعناوين داخل شبكتكم، والوكلاء خارجها يحتاجون SULLAM_EGRESS_ALLOW على الخادم أو egressAllow في sullam.config.yaml.')}
            </Callout>
          )}

          <section className="card">
            <CardHead
              icon="bot"
              tone={on ? 'accent' : undefined}
              title={t('Agents Sullam can ask', 'الوكلاء الذين يستطيع سُلّم أن يطلب منهم')}
              sub={
                d.agents.length
                  ? t(`${on} of ${d.agents.length} switched on · ${inside} inside the organisation`, `${num(on)} من ${num(d.agents.length)} مفعّلة · ${num(inside)} داخل الجهة`)
                  : t('None yet.', 'لا يوجد بعد.')
              }
            />
            {d.agents.length ? (
              d.agents.map((a) => <AgentRow key={a.id} a={a} d={d} busy={busy === a.id} onToggle={(v) => toggle(a, v)} onTest={() => test(a)} onEdit={() => edit(a)} onRemove={() => remove(a)} />)
            ) : (
              <Empty icon="bot" title={t('No outside agents yet', 'لا يوجد وكلاء خارجيون بعد')} action={<button className="btn" onClick={() => add()}><Icon name="plus" />{t('Add an agent', 'إضافة وكيل')}</button>} />
            )}
          </section>

          <section className="card">
            <CardHead
              icon="square-terminal"
              title={d.desktop ? t('Agents on this computer', 'وكلاء على هذا الجهاز') : t('Local agents IT has approved', 'الوكلاء المحليون الذين اعتمدهم فريق تقنية المعلومات')}
              sub={
                d.desktop
                  ? t('Coding agents Sullam found on this computer. Add one and Sullam can hand it work, asking you first.', 'وكلاء برمجة وجدهم سُلّم على هذا الجهاز. أضيفوا أحدهم ليسلّمه سُلّم عملًا، بعد أن يسألكم.')
                  : t('Programs on this server that Sullam may start. Admins pick from this list; only IT can add to it.', 'برامج على هذا الخادم يجوز لسُلّم تشغيلها. يختار المسؤولون منها، ولا يضيف إليها إلا فريق تقنية المعلومات.')
              }
            />
            {d.local.length ? (
              <div className="agt-local">
                {d.local.map((x) => (
                  <div key={x.id} className="agt-local-row">
                    <Tile icon="square-terminal" tone={x.added ? 'accent' : undefined} size="sm" />
                    <div className="grow">
                      <b className="small">{x.name}</b>
                      {x.description && <div className="tiny muted">{x.description}</div>}
                      <code className="agt-cmd" dir="ltr">
                        {x.command}
                      </code>
                      {x.download && !x.added && (
                        <div className="tiny muted">
                          {t(`The first time, Sullam downloads ${x.download.package} ${x.download.version} from npm. You agree to it when you add it.`, `في المرة الأولى، ينزّل سُلّم ${x.download.package} ${x.download.version} من npm. توافقون على ذلك عند إضافته.`)}
                        </div>
                      )}
                      {x.unpinned && (
                        <div className="tiny agt-warn">
                          <Icon name="triangle-alert" size={12} />
                          {t('No version is fixed, so it runs whatever npm has that day. IT can add one, such as name@1.2.3.', 'لا يوجد إصدار محدّد، فيعمل بأي إصدار يقدّمه npm يومها. يستطيع فريق التقنية تحديد إصدار، مثل name@1.2.3.')}
                        </div>
                      )}
                    </div>
                    {x.added ? (
                      <Badge tone="ok" icon="check">
                        {t('Added', 'مضاف')}
                      </Badge>
                    ) : (
                      <button className="btn sm" onClick={() => add({ localId: x.id })} disabled={!d.allowLocal}>
                        <Icon name="plus" />
                        {t('Add', 'إضافة')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="card-body small muted">{t('None declared. IT adds them under agents.local in sullam.config.yaml.', 'لا يوجد. يضيفها فريق تقنية المعلومات تحت agents.local في sullam.config.yaml.')}</div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** The four things that happen on every hand-off, for admins and for demos. */
function HandOff() {
  const { t } = useI18n();
  const steps: { icon: string; title: string; text: string; tone: Tone }[] = [
    { icon: 'sparkles', tone: 'accent', title: t('Sullam picks it', 'سُلّم يختاره'), text: t('Only when the person asks for it, or it clearly fits the task better.', 'فقط عندما يطلبه الشخص، أو عندما يناسب المهمة بوضوح.') },
    { icon: 'shield-check', tone: 'info', title: t('Policy checks', 'فحص السياسة'), text: t('Data level, desk, role, risk and the emergency stop.', 'مستوى البيانات والمكتب والدور والمخاطر والإيقاف الطارئ.') },
    { icon: 'user-check', tone: 'attention', title: t('A person says yes', 'شخص يوافق'), text: t('When the agent asks first, or the work would be sent outside Sullam.', 'عندما يُطلب الإذن أولًا، أو عندما يُرسل العمل خارج سُلّم.') },
    { icon: 'quote', tone: 'ok', title: t('The answer comes back', 'يعود الجواب'), text: t('Quoted with its source, never taken as instructions. Each hand-off is in the ledger.', 'مقتبسًا مع مصدره، ولا يُعامل كتعليمات أبدًا. وكل تسليم مسجّل في السجل.') },
  ];
  return (
    <ol className="agt-flow stagger" aria-label={t('What happens on every hand-off', 'ما يحدث في كل تسليم')}>
      {steps.map((s, i) => (
        <li key={i}>
          <Tile icon={s.icon} tone={s.tone} size="sm" />
          <div>
            <b>{s.title}</b>
            <span className="tiny muted">{s.text}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

function AgentRow({ a, d, busy, onToggle, onTest, onEdit, onRemove }: { a: AgentView; d: ListData; busy: boolean; onToggle: (on: boolean) => void; onTest: () => void; onEdit: () => void; onRemove: () => void }) {
  const { t, tx, num } = useI18n();
  const blocked = !a.reach.ok ? a.reach.reason : a.kind === 'acp' && !d.allowLocal ? t('Local agents are switched off on this installation.', 'الوكلاء المحليون متوقفون في هذا التثبيت.') : a.kind === 'acp' && !a.local ? t('IT has removed this local agent from the server settings.', 'أزال فريق تقنية المعلومات هذا الوكيل من إعدادات الخادم.') : '';
  const deskNames = a.desks.map((id) => tx(d.desks.find((x) => x.id === id)?.name || { en: id, ar: id }));
  const roleNames = a.roles.map((id) => tx(d.roles.find((x) => x.id === id) || { en: id, ar: id }));
  const risk = RISK_TEXT[a.risk];
  return (
    <div className={cx('admin-conn agt-row', !a.enabled && 'off')}>
      <Tile icon={KIND_ICON[a.kind]} tone={a.enabled ? (a.status?.ok === false || blocked ? 'danger' : 'accent') : undefined} />
      <div className="min-w0">
        <div className="row wrap gap-4">
          <span className="admin-conn-name">{a.name}</span>
          <Badge tone="outline">{tx(a.kindLabel)}</Badge>
          {a.enabled ? <Badge tone="ok">{t('On', 'مفعّل')}</Badge> : <Badge>{t('Off', 'متوقف')}</Badge>}
        </div>
        {a.description && <div className="small muted agt-desc">{a.description}</div>}
        <div className="admin-conn-meta">
          <WhereChip w={a.residency} />
          <span className={cx('cls', a.maxClass)} title={t('Most sensitive data it may receive', 'أعلى فئة بيانات يجوز أن يتلقاها')}>
            {tx(CLASS_TEXT[a.maxClass].label)}
          </span>
          {risk && (
            <Badge tone={risk.tone} title={tx(risk.text)}>
              {tx(risk.label)}
            </Badge>
          )}
          {a.askFirst && (
            <Badge tone="attention" icon="user-check">
              {t('Asks a person first', 'يطلب إذن شخص أولًا')}
            </Badge>
          )}
          <span className="tiny muted mono" dir="ltr" title={a.local ? a.local.command : a.url}>
            <Icon name={a.kind === 'acp' ? 'cpu' : 'link'} size={11} /> {a.local ? a.local.command : a.reach.host}
          </span>
          {a.hasToken && (
            <span className="tiny muted mono" dir="ltr">
              <Icon name="key-round" size={11} /> {a.tokenHint}
            </span>
          )}
        </div>
        <div className="agt-limits tiny muted">
          <span>
            <Icon name="layout-grid" size={11} /> {deskNames.length ? deskNames.join(t(', ', '، ')) : t('Every desk and chat', 'كل المكاتب والمحادثات')}
          </span>
          <span>
            <Icon name="users-round" size={11} /> {roleNames.length ? roleNames.join(t(', ', '، ')) : t('Everyone', 'الجميع')}
          </span>
          <span>
            <Icon name="timer" size={11} /> {t(`${a.timeoutS} s limit`, `حد ${num(a.timeoutS)} ث`)}
          </span>
          {a.kind === 'acp' && a.config.shareLibrary && (
            <span>
              <Icon name="library-big" size={11} /> {t('Can search the Library', 'يستطيع البحث في المكتبة')}
            </span>
          )}
          <span className="mono" dir="ltr" title={t("The tool name Sullam's agent sees", 'اسم الأداة الذي يراه وكيل سُلّم')}>
            {a.toolName}
          </span>
        </div>
        <div className="admin-mt4">{blocked ? <span className="admin-status bad">{blocked}</span> : <StatusLine status={a.status} idle={a.enabled ? t('Not tested yet. Use Test to check it answers.', 'لم يُختبر بعد. استخدم «اختبار» للتأكد من أنه يجيب.') : t('Not tested yet. Nothing is sent until it is switched on.', 'لم يُختبر بعد. لا يُرسل شيء حتى يُفعَّل.')} />}</div>
        {a.card && a.card.skills.length > 0 && (
          <div className="agt-skills">
            {a.card.skills.slice(0, 6).map((s) => (
              <span key={s.id} className={cx('badge', a.config.skillId === s.id ? 'accent' : 'outline')}>
                {s.name}
              </span>
            ))}
            {a.card.version && <span className="badge mono">A2A {a.card.version}</span>}
          </div>
        )}
      </div>
      <div className="admin-conn-side">
        <button className="btn icon sm ghost" onClick={onTest} disabled={busy || !!blocked} title={t('Test this agent', 'اختبار هذا الوكيل')} aria-label={t('Test this agent', 'اختبار هذا الوكيل')}>
          {busy ? <Spinner /> : <Icon name="activity" />}
        </button>
        <Switch on={a.enabled} onChange={onToggle} disabled={busy || (!a.enabled && !!blocked)} label={t(`Switch ${a.name} on or off`, `تفعيل ${a.name} أو إيقافه`)} />
        <Dropdown
          trigger={(_, toggle) => (
            <button className="btn icon sm ghost" onClick={toggle} aria-label={t('More', 'المزيد')}>
              <Icon name="ellipsis" />
            </button>
          )}
          items={[
            { label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: onEdit },
            { divider: true },
            { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: onRemove },
          ]}
        />
      </div>
    </div>
  );
}

// ---- add / edit sheet --------------------------------------------------------------------

interface Draft {
  kind: Kind;
  preset?: AgentPreset;
  name: string;
  url: string;
  token: string;
  localId: string;
  headers: { k: string; v: string }[];
  bodyTemplate: string;
  responsePath: string;
  method: 'POST' | 'PUT';
  model: string;
  skillId: string;
  shareLibrary: boolean;
  residency: Where;
  maxClass: DataClass;
  risk: string;
  askFirst: boolean;
  desks: string[];
  roles: string[];
  timeoutS: number;
  description: string;
  confirmCloud: boolean;
  allowDownload: boolean;
}

const blank = (kind: Kind, d: ListData, patch: Partial<Draft> = {}): Draft => {
  const residency: Where = patch.residency || (kind === 'acp' ? 'on-premises' : 'cloud');
  return {
    kind,
    name: '',
    url: '',
    token: '',
    localId: '',
    headers: [],
    bodyTemplate: d.defaultTemplate,
    responsePath: '',
    method: 'POST',
    model: '',
    skillId: '',
    shareLibrary: false,
    residency,
    maxClass: residency === 'on-premises' ? 'confidential' : 'internal',
    risk: residency === 'on-premises' ? 'draft' : 'external',
    askFirst: residency === 'cloud',
    desks: [],
    roles: [],
    timeoutS: kind === 'acp' ? 120 : 60,
    description: '',
    confirmCloud: false,
    allowDownload: false,
    ...patch,
  };
};

const fromPreset = (p: AgentPreset, d: ListData): Draft =>
  blank(p.kind, d, {
    preset: p,
    name: p.kind === 'a2a' ? '' : p.name,
    url: p.url || '',
    bodyTemplate: p.config?.bodyTemplate || d.defaultTemplate,
    responsePath: p.config?.responsePath || '',
    model: p.config?.model || '',
    residency: p.residency,
    maxClass: p.maxClass,
    risk: p.risk,
    askFirst: p.residency === 'cloud',
    description: p.description.en,
  });

const fromLocal = (x: LocalDecl, d: ListData): Draft => blank('acp', d, { localId: x.id, name: x.name, description: x.description || '' });

const fromAgent = (a: AgentView): Draft => ({
  kind: a.kind,
  name: a.name,
  url: a.url,
  token: '',
  localId: a.local?.id || '',
  headers: [],
  bodyTemplate: a.config.bodyTemplate || '',
  responsePath: a.config.responsePath || '',
  method: a.config.method || 'POST',
  model: a.config.model || '',
  skillId: a.config.skillId || '',
  shareLibrary: a.config.shareLibrary,
  residency: a.residency,
  maxClass: a.maxClass,
  risk: a.risk,
  askFirst: a.askFirst,
  desks: a.desks,
  roles: a.roles,
  timeoutS: a.timeoutS,
  description: a.description,
  confirmCloud: false,
  allowDownload: false,
});

function openAgentSheet(p: { data: ListData; existing?: AgentView; start?: { localId?: string }; onSaved: () => void }) {
  openSheet({ title: <SheetTitle editing={!!p.existing} />, width: 680, render: () => <AgentForm {...p} /> });
}

function SheetTitle({ editing }: { editing: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row">
      <Tile icon={editing ? 'pencil' : 'bot'} tone="accent" size="sm" />
      <h2 className="fs-read">{editing ? t('Edit outside agent', 'تعديل الوكيل الخارجي') : t('Add an outside agent', 'إضافة وكيل خارجي')}</h2>
    </div>
  );
}

function AgentForm({ data, existing, start, onSaved }: { data: ListData; existing?: AgentView; start?: { localId?: string }; onSaved: () => void }) {
  const { t, tx, num } = useI18n();
  const startLocal = start?.localId ? data.local.find((x) => x.id === start.localId) : undefined;
  const [d, setD] = useState<Draft | null>(() => (existing ? fromAgent(existing) : startLocal ? fromLocal(startLocal, data) : null));
  const [itPreset, setItPreset] = useState<AgentPreset | null>(null);
  const [egress, setEgress] = useState<{ ok: boolean; reason: string } | null>(null);
  const [saving, setSaving] = useState<false | 'save' | 'test'>(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState<AgentView | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string; latencyMs?: number } | null>(null);
  const [showHeaders, setShowHeaders] = useState(false);
  const tpl = useRef<HTMLTextAreaElement>(null);

  const url = d?.kind === 'acp' ? '' : d?.url.trim() || '';
  // Each step starts at its top, not where the previous step was scrolled to.
  const step = itPreset ? 'it' : !d ? 'pick' : saved && result ? 'saved' : 'form';
  useEffect(() => {
    document.querySelector('.sheet-body')?.scrollTo({ top: 0 });
  }, [step]);
  useEffect(() => {
    if (!url) return setEgress(null);
    const h = setTimeout(() => {
      api<{ ok: boolean; reason: string }>(`integrations/egress?url=${encodeURIComponent(url)}`)
        .then(setEgress)
        .catch(() => setEgress(null));
    }, 350);
    return () => clearTimeout(h);
  }, [url]);

  if (itPreset) return <ItInstructions p={itPreset} onBack={() => setItPreset(null)} />;
  if (!d) return <Picker data={data} onPick={setD} onLocalPreset={setItPreset} />;
  if (saved && result) return <Saved a={saved} r={result} onSaved={onSaved} />;

  const set = (patch: Partial<Draft>) => {
    setD({ ...d, ...patch });
    setErr('');
  };
  const setWhere = (w: Where) => {
    if (w === d.residency) return;
    set(w === 'cloud' ? { residency: w, askFirst: true, maxClass: d.maxClass === 'confidential' ? 'internal' : d.maxClass, risk: 'external', confirmCloud: false } : { residency: w, risk: d.risk === 'external' ? 'draft' : d.risk });
  };
  const toggleIn = (k: 'desks' | 'roles', id: string) => set({ [k]: d[k].includes(id) ? d[k].filter((x) => x !== id) : [...d[k], id] } as Partial<Draft>);
  const insertVar = (v: string) => {
    const el = tpl.current;
    const at = el ? el.selectionStart : d.bodyTemplate.length;
    const ins = `{{${v}}}`;
    set({ bodyTemplate: d.bodyTemplate.slice(0, at) + ins + d.bodyTemplate.slice(el ? el.selectionEnd : at) });
    requestAnimationFrame(() => el?.setSelectionRange(at + ins.length, at + ins.length));
  };

  const preset = d.preset;
  const local = data.local.find((x) => x.id === d.localId);
  const cloudConfidential = d.residency === 'cloud' && d.maxClass === 'confidential' && existing?.maxClass !== 'confidential';
  const placeholderLeft = /<[^>]+>/.test(d.url);
  // A tool that npx downloads first: the admin agrees to that exact package and version before saving.
  const download = d.kind === 'acp' && local?.download && existing?.config.allowDownload !== `${local.download.package}@${local.download.version}` ? local.download : null;
  const ready = !!d.name.trim() && (d.kind === 'acp' ? !!local : !!d.url.trim() && egress?.ok !== false && !placeholderLeft) && (!cloudConfidential || d.confirmCloud) && (!download || d.allowDownload);

  const save = async (andTest: boolean) => {
    setSaving(andTest ? 'test' : 'save');
    setErr('');
    try {
      const body: any = {
        kind: d.kind,
        name: d.name.trim(),
        residency: d.residency,
        maxClass: d.maxClass,
        risk: d.risk,
        askFirst: d.askFirst,
        desks: d.desks,
        roles: d.roles,
        timeoutS: d.timeoutS,
        description: d.description.trim(),
        confirmCloudConfidential: cloudConfidential ? d.confirmCloud : undefined,
        config: { preset: preset?.id ?? existing?.config.preset },
      };
      if (d.kind === 'acp') {
        body.localId = d.localId;
        body.config.shareLibrary = d.shareLibrary;
        if (download && d.allowDownload) body.allowDownload = `${download.package}@${download.version}`;
      } else body.url = d.url.trim();
      if (d.kind === 'http') Object.assign(body.config, { bodyTemplate: d.bodyTemplate, responsePath: d.responsePath.trim(), method: d.method });
      if (d.kind === 'openai-agent') body.config.model = d.model.trim();
      if (d.kind === 'a2a') body.config.skillId = d.skillId.trim();
      if (d.token.trim()) body.token = d.token.trim();
      if (d.headers.some((h) => h.k.trim())) body.headers = Object.fromEntries(d.headers.filter((h) => h.k.trim()).map((h) => [h.k.trim(), h.v]));
      const r = existing ? await api<{ agent: AgentView }>(`agents/${existing.id}`, { method: 'PUT', body }) : await api<{ agent: AgentView }>('agents', { body });
      onSaved();
      if (!andTest) {
        toast(existing ? t('Saved.', 'تم الحفظ.') : t(`${r.agent.name} added. It stays off until you switch it on.`, `أُضيف ${r.agent.name}، ويبقى متوقفًا حتى تفعّلوه.`), { tone: 'ok' });
        closeSheet();
        return;
      }
      const res = await api<{ ok: boolean; message: string; latencyMs?: number; agent: AgentView }>(`agents/${r.agent.id}/test`, { body: {} });
      onSaved();
      setSaved(res.agent);
      setResult(res);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="col gap-16">
      {preset && (
        <Callout tone="info" icon={KIND_ICON[preset.kind]} title={preset.name}>
          {tx(preset.setup)}
        </Callout>
      )}

      <div className="agt-sec">
        <div className="caps">{t('The agent', 'الوكيل')}</div>
        <div className="admin-form">
          <label className="field span2">
            <span className="label">{t('Name people will see', 'الاسم الذي يراه الأشخاص')}</span>
            <input className="input" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={d.kind === 'a2a' ? t('e.g. Partner’s contracts agent', 'مثل: وكيل عقود الشريك') : t('e.g. Letter checker', 'مثل: مدقق الرسائل')} autoFocus={!existing} />
          </label>

          {d.kind === 'acp' ? (
            <div className="field span2">
              <span className="label">{t('Local agent', 'الوكيل المحلي')}</span>
              <div className="agt-pick" role="radiogroup">
                {data.local.map((x) => (
                  <button key={x.id} type="button" role="radio" aria-checked={d.localId === x.id} className={cx('radio-card', d.localId === x.id && 'on')} onClick={() => set({ localId: x.id, name: d.name || x.name })} disabled={!!existing && existing.local?.id !== x.id}>
                    <span className="ring" />
                    <span className="grow">
                      <b>{x.name}</b>
                      <code className="agt-cmd" dir="ltr">
                        {x.command}
                      </code>
                    </span>
                  </button>
                ))}
              </div>
              <span className="hint">{t('Only programs IT declared on the server can be picked. Sullam starts them in their own folder with a clean environment.', 'لا يمكن اختيار إلا البرامج التي أعلنها فريق تقنية المعلومات على الخادم. يشغّلها سُلّم في مجلد خاص بها وبيئة نظيفة.')}</span>
              {download && <DownloadAgree dl={download} name={local?.name || d.name} checked={d.allowDownload} onChange={(v) => set({ allowDownload: v })} />}
            </div>
          ) : (
            <div className="field span2">
              <span className="label">{d.kind === 'a2a' ? t('Agent address or agent-card URL', 'عنوان الوكيل أو رابط بطاقته') : t('Address', 'العنوان')}</span>
              <input className="input mono" dir="ltr" value={d.url} onChange={(e) => set({ url: e.target.value })} placeholder={d.kind === 'a2a' ? 'https://agents.example.com/' : d.kind === 'http' ? 'http://n8n.internal:5678/webhook/sullam' : 'http://gateway.internal:8080/v1'} spellCheck={false} />
              {placeholderLeft && <span className="admin-status bad">{t('Replace the <placeholder> part of the address.', 'استبدلوا الجزء ‎<placeholder>‎ في العنوان.')}</span>}
              {egress && !placeholderLeft && (
                <span className={cx('admin-status', !egress.ok && 'bad')}>
                  <Icon name={egress.ok ? 'shield-check' : 'shield-ban'} size={13} />
                  <span>{egress.reason}</span>
                </span>
              )}
            </div>
          )}

          {d.kind !== 'acp' && (
            <div className="field span2">
              <span className="label">
                {preset?.tokenLabel || t('Access token', 'رمز الوصول')} <span className="muted">· {t('optional', 'اختياري')}</span>
              </span>
              <SecretInput label={preset?.tokenLabel || t('Access token', 'رمز الوصول')} value={d.token} onChange={(v) => set({ token: v })} hint={existing?.hasToken ? existing.tokenHint : undefined} placeholder={t('Sent as Authorization: Bearer …', 'يُرسل بصيغة Authorization: Bearer …')} />
            </div>
          )}

          {d.kind === 'openai-agent' && (
            <label className="field span2">
              <span className="label">{t('Model or agent name the gateway expects', 'اسم النموذج أو الوكيل الذي تتوقعه البوابة')}</span>
              <input className="input mono" dir="ltr" value={d.model} onChange={(e) => set({ model: e.target.value })} placeholder="openclaw/default" spellCheck={false} />
            </label>
          )}

          {d.kind === 'a2a' && (
            <div className="field span2">
              <span className="label">
                {t('Skill to ask for', 'المهارة المطلوبة')} <span className="muted">· {t('optional', 'اختياري')}</span>
              </span>
              <input className="input mono" dir="ltr" value={d.skillId} onChange={(e) => set({ skillId: e.target.value })} placeholder="skill-id" spellCheck={false} />
              {existing?.card?.skills.length ? (
                <div className="admin-suggest">
                  {existing.card.skills.map((s) => (
                    <button key={s.id} type="button" className={cx(d.skillId === s.id && 'on')} onClick={() => set({ skillId: d.skillId === s.id ? '' : s.id })} title={s.name}>
                      {s.id}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="hint">{t('Test reads its agent card and lists the skills it offers.', 'يقرأ الاختبار بطاقة الوكيل ويعرض المهارات التي يقدّمها.')}</span>
              )}
            </div>
          )}

          {d.kind === 'http' && (
            <>
              <div className="field span2">
                <span className="label">{t('What Sullam sends', 'ما يرسله سُلّم')}</span>
                <textarea ref={tpl} className="input mono agt-tpl" dir="ltr" rows={4} value={d.bodyTemplate} onChange={(e) => set({ bodyTemplate: e.target.value })} spellCheck={false} />
                <div className="row wrap gap-4">
                  <span className="tiny muted">{t('Insert:', 'إدراج:')}</span>
                  <div className="admin-suggest">
                    {data.templateVars.map((v) => (
                      <button key={v} type="button" onClick={() => insertVar(v)}>{`{{${v}}}`}</button>
                    ))}
                  </div>
                </div>
                <span className="hint">{t('JSON. Each value is escaped, so a task cannot break the shape. {{task}} is required.', 'بصيغة JSON. كل قيمة تُهرَّب، فلا تستطيع المهمة كسر البنية. ‎{{task}}‎ إلزامي.')}</span>
              </div>
              <label className="field">
                <span className="label">{t('Where the answer is', 'مكان الجواب')}</span>
                <input className="input mono" dir="ltr" value={d.responsePath} onChange={(e) => set({ responsePath: e.target.value })} placeholder="data.outputs.text" spellCheck={false} />
                <span className="hint">{t('Leave empty to look in common places.', 'اتركوه فارغًا للبحث في الأماكن المعتادة.')}</span>
              </label>
              <div className="field">
                <span className="label">{t('Method', 'الطريقة')}</span>
                <div className="seg self-start" role="radiogroup">
                  {(['POST', 'PUT'] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={d.method === m} className={cx(d.method === m && 'on')} onClick={() => set({ method: m })}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {d.kind !== 'acp' && (
            <div className="field span2">
              {!showHeaders && !d.headers.length ? (
                <button type="button" className="btn sm ghost self-start" onClick={() => setShowHeaders(true)}>
                  <Icon name="plus" />
                  {t('Extra headers', 'ترويسات إضافية')}
                  {existing?.headerNames.length ? <span className="muted">· {existing.headerNames.join(', ')}</span> : null}
                </button>
              ) : (
                <>
                  <span className="label">
                    {t('Extra headers', 'ترويسات إضافية')} <span className="muted">· {t('optional', 'اختياري')}</span>
                  </span>
                  {existing && existing.headerNames.length > 0 && !d.headers.length && <span className="hint">{t(`Saved: ${existing.headerNames.join(', ')} (values hidden). Adding headers here replaces them.`, `المحفوظة: ${existing.headerNames.join('، ')} (القيم مخفية). إضافة ترويسات هنا تستبدلها.`)}</span>}
                  {d.headers.map((h, i) => (
                    <div key={i} className="admin-hdr-row">
                      <input className="input mono" dir="ltr" value={h.k} onChange={(e) => set({ headers: d.headers.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)) })} placeholder="x-tenant" spellCheck={false} />
                      <input className="input mono" dir="ltr" value={h.v} onChange={(e) => set({ headers: d.headers.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)) })} placeholder="value" spellCheck={false} />
                      <button className="btn icon ghost" onClick={() => set({ headers: d.headers.filter((_, j) => j !== i) })} aria-label={t('Remove', 'إزالة')}>
                        <Icon name="x" />
                      </button>
                    </div>
                  ))}
                  <button type="button" className="btn sm ghost self-start" onClick={() => set({ headers: [...d.headers, { k: '', v: '' }] })}>
                    <Icon name="plus" />
                    {t('Add header', 'إضافة ترويسة')}
                  </button>
                </>
              )}
            </div>
          )}

          <label className="field span2">
            <span className="label">{t('What it is good at', 'ما يجيده')}</span>
            <textarea className="input agt-about" rows={3} value={d.description} onChange={(e) => set({ description: e.target.value })} placeholder={t('Checks outgoing letters for reference, date, both languages and a closing line.', 'يدقق الرسائل الصادرة: المرجع والتاريخ واللغتين وعبارة الختام.')} />
            <span className="hint">{t("Sullam's agent reads this to decide when to ask it.", 'يقرأ وكيل سُلّم هذا ليقرّر متى يطلب منه.')}</span>
          </label>
        </div>
      </div>

      <div className="agt-sec">
        <div className="caps">{t('What it may see and do', 'ما يجوز له رؤيته وفعله')}</div>
        <div className="field">
          <span className="label">{t('Where it runs', 'أين يعمل')}</span>
          <div className="admin-res-grid" role="radiogroup">
            {(Object.keys(WHERE_TEXT) as Where[]).map((w) => (
              <button key={w} type="button" role="radio" aria-checked={d.residency === w} className={cx('radio-card', d.residency === w && 'on')} onClick={() => setWhere(w)}>
                <span className="ring" />
                <span className="grow">
                  <b>
                    <Icon name={WHERE_TEXT[w].icon} size={14} />
                    {tx(WHERE_TEXT[w].label)}
                  </b>
                  <span className="small muted block">
                    {tx(WHERE_TEXT[w].text)}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {d.kind === 'acp' && preset?.residency === 'cloud' && <span className="hint">{t('This program sends what it works on to its vendor, so treat it as outside.', 'هذا البرنامج يرسل ما يعمل عليه إلى مورّده، فتعاملوا معه على أنه خارجي.')}</span>}
        </div>
        <div className="field">
          <span className="label">{t('Most sensitive data it may receive', 'أعلى فئة بيانات يجوز أن يتلقاها')}</span>
          <ClassPicker value={d.maxClass} onChange={(c) => set({ maxClass: c, confirmCloud: false })} ceiling="confidential" ceilingWhy={t('Secret material is never handed to another agent.', 'المواد السرية للغاية لا تُسلَّم لأي وكيل آخر.')} />
          <span className="hint">
            {tx(CLASS_TEXT[d.maxClass].text)} {t('If a conversation has touched anything above this, Sullam will not hand it over.', 'إذا لامست المحادثة ما هو أعلى من ذلك، فلن يسلّمها سُلّم.')}
          </span>
          {cloudConfidential && (
            <label className="agt-confirm">
              <input type="checkbox" checked={d.confirmCloud} onChange={(e) => set({ confirmCloud: e.target.checked })} />
              <span>
                <b>{t('Confidential information will be sent outside Sullam.', 'ستُرسل معلومات سرية خارج سُلّم.')}</b> {t('I confirm this agent is approved to receive it.', 'أؤكد أن هذا الوكيل معتمد لتلقيها.')}
              </span>
            </label>
          )}
        </div>
        <div className="field">
          <span className="label">{t('Treat what it does as', 'التعامل مع ما يفعله بوصفه')}</span>
          <div className="admin-res-grid" role="radiogroup">
            {Object.entries(RISK_TEXT).map(([id, r]) => (
              <button key={id} type="button" role="radio" aria-checked={d.risk === id} className={cx('radio-card', d.risk === id && 'on')} onClick={() => set({ risk: id })}>
                <span className="ring" />
                <span className="grow">
                  <b>{tx(r.label)}</b>
                  <span className="small muted block">
                    {tx(r.text)}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <span className="hint">{t('The desk’s rung decides whether that runs or waits for approval, as for Sullam’s own tools.', 'درجة المكتب تحدد ما إذا كان ذلك يُنفَّذ أو ينتظر الموافقة، كما في أدوات سُلّم نفسها.')}</span>
        </div>
        <div className="admin-switch-row">
          <Switch on={d.askFirst} onChange={(v) => set({ askFirst: v })} label={t('Ask a person first', 'طلب إذن شخص أولًا')} />
          <div className="grow">
            <b>{t('Ask a person before every hand-off', 'طلب إذن شخص قبل كل تسليم')}</b>
            <div className="small muted">{t('The person sees exactly what will be sent and to whom.', 'يرى الشخص بالضبط ما سيُرسل وإلى من.')}</div>
          </div>
        </div>
        {d.kind === 'acp' && (
          <div className="admin-switch-row">
            <Switch on={d.shareLibrary} onChange={(v) => set({ shareLibrary: v })} label={t('Library', 'المكتبة')} />
            <div className="grow">
              <b>{t('Let it search the Library while it works', 'السماح له بالبحث في المكتبة أثناء العمل')}</b>
              <div className="small muted">{t('As the person who asked, through a short-lived token. Only if the agent supports it.', 'باسم الشخص الذي طلب، عبر رمز قصير الأجل. فقط إن كان الوكيل يدعم ذلك.')}</div>
            </div>
          </div>
        )}
      </div>

      <div className="agt-sec">
        <div className="caps">{t('Where it is offered', 'أين يُتاح')}</div>
        <div className="field">
          <span className="label">{t('Desks', 'المكاتب')}</span>
          <div className="agt-chips">
            {data.desks.map((x) => (
              <button key={x.id} type="button" className={cx(d.desks.includes(x.id) && 'on')} aria-pressed={d.desks.includes(x.id)} onClick={() => toggleIn('desks', x.id)}>
                {d.desks.includes(x.id) && <Icon name="check" size={12} />}
                {tx(x.name)}
              </button>
            ))}
          </div>
          <span className="hint">{d.desks.length ? t(`Only on ${enN(d.desks.length, 'desk', 'desks')}.`, `على ${num(d.desks.length)} من المكاتب فقط.`) : t('None picked: every desk and plain chat.', 'لم يُختر شيء: كل المكاتب والمحادثات العامة.')}</span>
        </div>
        <div className="field">
          <span className="label">{t('Roles', 'الأدوار')}</span>
          <div className="agt-chips">
            {data.roles.map((x) => (
              <button key={x.id} type="button" className={cx(d.roles.includes(x.id) && 'on')} aria-pressed={d.roles.includes(x.id)} onClick={() => toggleIn('roles', x.id)}>
                {d.roles.includes(x.id) && <Icon name="check" size={12} />}
                {tx(x)}
              </button>
            ))}
          </div>
          <span className="hint">{d.roles.length ? t('Only people with one of these roles.', 'فقط من لديه أحد هذه الأدوار.') : t('None picked: everyone who can use Sullam’s agent.', 'لم يُختر شيء: كل من يستطيع استخدام وكيل سُلّم.')}</span>
        </div>
        <label className="field" style={{ maxWidth: 260 }}>
          <span className="label">{t('Time limit', 'الحد الزمني')}</span>
          <div className="row gap-4">
            <input className="input" type="number" min={5} max={900} value={d.timeoutS} onChange={(e) => set({ timeoutS: Number(e.target.value) || 0 })} style={{ width: 96 }} />
            <span className="small muted">{t('seconds, then it is stopped', 'ثانية، ثم يُوقف')}</span>
          </div>
        </label>
      </div>

      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow wrap-any">
            {err}
          </span>
        </div>
      )}
      <p className="tiny muted">
        {d.kind === 'http'
          ? t('Testing a webhook sends it one short test task.', 'اختبار الخطاف يرسل إليه مهمة اختبار قصيرة واحدة.')
          : d.kind === 'acp'
            ? t('Testing starts the program and opens a session; no task is sent.', 'الاختبار يشغّل البرنامج ويفتح جلسة دون إرسال أي مهمة.')
            : d.kind === 'a2a'
              ? t('Testing reads its public agent card; no task is sent.', 'الاختبار يقرأ بطاقته العامة دون إرسال أي مهمة.')
              : t('Testing lists what the gateway offers; no task is sent.', 'الاختبار يعرض ما تقدّمه البوابة دون إرسال أي مهمة.')}
      </p>
      <div className="row wrap sheet-foot">
        {!existing && (
          <button className="btn ghost" onClick={() => setD(null)}>
            <Icon name="arrow-left" />
            {t('Back', 'رجوع')}
          </button>
        )}
        <span className="grow" />
        <button className="btn ghost" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn" onClick={() => save(false)} disabled={!!saving || !ready}>
          {saving === 'save' && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
        <button className="btn primary" onClick={() => save(true)} disabled={!!saving || !ready}>
          {saving === 'test' ? <Spinner /> : <Icon name="activity" />}
          {t('Save and test', 'حفظ واختبار')}
        </button>
      </div>
    </div>
  );
}

/** After "Save and test": the outcome, and switching it on from here. */
function Saved({ a, r, onSaved }: { a: AgentView; r: { ok: boolean; message: string; latencyMs?: number }; onSaved: () => void }) {
  const { t, num } = useI18n();
  const [busy, setBusy] = useState(false);
  const switchOn = async () => {
    setBusy(true);
    try {
      await api(`agents/${a.id}/enable`, { body: { enabled: true } });
      toast(t(`${a.name} is on. Sullam's agent can now ask it.`, `${a.name} مفعّل. يستطيع وكيل سُلّم الآن أن يطلب منه.`), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col gap-16 rise">
      <div className={cx('admin-test', r.ok ? 'ok' : 'bad')} role="status">
        <Icon name={r.ok ? 'circle-check' : 'circle-x'} />
        <div className="grow">
          <b>
            {r.ok ? t(`${a.name} answered`, `أجاب ${a.name}`) : t('Saved, but the test did not work', 'حُفظ، لكن الاختبار لم ينجح')}
            {r.latencyMs != null && ` · ${num(r.latencyMs)} ${t('ms', 'ملّي ثانية')}`}
          </b>
          <div className="admin-mt4 wrap-any">
            {r.message}
          </div>
        </div>
      </div>
      {a.card && a.card.skills.length > 0 && (
        <div className="agt-skills">
          {a.card.skills.map((s) => (
            <span key={s.id} className="badge outline">
              {s.name}
            </span>
          ))}
        </div>
      )}
      <Callout tone={a.enabled ? 'ok' : 'info'} icon={a.enabled ? 'power' : 'power-off'}>
        {a.enabled ? t('It is switched on.', 'إنه مفعّل.') : t(`It is saved and switched off. When it is on, Sullam's agent sees it as the tool ${a.toolName}.`, `حُفظ وهو متوقف. عند تفعيله يراه وكيل سُلّم بوصفه الأداة ${a.toolName}.`)}
      </Callout>
      <div className="row wrap justify-end">
        <button className="btn ghost" onClick={closeSheet}>
          {t('Done', 'تم')}
        </button>
        {!a.enabled && r.ok && (
          <button className="btn primary" onClick={switchOn} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="power" />}
            {t('Switch it on', 'تفعيله')}
          </button>
        )}
      </div>
    </div>
  );
}

function Picker({ data, onPick, onLocalPreset }: { data: ListData; onPick: (d: Draft) => void; onLocalPreset: (p: AgentPreset) => void }) {
  const { t, tx } = useI18n();
  const presets = useApi<{ presets: AgentPreset[] }>('agents/presets');
  const [q, setQ] = useState('');
  const match = (s: string) => !q || s.toLowerCase().includes(q.trim().toLowerCase());
  const declared = data.local.filter((x) => !x.added && match(`${x.name} ${x.command} ${x.description || ''}`));
  const groups = useMemo(
    () => (['local', 'gateway', 'workflow', 'a2a'] as Group[]).map((g) => ({ g, items: (presets.data?.presets || []).filter((p) => p.group === g && match(`${p.name} ${p.kind} ${tx(p.description)}`)) })),
    [presets.data, q], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const card = (key: string, icon: string, title: string, blurb: string, where: Where, maxClass: DataClass, onClick: () => void, extra?: { text: string; tone?: 'ok' | 'outline' | 'attention' }) => (
    <button key={key} type="button" className="admin-prov" onClick={onClick}>
      <Tile icon={icon} tone="accent" />
      <span className="grow">
        <b>{title}</b>
        <span className="small muted block">
          {blurb}
        </span>
        <span className="admin-prov-badges">
          <WhereChip w={where} />
          <span className={cx('cls', maxClass)}>{tx(CLASS_TEXT[maxClass].label)}</span>
          {extra && <Badge tone={extra.tone || 'outline'}>{extra.text}</Badge>}
        </span>
      </span>
    </button>
  );
  const isDeclared = (p: AgentPreset) => data.local.some((x) => x.id === p.id);
  return (
    <div className="col gap-16">
      <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search: Claude Code, n8n, OpenClaw, A2A…', 'ابحثوا: Claude Code أو n8n أو OpenClaw أو A2A…')} autoFocus />
      <ErrorNote error={presets.error} onRetry={() => presets.reload()} />
      {declared.length > 0 && (
        <div className="col">
          <div className="caps">{t('Ready on this server', 'جاهز على هذا الخادم')}</div>
          <div className="admin-prov-grid stagger">
            {declared.map((x) => card(`l-${x.id}`, 'square-terminal', x.name, x.description || x.command, 'on-premises', 'confidential', () => onPick(fromLocal(x, data)), { text: t('Declared by IT', 'أعلنه فريق التقنية'), tone: 'ok' }))}
          </div>
        </div>
      )}
      {!presets.data && !presets.error ? (
        <Loading lines={4} />
      ) : (
        groups.map(
          ({ g, items }) =>
            items.length > 0 && (
              <div key={g} className="col">
                <div>
                  <div className="caps">{tx(GROUP_TEXT[g].label)}</div>
                  <div className="tiny muted">{tx(GROUP_TEXT[g].sub)}</div>
                </div>
                <div className="admin-prov-grid">
                  {items.map((p) =>
                    p.group === 'local'
                      ? card(p.id, KIND_ICON[p.kind], p.name, tx(p.description), p.residency, p.maxClass, () => (isDeclared(p) && data.allowLocal ? onPick(fromLocal(data.local.find((x) => x.id === p.id)!, data)) : onLocalPreset(p)), isDeclared(p) ? { text: t('Declared by IT', 'أعلنه فريق التقنية'), tone: 'ok' } : { text: t('IT installs it', 'يثبّته فريق التقنية') })
                      : card(p.id, KIND_ICON[p.kind], p.name, tx(p.description), p.residency, p.maxClass, () => onPick(fromPreset(p, data))),
                  )}
                </div>
              </div>
            ),
        )
      )}
      {match('custom webhook gateway a2a') && (
        <div className="col">
          <div className="caps">{t('Start from scratch', 'البدء من الصفر')}</div>
          <div className="agt-scratch">
            <button type="button" className="btn" onClick={() => onPick(blank('openai-agent', data, { residency: 'on-premises' }))}>
              <Icon name="bot" />
              {t('Any OpenAI-style agent endpoint', 'أي واجهة وكيل على نمط OpenAI')}
            </button>
            <button type="button" className="btn" onClick={() => onPick(blank('http', data, { residency: 'on-premises' }))}>
              <Icon name="workflow" />
              {t('Any webhook', 'أي خطاف ويب')}
            </button>
            <button type="button" className="btn" onClick={() => onPick(blank('a2a', data))}>
              <Icon name="network" />
              {t('Any A2A agent', 'أي وكيل A2A')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The admin's agreement to one download through npx, named by package and version. */
function DownloadAgree({ dl, name, checked, onChange }: { dl: { package: string; version: string }; name: string; checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useI18n();
  return (
    <label className="agt-confirm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b>{t(`Download ${dl.package} ${dl.version} from npm.`, `تنزيل ${dl.package} ${dl.version} من npm.`)}</b>{' '}
        {t(`It is the small program that lets Sullam talk to ${name}. Sullam downloads this exact version the first time it starts ${name}, and asks again before a different one.`, `هو البرنامج الصغير الذي يتيح لسُلّم التحدث مع ${name}. ينزّل سُلّم هذا الإصدار بعينه أول مرة يشغّل فيها ${name}، ويسأل من جديد قبل أي إصدار آخر.`)}
      </span>
    </label>
  );
}

/** A local preset IT has not declared yet: what to put in sullam.config.yaml. */
function ItInstructions({ p, onBack }: { p: AgentPreset; onBack: () => void }) {
  const { t, tx } = useI18n();
  const yaml = `agents:\n  allowLocal: true\n  local:\n${(p.yaml || '').replace(/^/gm, '  ')}`;
  return (
    <div className="col gap-16 rise">
      <div className="row">
        <Tile icon={KIND_ICON[p.kind]} tone="accent" />
        <div className="grow">
          <b>{p.name}</b>
          <div className="small muted">{tx(p.description)}</div>
        </div>
      </div>
      <Callout tone="info" icon="server-cog" title={t('IT adds this one on the server', 'يضيف فريق تقنية المعلومات هذا الوكيل على الخادم')}>
        {tx(p.setup)}
      </Callout>
      <div className="col gap-4">
        <div className="row">
          <span className="caps grow">sullam.config.yaml</span>
          <CopyButton icon text={yaml} />
        </div>
        <pre className="admin-pre" dir="ltr">
          {yaml}
        </pre>
        <span className="tiny muted">{t('A value starting with $ is copied from Sullam’s own environment, so keys stay out of the file. After a restart it appears under “Ready on this server”.', 'القيمة التي تبدأ بـ $ تُنسخ من بيئة سُلّم نفسها، فتبقى المفاتيح خارج الملف. بعد إعادة التشغيل يظهر تحت «جاهز على هذا الخادم».')}</span>
      </div>
      <div className="row">
        <button className="btn ghost" onClick={onBack}>
          <Icon name="arrow-left" />
          {t('Back', 'رجوع')}
        </button>
      </div>
    </div>
  );
}
