// Arabic and English are equal. t('English', 'العربية') picks by language; tx({en, ar}) does the
// same for manifest objects. The provider sets <html lang dir> so the whole shell mirrors.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'en' | 'ar';
export type Bi = string | { en?: string; ar?: string } | null | undefined;

interface I18n {
  lang: Lang;
  dir: 'ltr' | 'rtl';
  setLang: (l: Lang) => void;
  t: (en: string, ar?: string) => string;
  tx: (v: Bi, fallback?: string) => string;
  num: (n: number | null | undefined, opts?: Intl.NumberFormatOptions) => string;
  money: (n: number | null | undefined, currency?: string) => string;
  date: (iso: string | null | undefined, opts?: Intl.DateTimeFormatOptions) => string;
  dateTime: (iso: string | null | undefined) => string;
  rel: (iso: string | null | undefined) => string;
  duration: (ms: number) => string;
}

const KEY = 'sullam.lang';
// Arabic names for the currencies a client is likely to use; anything else keeps its code.
const CURRENCY_AR: Record<string, string> = { AED: 'درهم', SAR: 'ريال سعودي', QAR: 'ريال قطري', OMR: 'ريال عماني', KWD: 'دينار كويتي', BHD: 'دينار بحريني', USD: 'دولار أمريكي', EUR: 'يورو', GBP: 'جنيه إسترليني' };
export const currencyLabel = (code: string, lang: Lang) => (lang === 'ar' ? CURRENCY_AR[code] || code : code);
const Ctx = createContext<I18n>(null as any);

export function initialLang(): Lang {
  const s = localStorage.getItem(KEY);
  return s === 'ar' || s === 'en' ? s : 'en';
}

// The language on screen, for code outside React (errors.ts words a failure in it).
let current: Lang = 'en';
export const currentLang = () => current;

export function I18nProvider({ children, initial }: { children: ReactNode; initial?: Lang }) {
  const [lang, setLangState] = useState<Lang>(initial || initialLang());
  current = lang;
  const setLang = (l: Lang) => {
    localStorage.setItem(KEY, l);
    setLangState(l);
  };
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const value = useMemo<I18n>(() => {
    const locale = lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB';
    const t = (en: string, ar?: string) => (lang === 'ar' && ar ? ar : en);
    const tx = (v: Bi, fallback = '') => {
      if (v == null) return fallback;
      if (typeof v === 'string') return v;
      return (lang === 'ar' ? v.ar || v.en : v.en || v.ar) || fallback;
    };
    const num = (n: number | null | undefined, opts?: Intl.NumberFormatOptions) => (n == null || Number.isNaN(n) ? '—' : new Intl.NumberFormat(locale, opts).format(n));
    // Arabic puts the currency word after the number ("28,350 درهم"), as UAE government documents do.
    const money = (n: number | null | undefined, currency = 'AED') => {
      if (n == null) return '—';
      const v = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
      return lang === 'ar' ? `${v} ${currencyLabel(currency, lang)}` : `${currency} ${v}`;
    };
    const date = (iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) => {
      if (!iso) return '—';
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? String(iso) : new Intl.DateTimeFormat(locale, opts).format(d);
    };
    const dateTime = (iso: string | null | undefined) => date(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const rtf = new Intl.RelativeTimeFormat(lang === 'ar' ? 'ar' : 'en', { numeric: 'auto' });
    const rel = (iso: string | null | undefined) => {
      if (!iso) return '—';
      const diff = (new Date(iso).getTime() - Date.now()) / 1000;
      const a = Math.abs(diff);
      if (a < 45) return t('just now', 'الآن');
      if (a < 3600) return rtf.format(Math.round(diff / 60), 'minute');
      if (a < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
      if (a < 86400 * 7) return rtf.format(Math.round(diff / 86400), 'day');
      return date(iso);
    };
    const duration = (ms: number) => {
      const s = Math.max(0, Math.round(ms / 1000));
      if (s < 60) return lang === 'ar' ? `${s} ث` : `${s}s`;
      const m = Math.floor(s / 60);
      const r = s % 60;
      if (m < 60) return lang === 'ar' ? `${m} د ${r} ث` : `${m}m ${String(r).padStart(2, '0')}s`;
      const h = Math.floor(m / 60);
      if (h < 24) return lang === 'ar' ? `${h} س ${m % 60} د` : `${h}h ${m % 60}m`;
      // Routine waits run for days; minutes no longer matter at that scale.
      const d = Math.floor(h / 24);
      if (h % 24 === 0) return lang === 'ar' ? `${d} ي` : `${d}d`;
      return lang === 'ar' ? `${d} ي ${h % 24} س` : `${d}d ${h % 24}h`;
    };
    return { lang, dir: lang === 'ar' ? 'rtl' : 'ltr', setLang, t, tx, num, money, date, dateTime, rel, duration };
  }, [lang]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);

/** The language most of a string's letters are in, or undefined when it has no Arabic or Latin letters at all. */
function letterLang(s: string | null | undefined): Lang | undefined {
  if (!s) return undefined;
  // Counted in one pass without building lists: an answer being written asks on every paint.
  let ar = 0;
  let lat = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x0600 && c <= 0x06ff) ar++;
    else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) lat++;
  }
  return ar > lat ? 'ar' : lat > 0 ? 'en' : undefined;
}

/** Detects whether a string is mostly Arabic, so mixed threads can align each message to its own language. */
export const isArabic = (s: string | null | undefined) => letterLang(s) === 'ar';

/**
 * The direction and the language of a text in either language, for the element that shows it:
 * `<div {...textLang(s)}>`. `dir` lays it out; `lang` lets a screen reader read it in the right voice and
 * braille table (WCAG 3.1.2), so an Arabic answer on an English screen is not read by an English voice.
 * Both are always set together (scripts/check-style.mts fails on a dir worked out from isArabic alone).
 * `lang` is set even when it matches the page, because an element in the other language around it would
 * otherwise lend it the wrong one. A text with no letters (a number, a date) gets no `lang`, so it keeps
 * the language around it, and the direction `neutral`.
 */
export function textLang(s: string | null | undefined, neutral: 'ltr' | 'rtl' = 'ltr'): { dir: 'ltr' | 'rtl'; lang?: Lang } {
  const lang = letterLang(s);
  return { dir: lang === 'ar' ? 'rtl' : lang === 'en' ? 'ltr' : neutral, lang };
}
