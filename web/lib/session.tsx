// The signed-in user, tenant branding and theme. Pages call useSession() for the user and can().
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, hub, onPhone, renewPhoneSession, takeRenewedMe, setPhoneDoor } from './api.ts';
import type { Me } from './types.ts';
import { forgetLists } from './thread-rows.ts';
import { DEFAULT_BRAND, brandVars, isHex, resolveRoles } from './palette.ts';

/** Keeps the sign-in chooser's "accounts on this computer" list, newest first. */
export function rememberAccount(id: string) {
  let list: { id: string; at: number }[] = [];
  try {
    list = JSON.parse(localStorage.getItem('sullam.accounts') || '[]');
  } catch {
    list = [];
  }
  list = [{ id, at: Date.now() }, ...(Array.isArray(list) ? list : []).filter((k) => k.id !== id)].slice(0, 5);
  localStorage.setItem('sullam.accounts', JSON.stringify(list));
  localStorage.setItem('sullam.lastPersona', id);
}

interface Session {
  me: Me | null;
  loading: boolean;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
  switchUser: (userId: string) => Promise<void>;
  can: (perm: string) => boolean;
  hasRole: (role: string) => boolean;
  /** What is on screen now. */
  theme: 'light' | 'dark';
  /** What the person chose: one of the two, or to follow the device as it changes through the day. */
  themeChoice: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
}
export type ThemeChoice = 'light' | 'dark' | 'system';

const Ctx = createContext<Session>(null as any);
const THEME_KEY = 'sullam.theme';
const THEME_SET = 'sullam.theme.set';
const deviceDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
/**
 * The stored choice. Until now the device's theme at first launch was written down as if it had been
 * chosen, and never followed again. Once, on the first run of this version: a stored value that matches
 * the device is taken to be that frozen guess and becomes "follow the device"; one that differs was
 * chosen on purpose and stays.
 */
function storedChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (!localStorage.getItem(THEME_SET)) {
      localStorage.setItem(THEME_SET, '2');
      if (v === (deviceDark() ? 'dark' : 'light')) {
        localStorage.setItem(THEME_KEY, 'system');
        return 'system';
      }
    }
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(storedChoice);
  const [dark, setDark] = useState(deviceDark);
  // The device switching between light and dark (at sunset, or by hand) is followed while it is the choice.
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const theme: 'light' | 'dark' = themeChoice === 'system' ? (dark ? 'dark' : 'light') : themeChoice;

  const reload = useCallback(async () => {
    try {
      let m = await api<Me>('me');
      // On the owner's phone with no session (first open today, or it ran out): the device credential
      // gets a new one quietly. Only a phone that was never paired, or was removed, sees the pairing screen.
      if (m.door === 'phone' && !m.user && (await renewPhoneSession())) m = takeRenewedMe() ?? (await api<Me>('me'));
      setPhoneDoor(m.door === 'phone');
      setMe(m);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, themeChoice);
    } catch {
      /* private browsing: the choice lasts for this visit */
    }
  }, [themeChoice]);

  // On the owner's phone only: keep the app's own files, so it opens and says "can't reach your Mac"
  // when the Mac is asleep, instead of the browser's error page (web/public/sw.js stores nothing else).
  useEffect(() => {
    if (me?.door !== 'phone' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Notifications allowed before: the Mac is reminded where to send them (a new address, a reset Mac).
    void import('./push.ts').then((m) => m.keepSubscribed()).catch(() => {});
    // The app opened from its kept copy and the Mac has a newer one: reload now if nothing has been
    // typed yet, else the next time the app comes back to the front.
    const loadedAt = performance.now();
    let waiting = false;
    const typed = () => [...document.querySelectorAll('textarea')].some((t) => (t as HTMLTextAreaElement).value.trim());
    const onMessage = (e: MessageEvent) => {
      // A notification was tapped while the app was open: go where it points.
      if (e.data?.type === 'sullam:open' && typeof e.data.href === 'string') return void (location.hash = e.data.href.startsWith('/') ? e.data.href : `/${e.data.href}`);
      if (e.data?.type !== 'sullam:updated') return;
      if (performance.now() - loadedAt < 6000 && !typed()) location.reload();
      else waiting = true;
    };
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return void (hiddenAt = Date.now());
      if (waiting && hiddenAt && Date.now() - hiddenAt > 5000 && !typed()) location.reload();
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onVisible);
    // The message can come before this page listens: it also compares itself with the kept copy, once
    // the worker has had time to refresh it. At most one such reload a minute.
    const version = (t: string) => t.match(/\/assets\/index-[\w-]+\.js/)?.[0] || '';
    const running = version([...document.scripts].map((x) => x.src).join(' '));
    const compare = async () => {
      try {
        const kept = await (await caches.open('sullam-shell-v1')).match('/');
        const v = kept ? version(await kept.text()) : '';
        if (!v || !running || v === running) return;
        const last = Number(sessionStorage.getItem('sullam.reloadedAt') || 0);
        if (Date.now() - last < 60_000) return;
        if (typed()) return void (waiting = true);
        sessionStorage.setItem('sullam.reloadedAt', String(Date.now()));
        location.reload();
      } catch {
        /* no cache here */
      }
    };
    const timers = [setTimeout(compare, 2500), setTimeout(compare, 7000)];
    return () => {
      timers.forEach(clearTimeout);
      navigator.serviceWorker.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [me?.door]);

  // Client branding: one brand colour from Settings → Branding. It regenerates the brand scale and
  // the hue-matched neutrals for the current theme; status colours stay fixed for accessibility.
  useEffect(() => {
    const root = document.documentElement.style;
    const b = me?.branding;
    const brand = isHex(b?.accent) && b.accent.toLowerCase() !== DEFAULT_BRAND ? b.accent : null;
    const vars = brandVars(brand || DEFAULT_BRAND, theme);
    for (const [k, v] of Object.entries(vars)) brand ? root.setProperty(k, v) : root.removeProperty(k);
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', resolveRoles(theme, brand || DEFAULT_BRAND)['--paper']);
    // One person's own assistant has no organisation to name in the tab, and neither has a computer
    // that is still being set up: it becomes a team only if its owner chooses that.
    const org = me?.workspace ? me.workspace.kind === 'team' : !me?.desktop;
    document.title = b?.orgName && org ? `${b.productName || 'Sullam'} · ${b.orgName}` : b?.productName || 'Sullam';
  }, [me?.branding, me?.workspace?.kind, me?.desktop, theme]);

  const value = useMemo<Session>(() => {
    const roles = me?.user?.roles || [];
    const can = (perm: string) => {
      if (!me?.user) return false;
      if (roles.includes('admin')) return true;
      return roles.some((r) => me.roles?.[r]?.can?.includes(perm));
    };
    return {
      me,
      loading,
      reload,
      signOut: async () => {
        // A phone has no password to sign in with again: leaving means unpairing it.
        await api(onPhone() ? 'phone/unpair' : 'auth/logout', { method: 'POST' });
        hub.close();
        // The sidebar's lists kept on this device go with the person.
        forgetLists();
        // The next person to sign in starts on Home, not on the page this one left open.
        window.location.hash = '#/';
        await reload();
      },
      switchUser: async (userId: string) => {
        await api('auth/demo', { body: { userId } });
        rememberAccount(userId);
        hub.close();
        // Each person opens in their own language.
        localStorage.removeItem('sullam.lang');
        window.location.hash = '#/';
        window.location.reload();
      },
      can,
      hasRole: (r: string) => roles.includes(r),
      theme,
      themeChoice,
      setTheme: setThemeChoice,
    };
  }, [me, loading, reload, theme, themeChoice]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

type Bi2 = { en: string; ar: string };
type AskExample = Bi2 & { action?: 'call' | 'file' };
/** cron + prompt: a ready template that asks Sullam on that schedule and sends you the answer. */
export type RoutineExample = Bi2 & { short: Bi2; cron?: string; prompt?: string };
// Neutral wording for a pack that brings no examples of its own (pack.yaml `examples:`).
const DEFAULT_ASK: AskExample[] = [
  { en: 'What needs my attention today?', ar: 'ما الذي يحتاج إلى انتباهي اليوم؟' },
  { en: 'Summarise what changed this week', ar: 'لخّص ما تغيّر هذا الأسبوع' },
  { en: 'Which procedure applies to this kind of request?', ar: 'ما الإجراء الذي ينطبق على هذا النوع من الطلبات؟' },
];
const DEFAULT_ROUTINES: RoutineExample[] = [
  { en: 'When a record is overdue, remind its owner, wait 3 days, then tell the section head', ar: 'عندما يتأخر سجل، ذكّر المسؤول عنه ثم انتظر 3 أيام وأبلغ رئيس القسم', short: { en: 'Overdue → reminder → escalate', ar: 'تأخر ← تذكير ← تصعيد' } },
  { en: 'Every Sunday at 7:00 send the section heads a summary of open work', ar: 'كل يوم أحد الساعة 7 أرسل إلى رؤساء الأقسام ملخصًا للعمل المفتوح', short: { en: 'Weekly backlog summary', ar: 'ملخص أسبوعي للعمل المفتوح' } },
];
const full = (b: any): Bi2 => ({ en: String(b?.en || ''), ar: String(b?.ar || b?.en || '') });

/** The pack's examples with neutral fallbacks: suggested questions, routine ideas, a sample reference. */
export function useExamples() {
  const ex = useContext(Ctx).me?.examples || {};
  return {
    ask: (ex.ask?.length ? ex.ask.map((a: any): AskExample => ({ ...full(a), ...(a?.action === 'call' || a?.action === 'file' ? { action: a.action } : {}) })) : DEFAULT_ASK) as AskExample[],
    routines: (ex.routines?.length ? ex.routines.map((r: any): RoutineExample => ({ ...full(r), short: full(r.short || r), ...(typeof r?.cron === 'string' && typeof r?.prompt === 'string' ? { cron: r.cron, prompt: r.prompt } : {}) })) : DEFAULT_ROUTINES) as RoutineExample[],
    routineHint: ex.routineHint ? full(ex.routineHint) : { en: 'For example: when a record is overdue, remind its owner and wait 3 days', ar: 'مثال: عندما يتأخر سجل، ذكّر المسؤول عنه ثم انتظر 3 أيام' },
    stepPrompt: ex.stepPrompt ? full(ex.stepPrompt) : { en: 'For example: Summarise this record from approved sources and cite them.', ar: 'مثال: لخّص هذا السجل من المصادر المعتمدة مع ذكرها.' },
    reference: ex.reference || '',
  };
}
export const useUser = () => useContext(Ctx).me?.user!;
