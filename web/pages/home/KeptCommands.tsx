// Commands Sullam keeps running for this conversation (stage 17): a line each above the message box, with
// where it listens and Stop. Kept current by the person's own events (commands.changed).
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Icon, toastError } from '../../ui/index.tsx';

type Kept = { id: string; command: string; folder: string; status: 'running' | 'ended'; ports: string[]; threadId: string | null };

export function KeptCommands({ threadId }: { threadId: string }) {
  const { t } = useI18n();
  const { me } = useSession();
  const v = useApi<{ commands: Kept[] }>(`mac/commands?thread=${encodeURIComponent(threadId)}`);
  useEvents(me?.user?.id ? [`user:${me.user.id}`] : null, (ev) => {
    if (ev.type === 'commands.changed' && ev.data?.threadId === threadId) v.reload(true);
  });
  const running = (v.data?.commands || []).filter((c) => c.status === 'running');
  if (!running.length) return null;
  const stop = async (id: string) => {
    try {
      await api(`mac/commands/${encodeURIComponent(id)}/stop`, { method: 'POST' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="chat-plan chat-kept">
      {running.map((c) => (
        <div key={c.id} className="chat-plan-head">
          <Icon name="square-terminal" size={14} />
          <span className="chat-plan-at">{t('Running', 'يعمل')}</span>
          <span className="chat-plan-now ellipsis" dir="ltr" title={c.command}>
            {c.ports[0] ? `http://${c.ports[0]}` : c.command}
          </span>
          <span className="grow" />
          <button type="button" className="btn sm" onClick={() => void stop(c.id)}>
            {t('Stop', 'إيقاف')}
          </button>
        </div>
      ))}
    </div>
  );
}
