// ⌘K palette: one search box for chats, projects, desks, documents, records, routines and jobs.
// Empty query shows what needs the user first, then recents, then quick actions.
// Keys: ↑/↓ move, Enter opens, ←/→ change type (when the box is empty), Tab composes a request, Esc closes.
import { openShortcuts } from './Shortcuts.tsx';
import { openCapabilities } from './Capabilities.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { askNow, navigate } from '../lib/router.tsx';
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import type { SearchHit } from '../lib/types.ts';
import { cx, Icon, Kbd, Spinner, useLayer } from '../ui/index.tsx';
import { AREAS } from '../routes.tsx';
import { setPalette } from './panel.ts';

type Kind = 'all' | 'chat' | 'project' | 'desk' | 'document' | 'record' | 'routine' | 'job';

const KIND_ICON: Record<string, string> = {
  chat: 'message-square',
  project: 'folder',
  desk: 'briefcase-business',
  document: 'file-text',
  record: 'table-2',
  routine: 'workflow',
  job: 'list-checks',
  person: 'user-round',
  module: 'blocks',
  action: 'corner-down-right',
  skill: 'wand-sparkles',
};

interface Item {
  key: string;
  title: string;
  subtitle?: string;
  icon: string;
  attention?: boolean;
  badge?: string;
  run: () => void;
}

export function CommandPalette() {
  const { t, tx, lang, setLang } = useI18n();
  const { can, theme, setTheme } = useSession();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [hits, setHits] = useState<SearchHit[]>([]);
  // The kinds with more hits than are shown (issue 728).
  const [more, setMore] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const KINDS: { id: Kind; label: string; all?: string }[] = [
    { id: 'all', label: t('All', 'الكل') },
    { id: 'chat', label: t('Chats', 'المحادثات'), all: t('See all chats', 'عرض كل المحادثات') },
    { id: 'project', label: t('Projects', 'المشاريع'), all: t('See all projects', 'عرض كل المشاريع') },
    { id: 'desk', label: t('Desks', 'المكاتب'), all: t('See all desks', 'عرض كل المكاتب') },
    { id: 'document', label: t('Documents', 'المستندات') },
    { id: 'record', label: t('Records', 'السجلات'), all: t('See all records', 'عرض كل السجلات') },
    { id: 'routine', label: t('Workflows', 'مسارات العمل'), all: t('See all workflows', 'عرض كل مسارات العمل') },
    { id: 'job', label: t('Jobs', 'المهام'), all: t('See all jobs', 'عرض كل المهام') },
  ];
  // With words typed, a type tab asks for that kind alone, up to 50, rather than filtering the few of "All".
  const tab = q && kind !== 'all' ? kind : 'all';
  const LIMIT = 50;

  const close = () => setPalette(false);

  // Focus returns to where it was when the palette closes. Tab has its own meaning here (see onKey).
  const box = useRef<HTMLDivElement>(null);
  useLayer(box, true, close, { trap: false });
  useEffect(() => {
    input.current?.focus();
  }, []);

  // Debounced search; an empty query asks providers for recent and attention items.
  useEffect(() => {
    const ctl = new AbortController();
    setBusy(true);
    const h = setTimeout(async () => {
      try {
        const r = await api<{ hits: SearchHit[]; more?: string[] }>(`search?q=${encodeURIComponent(q)}&limit=${tab !== 'all' ? LIMIT : q ? 8 : 6}${tab !== 'all' ? `&kind=${tab}` : ''}`, { signal: ctl.signal });
        setHits(r.hits || []);
        setMore(r.more || []);
      } catch {
        /* aborted or offline: keep the last results */
      } finally {
        if (!ctl.signal.aborted) setBusy(false);
      }
    }, 120);
    return () => {
      clearTimeout(h);
      ctl.abort();
    };
  }, [q, tab]);

  const go = (to: string) => {
    close();
    navigate(to.replace(/^#/, ''));
  };

  const compose = () => {
    const text = q.trim();
    close();
    if (text) askNow(text);
    else navigate('/?focus=1');
  };

  const groups = useMemo(() => {
    const shown = kind === 'all' ? hits : hits.filter((h) => h.kind === kind);
    const toItem = (h: SearchHit): Item => ({
      key: `${h.kind}:${h.id}`,
      title: h.title,
      subtitle: h.subtitle,
      icon: h.icon || KIND_ICON[h.kind] || 'circle',
      attention: h.attention,
      badge: h.badge,
      run: () => go(h.href),
    });
    const out: { label: string; items: Item[] }[] = [];
    // Pages that are not in the sidebar are reached from here by name: Activity, Skills, Memory, Settings.
    const places: Item[] = AREAS.filter((a) => a.id !== 'home' && (!a.perm || can(a.perm))).map((a) => ({ key: `p:${a.id}`, title: tx(a.label), icon: a.icon, run: () => go(a.href) }));
    if (!q) {
      const attn = shown.filter((h) => h.attention);
      const rest = shown.filter((h) => !h.attention);
      if (attn.length) out.push({ label: t('Needs attention', 'بحاجة لانتباهك'), items: attn.map(toItem) });
      if (rest.length) out.push({ label: t('Recents', 'الأحدث'), items: rest.slice(0, 10).map(toItem) });
      if (kind === 'all') {
        const actions: Item[] = [
          { key: 'a:new', title: t('New chat', 'محادثة جديدة'), icon: 'message-square-plus', run: () => go('/?focus=1') },
          { key: 'a:project', title: t('New project', 'مشروع جديد'), icon: 'folder-plus', run: () => go('/projects?new=1') },
          { key: 'a:meeting', title: t('Start a meeting', 'بدء اجتماع'), icon: 'users', run: () => go('/meeting/new') },
          { key: 'a:act', title: t('See all activity', 'عرض كل النشاط'), icon: 'activity', run: () => go('/activity') },
          { key: 'a:skills', title: t('Skills', 'المهارات'), icon: 'wand-sparkles', run: () => go('/skills') },
          { key: 'a:memory', title: t('Memory', 'الذاكرة'), icon: 'brain', run: () => go('/memory') },
          { key: 'a:settings', title: t('Settings', 'الإعدادات'), icon: 'settings', run: () => go('/settings') },
          { key: 'a:keys', title: t('Keyboard shortcuts', 'اختصارات لوحة المفاتيح'), icon: 'keyboard', run: () => (close(), openShortcuts()) },
          { key: 'a:caps', title: t('What Sullam can do', 'ما يستطيع سُلّم فعله'), icon: 'sparkles', run: () => (close(), openCapabilities()) },
        ];
        if (can('admin')) actions.push({ key: 'a:models', title: t('Connect a model', 'ربط نموذج'), icon: 'cpu', run: () => go('/settings/models') });
        actions.push(
          { key: 'a:lang', title: lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية', icon: 'languages', run: () => (close(), setLang(lang === 'ar' ? 'en' : 'ar')) },
          { key: 'a:theme', title: theme === 'dark' ? t('Light theme', 'المظهر الفاتح') : t('Dark theme', 'المظهر الداكن'), icon: theme === 'dark' ? 'sun' : 'moon', run: () => (close(), setTheme(theme === 'dark' ? 'light' : 'dark')) },
        );
        out.push({ label: t('Actions', 'إجراءات'), items: actions });
      }
    } else {
      const named = kind === 'all' ? places.filter((x) => x.title.toLowerCase().includes(q.trim().toLowerCase())) : [];
      if (named.length) out.push({ label: t('Go to', 'انتقل إلى'), items: named });
      const order: Kind[] = ['chat', 'project', 'desk', 'document', 'record', 'routine', 'job'];
      const other = shown.filter((h) => !order.includes(h.kind as Kind));
      // A kind with more than it shows ends with a way to see them all, the words kept: documents in the Library,
      // the others in their own tab.
      const library: Item = { key: 'm:library', title: t(`Search the Library for “${q.trim()}”`, `ابحث في المكتبة عن «${q.trim()}»`), icon: 'library', run: () => go(`/library?q=${encodeURIComponent(q.trim())}`) };
      for (const k of order) {
        const g = shown.filter((h) => h.kind === k);
        if (!g.length) continue;
        const def = KINDS.find((x) => x.id === k)!;
        const items = g.map(toItem);
        if (more.includes(k)) {
          if (k === 'document') items.push(library);
          else if (kind === 'all') items.push({ key: `m:${k}`, title: def.all!, icon: 'arrow-right', run: () => setKind(k) });
        }
        out.push({ label: def.label, items });
      }
      if (other.length) out.push({ label: t('Other', 'أخرى'), items: other.map(toItem) });
      out.push({
        label: t('Ask Sullam', 'اسأل سُلّم'),
        items: [{ key: 'a:ask', title: `${t('Ask', 'اسأل')}: “${q}”`, icon: 'sparkles', run: compose }],
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hits, more, kind, q, lang, theme]);

  const flat = groups.flatMap((g) => g.items);
  useEffect(() => setSel(0), [q, kind]);
  useEffect(() => {
    list.current?.querySelector('.palette-item.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(flat.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      flat[sel]?.run();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      compose();
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !q) {
      e.preventDefault();
      const dir = (e.key === 'ArrowRight') !== (document.documentElement.dir === 'rtl') ? 1 : -1;
      const i = KINDS.findIndex((k) => k.id === kind);
      setKind(KINDS[(i + dir + KINDS.length) % KINDS.length].id);
    }
  };

  let n = -1;
  return (
    <div className="palette-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} className="palette" role="dialog" aria-modal="true" aria-label={t('Search', 'بحث')} onKeyDown={onKey}>
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('Search or ask…', 'ابحث أو اسأل…')}
            aria-label={t('Search', 'بحث')}
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
          />
          {busy && <Spinner className="muted" />}
          <button className="btn icon sm ghost" onClick={close} aria-label={t('Close', 'إغلاق')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="chips" role="tablist">
          {KINDS.map((k) => (
            <button key={k.id} role="tab" aria-selected={kind === k.id} className={cx('chip', kind === k.id && 'on')} onClick={() => setKind(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {groups.map((g) => (
            <div key={g.label}>
              <div className="palette-group">{g.label}</div>
              {g.items.map((it) => {
                n++;
                const i = n;
                return (
                  <button
                    key={it.key}
                    role="option"
                    aria-selected={i === sel}
                    className={cx('palette-item', i === sel && 'sel')}
                    onMouseMove={() => i !== sel && setSel(i)}
                    onClick={it.run}
                  >
                    <Icon name={it.icon} />
                    <span className="t">{it.title}</span>
                    {it.badge && <span className="badge outline tiny">{it.badge}</span>}
                    {it.subtitle && <span className="s">{it.subtitle}</span>}
                    {it.attention && <span className="attn" aria-label={t('Needs you', 'بانتظارك')} />}
                    {i === sel && <Icon name="corner-down-left" />}
                  </button>
                );
              })}
            </div>
          ))}
          {!busy && q && flat.length <= 1 && <div className="palette-group">{t('No matches you can see.', 'لا نتائج متاحة لك.')}</div>}
          {!busy && tab !== 'all' && tab !== 'document' && more.includes(tab) && (
            <div className="palette-group">{t(`These are the first ${LIMIT}. Add words to narrow them down.`, `هذه أول ${LIMIT} نتيجة. أضف كلمات لتضييقها.`)}</div>
          )}
        </div>
        <div className="palette-foot">
          <span>
            {t('Close', 'إغلاق')} <Kbd>Esc</Kbd>
          </span>
          <span>
            {t('Change type', 'تغيير النوع')} <Kbd>←</Kbd>
            <Kbd>→</Kbd>
          </span>
          <span>
            {t('Open', 'فتح')} <Kbd>↵</Kbd>
          </span>
          <span className="end">
            {t('Compose', 'صياغة طلب')} <Kbd>Tab</Kbd>
          </span>
        </div>
      </div>
    </div>
  );
}
