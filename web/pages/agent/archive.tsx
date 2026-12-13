// Archiving an assistant: the dialog lists its goals and says they pause, keeping its tool list.
// Moving them to Sullam instead, so they keep running, is the person's choice; it says Sullam's own
// instructions then apply in place of the assistant's. Used by the sidebar menu and the assistant's details.
import { api } from '../../lib/api.ts';
import { confirmDialog } from '../../ui/index.tsx';

type T = (en: string, ar: string) => string;

/** Asks, then archives. Returns false when the person cancelled. */
export async function archiveAssistant(a: { id: string; name: string }, t: T): Promise<boolean> {
  const all = await api<{ goals: { id: string; title: string; agent_id: string | null; status: string }[] }>('resident').catch(() => ({ goals: [] }));
  const goals = (all.goals || []).filter((g) => g.agent_id === a.id && g.status !== 'archived');
  let move = false;
  const ok = await confirmDialog({
    title: t(`Archive ${a.name}?`, `أرشفة ${a.name}؟`),
    body: (
      <>
        <p>{t('It stops working. Its conversation, journal and past work stay.', 'يتوقف عن العمل، وتبقى محادثته وسجله وعمله السابق.')}</p>
        {goals.length > 0 && (
          <>
            <p>
              {goals.length === 1
                ? t(`Its goal pauses and keeps ${a.name}’s tools:`, `يتوقف هدفه ويبقى محصورًا في أدوات ${a.name}:`)
                : t(`Its ${goals.length} goals pause and keep ${a.name}’s tools:`, `تتوقف أهدافه (${goals.length}) وتبقى محصورة في أدوات ${a.name}:`)}
            </p>
            <ul>
              {goals.map((g) => (
                <li key={g.id}>{g.title}</li>
              ))}
            </ul>
            <label className="check">
              <input type="checkbox" onChange={(e) => (move = e.target.checked)} />
              {t(
                `Keep them running as Sullam instead. They keep ${a.name}’s tools, but follow Sullam’s instructions, not ${a.name}’s.`,
                `أبقها تعمل باسم سُلّم بدلًا من ذلك. تبقى محصورة في أدوات ${a.name}، لكنها تتبع تعليمات سُلّم لا تعليمات ${a.name}.`,
              )}
            </label>
          </>
        )}
      </>
    ),
    confirm: t('Archive', 'أرشفة'),
    danger: true,
  });
  if (!ok) return false;
  await api(`resident/agents/${a.id}/archive`, { body: { goals: move ? 'move' : 'pause' } });
  return true;
}
