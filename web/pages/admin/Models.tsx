// Settings → Models: where each data class is routed, the organisation's model connections, the model
// names people see ("aliases") and what people may choose for themselves.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, Cls, Dropdown, Empty, ErrorNote, Icon, Loading, LoadError, Modal, Spinner, Switch, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { openConnectionSheet, type ConnView } from './ConnectionSheet.tsx';
import {
  CLASS_TEXT,
  CardHead,
  ClassPicker,
  Head,
  ModelBrowser,
  ResidencyChip,
  StatusLine,
  Tile,
  classRank,
  contextCut,
  enN,
  modelName,
  providerOf,
  tokenCount,
  useCatalog,
  useLive,
  type ModelRow,
  type Residency,
  type TestResult,
} from './shared.tsx';

export interface AliasView {
  id: string;
  name: string;
  purpose: string;
  connectionId: string;
  model: string;
  maxClass: DataClass;
  effectiveClass: DataClass;
  isDefault: boolean;
  fallbackAliasId?: string | null;
  connectionName: string;
  connectionName_ar?: string;
  kind: string | null;
  residency: Residency | null;
  enabled: boolean;
  /** What Sullam knows about the model (server/providers/facts.ts). */
  facts?: ModelFacts | null;
}

export interface ModelFacts {
  contextWindow: number;
  maxOutput: number;
  vision: boolean;
  price: { in: number; out: number; cacheRead?: number; cacheWrite?: number } | null;
  billing: 'metered' | 'plan' | 'none';
  known: boolean;
  source: 'admin' | 'learned' | 'provider' | 'catalogue' | 'family' | 'default';
}

interface AdminList {
  connections: (ConnView & { aliases: number })[];
  aliases: AliasView[];
  policy: { userPicker: boolean; personalKeys: boolean; planSignIn: boolean; showThinking: boolean };
  personalCount: number;
  factsDate?: string;
}

export interface LaneRow {
  dataClass: DataClass;
  ok: boolean;
  aliasName?: string | null;
  connectionName?: string;
  connectionName_ar?: string;
  kind?: string;
  residency?: Residency | string | null;
  reason?: string;
}

/** "Where each kind of data goes": one lane per data class, ending at the model it would use now. */
export function RoutingLanes({ rows, compact }: { rows: LaneRow[]; compact?: boolean }) {
  const { t, tx } = useI18n();
  const cat = useCatalog();
  return (
    <div className="admin-lanes">
      {rows.map((r) => (
        <div key={r.dataClass} className={cx('admin-lane', r.ok ? 'ok' : 'blocked')}>
          <div className="cls-col">
            <Cls c={r.dataClass} always />
            {!compact && <span className="tiny muted">{tx(CLASS_TEXT[r.dataClass].text)}</span>}
          </div>
          <span className="arrow" aria-hidden />
          <div className="dest">
            {r.ok ? (
              <>
                <Tile icon={providerOf(cat, r.kind || '')?.icon || 'cpu'} tone="accent" size="sm" />
                <div className="grow">
                  <div className="row wrap gap-4">
                    <b className="ellipsis">{modelName(t, r.aliasName)}</b>
                    {r.residency && <ResidencyChip r={r.residency} />}
                  </div>
                  {!compact && r.connectionName && <div className="tiny muted ellipsis">{t(r.connectionName, r.connectionName_ar || r.connectionName)}</div>}
                </div>
              </>
            ) : (
              <>
                <Icon name="ban" size={15} />
                <div className="grow small">
                  {t('No model may receive this data. Work at this level stops and asks a person.', 'لا يوجد نموذج مسموح له بهذه البيانات. يتوقف العمل بهذا المستوى ويطلب تدخّل شخص.')}
                </div>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Settings → Models. Inside "AI models" (one person's own assistant) it shows only the connections and
 * model names: where each kind of data goes, and what people may choose, are for a team.
 */
export function Models({ route, embedded }: { route: Route; embedded?: boolean }) {
  const { t, tx, num } = useI18n();
  const { me } = useSession();
  const team = me?.workspace?.kind !== 'personal';
  const cat = useCatalog();
  const list = useApi<AdminList>('models/admin');
  const routing = useApi<{ rows: LaneRow[] }>(embedded ? null : 'models/routing');
  const [browse, setBrowse] = useState<ConnView | null>(null);
  const [factsOf, setFactsOf] = useState<AliasView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const reload = () => {
    list.reload(true);
    routing.reload(true);
  };
  useLive(['models.changed'], reload);

  // ⌘K "Connect a model" lands here with ?add=1; "Use a model on this computer" with ?add=local; Settings →
  // Voice with ?add=gemini or ?add=xai, straight to that provider's form.
  const add = route.query.get('add');
  useEffect(() => {
    if (!add || !cat) return;
    setQuery('add', null);
    openConnectionSheet({ catalog: cat, onSaved: reload, only: add === 'local' ? 'local' : undefined, kind: add === 'gemini' || add === 'xai' ? add : undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [add, cat]);

  const d = list.data;
  const conns = d?.connections || [];
  const aliases = d?.aliases || [];

  const connect = () => cat && openConnectionSheet({ catalog: cat, onSaved: reload });

  const test = async (c: ConnView) => {
    setBusy(c.id);
    try {
      const r = await api<TestResult>(`models/connections/${c.id}/test`, { body: {} });
      if (r.ok) toast(t(`${c.name} replied in ${r.latencyMs} ms.`, `ردّ ${c.name} خلال ${num(r.latencyMs)} ملّي ثانية.`), { tone: 'ok' });
      else toast(`${c.name}: ${errorText(r.error || '')}`, { tone: 'danger' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      reload();
    }
  };

  const toggle = async (c: ConnView, enabled: boolean) => {
    try {
      await api(`models/connections/${c.id}`, { method: 'PATCH', body: { enabled } });
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const remove = async (c: ConnView & { aliases: number }) => {
    const ok = await confirmDialog({
      title: t(`Remove ${c.name}?`, `إزالة ${c.name}؟`),
      body: t(
        `Its key is deleted and ${c.aliases} model name(s) that use it are removed. Work that used them falls back to the default.`,
        `يُحذف مفتاحه وتُزال ${num(c.aliases)} من أسماء النماذج التي تستخدمه، ويعود العمل الذي يستخدمها إلى النموذج الافتراضي.`,
      ),
      confirm: t('Remove', 'إزالة'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`models/connections/${c.id}`, { method: 'DELETE' });
      toast(t('Connection removed.', 'أُزيل الاتصال.'));
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const setPolicy = async (patch: Partial<AdminList['policy']>) => {
    try {
      const r = await api<{ policy: AdminList['policy'] }>('models/policy', { method: 'PUT', body: patch });
      list.setData((p) => (p ? { ...p, policy: r.policy } : p!));
    } catch (e) {
      toastError(e);
    }
  };

  const editAlias = (a?: AliasView, preset?: Partial<AliasView>) => d && openAliasSheet({ alias: a, preset, conns: d.connections, aliases, onSaved: reload });

  const makeDefault = async (a: AliasView) => {
    try {
      await api(`models/aliases/${a.id}`, { method: 'PATCH', body: { isDefault: true } });
      toast(t(`"${a.name}" is now the default.`, `أصبح "${modelName(t, a.name)}" النموذج الافتراضي.`), { tone: 'ok' });
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const removeAlias = async (a: AliasView) => {
    if (!(await confirmDialog({ title: t(`Remove "${a.name}"?`, `إزالة "${a.name}"؟`), body: t('People will no longer see this model name.', 'لن يرى الأشخاص اسم النموذج هذا بعد الآن.'), confirm: t('Remove', 'إزالة'), danger: true }))) return;
    try {
      await api(`models/aliases/${a.id}`, { method: 'DELETE' });
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className={embedded ? 'admin-stack admin-embedded' : 'admin-stack'}>
      {embedded ? (
        <div className="admin-subhead">
          <h2>{t('All connections', 'كل الاتصالات')}</h2>
          <button className="btn sm" onClick={connect} disabled={!cat}>
            <Icon name="plus" />
            {t('Connect a model', 'ربط نموذج')}
          </button>
        </div>
      ) : (
        <Head
          id="models"
          actions={
            <button className="btn primary" onClick={connect} disabled={!cat}>
              <Icon name="plus" />
              {t('Connect a model', 'ربط نموذج')}
            </button>
          }
        />
      )}
      <ErrorNote error={list.error} onRetry={() => list.reload()} />

      {team && !embedded && (
        <section className="card">
          <CardHead
            icon="route"
            tone="accent"
            title={t('Where each kind of data goes', 'إلى أين تذهب كل فئة من البيانات')}
            sub={t(
              'Sullam picks the model for every step from the most sensitive source in front of the agent. A model never receives data above its limit.',
              'يختار سُلّم النموذج لكل خطوة بحسب أكثر المصادر حساسية أمام الوكيل. ولا يتلقى أي نموذج بيانات تتجاوز حدّه.',
            )}
          />
          {routing.data ? <RoutingLanes rows={routing.data.rows} /> : <div className="card-body">{routing.error ? <LoadError compact error={routing.error} onRetry={routing.reload} /> : <Loading />}</div>}
        </section>
      )}

      <section className="card">
        <CardHead
          icon="plug"
          title={t('Connections', 'الاتصالات')}
          sub={
            team
              ? t('Each connection is one provider account or model server, with where it runs and the most sensitive data it may receive.', 'كل اتصال هو حساب لدى مزوّد أو خادم نماذج، مع مكان تشغيله وأعلى فئة بيانات يجوز أن يتلقاها.')
              : t('Each connection is one AI account or model server, and where it runs.', 'كل اتصال هو حساب ذكاء اصطناعي أو خادم نماذج، ومكان تشغيله.')
          }
        />
        {list.loading && !d ? (
          <div className="card-body">
            <Loading />
          </div>
        ) : (
          <div className="stagger">
            {conns.map((c) => {
              const p = providerOf(cat, c.kind);
              return (
                <div key={c.id} className={cx('admin-conn', !c.enabled && 'off')}>
                  <Tile icon={p?.icon || 'cpu'} tone={c.enabled ? (c.status?.ok === false ? 'danger' : 'accent') : undefined} />
                  <div className="min-w0">
                    <div className="row wrap gap-4">
                      <span className="admin-conn-name">{t(c.name, c.name_ar || c.name)}</span>
                      {c.builtIn && <Badge tone="outline">{t('Built in', 'مدمج')}</Badge>}
                      {!c.enabled && <Badge>{t('Off', 'متوقف')}</Badge>}
                    </div>
                    <div className="admin-conn-meta">
                      <span className="small muted">{t(p?.label || c.kind, p?.label_ar || p?.label || c.kind)}</span>
                      <ResidencyChip r={c.residency} />
                      {team && (
                        <span className="row gap-4 tiny muted">
                          {t('up to', 'حتى')} <Cls c={c.maxClass} always />
                        </span>
                      )}
                      <span className="tiny muted">
                        {t(enN(c.aliases, 'model name', 'model names'), `${num(c.aliases)} من أسماء النماذج`)}
                      </span>
                      {c.hasKey && (
                        <span className="tiny muted mono" dir="ltr">
                          <Icon name="key-round" size={11} /> {c.keyHint}
                        </span>
                      )}
                    </div>
                    <div className="admin-mt4">
                      {!c.egress.ok ? (
                        <span className="admin-status bad">
                          <Icon name="shield-ban" size={13} />
                          <span>{c.egress.reason}</span>
                        </span>
                      ) : !c.adapter ? (
                        <span className="admin-status bad">{t('No adapter installed for this provider.', 'لا يوجد مكوّن مثبّت لهذا المزوّد.')}</span>
                      ) : (
                        <StatusLine status={c.status} />
                      )}
                    </div>
                  </div>
                  <div className="admin-conn-side">
                    <button className="btn icon sm ghost" onClick={() => test(c)} disabled={busy === c.id || !c.enabled} title={t('Test this connection', 'اختبار هذا الاتصال')} aria-label={t('Test this connection', 'اختبار هذا الاتصال')}>
                      {busy === c.id ? <Spinner /> : <Icon name="activity" />}
                    </button>
                    <Switch on={c.enabled} onChange={(v) => toggle(c, v)} label={t('Turn on or off', 'تشغيل أو إيقاف')} />
                    <Dropdown
                      trigger={(_, toggleMenu) => (
                        <button className="btn icon sm ghost" onClick={toggleMenu} aria-label={t('More', 'المزيد')}>
                          <Icon name="ellipsis" />
                        </button>
                      )}
                      items={[
                        { label: t('List models', 'عرض النماذج'), icon: <Icon name="list" />, onClick: () => setBrowse(c) },
                        { label: t('Add a model name', 'إضافة اسم نموذج'), icon: <Icon name="tag" />, onClick: () => editAlias(undefined, { connectionId: c.id }) },
                        ...(!c.builtIn && cat ? [{ label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: () => openConnectionSheet({ catalog: cat, existing: c, onSaved: reload }) }] : []),
                        ...(!c.builtIn ? [{ divider: true }, { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: () => remove(c) }] : []),
                      ]}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="card">
        <CardHead
          icon="tags"
          title={t('Model names', 'أسماء النماذج')}
          sub={
            team
              ? t('The names people see, such as "Auto". Each points to one model on one connection, and can fall back to another if that model is unavailable.', 'الأسماء التي يراها الأشخاص، مثل "تلقائي". يشير كل اسم إلى نموذج واحد على اتصال واحد، ويمكن أن يعود إلى نموذج آخر عند تعذّره.')
              : t('The names you pick from, such as "Auto"; each points to one model and can fall back to another.', 'الأسماء التي تختار منها، مثل "تلقائي"؛ يشير كل اسم إلى نموذج واحد ويمكن أن يعود إلى غيره.')
          }
          extra={
            <button className="btn icon sm ghost" onClick={() => editAlias()} disabled={!d} title={t('Add a model name', 'إضافة اسم نموذج')} aria-label={t('Add a model name', 'إضافة اسم نموذج')}>
              <Icon name="plus" />
            </button>
          }
        />
        {aliases.length ? (
          <div className="scroll-x">
            <table className="table admin-table">
              <thead>
                <tr>
                  <th>{t('Name', 'الاسم')}</th>
                  <th>{t('Used for', 'الاستخدام')}</th>
                  <th className="admin-hide-sm">{t('Model', 'النموذج')}</th>
                  {team && <th>{t('Up to', 'حتى')}</th>}
                  <th className="admin-hide-sm">{t('If unavailable', 'عند التعذّر')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {aliases.map((a) => (
                  <tr key={a.id} className={cx(!a.enabled && 'off')}>
                    <td>
                      <div className="admin-cell-main">
                        <div className="min-w0">
                          <div className="row gap-4">
                            <b>{modelName(t, a.name)}</b>
                            {a.isDefault && <Badge tone="accent" icon="star">{t('Default', 'افتراضي')}</Badge>}
                          </div>
                          <div className="tiny muted ellipsis">{t(a.connectionName, a.connectionName_ar || a.connectionName)}</div>
                          {a.facts && a.facts.contextWindow < 32_000 && (a.facts.source === 'provider' || a.facts.source === 'learned') ? <div className="tiny wrap-any">{contextCut(t, num, a.facts.contextWindow)}</div> : null}
                        </div>
                      </div>
                    </td>
                    <td className="small admin-nowrap">{tx(cat?.purposes[a.purpose], a.purpose)}</td>
                    <td className="admin-hide-sm">
                      <span className="mono small admin-nowrap" dir="ltr">
                        {a.model}
                      </span>
                      {a.facts && <FactsLine f={a.facts} />}
                    </td>
                    {team && (
                      <td className="admin-nowrap">
                        <Cls c={a.effectiveClass} always />
                      </td>
                    )}
                    <td className="admin-hide-sm small muted">{a.fallbackAliasId ? aliases.find((x) => x.id === a.fallbackAliasId)?.name || '—' : '—'}</td>
                    <td className="actions">
                      <Dropdown
                        trigger={(_, toggleMenu) => (
                          <button className="btn icon sm ghost" onClick={toggleMenu} aria-label={t('More', 'المزيد')}>
                            <Icon name="ellipsis" />
                          </button>
                        )}
                        items={[
                          { label: t('Edit', 'تعديل'), icon: <Icon name="pencil" />, onClick: () => editAlias(a) },
                          ...(a.facts && a.kind !== 'demo' ? [{ label: t('Size and price…', 'الحجم والسعر…'), icon: <Icon name="ruler" />, onClick: () => setFactsOf(a) }] : []),
                          ...(!a.isDefault && a.purpose === 'agent' ? [{ label: t('Make default', 'جعله افتراضيًا'), icon: <Icon name="star" />, onClick: () => makeDefault(a) }] : []),
                          ...(!a.isDefault ? [{ divider: true }, { label: t('Remove', 'إزالة'), icon: <Icon name="trash-2" />, danger: true, onClick: () => removeAlias(a) }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !list.loading && d && <Empty icon="tags" title={t('No model names yet', 'لا توجد أسماء نماذج بعد')} />
        )}
        {aliases.length > 0 && d?.factsDate && (
          <p className="tiny muted models-facts-note">
            {t(
              `How much each model holds and its list price come from models.dev (${d.factsDate}); a local server's own list or what you set with ⋯ → Size and price comes first. Prices are estimates for Settings → Usage.`,
              `حجم ما يتسع له كل نموذج وسعره المعلن من models.dev (${d.factsDate})؛ وتُقدَّم عليهما قائمة الخادم المحلي نفسه أو ما تحدده من ⋯ ← الحجم والسعر. الأسعار تقديرية لصفحة الاستخدام.`,
            )}
          </p>
        )}
      </section>

      {team && !embedded && (
      <section className="card">
        <CardHead icon="users-round" title={t('What people can choose', 'ما يمكن للأشخاص اختياره')} />
        <div className="card-body pt-0">
          <div className="admin-switch-row">
            <Switch on={!!d?.policy.userPicker} onChange={(v) => setPolicy({ userPicker: v })} disabled={!d} label={t('Model picker', 'اختيار النموذج')} />
            <div className="grow">
              <b>{t('People can pick a model when they ask', 'يمكن للأشخاص اختيار النموذج عند الطلب')}</b>
              <div className="small muted">
                {t('Off: everyone sees "Auto" and Sullam chooses. Data-class limits apply either way.', 'عند الإيقاف: يرى الجميع "تلقائي" ويختار سُلّم. تنطبق حدود فئات البيانات في الحالتين.')}
              </div>
            </div>
          </div>
          <div className="admin-switch-row">
            <Switch on={!!d?.policy.personalKeys} onChange={(v) => setPolicy({ personalKeys: v })} disabled={!d} label={t('Personal accounts', 'الحسابات الشخصية')} />
            <div className="grow">
              <b>{t('People can add their own AI accounts', 'يمكن للأشخاص إضافة حساباتهم الخاصة')}</b>
              <div className="small muted">
                {t(
                  `With their own API key, for Internal and Public work only. ${d?.personalCount || 0} added so far.`,
                  `بمفتاحهم الخاص، للعمل الداخلي والعام فقط. أُضيف ${num(d?.personalCount || 0)} حتى الآن.`,
                )}
              </div>
            </div>
          </div>
          <div className="admin-switch-row">
            <Switch on={!!d?.policy.planSignIn} onChange={(v) => setPolicy({ planSignIn: v })} disabled={!d || !d.policy.personalKeys} label={t('Own subscriptions', 'الاشتراكات الخاصة')} />
            <div className="grow">
              <b>{t('People can use their own AI subscriptions', 'يمكن للأشخاص استخدام اشتراكاتهم الخاصة في الذكاء الاصطناعي')}</b>
              <div className="small muted">
                {t(
                  'Through the AI tools already signed in on their computer (Claude Code, Codex, Grok Build) or “Continue with ChatGPT”, for their own Internal and Public work. Meant for Sullam running on a person’s own computer; keep it off on a shared server.',
                  'عبر أدوات الذكاء الاصطناعي المسجّل دخولها على حاسوبهم (Claude Code و Codex و Grok Build) أو «المتابعة باستخدام ChatGPT»، لعملهم الداخلي والعام فقط. مخصّص لسُلّم حين يعمل على حاسوب الشخص نفسه؛ أبقِه متوقفًا على الخادم المشترك.',
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
      )}

      {!embedded && (
        <section className="card">
          <CardHead icon="brain" title={t('While a model works', 'أثناء عمل النموذج')} />
          <div className="card-body pt-0">
            <div className="admin-switch-row">
              <Switch on={d?.policy.showThinking !== false} onChange={(v) => setPolicy({ showThinking: v })} disabled={!d} label={t('Show thinking', 'عرض التفكير')} />
              <div className="grow">
                <b>{t('Show a summary of the model’s thinking under the question', 'عرض ملخص لتفكير النموذج تحت السؤال')}</b>
                <div className="small muted">
                  {t(
                    'Claude, OpenAI and Gemini send it only when asked, so the line under the question does not sit still. It is never part of the answer. Gemini charges for its thinking whether or not the summary is shown, so showing it adds nothing to the cost.',
                    'لا يرسله Claude و OpenAI و Gemini إلا عند طلبه، فلا يبقى السطر تحت السؤال ساكنًا. ولا يكون جزءًا من الإجابة أبدًا. ويحاسب Gemini على تفكيره سواء عُرض الملخص أم لم يُعرض، فلا يزيد عرضه في التكلفة شيئًا.',
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      <Modal open={!!factsOf} onClose={() => setFactsOf(null)} title={factsOf ? t(`Size and price of ${factsOf.model}`, `حجم ${factsOf.model} وسعره`) : ''} icon={<Tile icon="ruler" size="sm" />}>
        {factsOf && (
          <FactsForm
            alias={factsOf}
            onDone={() => {
              setFactsOf(null);
              reload();
            }}
          />
        )}
      </Modal>

      <Modal open={!!browse} onClose={() => setBrowse(null)} title={browse ? t(`Models on ${browse.name}`, `النماذج على ${browse.name}`) : ''} icon={<Tile icon="list" size="sm" />}>
        {browse && (
          <>
            <p className="small muted">{t('Pick a model to give it a name people will see.', 'اختر نموذجًا لتمنحه اسمًا يراه الأشخاص.')}</p>
            <ModelBrowser
              load={() => api<{ ok: boolean; models: ModelRow[]; error?: string }>(`models/connections/${browse.id}/models`)}
              value=""
              onPick={(id) => {
                const c = browse;
                setBrowse(null);
                editAlias(undefined, { connectionId: c.id, model: id, name: id });
              }}
            />
          </>
        )}
      </Modal>
    </div>
  );
}

// ---- what a model holds and costs ------------------------------------------------

function FactsLine({ f }: { f: ModelFacts }) {
  const { t, num } = useI18n();
  if (!f.known && f.source === 'default') return <div className="tiny models-facts unknown">{t('Size not known: set it with ⋯', 'الحجم غير معروف: حدّده من ⋯')}</div>;
  const price =
    f.billing === 'plan'
      ? t('part of your plan', 'ضمن الاشتراك')
      : f.billing === 'none'
        ? t('no charge per request', 'دون رسوم لكل طلب')
        : f.price
          ? t(`USD ${num(f.price.in)} / ${num(f.price.out)} per million`, `${num(f.price.in)} / ${num(f.price.out)} دولار لكل مليون`)
          : t('price not known', 'السعر غير معروف');
  return (
    <div className="tiny muted models-facts" dir="auto">
      {t(`Holds ${tokenCount(f.contextWindow, num)} tokens`, `يتسع لـ ${tokenCount(f.contextWindow, num)} رمز`)} · {price}
      {f.source === 'family' ? t(' · estimated from its family', ' · مقدّر من عائلته') : ''}
    </div>
  );
}

function FactsForm({ alias, onDone }: { alias: AliasView; onDone: () => void }) {
  const { t } = useI18n();
  const f = alias.facts!;
  const [holds, setHolds] = useState(String(f.contextWindow));
  const [writes, setWrites] = useState(String(f.maxOutput));
  const [pin, setPin] = useState(f.price ? String(f.price.in) : '');
  const [pout, setPout] = useState(f.price ? String(f.price.out) : '');
  const [busy, setBusy] = useState(false);
  const send = async (body: Record<string, any>) => {
    setBusy(true);
    try {
      await api('models/facts', { method: 'PUT', body: { connectionId: alias.connectionId, model: alias.model, ...body } });
      toast(body.clear ? t('Back to the catalogue’s figures.', 'عاد إلى أرقام الفهرس.') : t('Saved.', 'حُفظ.'), { tone: 'ok' });
      onDone();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const metered = f.billing === 'metered';
  return (
    <div className="col gap-16">
      <p className="small muted">
        {t('Sullam sizes long work to what a model holds, and estimates cost from its price. Set them for a private or local model, or when the figures below are wrong.', 'يقدّر سُلّم العمل الطويل بحسب ما يتسع له النموذج، ويقدّر التكلفة من سعره. حدّدهما لنموذج خاص أو محلي، أو حين تكون الأرقام أدناه خاطئة.')}
      </p>
      <div className="admin-form">
        <label className="field">
          <span className="label">{t('Holds (tokens)', 'يتسع لـ (رموز)')}</span>
          <input className="input mono" dir="ltr" inputMode="numeric" value={holds} onChange={(e) => setHolds(e.target.value.replace(/[^\d]/g, ''))} />
        </label>
        <label className="field">
          <span className="label">{t('Writes at most (tokens)', 'يكتب حتى (رموز)')}</span>
          <input className="input mono" dir="ltr" inputMode="numeric" value={writes} onChange={(e) => setWrites(e.target.value.replace(/[^\d]/g, ''))} />
        </label>
      </div>
      {metered && (
        <div className="admin-form">
          <label className="field">
            <span className="label">{t('USD per million sent', 'دولار لكل مليون مُرسَل')}</span>
            <input className="input mono" dir="ltr" inputMode="decimal" value={pin} onChange={(e) => setPin(e.target.value.replace(/[^\d.]/g, ''))} />
          </label>
          <label className="field">
            <span className="label">{t('USD per million written', 'دولار لكل مليون مكتوب')}</span>
            <input className="input mono" dir="ltr" inputMode="decimal" value={pout} onChange={(e) => setPout(e.target.value.replace(/[^\d.]/g, ''))} />
          </label>
        </div>
      )}
      <div className="row gap-8 wrap">
        <button className="btn primary" disabled={busy || !holds} onClick={() => void send({ contextWindow: holds, maxOutput: writes || undefined, ...(metered && pin && pout ? { price: { in: pin, out: pout } } : {}) })}>
          {t('Save', 'حفظ')}
        </button>
        {f.source === 'admin' && (
          <button className="btn" disabled={busy} onClick={() => void send({ clear: true })}>
            {t('Use the catalogue’s figures', 'استخدم أرقام الفهرس')}
          </button>
        )}
      </div>
    </div>
  );
}

// ---- model name (alias) sheet --------------------------------------------------

function openAliasSheet(p: { alias?: AliasView; preset?: Partial<AliasView>; conns: ConnView[]; aliases: AliasView[]; onSaved: () => void }) {
  openSheet({
    title: <AliasTitle editing={!!p.alias} />,
    width: 560,
    render: () => <AliasForm {...p} />,
  });
}

function AliasTitle({ editing }: { editing: boolean }) {
  const { t } = useI18n();
  return <h2 className="fs-read">{editing ? t('Edit model name', 'تعديل اسم النموذج') : t('Add a model name', 'إضافة اسم نموذج')}</h2>;
}

function AliasForm({ alias, preset, conns, aliases, onSaved }: { alias?: AliasView; preset?: Partial<AliasView>; conns: ConnView[]; aliases: AliasView[]; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const cat = useCatalog();
  const start = { ...alias, ...preset };
  const [name, setName] = useState(start.name || '');
  const [purpose, setPurpose] = useState(start.purpose || 'agent');
  const [connectionId, setConnectionId] = useState(start.connectionId || conns.find((c) => c.enabled)?.id || conns[0]?.id || '');
  const [model, setModel] = useState(start.model || '');
  const conn = conns.find((c) => c.id === connectionId);
  const [maxClass, setMaxClass] = useState<DataClass>(start.maxClass || conn?.maxClass || 'internal');
  // Up to what the connection allows, and no higher than the clearance of whoever sets it.
  const mine = (useSession().me?.user?.clearance || 'secret') as DataClass;
  const connTop = conn?.maxClass || 'secret';
  const aboveMine = classRank(connTop) > classRank(mine);
  const top = aboveMine ? mine : connTop;
  const shown = classRank(maxClass) > classRank(top) ? top : maxClass;
  const [fallback, setFallback] = useState(start.fallbackAliasId || '');
  const [isDefault, setIsDefault] = useState(!!start.isDefault);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (conn && classRank(maxClass) > classRank(conn.maxClass)) setMaxClass(conn.maxClass);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      const body = { name, purpose, connectionId, model, maxClass: shown, fallbackAliasId: fallback || null, isDefault };
      if (alias) await api(`models/aliases/${alias.id}`, { method: 'PATCH', body });
      else await api('models/aliases', { body });
      toast(t('Saved.', 'تم الحفظ.'), { tone: 'ok' });
      onSaved();
      closeSheet();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const suggestions = (conn && providerOf(cat, conn.kind)?.models) || [];
  return (
    <div className="col gap-16">
      <label className="field">
        <span className="label">{t('Name people see', 'الاسم الذي يراه الأشخاص')}</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Arabic drafting', 'مثل: الصياغة العربية')} autoFocus />
      </label>
      <div className="admin-form">
        <label className="field">
          <span className="label">{t('Used for', 'الاستخدام')}</span>
          <select className="select admin-select" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            {Object.entries(cat?.purposes || { agent: 'Agent work' }).map(([id, l]) => (
              <option key={id} value={id}>
                {tx(l)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">{t('Connection', 'الاتصال')}</span>
          <select className="select admin-select" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            {conns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {!c.enabled ? ` (${t('off', 'متوقف')})` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="field">
        <span className="label">{t('Model id', 'معرّف النموذج')}</span>
        <input className="input mono" dir="ltr" value={model} onChange={(e) => setModel(e.target.value)} placeholder="model-id" spellCheck={false} />
        {conn && <ModelBrowser key={conn.id} load={() => api(`models/connections/${conn.id}/models`)} value={model} onPick={(id) => (setModel(id), !name && setName(id))} suggestions={suggestions} />}
      </div>
      <div className="field">
        <span className="label">{t('Most sensitive data it may receive', 'أعلى فئة بيانات يجوز أن يتلقاها')}</span>
        <ClassPicker value={shown} onChange={setMaxClass} ceiling={top} ceilingWhy={aboveMine ? t('Above your own clearance.', 'أعلى من مستوى اطلاعكم.') : t('Above what this connection allows.', 'أعلى مما يسمح به هذا الاتصال.')} />
        <span className="hint">{tx(CLASS_TEXT[shown].text)}</span>
      </div>
      <label className="field">
        <span className="label">{t('If this model is unavailable, use', 'إذا تعذّر هذا النموذج، استخدم')}</span>
        <select className="select admin-select" value={fallback} onChange={(e) => setFallback(e.target.value)}>
          <option value="">{t('Nothing: stop and say so', 'لا شيء: توقّف وأبلغ')}</option>
          {aliases
            .filter((a) => a.id !== alias?.id)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {modelName(t, a.name)}
              </option>
            ))}
        </select>
        <span className="hint">{t('The fallback still has to allow the data in front of the agent.', 'يجب أن يسمح البديل أيضًا بالبيانات التي أمام الوكيل.')}</span>
      </label>
      {purpose === 'agent' && (
        <div className="admin-switch-row no-line pt-0">
          <Switch on={isDefault} onChange={setIsDefault} disabled={!!alias?.isDefault} label={t('Default', 'افتراضي')} />
          <div className="grow">
            <b>{t('Use this as "Auto" when the data allows', 'استخدمه بوصفه "تلقائي" حين تسمح البيانات')}</b>
            <div className="small muted">{t('Only one model name can be the default.', 'يمكن أن يكون اسم نموذج واحد فقط هو الافتراضي.')}</div>
          </div>
        </div>
      )}
      {err && <div className="admin-test bad"><Icon name="circle-x" /><span className="grow">{err}</span></div>}
      <div className="row justify-end">
        <button className="btn" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" onClick={save} disabled={saving || !name.trim() || !model.trim() || !connectionId}>
          {saving && <Spinner />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}

