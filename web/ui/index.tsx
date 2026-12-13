// Sullam UI kit. Small, typed wrappers over the CSS in styles/components.css. Every area of the
// app uses these so screens stay consistent and translate cleanly to Arabic.
import type { LucideProps } from 'lucide-react';
import { ICONS, MIRROR } from './icon-set.ts';
import { useEffect, useRef, useState, type ReactNode, type CSSProperties, type KeyboardEvent } from 'react';
import { useI18n, type Bi } from '../lib/i18n.tsx';
import type { DataClass, Rung } from '../lib/types.ts';
import { isOffline } from '../lib/errors.ts';
import { setPageName } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { MARK } from '../lib/mark.ts';

export * from './overlays.tsx';
import { toastError } from './overlays.tsx';
export * from './markdown.tsx';

export const cx = (...c: any[]) => c.filter(Boolean).join(' ');

/**
 * A lucide icon by kebab-case name, e.g. <Icon name="file-badge" />. Only the icons in icon-set.ts are
 * in the build (scripts/gen-icons.mts lists every name in use); unknown names fall back to a circle.
 * An icon that points along the line (MIRROR in icon-set.ts: arrows, chevrons, opening elsewhere, sign in and
 * out, send, side panels) turns round in right to left by itself, and any other icon is drawn as it is in both
 * directions, so never add flip-rtl to an icon. mirror={false} keeps one in MIRROR as drawn, for an icon beside
 * text that has its own direction, where that text's CSS turns it instead.
 */
export function Icon({ name, size = 16, className, style, strokeWidth = 1.75, mirror = true, ...rest }: { name: string; size?: number; mirror?: boolean } & Omit<LucideProps, 'ref'>) {
  const C = ICONS[name] || ICONS.circle;
  return <C size={size} strokeWidth={strokeWidth} className={cx(mirror && MIRROR.has(name) && 'flip-rtl', className) || undefined} style={style} aria-hidden {...rest} />;
}

export function Spinner({ className }: { className?: string }) {
  const { t } = useI18n();
  return <span className={cx('spinner', className)} role="status" aria-label={t('Loading', 'جارٍ التحميل')} />;
}

export function Badge({ tone, children, icon, className, title }: { tone?: 'accent' | 'attention' | 'ok' | 'danger' | 'info' | 'outline' | 'mono'; children: ReactNode; icon?: string; className?: string; title?: string }) {
  return (
    <span className={cx('badge', tone, className)} title={title}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

const CLS_AR: Record<string, string> = { public: 'عام', internal: 'داخلي', confidential: 'سري', secret: 'سري للغاية' };
/**
 * A data-class badge. One person's own assistant has no classification scheme on show, so there the
 * everyday classes are left out; a class the person raised, and the settings that list every class
 * (`always`), still appear.
 */
export function Cls({ c, always }: { c?: DataClass | string | null; always?: boolean }) {
  const { lang } = useI18n();
  const me = useSession()?.me;
  const v = (c || 'internal') as string;
  if (!always && me?.workspace?.kind === 'personal' && (v === 'internal' || v === 'public')) return null;
  return (
    <span className={cx('cls', v)} title={lang === 'ar' ? 'تصنيف البيانات' : 'Data classification'}>
      {lang === 'ar' ? CLS_AR[v] || v : v}
    </span>
  );
}

const RUNGS: Rung[] = ['watch', 'suggest', 'draft', 'act'];
const RUNG_TEXT: Record<Rung, { en: string; ar: string }> = {
  watch: { en: 'Watch', ar: 'مراقبة' },
  suggest: { en: 'Suggest', ar: 'اقتراح' },
  draft: { en: 'Draft', ar: 'مسودة' },
  act: { en: 'Act and report', ar: 'تنفيذ وإبلاغ' },
};
export const rungLabel = (r: Rung, lang: 'en' | 'ar') => RUNG_TEXT[r]?.[lang] || r;

/** Trust Ladder badge: four bars filled to the rung, always with text (never colour alone). */
export function RungBadge({ rung, size, climb, className }: { rung: Rung; size?: 'lg'; climb?: boolean; className?: string }) {
  const { lang, t } = useI18n();
  const idx = RUNGS.indexOf(rung);
  return (
    <span className={cx('rung', size, climb && 'climb', className)} title={t('Trust Ladder rung', 'درجة سلّم الثقة')}>
      <span className="bars" aria-hidden>
        {RUNGS.map((r, i) => (
          <i key={r} className={cx(i <= idx && 'on', i === 3 && 'top')} />
        ))}
      </span>
      {rungLabel(rung, lang)}
    </span>
  );
}

// Eight equal-lightness hues from the palette (--avatar-1..8), all readable with white initials.
const AVATAR_COUNT = 8;
export function Avatar({ name, id, size, className, agent }: { name: string; id?: string; size?: 'sm' | 'lg'; className?: string; agent?: boolean }) {
  const key = id || name;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const initials = name
    .split(/\s+/)
    .filter((p) => p && !/^(al|el|bin|bint)$/i.test(p))
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();
  if (agent)
    return (
      <span className={cx('avatar', size, 'agent', className)} title={name}>
        <Mark size={size === 'sm' ? 13 : size === 'lg' ? 22 : 16} />
      </span>
    );
  return (
    <span className={cx('avatar', size, className)} style={{ background: `var(--avatar-${(h % AVATAR_COUNT) + 1})` }} title={name}>
      {initials}
    </span>
  );
}

/** The Sullam mark: a ladder of four rungs. The top one carries the spark (--mark-top) while Sullam is alive. */
export function Mark({ size = 22, mono }: { size?: number; mono?: boolean }) {
  const { box, rung, rungs } = MARK;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${box} ${box}`} aria-hidden className="mark">
      {/* Rungs strengthen towards the top, and the top one is the spark. Mono (off or stopped) flattens them to one colour. */}
      {rungs.map((r, i) => (
        <rect key={r.y} x={rung.x} y={r.y} width={rung.width} height={rung.height} rx={rung.rx} fill={!mono && i === rungs.length - 1 ? 'var(--mark-top, currentColor)' : 'currentColor'} opacity={mono ? 0.55 : r.opacity} />
      ))}
    </svg>
  );
}

export function Empty({ icon = 'inbox', title, children, action }: { icon?: string; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} />
      <h4>{title}</h4>
      {children && <div className="small">{children}</div>}
      {action && <div className="mt-8">{action}</div>}
    </div>
  );
}

/**
 * A failure said where it happened, with Try again when it can be: the same component as LoadError (stage 9D,
 * one error component), as one line that shows the whole sentence.
 */
export function ErrorNote({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  return <LoadError error={error} onRetry={onRetry} note />;
}

/**
 * A load that failed: a plain message and a Retry button. Use it wherever a page would otherwise
 * keep its skeleton or look empty, e.g. {s.error && !s.data && <LoadError error={s.error} onRetry={s.reload} />}.
 * compact fits sidebars and small panels. An expired session never reaches here (see useApi).
 */
export function LoadError({ error, onRetry, compact, note, className }: { error?: string | null; onRetry?: () => unknown; compact?: boolean; note?: boolean; className?: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  if (!error) return null;
  const offline = isOffline(error);
  const retry = async () => {
    setBusy(true);
    try {
      await onRetry?.();
    } finally {
      setBusy(false);
    }
  };
  const title = offline ? t('Could not reach the server', 'تعذّر الوصول إلى الخادم') : t('This did not load', 'تعذّر تحميل هذا المحتوى');
  const detail = offline ? t('Check your connection, then try again.', 'تحقّق من اتصالك ثم أعد المحاولة.') : error;
  const button = onRetry && (
    <button type="button" className={cx('btn', compact && 'sm')} onClick={retry} disabled={busy}>
      {busy ? <Spinner /> : <Icon name="refresh-cw" />}
      {t('Retry', 'إعادة المحاولة')}
    </button>
  );
  // A failure that is not a load (an action, a job): its own sentence, in full, on one line with Retry.
  if (note)
    return (
      <div className={cx('load-error compact note', className)} role="alert">
        <Icon name="triangle-alert" />
        <span className="grow" dir="auto">
          {offline ? t('Could not connect. Check the connection, then try again.', 'تعذّر الاتصال. تحقّق من الاتصال ثم أعد المحاولة.') : error}
        </span>
        {button}
      </div>
    );
  if (compact)
    return (
      <div className={cx('load-error compact', className)} role="alert">
        <Icon name="triangle-alert" />
        <span className="grow" title={detail}>
          {title}
        </span>
        {button}
      </div>
    );
  return (
    <div className={cx('load-error', className)} role="alert">
      <Icon name="triangle-alert" />
      <h4>{title}</h4>
      <p className="small" dir="auto">
        {detail}
      </p>
      {button}
    </div>
  );
}

export function Loading({ lines = 3 }: { lines?: number }) {
  return (
    <div className="col" aria-busy>
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton" style={{ height: 14, width: `${90 - i * 14}%` }} />
      ))}
    </div>
  );
}

export function PageHead({ eyebrow, title, sub, actions, children }: { eyebrow?: ReactNode; title: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  // A plain-text title names the page in the browser tab (see Shell).
  const name = typeof title === 'string' ? title : '';
  useEffect(() => {
    if (!name) return;
    setPageName(name);
    return () => setPageName('');
  }, [name]);
  // After a navigation the shell parks focus on the main region; the heading takes it over once it exists.
  useEffect(() => {
    if (document.activeElement?.id === 'main') h1.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="page-head">
      <div className="titles">
        {eyebrow && <div className="caps mb-8">{eyebrow}</div>}
        <h1 ref={h1} tabIndex={-1}>
          {title}
        </h1>
        {sub && <p className="sub">{sub}</p>}
        {children}
      </div>
      {actions && <div className="row wrap">{actions}</div>}
    </div>
  );
}

export interface TabDef {
  id: string;
  label: ReactNode;
  count?: number;
  attention?: boolean;
  icon?: string;
}
/**
 * Arrow keys between the choices of a tab row or a segmented control (stage 9D), in reading order (right to
 * left in Arabic), with Home and End: the choice moves with the focus, as the WAI-ARIA patterns describe.
 * Only the chosen one is in the Tab order.
 */
/** Arrow keys, Home and End move along a row of tabs or choices (put on the role="tablist" or radio group). */
export function tabArrows<T>(ids: readonly T[], value: T, onChange: (id: T) => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
    const at = ids.indexOf(value);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : step ? (at + step + ids.length) % ids.length : -1;
    if (next < 0 || !ids.length) return;
    e.preventDefault();
    const list = e.currentTarget; // React clears currentTarget once the handler returns
    onChange(ids[next]);
    requestAnimationFrame(() => list.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')[next]?.focus());
  };
}

export function Tabs({ tabs, value, onChange, className }: { tabs: TabDef[]; value: string; onChange: (id: string) => void; className?: string }) {
  return (
    <div className={cx('tabs', className)} role="tablist" onKeyDown={tabArrows(tabs.map((t) => t.id), value, onChange)}>
      {tabs.map((t, i) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} tabIndex={t.id === value || (i === 0 && !tabs.some((x) => x.id === value)) ? 0 : -1} className={cx('tab', t.id === value && 'on')} onClick={() => onChange(t.id)}>
          {t.icon && <Icon name={t.icon} size={15} />}
          {t.label}
          {t.count != null && t.count > 0 && <span className={cx('count', t.attention && 'attention')}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Seg<T extends string>({ options, value, onChange, className, label }: { options: { id: T; label: ReactNode; icon?: string }[]; value: T; onChange: (v: T) => void; className?: string; label?: string }) {
  return (
    <div className={cx('seg', className)} role="radiogroup" aria-label={label} onKeyDown={tabArrows(options.map((o) => o.id), value, onChange)}>
      {options.map((o, i) => (
        <button key={o.id} role="radio" aria-checked={o.id === value} tabIndex={o.id === value || (i === 0 && !options.some((x) => x.id === value)) ? 0 : -1} className={cx(o.id === value && 'on')} onClick={() => onChange(o.id)} type="button">
          {o.icon && <Icon name={o.icon} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={cx('switch', on && 'on')} onClick={() => onChange(!on)} />;
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('field', className)}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Stat({ value, label, tone, sub }: { value: ReactNode; label: ReactNode; tone?: 'attention' | 'ok' | 'danger'; sub?: ReactNode }) {
  return (
    <div className="stat">
      <span className="v" style={tone ? { color: `var(--${tone})` } : undefined}>
        {value}
      </span>
      <span className="l">{label}</span>
      {sub && <span className="tiny muted">{sub}</span>}
    </div>
  );
}

export function Meter({ value, max = 1, tone, label }: { value: number; max?: number; tone?: 'attention'; label?: string }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return (
    <div className={cx('meter', tone)} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Counts tick up rather than jump (design rule). */
export function CountUp({ value, duration = 600, format }: { value: number; duration?: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      const v = a + (value - a) * (1 - Math.pow(1 - k, 3));
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  const v = Number.isInteger(value) ? Math.round(shown) : shown;
  return <>{format ? format(v) : v}</>;
}

export function RelTime({ at, className }: { at?: string | null; className?: string }) {
  const { rel, dateTime } = useI18n();
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(i);
  }, []);
  if (!at) return null;
  return (
    <time dateTime={at} title={dateTime(at)} className={className}>
      {rel(at)}
    </time>
  );
}

/** Live elapsed timer for running work. */
export function Elapsed({ from, to }: { from: string; to?: string | null }) {
  const { duration } = useI18n();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (to) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [to]);
  return <span className="mono tiny">{duration((to ? new Date(to).getTime() : now) - new Date(from).getTime())}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** Bilingual text from a manifest object. */
export function Tx({ v, fallback }: { v: Bi; fallback?: string }) {
  const { tx } = useI18n();
  return <>{tx(v, fallback)}</>;
}

export function Section({ title, extra, children, style }: { title: ReactNode; extra?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <section style={style}>
      <div className="section-title">
        <h2>{title}</h2>
        {extra && <div className="ms-auto">{extra}</div>}
      </div>
      {children}
    </section>
  );
}

/** An answer as plain text for another app: no source numbers ([3]), no Markdown marks, links as their words and address. */
export function shareText(md: string): string {
  return md
    .replace(/\s?\[\d+(?:[,–-]\s?\d+)*\]/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Share button (round 15): the phone's own share sheet (Messages, WhatsApp, Mail, Notes…) with the answer as
 * plain text. Shown only where the browser has one: iPhone and iPad, Safari on the Mac; the Mac app has Copy.
 */
export function ShareButton({ text, title }: { text: string; title?: string }) {
  const { t } = useI18n();
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return null;
  const say = t('Share', 'مشاركة');
  return (
    <button
      type="button"
      className="btn icon sm ghost"
      title={say}
      aria-label={say}
      onClick={async () => {
        try {
          await navigator.share({ text: shareText(text), ...(title ? { title } : {}) });
        } catch (e) {
          // Closing the share sheet is not an error.
          if ((e as Error)?.name !== 'AbortError') toastError(e);
        }
      }}
    >
      <Icon name="share" />
    </button>
  );
}

/** Copy-to-clipboard button. */
export function CopyButton({ text, label, icon }: { text: string; label?: string; /** Icon only; the name shows as a tooltip. */ icon?: boolean }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  const say = label ?? (done ? t('Copied', 'تم النسخ') : t('Copy', 'نسخ'));
  return (
    <button
      type="button"
      className={icon ? 'btn icon sm ghost' : 'btn sm ghost'}
      title={icon ? say : undefined}
      aria-label={icon ? say : undefined}
      onClick={async () => {
        await navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      <Icon name={done ? 'check' : 'copy'} />
      {!icon && say}
    </button>
  );
}
