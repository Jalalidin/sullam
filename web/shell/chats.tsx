// What can be done to a conversation from anywhere it is listed: archive it, find it again under
// Archived, restore it, delete it for good. Used by the sidebar's history and the conversation's menu.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { confirmDialog, Icon, Loading, LoadError, Modal, RelTime, Spinner, toast, toastError } from '../ui/index.tsx';

type T = (en: string, ar: string) => string;
export interface ChatRef {
  id: string;
  title: string;
  /** A copy kept from before a message was edited: deleting it leaves the conversation itself alone. */
  version?: boolean;
}

/** Where a conversation brought in from another assistant was had (Settings → General → Bring your chats). */
export const importSourceName = (from: string | null | undefined, t: T) => (from === 'chatgpt' ? 'ChatGPT' : from === 'claude' ? 'Claude' : t('another Sullam', 'سُلّم آخر'));
/** "Imported from ChatGPT": how such a conversation is marked in the lists and at its top. */
export const importedLabel = (from: string, t: T) => t(`Imported from ${importSourceName(from, t)}`, `مستوردة من ${importSourceName(from, t)}`);

/** Open lists of chats (a project's, the conversation's own page) read again when one of them changes. The sidebar's history is told by the server (thread.row). */
export const chatsChanged = () => window.dispatchEvent(new Event('sullam:threads'));

/** Archive: out of the list, nothing lost, found again under Archived. No question asked; Undo is offered. */
/** Puts an archived conversation back in the person's list. */
export async function restoreChat(c: ChatRef, t: T): Promise<boolean> {
  try {
    await api(`threads/${c.id}`, { method: 'PATCH', body: { archived: false } });
  } catch (e) {
    toastError(e);
    return false;
  }
  chatsChanged();
  toast(t('Back in your chats', 'عادت إلى محادثاتك'));
  return true;
}

export async function archiveChat(c: ChatRef, t: T): Promise<boolean> {
  try {
    await api(`threads/${c.id}`, { method: 'PATCH', body: { archived: true } });
  } catch (e) {
    toastError(e);
    return false;
  }
  chatsChanged();
  toast(t('Archived. It is under Archived at the end of your chats.', 'تمت الأرشفة. تجدها ضمن «المؤرشفة» في آخر محادثاتك.'), {
    action: {
      label: t('Undo', 'تراجع'),
      onClick: async () => {
        await api(`threads/${c.id}`, { method: 'PATCH', body: { archived: false } });
        chatsChanged();
      },
    },
  });
  return true;
}

/** Delete for good, after one clear question. `personal`: the work and the files go too. */
export async function deleteChat(c: ChatRef, t: T, personal: boolean): Promise<boolean> {
  const ok = await confirmDialog({
    title: c.version ? t('Delete this earlier version for good?', 'حذف هذه النسخة السابقة نهائيًا؟') : t('Delete this conversation for good?', 'حذف هذه المحادثة نهائيًا؟'),
    body: c.version
      ? t(`This is “${c.title}” as it was before a message was edited. Only this copy is removed; the conversation itself stays. This cannot be undone.`, `هذه «${c.title}» كما كانت قبل تعديل رسالة. تُحذف هذه النسخة فقط وتبقى المحادثة نفسها. لا يمكن التراجع عن ذلك.`)
      : personal
      ? t(
          `“${c.title}” will be removed with its side chats, the files attached in it, its notifications and the work behind its answers. This cannot be undone. Activity keeps a one-line record of each action taken, such as what was sent and what you agreed to or turned down. What Sullam remembers about you stays in Memory.`,
          `ستُحذف «${c.title}» مع محادثاتها الجانبية والملفات المرفقة فيها وإشعاراتها والعمل الذي أنتج إجاباتها. لا يمكن التراجع عن ذلك. يبقى في النشاط سطر واحد عن كل إجراء اتُّخذ، مثل ما أُرسل وما وافقت عليه أو رفضته. ما يتذكره Sullam عنك يبقى في الذاكرة.`,
        )
      : t(`“${c.title}” and its side chats will be removed. This cannot be undone. The record of the work done stays in Activity and the Ledger.`, `ستُحذف «${c.title}» ومحادثاتها الجانبية. لا يمكن التراجع عن ذلك. يبقى سجل العمل المنجز في النشاط والسجل.`),
    confirm: t('Delete', 'حذف'),
    danger: true,
  });
  if (!ok) return false;
  try {
    await api(`threads/${c.id}`, { method: 'DELETE' });
  } catch (e) {
    toastError(e);
    return false;
  }
  chatsChanged();
  toast(t('Deleted', 'تم الحذف'));
  return true;
}

interface ArchivedItem extends ChatRef {
  kind: string;
  updated_at: string;
  messages: number;
  /** A copy kept from before a message was edited. */
  version: boolean;
}

/** Everything archived, newest first: open it, put it back, or delete it for good. */
export function ArchivedChats({ open, onClose, personal }: { open: boolean; onClose: () => void; personal: boolean }) {
  const { t } = useI18n();
  const { data, error, reload } = useApi<{ threads: ArchivedItem[] }>(open ? 'threads?archived=1&limit=300' : null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // What was said in them is searched too, not only their names (#779).
  const [said, setSaid] = useState<{ q: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (open) setQ('');
  }, [open]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return void setSaid(null);
    const id = setTimeout(() => {
      api<{ hits: { id: string }[] }>(`threads/search?archived=only&q=${encodeURIComponent(term)}`)
        .then((r) => setSaid({ q: term, ids: new Set(r.hits.map((h) => h.id)) }))
        .catch(() => {});
    }, 220);
    return () => clearTimeout(id);
  }, [q]);
  const list = useMemo(
    () => (data?.threads || []).filter((c) => !q || c.title.toLowerCase().includes(q.toLowerCase()) || (said?.q === q.trim() && said.ids.has(c.id))),
    [data, q, said],
  );
  const restore = async (c: ArchivedItem) => {
    setBusy(c.id);
    if (await restoreChat(c, t)) await reload(true);
    setBusy(null);
  };
  const remove = async (c: ArchivedItem) => {
    if (await deleteChat(c, t, personal)) await reload(true);
  };
  return (
    <Modal open={open} onClose={onClose} title={t('Archived chats', 'المحادثات المؤرشفة')} icon={<Icon name="archive" />}>
      <div className="arch">
        {(data?.threads.length || 0) > 8 && <input className="input" placeholder={t('Find by name or by what was said', 'ابحث بالاسم أو بما قيل')} aria-label={t('Find by name or by what was said', 'ابحث بالاسم أو بما قيل')} value={q} onChange={(e) => setQ(e.target.value)} />}
        {!data && !error && <Loading lines={3} />}
        {error && !data && <LoadError error={error} onRetry={reload} />}
        {data && !data.threads.length && <p className="muted small arch-empty">{t('Nothing is archived. A conversation you archive leaves your list and waits here.', 'لا شيء مؤرشف. المحادثة التي تؤرشفها تغادر قائمتك وتنتظر هنا.')}</p>}
        {data && !!data.threads.length && !list.length && <p className="muted small arch-empty">{t('No archived chat has that name or those words.', 'لا توجد محادثة مؤرشفة بهذا الاسم أو بهذه الكلمات.')}</p>}
        <ul className="arch-list">
          {list.map((c) => (
            <li key={c.id} className="arch-row">
              <button
                type="button"
                className="arch-open"
                onClick={() => {
                  onClose();
                  navigate(`/chat/${c.id}`);
                }}
              >
                <span className="arch-title" dir="auto">
                  {c.title}
                </span>
                <span className="tiny muted">
                  {c.version ? t('Before an edit', 'قبل تعديل') : c.kind === 'task' ? t('Task', 'مهمة') : c.kind === 'branch' ? t('Branch', 'فرع') : t('Chat', 'محادثة')} · {c.messages} {t(c.messages === 1 ? 'message' : 'messages', c.messages === 1 ? 'رسالة' : 'رسائل')} · <RelTime at={c.updated_at} />
                </span>
              </button>
              <button type="button" className="btn sm" disabled={busy === c.id} onClick={() => void restore(c)}>
                {busy === c.id ? <Spinner /> : <Icon name="archive-restore" />}
                {t('Restore', 'استعادة')}
              </button>
              <button type="button" className="btn icon sm ghost" onClick={() => void remove(c)} title={t('Delete for good', 'حذف نهائي')} aria-label={t(`Delete ${c.title} for good`, `حذف ${c.title} نهائيًا`)}>
                <Icon name="trash-2" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/**
 * A press held for half a second, for touch screens where nothing hovers: opens what a right-click
 * opens with a mouse. The click that follows the hold is swallowed so the row is not also opened.
 */
export function useLongPress(onHold: (el: HTMLElement) => void) {
  const timer = useRef<number | null>(null);
  const held = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const clear = () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse') return;
      held.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      const el = e.currentTarget;
      clear();
      timer.current = window.setTimeout(() => {
        held.current = true;
        onHold(el);
      }, 500);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
      if (!held.current) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      onHold(e.currentTarget);
    },
  };
}
