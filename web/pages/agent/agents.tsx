// Changing one of the person's agents: its name, the one job it owns, its picture, a model and standing
// instructions. The agents are listed in the sidebar (shell/Agents.tsx); each one's details sit beside its
// conversation (pane.tsx), which opens this form.
import { useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Field, Icon, Modal, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { readPic, writePic } from '../../ui/agent-pic.tsx';
import { PicPicker } from '../../shell/Agents.tsx';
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
  pic?: string | null;
  goals: number;
  open: number;
  last: { text: string; at: string } | null;
}


/** The first agent keeps the product's name, said in the reader's language. */
export function useAgentName() {
  const { t } = useI18n();
  return (a: { name: string; is_default?: boolean }) => (a.is_default && a.name === 'Sullam' ? t('Sullam', 'سُلّم') : a.name);
}

export function AgentForm({ agent, onClose, onSaved }: { agent?: AgentInfo; onClose: () => void; onSaved: () => void }) {
  const { t, lang } = useI18n();
  const nameOf = useAgentName();
  const models = useApi<{ aliases: AliasOpt[]; picker: boolean; personal: boolean }>('models/available');
  const [name, setName] = useState(agent ? nameOf(agent) : '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  const [purpose, setPurpose] = useState(agent?.purpose ?? '');
  const [alias, setAlias] = useState(agent?.alias_id ?? '');
  const [pic, setPic] = useState(() => readPic(agent?.pic, agent?.id || ''));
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
      const body = { name: agent?.is_default && name === nameOf(agent) ? agent.name : name, purpose, instructions, aliasId: alias || null, ...(agent?.is_default ? {} : { pic: writePic(pic) }) };
      if (agent) await api(`resident/agents/${agent.id}`, { method: 'PATCH', body });
      else await api('resident/agents', { body });
      toast(agent ? t('Saved', 'تم الحفظ') : t('Assistant added', 'تمت إضافة المساعد'), { tone: 'ok' });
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
    const ok = await confirmDialog({ title: t('Archive this assistant?', 'أرشفة هذا المساعد؟'), body: t('It stops working. Its goals move to Sullam; its journal and past work stay.', 'يتوقف عن العمل، وتنتقل أهدافه إلى سُلّم، ويبقى سجله وعمله السابق.'), confirm: t('Archive', 'أرشفة') });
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
  return (
    <Modal
      open
      onClose={onClose}
      icon={<Icon name="bot" />}
      title={agent ? nameOf(agent) : t('A new assistant', 'مساعد جديد')}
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
            {agent ? t('Save', 'حفظ') : t('Add the assistant', 'إضافة المساعد')}
          </button>
        </>
      }
    >
      <div className="ag2-form">
        <Field label={t('Name', 'الاسم')} hint={agent?.is_default ? undefined : t('On the phone, start a message with @ and this name to ask this agent.', 'على الهاتف، ابدأ الرسالة بـ @ وهذا الاسم لتسأل هذا المساعد.')}>
          <input className="input" dir="auto" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t('Research', 'البحث')} autoFocus={!agent} />
        </Field>
        {!agent?.is_default && (
          <Field label={t('Its job', 'عمله')} hint={t('The one job this assistant owns, in a line. The other assistants see it, so each request goes to the right one.', 'العمل الوحيد الذي يتولاه هذا المساعد، في سطر. يراه المساعدون الآخرون فيذهب كل طلب إلى صاحبه.')}>
            <input className="input" dir="auto" value={purpose} maxLength={160} onChange={(e) => setPurpose(e.target.value)} placeholder={t('Watches my inbox and tells me each morning what matters', 'يراقب بريدي ويخبرني كل صباح بالمهم')} />
          </Field>
        )}
        {!agent?.is_default && (
          <Field label={t('Picture', 'الصورة')}>
            <PicPicker value={pic} onChange={setPic} id={agent?.id || ''} />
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
        <Field label={t('Instructions', 'التعليمات')} hint={t('What this assistant is for and how it should work. It follows them in every goal and message it handles.', 'لأي عمل هذا المساعد وكيف يعمل. يتبعها في كل هدف ورسالة يتولاها.')}>
          <textarea className="textarea" dir="auto" rows={5} value={instructions} maxLength={4000} onChange={(e) => setInstructions(e.target.value)} placeholder={t('Example: keep answers to five bullet points; I work Sunday to Thursday.', 'مثال: اجعل الردود خمس نقاط؛ أعمل من الأحد إلى الخميس.')} />
        </Field>
        <p className="tiny muted ag2-form-note">
          <Icon name="shield-check" size={12} />
          {t('Every assistant asks before it sends or changes anything, whatever its instructions say.', 'كل مساعد يستأذنك قبل أن يرسل أو يغيّر أي شيء، مهما قالت تعليماته.')}
        </p>
      </div>
    </Modal>
  );
}
