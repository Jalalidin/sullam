// The person's agents: one to start with, more up to their own limit, added by them or by Sullam itself.
// Each has a name, the one job it owns, a model and standing instructions; they share what is known about
// the person, and each keeps its own notes and its own journal of what it did, promised and left open.
import { useState } from 'react';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { cx, Field, Icon, Modal, RelTime, Switch, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { aliasName, type AliasOpt } from '../../agent/composer-menus.tsx';

export interface AgentInfo {
  id: string;
  name: string;
  /** The one job it owns, in a line. */
  purpose: string;
  status: 'on' | 'paused';
  madeBy: 'person' | 'assistant';
  instructions: string;
  alias_id: string | null;
  aliasName: string | null;
  is_default: boolean;
  goals: number;
  open: number;
  last: { text: string; at: string } | null;
}

interface Entry {
  id: string;
  kind: 'did' | 'promise' | 'open' | 'note';
  text: string;
  status: 'open' | 'closed';
  due_at: string | null;
  thread_id: string | null;
  created_at: string;
}

/** The first agent keeps the product's name, said in the reader's language. */
export function useAgentName() {
  const { t } = useI18n();
  return (a: { name: string; is_default?: boolean }) => (a.is_default && a.name === 'Sullam' ? t('Sullam', 'سُلّم') : a.name);
}

export function AgentList({ agents, max, cap, makeAgents, onChange }: { agents: AgentInfo[]; max: number; cap?: { min: number; max: number }; makeAgents?: 'ask' | 'free'; onChange: () => void }) {
  const { t, num } = useI18n();
  const [editing, setEditing] = useState<AgentInfo | 'new' | null>(null);
  const on = agents.filter((a) => a.status !== 'paused').length;
  const setPref = async (body: Record<string, unknown>) => {
    try {
      await api('resident/prefs', { method: 'PATCH', body });
      onChange();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>
          {agents.length > 1 ? t('Your agents', 'وكلاؤك') : t('Your agent', 'وكيلك')}
          {agents.length > 1 && <span className="ag2-count">{t(`${num(on)} of ${num(max)}`, `${num(on)} من ${num(max)}`)}</span>}
        </h2>
        {on < max && (
          <button className="btn sm ghost" onClick={() => setEditing('new')}>
            <Icon name="plus" />
            {t('Add an agent', 'إضافة وكيل')}
          </button>
        )}
      </div>
      <div className="ag2-list">
        {agents.map((a) => (
          <AgentRow key={a.id} a={a} onEdit={() => setEditing(a)} />
        ))}
      </div>
      {agents.length === 1 && <p className="tiny muted ag2-agents-note">{t('Add another agent for a different job, with its own model and instructions. All of them share what Sullam remembers about you.', 'أضف وكيلًا آخر لعمل مختلف، بنموذجه وتعليماته. وكلهم يتشاركون ما يتذكره سُلّم عنك.')}</p>}
      {cap && (
        <div className="ag2-agent-rules">
          <label className="ag2-rule">
            <span>
              <b>{t('Let Sullam add agents without asking', 'دع سُلّم يضيف وكلاء دون سؤال')}</b>
              <span className="tiny muted">
                {makeAgents === 'free'
                  ? t('It adds one when a job needs a standing owner, tells you, and you can undo it. It still asks after reading a web page or a connected app.', 'يضيف وكيلًا حين يحتاج عملٌ إلى مسؤول دائم، ويخبرك، ويمكنك التراجع. ويظل يسأل بعد قراءة صفحة ويب أو تطبيق متصل.')
                  : t('Now it shows you the new agent first: its name, its job and its instructions. One tap adds it.', 'الآن يعرض عليك الوكيل الجديد أولًا: اسمه وعمله وتعليماته. نقرة واحدة تضيفه.')}
                {onPhone() && ` ${t('Change this on your Mac.', 'غيّر هذا من الماك.')}`}
              </span>
            </span>
            <Switch on={makeAgents === 'free'} disabled={onPhone()} onChange={(v) => void setPref({ makeAgents: v ? 'free' : 'ask' })} label={t('Let Sullam add agents without asking', 'دع سُلّم يضيف وكلاء دون سؤال')} />
          </label>
          <label className="ag2-rule">
            <span>
              <b>{t('How many agents may be on', 'كم وكيلًا يعمل في آن واحد')}</b>
              <span className="tiny muted">{t('A paused or archived agent frees its place. Each agent that works on its own uses your AI plan.', 'الوكيل المتوقف أو المؤرشف يُخلي مكانه. كل وكيل يعمل بمفرده يستهلك من اشتراكك.')}</span>
            </span>
            <select className="select ag2-cap" value={max} disabled={onPhone()} onChange={(e) => void setPref({ maxAgents: Number(e.target.value) })} aria-label={t('How many agents may be on', 'كم وكيلًا يعمل في آن واحد')}>
              {Array.from({ length: cap.max - cap.min + 1 }, (_, i) => cap.min + i).map((n) => (
                <option key={n} value={n} disabled={n < on}>
                  {num(n)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {editing && <AgentForm agent={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={onChange} />}
    </section>
  );
}

function AgentRow({ a, onEdit }: { a: AgentInfo; onEdit: () => void }) {
  const { t, num } = useI18n();
  const nameOf = useAgentName();
  const name = nameOf(a);
  const bits = [
    a.aliasName || t('Auto model', 'نموذج تلقائي'),
    a.goals ? t(`${num(a.goals)} ${a.goals === 1 ? 'goal' : 'goals'}`, `${num(a.goals)} ${a.goals === 1 ? 'هدف' : 'أهداف'}`) : '',
    a.open ? t(`${num(a.open)} open in its journal`, `${num(a.open)} مفتوحة في سجله`) : '',
  ].filter(Boolean);
  return (
    <div className={cx('ag2-row', a.status === 'paused' && 'paused')}>
      <button className="ag2-row-main ag2-agent" onClick={onEdit}>
        <span className="ag2-agent-mark" aria-hidden>
          {[...name][0]?.toUpperCase()}
        </span>
        <span className="ag2-row-txt">
          <b className="ellipsis" dir="auto">
            {name}
            {a.status === 'paused' && <span className="badge outline ag2-tag">{t('Paused', 'متوقف')}</span>}
            {a.madeBy === 'assistant' && <span className="badge outline ag2-tag" title={t('Sullam added this agent', 'أضاف سُلّم هذا الوكيل')}>{t('Added by Sullam', 'أضافه سُلّم')}</span>}
          </b>
          {/* Its one job first: that is what tells the agents apart. */}
          <span className="tiny muted ellipsis" dir="auto">
            {a.is_default ? t('Coordinates the others and takes anything nobody owns', 'ينسّق بين الآخرين ويتولى ما لا مسؤول له') : a.purpose || (a.instructions ? a.instructions.replace(/\s+/g, ' ') : t('no job written yet', 'لم يُكتب عمله بعد'))}
          </span>
          <span className="tiny muted ellipsis" dir="auto">
            {bits.join(' · ')}
          </span>
        </span>
      </button>
      <button className="btn sm ghost icon" onClick={onEdit} title={t('Change', 'تعديل')} aria-label={t('Change', 'تعديل')}>
        <Icon name="pencil" />
      </button>
    </div>
  );
}

const KIND: Record<Entry['kind'], [string, string]> = {
  did: ['Did', 'أنجز'],
  promise: ['Promised', 'وعد'],
  open: ['Left open', 'بقي مفتوحًا'],
  note: ['Note', 'ملاحظة'],
};

function AgentForm({ agent, onClose, onSaved }: { agent?: AgentInfo; onClose: () => void; onSaved: () => void }) {
  const { t, lang } = useI18n();
  const nameOf = useAgentName();
  const models = useApi<{ aliases: AliasOpt[]; picker: boolean; personal: boolean }>('models/available');
  const journal = useApi<{ entries: Entry[] }>(agent ? `resident/agents/${agent.id}/journal` : null);
  const [name, setName] = useState(agent ? nameOf(agent) : '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  const [purpose, setPurpose] = useState(agent?.purpose ?? '');
  const [alias, setAlias] = useState(agent?.alias_id ?? '');
  const [busy, setBusy] = useState(false);
  const choosable = (models.data?.aliases || []).filter((a) => models.data?.picker || a.personal || a.isDefault);
  // A model chosen earlier that is no longer connected still shows, so saving does not change it silently.
  const missing = alias && models.data && !choosable.some((a) => a.id === alias);
  // As in the chat's model picker: the organisation's models, then each of the person's accounts with its models.
  // The organisation's automatic choice is the empty option, so it is not listed twice.
  const org = choosable.filter((a) => !a.personal && !a.isDefault);
  const groups: [string, AliasOpt[]][] = [];
  for (const a of choosable.filter((x) => x.personal)) {
    const g = a.connectionName || a.name;
    const at = groups.find(([n]) => n === g);
    if (at) at[1].push(a);
    else groups.push([g, [a]]);
  }

  const save = async () => {
    setBusy(true);
    try {
      // The first agent's name is stored as typed, unless the person kept the product's name.
      const body = { name: agent?.is_default && name === nameOf(agent) ? agent.name : name, purpose, instructions, aliasId: alias || null };
      if (agent) await api(`resident/agents/${agent.id}`, { method: 'PATCH', body });
      else await api('resident/agents', { body });
      toast(agent ? t('Saved', 'تم الحفظ') : t('Agent added', 'تمت إضافة الوكيل'), { tone: 'ok' });
      onSaved();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    if (!agent) return;
    const ok = await confirmDialog({ title: t('Archive this agent?', 'أرشفة هذا الوكيل؟'), body: t('It stops working. Its goals move to your first agent; its journal and past work stay.', 'يتوقف عن العمل، وتنتقل أهدافه إلى وكيلك الأول، ويبقى سجله وعمله السابق.'), confirm: t('Archive', 'أرشفة') });
    if (!ok) return;
    try {
      await api(`resident/agents/${agent.id}/archive`, { body: {} });
      onSaved();
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  const pause = async () => {
    if (!agent) return;
    try {
      await api(`resident/agents/${agent.id}/pause`, { body: { paused: agent.status !== 'paused' } });
      toast(agent.status === 'paused' ? t('Turned on', 'تم التشغيل') : t('Paused. Its goals wait and its place is free.', 'متوقف. أهدافه تنتظر ومكانه شاغر.'), { tone: 'ok' });
      onSaved();
      onClose();
    } catch (e) {
      toastError(e);
    }
  };
  const close = async (id: string) => {
    try {
      await api(`resident/journal/${id}/close`, { body: {} });
      journal.reload(true);
      onSaved();
    } catch (e) {
      toastError(e);
    }
  };
  const entries = journal.data?.entries || [];
  const open = entries.filter((e) => e.status === 'open');
  const did = entries.filter((e) => e.kind === 'did').slice(0, 6);

  return (
    <Modal
      open
      onClose={onClose}
      icon={<Icon name="bot" />}
      title={agent ? nameOf(agent) : t('A new agent', 'وكيل جديد')}
      footer={
        <>
          {agent && !agent.is_default && (
            <button className="btn danger ag2-form-left" onClick={archive}>
              {t('Archive', 'أرشفة')}
            </button>
          )}
          {agent && !agent.is_default && (
            <button className="btn" onClick={pause}>
              <Icon name={agent.status === 'paused' ? 'play' : 'pause'} />
              {agent.status === 'paused' ? t('Turn on', 'تشغيل') : t('Pause', 'إيقاف مؤقت')}
            </button>
          )}
          <button className="btn ghost" onClick={onClose}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary" disabled={!name.trim() || busy} onClick={save}>
            {agent ? t('Save', 'حفظ') : t('Add the agent', 'إضافة الوكيل')}
          </button>
        </>
      }
    >
      <div className="ag2-form">
        <Field label={t('Name', 'الاسم')} hint={agent?.is_default ? undefined : t('On the phone, start a message with @ and this name to ask this agent.', 'على الهاتف، ابدأ الرسالة بـ @ وهذا الاسم لتسأل هذا الوكيل.')}>
          <input className="input" dir="auto" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t('Research', 'البحث')} autoFocus={!agent} />
        </Field>
        {!agent?.is_default && (
          <Field label={t('Its job', 'عمله')} hint={t('The one job this agent owns, in a line. The other agents see it, so each request goes to the right one.', 'العمل الوحيد الذي يتولاه هذا الوكيل، في سطر. يراه الوكلاء الآخرون فيذهب كل طلب إلى صاحبه.')}>
            <input className="input" dir="auto" value={purpose} maxLength={160} onChange={(e) => setPurpose(e.target.value)} placeholder={t('Watches my inbox and tells me each morning what matters', 'يراقب بريدي ويخبرني كل صباح بالمهم')} />
          </Field>
        )}
        <Field label={t('Model', 'النموذج')}>
          <select className="select" value={alias} onChange={(e) => setAlias(e.target.value)} disabled={!models.data}>
            <option value="">{t('Auto: the best model for each request', 'تلقائي: أفضل نموذج لكل طلب')}</option>
            {missing && <option value={alias}>{agent?.aliasName || alias}</option>}
            {org.map((a) => (
              <option key={a.id} value={a.id}>
                {aliasName(a, lang)}
              </option>
            ))}
            {groups.map(([group, items]) => (
              <optgroup key={group} label={group}>
                {items.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label || a.name.split(' · ').pop()}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label={t('Instructions', 'التعليمات')} hint={t('What this agent is for and how it should work. It follows them in every goal and message it handles.', 'لأي عمل هذا الوكيل وكيف يعمل. يتبعها في كل هدف ورسالة يتولاها.')}>
          <textarea className="textarea" dir="auto" rows={5} value={instructions} maxLength={4000} onChange={(e) => setInstructions(e.target.value)} placeholder={t('Example: keep answers to five bullet points; I work Sunday to Thursday.', 'مثال: اجعل الردود خمس نقاط؛ أعمل من الأحد إلى الخميس.')} />
        </Field>
        {agent && (
          <div className="ag2-journal">
            <b className="caps">{t('Journal', 'السجل')}</b>
            {!entries.length && <span className="tiny muted">{t('Empty so far. After each run it notes what it did, and keeps what it promised until it is done.', 'فارغ حتى الآن. بعد كل تشغيل يدوّن ما أنجزه، ويحتفظ بما وعد به حتى يُنجز.')}</span>}
            {open.map((e) => (
              <div key={e.id} className="ag2-entry open">
                <span className="tiny ag2-entry-kind">{t(...KIND[e.kind])}</span>
                <span className="ag2-entry-txt" dir="auto">
                  {e.text}
                  {e.due_at && (
                    <span className="tiny muted">
                      {' · '}
                      <RelTime at={e.due_at} />
                    </span>
                  )}
                </span>
                <button className="btn sm ghost" onClick={() => close(e.id)}>
                  {t('Done', 'تم')}
                </button>
              </div>
            ))}
            {did.map((e) => (
              <div key={e.id} className={cx('ag2-entry')}>
                <span className="tiny ag2-entry-kind">{t(...KIND.did)}</span>
                <span className="ag2-entry-txt tiny" dir="auto">
                  {e.thread_id ? <Link to={`/chat/${e.thread_id}`}>{e.text}</Link> : e.text}
                </span>
                <RelTime at={e.created_at} className="tiny muted" />
              </div>
            ))}
          </div>
        )}
        <p className="tiny muted ag2-form-note">
          <Icon name="shield-check" size={12} />
          {t('Every agent asks before it sends or changes anything, whatever its instructions say.', 'كل وكيل يستأذنك قبل أن يرسل أو يغيّر أي شيء، مهما قالت تعليماته.')}
        </p>
      </div>
    </Modal>
  );
}
