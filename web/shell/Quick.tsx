// Quick ask: the small box the desktop app opens over whatever is on screen (a keyboard shortcut,
// or the menu-bar icon). It is the composer of the new-chat screen and nothing else. Sending opens
// the main window on the new chat; Escape or a click beside the box puts it away.
import { useEffect, useRef, useState } from 'react';
import { isArabic, useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import { navigate } from '../lib/router.tsx';
import { desktop } from '../lib/desktop.ts';
import { Icon, Mark, SheetHost, ToastHost, ConfirmHost, toast } from '../ui/index.tsx';
import { Composer, type ComposerHandle } from '../agent/Composer.tsx';
import { fromLink, LINK_TEXT_MAX } from '../../server/invisible.ts';
import './quick.css';

// An open menu, list, dialog or dictation answers Escape itself; only a bare box closes the window.
const POPUPS = '[role="menu"], [role="listbox"], [role="dialog"], [data-esc]';
const focusBox = () => document.querySelector<HTMLTextAreaElement>('.quick .ag-composer textarea')?.focus();

export function Quick() {
  const { t, num } = useI18n();
  const { me, loading, reload } = useSession();
  // Each sent message leaves a fresh, empty box behind for the next time the window opens.
  const [turn, setTurn] = useState(0);
  const box = useRef<ComposerHandle>(null);
  // sullam://ask?text=… (Shortcuts, Siri, a launcher; stage 8E): the words go into the box and wait there.
  // Nothing is sent until the person presses Send.
  // The words come without characters nobody sees, at most LINK_TEXT_MAX of them, and the box says they came
  // from a link (and what was taken out or cut), so the person reads all of what they would send.
  const [fill, setFill] = useState<string | null>(null);
  const [fromLinkNote, setFromLinkNote] = useState<{ removed: number; cut: boolean } | null>(null);
  useEffect(
    () =>
      desktop?.quick?.onFill?.((raw) => {
        const got = fromLink(raw);
        setFromLinkNote({ removed: got.removed, cut: got.cut });
        setFill(got.text);
      }),
    [],
  );
  const boxShown = !loading && !!me?.user && !me.mustChangePassword;
  // "Use clipboard" (stage 9C): what was copied, shown before anything is done with it, then one of three requests.
  const [clip, setClip] = useState<string | null>(null);
  const readClip = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) return toast(t('There is no text on the clipboard.', 'لا يوجد نص في الحافظة.'));
      setClip(text.slice(0, 20_000));
    } catch {
      toast(t('Sullam could not read the clipboard. Paste the text into the box instead.', 'تعذّر على سُلّم قراءة الحافظة. الصق النص في المربع بدلًا من ذلك.'), { tone: 'danger' });
    }
  };
  const useClip = (what: 'rewrite' | 'summarise' | 'translate') => {
    if (!clip) return;
    const ar = isArabic(clip);
    const ask =
      what === 'rewrite'
        ? t('Rewrite this so it reads clearly and naturally. Keep its meaning and its language.', 'أعد صياغة هذا ليُقرأ بوضوح وسلاسة، مع الحفاظ على معناه ولغته.')
        : what === 'summarise'
          ? t('Summarise this in a few lines, in its own language.', 'لخّص هذا في بضعة أسطر، بلغته نفسها.')
          : ar
            ? t('Translate this into English.', 'ترجم هذا إلى الإنجليزية.')
            : t('Translate this into Arabic.', 'ترجم هذا إلى العربية.');
    void box.current?.resend(`${ask}\n\n${clip}`);
    setClip(null);
  };
  useEffect(() => {
    if (fill === null || !boxShown || !box.current) return;
    box.current.fill(fill);
    setFill(null);
    focusBox();
  }, [fill, turn, boxShown]);
  const hide = () => desktop?.quick?.hide();
  const open = (to: string) => (desktop?.quick ? desktop.quick.open(to) : navigate(to));

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('quick-page');
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector(POPUPS)) hide();
    };
    // The window is kept, not rebuilt, between uses: catch up with a sign-out or a new model each time it opens.
    const shown = () => {
      desktop?.quick?.hold(false);
      void reload();
      focusBox();
    };
    // Choosing a file takes the focus away; the box must still be there when the person comes back with it.
    const picking = (e: MouseEvent) => e.target instanceof HTMLInputElement && e.target.type === 'file' && desktop?.quick?.hold(true);
    // Language and theme are chosen in the main window; this one follows.
    const stored = (e: StorageEvent) => (e.key === 'sullam.lang' || e.key === 'sullam.theme') && location.reload();
    window.addEventListener('keydown', key, true);
    window.addEventListener('focus', shown);
    document.addEventListener('click', picking, true);
    window.addEventListener('storage', stored);
    return () => {
      root.classList.remove('quick-page');
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('focus', shown);
      document.removeEventListener('click', picking, true);
      window.removeEventListener('storage', stored);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return null;
  const ready = !!me?.user && !me.mustChangePassword;
  return (
    <div className="quick" onMouseDown={(e) => e.target === e.currentTarget && hide()}>
      <div className="quick-card">
        {ready ? (
          <>
            <Composer
              key={turn}
              control={box}
              autoFocus
              onSent={(r) => {
                setTurn((n) => n + 1);
                setFromLinkNote(null);
                open(`/chat/${r.threadId}`);
              }}
            />
            {fromLinkNote && (
              <div className="quick-from-link tiny" role="note">
                <Icon name="link" size={12} />
                <span>
                  {t('Opened from a link. Read it before you send.', 'فُتح من رابط. اقرأه قبل أن ترسله.')}
                  {fromLinkNote.removed > 0 && ` ${t(`${num(fromLinkNote.removed)} characters nobody sees were taken out.`, `أُزيل منه ${num(fromLinkNote.removed)} من الأحرف التي لا تُرى.`)}`}
                  {fromLinkNote.cut && ` ${t(`It was longer than ${num(LINK_TEXT_MAX)} characters, so the rest was cut.`, `كان أطول من ${num(LINK_TEXT_MAX)} حرف، فقُصّ ما بعدها.`)}`}
                </span>
              </div>
            )}
            {clip ? (
              <div className="quick-clip" role="group" aria-label={t('What you copied', 'ما نسخته')}>
                <span className="quick-clip-text ellipsis" dir="auto" title={clip.slice(0, 400)}>
                  <Icon name="clipboard-paste" size={13} />
                  {clip.replace(/\s+/g, ' ').slice(0, 90)}
                </span>
                <button type="button" className="btn sm" onClick={() => useClip('rewrite')}>
                  {t('Rewrite', 'أعد الصياغة')}
                </button>
                <button type="button" className="btn sm" onClick={() => useClip('summarise')}>
                  {t('Summarise', 'لخّص')}
                </button>
                <button type="button" className="btn sm" onClick={() => useClip('translate')}>
                  {isArabic(clip) ? t('To English', 'إلى الإنجليزية') : t('To Arabic', 'إلى العربية')}
                </button>
                <button type="button" className="btn icon sm ghost" onClick={() => setClip(null)} aria-label={t('Put it away', 'إبعاده')}>
                  <Icon name="x" size={14} />
                </button>
              </div>
            ) : (
              <button type="button" className="quick-chip" onClick={() => void readClip()}>
                <Icon name="clipboard-paste" size={13} />
                {t('Use clipboard', 'استخدم الحافظة')}
              </button>
            )}
          </>
        ) : (
          <div className="quick-note" role="status">
            <Mark size={22} />
            <span className="grow">{me ? t('Sign in to Sullam first.', 'سجّلوا الدخول إلى سُلّم أولًا.') : t('Sullam is not answering.', 'سُلّم لا يستجيب.')}</span>
            <button className="btn primary sm" onClick={() => open('/')}>
              {t('Open Sullam', 'فتح سُلّم')}
            </button>
          </div>
        )}
        <div className="quick-foot">
          <span className="quick-brand">
            <Mark size={14} />
            {t('Sullam', 'سُلّم')}
          </span>
          <span className="grow" />
          {ready && (
            <button type="button" className="quick-link" onClick={() => open('/')}>
              {t('Open Sullam', 'فتح سُلّم')}
              <Icon name="arrow-up-right" size={12} />
            </button>
          )}
          <span className="quick-key">
            <kbd>Esc</kbd>
            {t('to close', 'للإغلاق')}
          </span>
        </div>
      </div>
      <SheetHost />
      <ToastHost />
      <ConfirmHost />
    </div>
  );
}
