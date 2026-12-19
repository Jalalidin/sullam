// Pointing at a numbered citation in an answer shows where it comes from (stage 7B): the site or the kind
// of source, its title and the passage relied on. One popover at a time; a click still opens the reader.
// Not on touch screens, where a tap opens the reader at once. Keyboard focus on a citation shows it too.
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n.tsx';
import { readWhen, sourceOf } from '../lib/sources.ts';
import type { Citation } from '../lib/types.ts';
import { ICONS } from './icon-set.ts';

const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, one.lastIndexOf(' ', max - 1) > max * 0.6 ? one.lastIndexOf(' ', max - 1) : max - 1)}…`;
};

export function useCitePeek(cites: Citation[] | undefined) {
  const [at, setAt] = useState<{ n: number; el: HTMLElement } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const later = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  const cite = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>('a.cite') : null);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Scrolling, Escape or the citation leaving the page closes it.
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && off();
    window.addEventListener('scroll', off, true);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', off);
    return () => {
      window.removeEventListener('scroll', off, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', off);
    };
  }, [at]);
  const on = !!cites?.length;
  const handlers = on
    ? {
        onPointerOver: (e: PointerEvent<HTMLElement>) => {
          const a = cite(e.target);
          if (!a || e.pointerType === 'touch') return;
          // Moving from one citation to the next shows the next at once.
          later(() => setAt({ n: Number(a.dataset.cite), el: a }), at ? 40 : 260);
        },
        onPointerOut: (e: PointerEvent<HTMLElement>) => {
          const a = cite(e.target);
          if (a && !a.contains(e.relatedTarget as Node)) later(() => setAt(null), 140);
        },
        onFocus: (e: FocusEvent<HTMLElement>) => {
          const a = cite(e.target);
          if (a?.matches(':focus-visible')) later(() => setAt({ n: Number(a.dataset.cite), el: a }), 0);
        },
        onBlur: (e: FocusEvent<HTMLElement>) => cite(e.target) && later(() => setAt(null), 0),
      }
    : {};
  const c = at ? cites?.find((x, i) => (x.n ?? i + 1) === at.n) : undefined;
  const node =
    at && c && document.body.contains(at.el)
      ? createPortal(<Peek c={c} n={at.n} anchor={at.el} onEnter={() => clearTimeout(timer.current)} onLeave={() => later(() => setAt(null), 140)} />, document.body)
      : null;
  return { handlers, node };
}

function Peek({ c, n, anchor, onEnter, onLeave }: { c: Citation; n: number; anchor: HTMLElement; onEnter: () => void; onLeave: () => void }) {
  const { t, date } = useI18n();
  const when = readWhen(c.at, date);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const s = sourceOf(c);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = r.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
    // It starts where the citation starts, in the direction of the text it sits in (an English answer on an
    // Arabic screen still reads left to right).
    const start = getComputedStyle(anchor).direction === 'rtl' ? r.right - w + 8 : r.left - 8;
    setPos({ top, left: Math.min(Math.max(8, start), window.innerWidth - w - 8) });
    anchor.setAttribute('aria-describedby', id);
    return () => anchor.removeAttribute('aria-describedby');
  }, [anchor, id, c]);
  const KIND: Record<string, string> = {
    library: t('From your library', 'من مكتبتك'),
    record: t('A record', 'سجل'),
    attached: t('Attached to this chat', 'مرفق بهذه المحادثة'),
    local: t('On this computer', 'على هذا الجهاز'),
    chat: t('An earlier chat', 'محادثة سابقة'),
  };
  const I = s.icon ? ICONS[s.icon] : null;
  // A web page's place often starts with its site, which the head already shows.
  const at = (s.kind === 'web' && c.locator ? c.locator.replace(s.label, '').replace(/^\s*[·,|–-]\s*/, '') : c.locator || '').trim();
  return (
    <div
      ref={box}
      id={id}
      role="tooltip"
      className="cite-peek"
      style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <div className="cite-peek-head">
        {s.initial ? (
          <span className="src-initial" dir="ltr" aria-hidden>
            {s.initial}
          </span>
        ) : (
          I && <I size={14} aria-hidden />
        )}
        <span className="grow ellipsis" dir={s.kind === 'web' ? 'ltr' : 'auto'}>
          {s.kind === 'web' ? s.label : KIND[s.kind]}
        </span>
        {when && <span className="cite-peek-when">{t(`Read ${when.short}`, `قُرئ ${when.short}`)}</span>}
        <span className="cite-peek-n" dir="ltr">
          {n}
        </span>
      </div>
      <b className="cite-peek-title" dir="auto">
        {clip(c.title, 120)}
        {at ? <span className="cite-peek-at"> · {at}</span> : null}
      </b>
      {c.snippet && (
        <p className="cite-peek-text" dir="auto">
          {clip(c.snippet, 300)}
        </p>
      )}
      <span className="cite-peek-hint">{t('Click to read it where it was found', 'انقر لقراءته في موضعه')}</span>
    </div>
  );
}
