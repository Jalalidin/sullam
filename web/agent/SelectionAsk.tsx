// Select words in an answer (stage 9C): a small bar over the selection offers "Ask about this", which puts
// the words in the message box as a quote for the person's question, and "Check this", which asks Sullam to
// check that part and correct it if it is wrong. Only with a mouse or trackpad; a phone keeps its own
// selection menu.
import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n.tsx';
import { Icon } from '../ui/index.tsx';

const MAX = 4000;

export function SelectionAsk({ root, onAsk, onCheck }: { root: RefObject<HTMLElement | null>; onAsk: (quote: string) => void; onCheck: (quote: string) => void }) {
  const { t } = useI18n();
  const [at, setAt] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const read = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return setAt(null);
      const text = sel.toString().replace(/\s+\n/g, '\n').trim();
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const el = node instanceof Element ? node : node.parentElement;
      // Only words of one of Sullam's answers, in this conversation.
      if (!el || !root.current?.contains(el) || !el.closest('.chat-answer-body .md') || text.length < 3 || text.length > MAX) return setAt(null);
      const r = range.getBoundingClientRect();
      setAt({ x: r.left + r.width / 2, y: r.top, text });
    };
    const later = () => setTimeout(read, 0);
    const gone = () => window.getSelection()?.isCollapsed && setAt(null);
    const hide = () => setAt(null);
    document.addEventListener('mouseup', later);
    document.addEventListener('keyup', later);
    document.addEventListener('selectionchange', gone);
    window.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('mouseup', later);
      document.removeEventListener('keyup', later);
      document.removeEventListener('selectionchange', gone);
      window.removeEventListener('scroll', hide, true);
    };
  }, [root]);
  if (!at) return null;
  const done = (fn: (q: string) => void) => {
    fn(at.text);
    window.getSelection()?.removeAllRanges();
    setAt(null);
  };
  const top = Math.max(8, at.y - 46);
  const left = Math.min(Math.max(120, at.x), window.innerWidth - 120);
  return createPortal(
    // Pressing a button must not clear the selection first.
    <div className="sel-ask" role="toolbar" aria-label={t('The words you selected', 'الكلمات التي حددتها')} style={{ top, left }} onMouseDown={(e) => e.preventDefault()}>
      <button type="button" onClick={() => done(onAsk)}>
        <Icon name="message-square-reply" size={14} />
        {t('Ask about this', 'اسأل عن هذا')}
      </button>
      <button type="button" onClick={() => done(onCheck)}>
        <Icon name="scan-search" size={14} />
        {t('Check this', 'تحقّق من هذا')}
      </button>
    </div>,
    document.body,
  );
}

/** The selected words as a quote at the top of a message. */
export const quoted = (text: string) =>
  text
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
