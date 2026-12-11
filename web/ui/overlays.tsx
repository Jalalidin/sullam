// Modals, side sheets, menus, toasts and confirm dialogs. Sheets and toasts are opened
// imperatively (openSheet, toast) so any component can show them without prop drilling.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useI18n } from '../lib/i18n.tsx';
import { errorText } from '../lib/errors.ts';
import { useNarrow } from '../lib/viewport.ts';
import { phoneSheet } from './sheet-loader.ts';
import { countdown, toastMs } from './toast-timer.ts';

function store<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => {
      value = v;
      subs.forEach((f) => f());
    },
    sub: (f: () => void) => {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
const focusables = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);

// Open overlays, oldest first. Only the last one answers Escape and Tab, so a confirm dialog over a
// sheet closes on its own and the sheet stays.
const layers: object[] = [];

/**
 * Keyboard behaviour shared by every overlay while `active`: Escape closes it, focus returns to
 * whatever had it before (the trigger) when it closes, and with `trap` focus moves inside and Tab
 * cycles there. The element needs tabIndex={-1} so it can take focus when nothing inside asks for it.
 */
export function useLayer(ref: RefObject<HTMLElement | null>, active: boolean, onClose: () => void, opts: { trap?: boolean } = {}) {
  const trap = opts.trap !== false;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    const id = {};
    layers.push(id);
    const before = document.activeElement as HTMLElement | null;
    const root = ref.current;
    // Keep an autoFocus field inside; otherwise the overlay itself takes focus.
    if (trap && root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
    const on = (e: KeyboardEvent) => {
      if (layers[layers.length - 1] !== id) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      } else if (e.key === 'Tab' && trap && ref.current) {
        const box = ref.current;
        const list = focusables(box);
        const at = document.activeElement as HTMLElement | null;
        const first = list[0];
        const last = list[list.length - 1];
        if (!first) {
          e.preventDefault();
          box.focus();
        } else if (!at || !box.contains(at) || (e.shiftKey ? at === first || at === box : at === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', on, true);
    return () => {
      window.removeEventListener('keydown', on, true);
      const i = layers.indexOf(id);
      if (i >= 0) layers.splice(i, 1);
      // Back to the trigger, unless focus has already moved somewhere outside on purpose.
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || !now.isConnected || root?.contains(now))) before.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trap]);
}

export function Modal({ open, onClose, title, children, footer, wide, icon }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean; icon?: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useLayer(ref, open, onClose);
  // On a phone the dialog is a bottom sheet that can be dragged away (decided once, as it opens).
  const Drag = useMemo(() => (open ? phoneSheet() : null), [open]);
  if (!open) return null;
  const frame = { className: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 } as const;
  const inside = (
    <>
      <div className="modal-head">
        {icon}
        <h2 className="grow" id={titleId}>
          {title}
        </h2>
        <button className="btn icon sm ghost" onClick={onClose} aria-label={t('Close', 'إغلاق')}>
          <X />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </>
  );
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {Drag ? (
        <Drag {...frame} onClose={onClose} setRef={(el) => void (ref.current = el as HTMLDivElement | null)}>
          {inside}
        </Drag>
      ) : (
        <div ref={ref} {...frame}>
          {inside}
        </div>
      )}
    </div>
  );
}

// ---- side sheet -----------------------------------------------------------
interface SheetSpec {
  title: ReactNode;
  width?: number;
  render: () => ReactNode;
  actions?: ReactNode;
}
const sheetStore = store<SheetSpec | null>(null);
// A sheet belongs to the page it was opened on: going to another page (a link, Back, ⌘K) closes it.
// A change to the query alone (?add=1 being cleared) keeps it.
const pagePath = () => window.location.hash.split('?')[0];
let sheetPage = '';
export const openSheet = (s: SheetSpec) => {
  sheetPage = pagePath();
  sheetStore.set(s);
};
export const closeSheet = () => sheetStore.set(null);

export function SheetHost() {
  const s = useSyncExternalStore(sheetStore.sub, sheetStore.get);
  const { t } = useI18n();
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  useLayer(ref, !!s, closeSheet);
  useEffect(() => {
    if (!s) return;
    const on = () => pagePath() !== sheetPage && closeSheet();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [s]);
  const open = !!s;
  const Drag = useMemo(() => (open ? phoneSheet() : null), [open]);
  if (!s) return null;
  const frame = { className: 'sheet', style: { width: `min(${s.width || 560}px, 100vw)` }, role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 } as const;
  const inside = (
    <>
      <div className="sheet-head">
        <div className="grow" id={titleId}>
          {s.title}
        </div>
        {s.actions}
        <button className="btn icon sm ghost" onClick={closeSheet} aria-label={t('Close', 'إغلاق')}>
          <X />
        </button>
      </div>
      <div className="sheet-body">{s.render()}</div>
    </>
  );
  return (
    <div className="sheet-overlay" onMouseDown={(e) => e.target === e.currentTarget && closeSheet()}>
      {Drag ? (
        <Drag as="aside" {...frame} onClose={closeSheet} setRef={(el) => void (ref.current = el)}>
          {inside}
        </Drag>
      ) : (
        <aside ref={ref} {...frame}>
          {inside}
        </aside>
      )}
    </div>
  );
}

// ---- toasts ---------------------------------------------------------------
// A toast closes by itself after a while (toast-timer.ts): pointing at it, focusing inside it or leaving the
// window holds it, and its × closes it. One with an action stays at least ten seconds. Each toast is read out
// once, from one of two live regions that are always on the page: a failure at once, anything else politely.
// The toasts themselves are not a live region, so nothing is read twice. Both regions are aria-atomic="false"
// (role status and role alert are atomic by default), so a second toast reads only its own line, not the first
// one again.
interface ToastSpec {
  id: number;
  text: ReactNode;
  tone?: 'danger' | 'ok';
  action?: { label: string; onClick: () => void };
  ms: number;
}
const toastStore = store<ToastSpec[]>([]);
let toastSeq = 0;
const dropToast = (id: number) => toastStore.set(toastStore.get().filter((t) => t.id !== id));
export function toast(text: ReactNode, opts: { tone?: 'danger' | 'ok'; action?: ToastSpec['action']; ms?: number } = {}) {
  const id = ++toastSeq;
  // The same words again replace the toast already showing rather than stacking a copy of it.
  const same = typeof text === 'string' ? toastStore.get().filter((t) => t.text !== text) : toastStore.get();
  // At most four at once: the oldest gives way.
  toastStore.set([...same.slice(-3), { id, text, tone: opts.tone, action: opts.action, ms: toastMs(opts) }]);
  return id;
}
/** A failure as a toast, in plain words (lib/errors.ts). */
export function toastError(e: unknown, opts: { action?: ToastSpec['action'] } = {}) {
  return toast(errorText(e), { tone: 'danger', action: opts.action });
}
export function ToastHost() {
  const list = useSyncExternalStore(toastStore.sub, toastStore.get);
  // A new toast adds one line to its region and only that line is read (aria-atomic="false", aria-relevant
  // "additions text"); a toast going away is not read. dir="auto" as on the visible toast, for a title in the
  // other script.
  const said = (danger: boolean) =>
    list
      .filter((t) => (t.tone === 'danger') === danger)
      .map((t) => (
        <div key={t.id} dir="auto">
          {t.text}
          {t.action && <> {t.action.label}</>}
        </div>
      ));
  return (
    <>
      <div className="toasts">
        {list.map((t) => (
          <ToastItem key={t.id} spec={t} />
        ))}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions text">
        {said(false)}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="false" aria-relevant="additions text">
        {said(true)}
      </div>
    </>
  );
}
function ToastItem({ spec }: { spec: ToastSpec }) {
  const { t } = useI18n();
  const timer = useRef<ReturnType<typeof countdown> | null>(null);
  useEffect(() => {
    const c = countdown(spec.ms, () => dropToast(spec.id));
    timer.current = c;
    // Not removed while the window is in the background: the person may be reading something else.
    const away = () => c.hold('away', true);
    const back = () => c.hold('away', false);
    if (!document.hasFocus()) away();
    window.addEventListener('blur', away);
    window.addEventListener('focus', back);
    return () => {
      c.stop();
      window.removeEventListener('blur', away);
      window.removeEventListener('focus', back);
    };
  }, [spec.id]);
  return (
    <div
      className={`toast${spec.tone === 'danger' ? ' danger' : ''}`}
      onPointerEnter={() => timer.current?.hold('pointer', true)}
      onPointerLeave={() => timer.current?.hold('pointer', false)}
      onFocus={() => timer.current?.hold('focus', true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && timer.current?.hold('focus', false)}
    >
      <div className="grow" dir="auto">
        {spec.text}
      </div>
      {spec.action && (
        <button
          className="btn sm"
          onClick={() => {
            spec.action!.onClick();
            dropToast(spec.id);
          }}
        >
          {spec.action.label}
        </button>
      )}
      <button className="toast-x" onClick={() => dropToast(spec.id)} aria-label={t('Close', 'إغلاق')}>
        <X />
      </button>
    </div>
  );
}

// ---- confirm --------------------------------------------------------------
interface ConfirmSpec {
  title: ReactNode;
  body?: ReactNode;
  confirm?: string;
  danger?: boolean;
  resolve: (v: boolean) => void;
}
const confirmStore = store<ConfirmSpec | null>(null);
export function confirmDialog(spec: Omit<ConfirmSpec, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => confirmStore.set({ ...spec, resolve }));
}
export function ConfirmHost() {
  const s = useSyncExternalStore(confirmStore.sub, confirmStore.get);
  const { t } = useI18n();
  const close = (v: boolean) => {
    s?.resolve(v);
    confirmStore.set(null);
  };
  if (!s) return null;
  return (
    <Modal
      open
      onClose={() => close(false)}
      title={s.title}
      footer={
        <>
          <button className="btn" onClick={() => close(false)}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className={`btn ${s.danger ? 'danger solid' : 'primary'}`} onClick={() => close(true)} autoFocus>
            {s.confirm || t('Confirm', 'تأكيد')}
          </button>
        </>
      }
    >
      {s.body}
    </Modal>
  );
}

// ---- dropdown menu --------------------------------------------------------
export interface MenuItem {
  label?: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  divider?: boolean;
  heading?: ReactNode;
  disabled?: boolean;
}
export function Dropdown({ trigger, items, align = 'end', up, menuClass, className }: { trigger: (open: boolean, toggle: () => void) => ReactNode; items: MenuItem[]; align?: 'start' | 'end'; up?: boolean; menuClass?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  // On a phone the menu is an action sheet from the bottom edge, in an overlay of its own (decided as
  // it opens, like a dialog), so a frosted bar around the trigger cannot clip or move it.
  const narrow = useNarrow();
  const Drag = useMemo(() => (open && narrow ? phoneSheet() : null), [open, narrow]);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => {
      const at = e.target as Node;
      if (ref.current && !ref.current.contains(at) && !menu.current?.contains(at)) setOpen(false);
    };
    window.addEventListener('mousedown', on);
    return () => window.removeEventListener('mousedown', on);
  }, [open]);
  // Escape closes and focus goes back to the trigger; Tab is left alone and closes the menu below.
  useLayer(menu, open, () => setOpen(false), { trap: false });
  // Opened from the keyboard or not, the first item takes focus so the arrow keys work at once.
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false);
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const list = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') || [])];
    const i = list.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[to]?.focus();
  };
  // Keep tall menus inside the window: measure the room on the side the menu opens towards.
  const [room, setRoom] = useState<number | undefined>();
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setRoom(Math.max(160, Math.floor((up ? r.top : window.innerHeight - r.bottom) - 18)));
  }, [open, up]);
  const list = items.map((it, i) =>
            it.divider ? (
              <hr key={i} />
            ) : it.heading ? (
              <div key={i} className="menu-label">
                {it.heading}
              </div>
            ) : (
              <button
                key={i}
                role="menuitem"
                disabled={it.disabled}
                style={it.danger ? { color: 'var(--danger)' } : it.disabled ? { opacity: 0.5 } : undefined}
                onClick={() => {
                  setOpen(false);
                  it.onClick?.();
                }}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          );
  const sheet = { className: 'menu menu-sheet', role: 'menu', onKeyDown: onKey } as const;
  return (
    <div ref={ref} className={className} style={{ position: 'relative', display: 'inline-flex' }}>
      {trigger(open, () => setOpen((o) => !o))}
      {open && !narrow && (
        <div ref={menu} onKeyDown={onKey} className={menuClass ? `menu ${menuClass}` : 'menu'} style={{ [align === 'end' ? 'insetInlineEnd' : 'insetInlineStart']: 0, ...(up ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }), maxHeight: room, overflowY: 'auto' } as any} role="menu">
          {list}
        </div>
      )}
      {open &&
        narrow &&
        createPortal(
          <div className="overlay menu-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
            {Drag ? (
              <Drag {...sheet} onClose={() => setOpen(false)} setRef={(el) => void (menu.current = el as HTMLDivElement | null)}>
                {list}
              </Drag>
            ) : (
              <div ref={menu} {...sheet}>
                <div className="sheet-grip" aria-hidden>
                  <i />
                </div>
                {list}
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
