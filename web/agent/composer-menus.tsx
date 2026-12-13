// Pieces of the composer that open over it: the "+" menu, the "/" skill menu, the "@" mention menu, the
// model and thinking picker, the voice-note recorder, screenshots and the "run a desk task" dialog.
// Kept apart from Composer.tsx so the composer reads as layout and sending.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n, type Bi } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { useExamples, useSession } from '../lib/session.tsx';
import { refreshSummary } from '../lib/summary.ts';
import { canPickFolder, shareFolder } from '../lib/folders.ts';
import type { DataClass, SearchHit } from '../lib/types.ts';
import { openJob } from '../shell/panel.ts';
import { cx, Cls, Icon, Kbd, Modal, Spinner, toast, toastError } from '../ui/index.tsx';

export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type EffortFamily = 'anthropic' | 'openai' | 'xai' | 'gemini' | 'generic';
export interface EffortSpec {
  family: EffortFamily;
  levels: Effort[];
  default: Effort;
}

export interface SkillView {
  id: string;
  slug: string;
  name: Bi;
  description: Bi;
  icon: string;
  desk_id: string | null;
  desk_name?: Bi | null;
  source: 'pack' | 'org' | 'personal';
  example: string | null;
  prompt: Bi | null;
  enabled: boolean;
  uses: number;
  mine: boolean;
  canEdit: boolean;
  canToggle: boolean;
  instructions: string;
  roles: string[];
  /** The skill's other files (scripts/, references/, assets/), from the open SKILL.md format. */
  files?: { path: string; size: number }[];
}

export interface AliasOpt {
  id: string;
  name: string;
  name_ar?: string;
  kind: string;
  purpose?: string;
  personal: boolean;
  isDefault: boolean;
  residency?: string;
  maxClass?: string;
  connectionName?: string;
  model?: string;
  /** The model id as people read it ("Opus 5.5"), when Sullam recognises it. */
  label?: string | null;
  /** The thinking levels this model offers; null when it has none. */
  effort?: EffortSpec | null;
}

/** "/" or "@" just before the caret, at the start of the text or after a space. */
export function triggerAt(text: string, caret: number): { kind: 'skill' | 'mention'; query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(?:^|\s)([/@])([^\s/@]{0,32})$/);
  if (!m) return null;
  return { kind: m[1] === '/' ? 'skill' : 'mention', query: m[2], start: caret - m[2].length - 1 };
}

// ---- the floating list both menus share ------------------------------------------------------------
export function PopList({ up, title, foot, children, className }: { up?: boolean; title?: ReactNode; foot?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx('cm-pop', up ? 'up' : 'down', className)} role="listbox" onMouseDown={(e) => e.preventDefault()}>
      {title && <div className="cm-pop-head">{title}</div>}
      <div className="cm-pop-list">{children}</div>
      {foot && <div className="cm-pop-foot">{foot}</div>}
    </div>
  );
}

export function PopRow({ on, icon, title, sub, meta, onPick, onHover }: { on: boolean; icon: ReactNode; title: ReactNode; sub?: ReactNode; meta?: ReactNode; onPick: () => void; onHover: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [on]);
  return (
    <button ref={ref} type="button" role="option" aria-selected={on} className={cx('cm-row', on && 'on')} onClick={onPick} onMouseMove={onHover}>
      <span className="cm-ico">{icon}</span>
      <span className="cm-txt">
        <span className="cm-title">{title}</span>
        {sub && <span className="cm-sub">{sub}</span>}
      </span>
      {meta && <span className="cm-meta">{meta}</span>}
    </button>
  );
}

export function filterSkills(skills: SkillView[], q: string, lang: 'en' | 'ar') {
  const n = q.toLowerCase();
  if (!n) return skills;
  return skills
    .map((s) => {
      const name = (typeof s.name === 'string' ? s.name : (lang === 'ar' && s.name?.ar) || s.name?.en || '').toLowerCase();
      const score = s.slug.startsWith(n) ? 3 : name.startsWith(n) ? 2 : s.slug.includes(n) || name.includes(n) ? 1 : 0;
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.s);
}

export function SkillMenu({ items, sel, setSel, onPick, up, query }: { items: SkillView[]; sel: number; setSel: (n: number) => void; onPick: (s: SkillView) => void; up?: boolean; query: string }) {
  const { t, tx } = useI18n();
  return (
    <PopList
      up={up}
      title={
        <>
          <Icon name="wand-sparkles" size={14} />
          <span className="grow">{t('Skills', 'المهارات')}</span>
          <span className="cm-keys">
            <Kbd>↑↓</Kbd> <Kbd>↵</Kbd>
          </span>
        </>
      }
      foot={
        <button type="button" className="cm-foot-link" onClick={() => navigate('/skills')}>
          <Icon name="settings-2" size={13} />
          {t('Manage skills', 'إدارة المهارات')}
        </button>
      }
    >
      {items.length ? (
        items.map((s, i) => (
          <PopRow
            key={s.id}
            on={i === sel}
            onHover={() => setSel(i)}
            onPick={() => onPick(s)}
            icon={<Icon name={s.icon} size={16} />}
            title={
              <>
                <b dir="ltr">/{s.slug}</b> <span className="cm-name">{tx(s.name)}</span>
              </>
            }
            sub={tx(s.description)}
            meta={s.source === 'personal' ? t('Yours', 'خاصتك') : undefined}
          />
        ))
      ) : (
        <div className="cm-empty">{t(`No skill called “/${query}”.`, `لا توجد مهارة باسم «/${query}».`)}</div>
      )}
    </PopList>
  );
}

// ---- "@": records, documents and desks ---------------------------------------------------------------
const MENTION_KINDS = new Set(['record', 'document', 'desk', 'person']);
export function useMentionHits(query: string | null) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (query == null) return;
    const ctl = new AbortController();
    setBusy(true);
    const h = setTimeout(async () => {
      try {
        const r = await api<{ hits: SearchHit[] }>(`search?q=${encodeURIComponent(query)}&limit=5`, { signal: ctl.signal });
        setHits((r.hits || []).filter((x) => MENTION_KINDS.has(x.kind)).slice(0, 8));
      } catch {
        /* aborted */
      } finally {
        if (!ctl.signal.aborted) setBusy(false);
      }
    }, query ? 140 : 0);
    return () => {
      clearTimeout(h);
      ctl.abort();
    };
  }, [query]);
  return { hits: query == null ? [] : hits, busy };
}

const KIND_WORD: Record<string, Bi> = { record: { en: 'Record', ar: 'سجل' }, document: { en: 'Attach', ar: 'إرفاق' }, desk: { en: 'Desk', ar: 'مكتب' }, person: { en: 'Person', ar: 'شخص' } };
export function MentionMenu({ hits, busy, sel, setSel, onPick, up, query }: { hits: SearchHit[]; busy: boolean; sel: number; setSel: (n: number) => void; onPick: (h: SearchHit) => void; up?: boolean; query: string }) {
  const { t, tx } = useI18n();
  const ref = useExamples().reference.replace(/-\d+$/, '');
  return (
    <PopList
      up={up}
      title={
        <>
          <Icon name="at-sign" size={14} />
          <span className="grow">{t('Mention a record, document or desk', 'أشر إلى سجل أو مستند أو مكتب')}</span>
          {busy && <Spinner />}
        </>
      }
    >
      {hits.map((h, i) => (
        <PopRow key={`${h.kind}:${h.id}`} on={i === sel} onHover={() => setSel(i)} onPick={() => onPick(h)} icon={<Icon name={h.icon || 'circle'} size={16} />} title={<span dir="auto">{h.title}</span>} sub={h.subtitle} meta={tx(KIND_WORD[h.kind])} />
      ))}
      {!hits.length && !busy && <div className="cm-empty">{query ? ref ? t(`Nothing found. Keep typing, or try a reference like ${ref}.`, `لا نتائج. تابع الكتابة أو جرّب مرجعًا مثل ${ref}.`) : t('Nothing found. Keep typing, or try a reference number.', 'لا نتائج. تابع الكتابة أو جرّب رقمًا مرجعيًا.') : t('Type a reference, a document title or a desk.', 'اكتب مرجعًا أو عنوان مستند أو اسم مكتب.')}</div>}
    </PopList>
  );
}

// ---- model and thinking --------------------------------------------------------------------------------
// One chip next to the microphone, "Opus 5.5 · High", like Claude and ChatGPT. The levels and their words
// come from the provider of the chosen model (server/providers/effort.ts); a model without a thinking
// control shows its name only.
const LEVEL: Record<Effort, Bi> = {
  none: { en: 'Off', ar: 'دون تفكير' },
  minimal: { en: 'Minimal', ar: 'أدنى' },
  low: { en: 'Low', ar: 'منخفض' },
  medium: { en: 'Medium', ar: 'متوسط' },
  high: { en: 'High', ar: 'مرتفع' },
  xhigh: { en: 'Extra high', ar: 'مرتفع جدًا' },
  max: { en: 'Max', ar: 'أقصى' },
};
// ChatGPT calls its lightest levels Instant and Light.
const FAMILY_LEVEL: Partial<Record<EffortFamily, Partial<Record<Effort, Bi>>>> = {
  openai: { none: { en: 'Instant', ar: 'فوري' }, low: { en: 'Light', ar: 'خفيف' } },
};
const WORD: Record<EffortFamily, Bi> = {
  anthropic: { en: 'Effort', ar: 'الجهد' },
  openai: { en: 'Thinking', ar: 'التفكير' },
  gemini: { en: 'Thinking level', ar: 'مستوى التفكير' },
  xai: { en: 'Reasoning', ar: 'الاستدلال' },
  generic: { en: 'Thinking', ar: 'التفكير' },
};
export function effortLabel(e: Effort, lang: 'en' | 'ar', family: EffortFamily = 'generic', short = false) {
  if (short && e === 'xhigh') return lang === 'ar' ? 'مرتفع جدًا' : 'Extra';
  const b = FAMILY_LEVEL[family]?.[e] || LEVEL[e];
  return b ? b[lang] : e;
}
const RES: Record<string, Bi> = {
  'on-box': { en: 'On this server', ar: 'على هذا الخادم' },
  'client-network': { en: 'Your network', ar: 'شبكتكم' },
  'in-country-cloud': { en: 'In-country cloud', ar: 'سحابة داخل الدولة' },
  'global-cloud': { en: 'Global cloud', ar: 'سحابة عالمية' },
};
const SHOWN = 4;

/** Closes a popover on a click outside it or on Escape. */
function useAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return ref;
}

/** What the chip and list call a model: the model itself ("Opus 5.5") when Sullam knows it, else the admin's name. */
export function aliasName(a: AliasOpt | undefined, lang: 'en' | 'ar') {
  if (!a) return lang === 'ar' ? 'تلقائي' : 'Auto';
  if (a.label && !a.isDefault) return a.label;
  return lang === 'ar' ? a.name_ar || a.name : a.name;
}

export interface QuickChoice {
  /** Quick is in use for the next message. */
  on: boolean;
  /** The model Quick uses (the account's small one, or the same one at its lightest level). */
  alias: AliasOpt;
  onChange: (on: boolean) => void;
}

export function ModelPicker({ aliases, picker, personal, current, effort, quick, onAlias, onEffort, up }: { aliases: AliasOpt[]; picker: boolean; personal?: boolean; current?: AliasOpt; effort: Effort | null; quick?: QuickChoice | null; onAlias: (id: string) => void; onEffort: (e: Effort) => void; up?: boolean }) {
  const { t, tx, lang } = useI18n();
  const { can, me } = useSession();
  // One person's own assistant: Auto in plain words, and the settings page by its name there.
  const solo = me?.workspace?.kind === 'personal';
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'models' | 'effort'>('models');
  const [more, setMore] = useState(false);
  // Which of the person's accounts is unfolded; undefined until they choose, then the one in use is open.
  const [grp, setGrp] = useState<string | null | undefined>(undefined);
  const close = () => (setOpen(false), setView('models'), setMore(false), setGrp(undefined));
  const ref = useAway(open, close);
  // The list never runs past the window: it takes the room there is above or below the chip and scrolls inside.
  const [room, setRoom] = useState(480);
  const toggle = () => {
    if (open) return close();
    const r = ref.current?.getBoundingClientRect();
    if (r) setRoom(Math.max(200, Math.min(480, (up ? r.top : window.innerHeight - r.bottom) - 20)));
    setOpen(true);
  };
  const spec = current?.effort || null;
  const family = spec?.family || 'generic';
  const org = aliases.filter((a) => !a.personal);
  const mine = aliases.filter((a) => a.personal);
  const choosable = (a: AliasOpt) => picker || a.personal || a.isDefault;
  // The approved models first; the rest wait behind "More models".
  const ordered = [...org.filter(choosable), ...org.filter((a) => !choosable(a))];
  const head = more ? ordered : ordered.slice(0, SHOWN);
  const hidden = ordered.length - head.length;
  // Under each model: the admin's name for it when that adds something, then where it runs.
  const sub = (a: AliasOpt) => {
    if (a.isDefault && !a.personal) return solo ? t('The best model for each request', 'أفضل نموذج لكل طلب') : t('Picks the approved model per request', 'يختار النموذج المعتمد لكل طلب');
    const named = a.label ? (a.personal ? a.connectionName : a.name) : a.model;
    return [named !== aliasName(a, lang) && named, a.residency && tx(RES[a.residency])].filter(Boolean).join(' · ');
  };
  // A person's own models, grouped by the account they come from: a plan can offer several.
  const groups: { name: string; items: AliasOpt[] }[] = [];
  for (const a of mine) {
    const name = a.connectionName || a.name;
    const g = groups.find((x) => x.name === name);
    if (g) g.items.push(a);
    else groups.push({ name, items: [a] });
  }
  const openGrp = grp !== undefined ? grp : current?.personal ? current.connectionName || current.name : groups.length === 1 ? groups[0].name : null;
  const slim = (a: AliasOpt) => (
    <button key={a.id} type="button" role="menuitemradio" aria-checked={a.id === current?.id} className={cx('mp-model', 'slim', a.id === current?.id && 'on')} onClick={() => (onAlias(a.id), close())}>
      <span className="mp-model-txt">
        <b>{a.label || a.name.split(' · ').pop()}</b>
      </span>
      {a.id === current?.id && <Icon name="check" size={15} className="mp-check" />}
    </button>
  );
  const row = (a: AliasOpt) => (
    <button key={a.id} type="button" role="menuitemradio" aria-checked={a.id === current?.id} className={cx('mp-model', a.id === current?.id && 'on')} disabled={!choosable(a)} onClick={() => (onAlias(a.id), close())}>
      <span className="mp-model-txt">
        <b>{aliasName(a, lang)}</b>
        <span>{sub(a)}</span>
      </span>
      {a.id === current?.id ? <Icon name="check" size={15} className="mp-check" /> : !choosable(a) ? <Icon name="lock" size={13} className="mp-lock" /> : null}
    </button>
  );
  return (
    <div ref={ref} className="mp">
      <button type="button" className={cx('mp-trigger', open && 'on')} onClick={toggle} aria-haspopup="menu" aria-expanded={open} title={quick?.on ? t(`Quick: ${aliasName(quick.alias, lang)}, answering at once`, `سريع: ${aliasName(quick.alias, lang)}، يجيب فورًا`) : t('Model and thinking', 'النموذج ومستوى التفكير')}>
        {quick?.on ? (
          <>
            <Icon name="zap" size={13} />
            <span className="mp-name">{t('Quick', 'سريع')}</span>
          </>
        ) : (
          <>
            <span className="mp-name">{aliasName(current, lang)}</span>
            {spec && effort && <span className="mp-effort">{effortLabel(effort, lang, family, true)}</span>}
          </>
        )}
        <Icon name="chevron-down" size={13} />
      </button>
      {open && view === 'models' && (
        <div className={cx('mp-pop', up ? 'up' : 'down')} style={{ maxHeight: room }} role="menu" aria-label={t('Model', 'النموذج')}>
          {quick && (
            <>
              <div className="mp-speed" role="group" aria-label={t('How it answers', 'طريقة الإجابة')}>
                <button type="button" role="menuitemradio" aria-checked={quick.on} className={cx('mp-speed-opt', quick.on && 'on')} onClick={() => (quick.onChange(true), close())}>
                  <Icon name="zap" size={15} />
                  <span className="mp-model-txt">
                    <b>{t('Quick', 'سريع')}</b>
                    <span>{t(`Answers at once · ${aliasName(quick.alias, lang)}`, `يجيب فورًا · ${aliasName(quick.alias, lang)}`)}</span>
                  </span>
                  {quick.on && <Icon name="check" size={15} className="mp-check" />}
                </button>
                <button type="button" role="menuitemradio" aria-checked={!quick.on} className={cx('mp-speed-opt', !quick.on && 'on')} onClick={() => (quick.onChange(false), close())}>
                  <Icon name="brain" size={15} />
                  <span className="mp-model-txt">
                    <b>{t('Thinking', 'تفكير')}</b>
                    <span>{t(`Thinks first · ${aliasName(current, lang)}${spec && effort ? `, ${effortLabel(effort, lang, family)}` : ''}`, `يفكّر أولًا · ${aliasName(current, lang)}${spec && effort ? `، ${effortLabel(effort, lang, family)}` : ''}`)}</span>
                  </span>
                  {!quick.on && <Icon name="check" size={15} className="mp-check" />}
                </button>
              </div>
              <hr className="mp-hr" />
            </>
          )}
          {head.map(row)}
          {hidden > 0 && (
            <button type="button" className="mp-more" onClick={() => setMore(true)}>
              {t('More models', 'نماذج أخرى')}
              <span className="grow" />
              <span className="mp-count">{hidden}</span>
              <Icon name="chevron-down" size={13} />
            </button>
          )}
          {!picker && org.length > 1 && <div className="mp-note">{t('Your organisation chooses which model handles each kind of information.', 'تحدد مؤسستك النموذج الذي يعالج كل نوع من المعلومات.')}</div>}
          {mine.length > 0 && (
            <>
              <div className="mp-sec">{t('Your accounts', 'حساباتك')}</div>
              {groups.map((g) =>
                g.items.length === 1 ? (
                  row(g.items[0])
                ) : (
                  <div key={g.name} className="mp-grp">
                    <button type="button" className={cx('mp-grp-head', openGrp === g.name && 'on')} aria-expanded={openGrp === g.name} onClick={() => setGrp(openGrp === g.name ? null : g.name)}>
                      <span className="ellipsis">{g.name}</span>
                      <span className="grow" />
                      {openGrp !== g.name && g.items.some((a) => a.id === current?.id) && <Icon name="check" size={14} className="mp-check" />}
                      <span className="mp-count">{g.items.length}</span>
                      <Icon name="chevron-down" size={13} className={cx('mp-chev', openGrp === g.name && 'open')} />
                    </button>
                    {openGrp === g.name && g.items.map(slim)}
                  </div>
                ),
              )}
            </>
          )}
          {spec && effort && (
            <>
              <hr className="mp-hr" />
              <button type="button" className="mp-eff-row" aria-haspopup="menu" onClick={() => setView('effort')}>
                <Icon name="brain" size={15} />
                <span>{tx(WORD[family])}</span>
                <span className="grow" />
                <span className="mp-eff-val">{effortLabel(effort, lang, family)}</span>
                <Icon name="chevron-right" size={14} />
              </button>
            </>
          )}
          {personal && (
            <button type="button" className="mp-manage" onClick={() => (close(), navigate('/settings/me'))}>
              <Icon name="key" size={14} />
              {solo ? t('AI models', 'نماذج الذكاء الاصطناعي') : t('Your AI accounts', 'حساباتك في الذكاء الاصطناعي')}
            </button>
          )}
          {can('models') && (
            <button type="button" className="mp-manage" onClick={() => (close(), navigate('/settings/models'))}>
              <Icon name="settings-2" size={14} />
              {t('Manage models', 'إدارة النماذج')}
            </button>
          )}
        </div>
      )}
      {open && view === 'effort' && spec && (
        <div className={cx('mp-pop', 'mp-pop-eff', up ? 'up' : 'down')} role="menu" aria-label={tx(WORD[family])}>
          <button type="button" className="mp-back" onClick={() => setView('models')}>
            <Icon name="chevron-left" size={14} />
            {tx(WORD[family])}
            <span className="grow" />
            <span className="mp-back-model">{aliasName(current, lang)}</span>
          </button>
          {spec.levels.map((l) => (
            <button key={l} type="button" role="menuitemradio" aria-checked={effort === l} className={cx('mp-level', effort === l && 'on')} onClick={() => (onEffort(l), close())}>
              <span>{effortLabel(l, lang, family)}</span>
              {l === spec.default && <span className="mp-default">{t('Default', 'افتراضي')}</span>}
              <span className="grow" />
              {effort === l && <Icon name="check" size={15} className="mp-check" />}
            </button>
          ))}
          <div className="mp-hint">{t('Higher levels think longer and use more of the model’s budget.', 'المستويات الأعلى تفكر أطول وتستهلك من ميزانية النموذج أكثر.')}</div>
        </div>
      )}
    </div>
  );
}

// ---- the "+" menu ----------------------------------------------------------------------------------------
// Short: add files, add from the Library, record a voice note, then skills, the desk, answer-only and a few
// rarer things behind "More". Pasting a link or long text and typing "@" need no menu item.
interface PlusSkill {
  id: string;
  icon: string;
  name: Bi;
}
type Sub = 'skills' | 'desk' | 'more' | 'sensitive' | null;
export function PlusMenu({
  up,
  full,
  touch,
  canShoot,
  skills,
  desks,
  deskId,
  canRunDesk,
  background,
  onBackground,
  web,
  onWeb,
  onFiles,
  sensitive,
  onSensitive,
  onPhoto,
  onLibrary,
  onVoice,
  onSkill,
  onDesk,
  onLink,
  onShot,
  onTask,
  onWorkflow,
}: {
  up?: boolean;
  full: boolean;
  touch: boolean;
  canShoot: boolean;
  skills: PlusSkill[];
  desks: { id: string; name: any }[] | null;
  deskId: string | null;
  /** The person is in a desk with tasks to run (or the box belongs to one). */
  canRunDesk: boolean;
  /** Work on it in the background: on, off, or null where this box cannot start a task. */
  background: boolean | null;
  onBackground: (on: boolean) => void;
  /** Search the web first, for the next message: on, off, or null where the web is not offered. */
  web: boolean | null;
  onWeb: (on: boolean) => void;
  onFiles: () => void;
  /** Classes a file may be marked as before it is chosen, so it is read only by engines allowed that class. */
  sensitive?: DataClass[];
  onSensitive?: (c: DataClass) => void;
  onPhoto: () => void;
  onLibrary: () => void;
  /** Record a voice note: a recording attached to the message. (The microphone button dictates instead.) */
  onVoice: () => void;
  onSkill: (id: string) => void;
  onDesk: (id: string | null) => void;
  onLink: () => void;
  onShot: () => void;
  onTask: () => void;
  onWorkflow: () => void;
}) {
  const { t, tx } = useI18n();
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<Sub>(null);
  const close = () => (setOpen(false), setSub(null));
  const ref = useAway(open, close);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const act = (fn: () => void) => () => (close(), fn());
  const item = (icon: string, label: string, fn: () => void, extra?: { disabled?: boolean; kbd?: string; title?: string }) => (
    <button type="button" role="menuitem" className="pm-row" disabled={extra?.disabled} title={extra?.title} onClick={act(fn)} onMouseEnter={() => setSub(null)}>
      <Icon name={icon} size={16} />
      <span className="pm-label">{label}</span>
      {extra?.kbd && (
        <span className="pm-kbd" dir="ltr">
          {extra.kbd}
        </span>
      )}
    </button>
  );
  const parent = (id: Exclude<Sub, null>, icon: string, label: string, children: ReactNode) => (
    <div className={cx('pm-item', sub === id && 'open')} onMouseEnter={() => setSub(id)}>
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={sub === id} className={cx('pm-row', sub === id && 'on')} onClick={() => setSub(sub === id ? null : id)}>
        <Icon name={icon} size={16} />
        <span className="pm-label">{label}</span>
        <Icon name="chevron-right" size={14} className="pm-chev" />
      </button>
      {sub === id && (
        <div className={cx('pm-sub', up && 'up')} role="menu" aria-label={label}>
          <button type="button" className="pm-back" onClick={() => setSub(null)}>
            <Icon name="chevron-left" size={14} />
            {label}
          </button>
          {children}
        </div>
      )}
    </div>
  );
  const fullTitle = full ? t('That’s the most for one message.', 'هذا الحد الأقصى للرسالة الواحدة.') : undefined;
  // A folder on this computer, shared once: Sullam can then list, find and read its files in any chat.
  const addFolder = () =>
    void shareFolder({ title: t('Share a folder with Sullam', 'شارك مجلدًا مع سُلّم'), button: t('Share', 'مشاركة') })
      .then((r) => {
        if (!r) return;
        toast(t(`Sullam can now read "${r.folder?.name}". Ask about the files in it.`, `يستطيع سُلّم الآن قراءة «${r.folder?.name}». اسأل عن الملفات فيه.`), {
          tone: 'ok',
          action: { label: t('Settings', 'الإعدادات'), onClick: () => navigate('/settings/tools') },
        });
      })
      .catch((e) => toastError(e));
  return (
    <div ref={ref} className="pm">
      <button type="button" className={cx('ag-plus', open && 'on')} onClick={() => (open ? close() : setOpen(true))} aria-haspopup="menu" aria-expanded={open} aria-label={t('Add files, skills and more', 'أضف ملفات ومهارات والمزيد')} title={t('Add', 'إضافة')}>
        <Icon name="plus" size={18} />
      </button>
      {open && (
        <div className={cx('pm-pop', up ? 'up' : 'down')} role="menu">
          {item('paperclip', t('Add files and photos', 'إضافة ملفات وصور'), onFiles, { disabled: full, kbd: mac ? '⌘U' : 'Ctrl U', title: fullTitle })}
          {!!sensitive?.length &&
            !full &&
            onSensitive &&
            parent(
              'sensitive',
              'shield',
              t('Add a sensitive file', 'إضافة ملف حساس'),
              <>
                {sensitive.map((c) => (
                  <button key={c} type="button" role="menuitem" className="pm-row" onClick={act(() => onSensitive(c))}>
                    <Icon name="lock" size={16} />
                    <span className="pm-label">
                      <Cls c={c} always />
                    </span>
                  </button>
                ))}
                <div className="pm-empty">{t('Only models allowed that class read it, its text included.', 'لا تقرؤه، ونصه كذلك، إلا النماذج المسموح لها بهذا التصنيف.')}</div>
              </>,
            )}
          {touch && item('camera', t('Take a photo', 'التقاط صورة'), onPhoto, { disabled: full, title: fullTitle })}
          {item('library-big', t('Add from Library', 'إضافة من المكتبة'), onLibrary, { disabled: full, title: fullTitle })}
          {item('audio-lines', t('Record a voice note', 'تسجيل ملاحظة صوتية'), onVoice, { disabled: full, title: fullTitle })}
          {canPickFolder && item('folder-plus', t('Share a folder…', 'مشاركة مجلد…'), addFolder)}
          {item('users', t('Start a meeting', 'بدء اجتماع'), () => navigate('/meeting/new'))}
          <hr />
          {parent(
            'skills',
            'wand-sparkles',
            t('Skills', 'المهارات'),
            <>
              {skills.length ? (
                skills.map((s) => (
                  <button key={s.id} type="button" role="menuitem" className="pm-row" onClick={act(() => onSkill(s.id))}>
                    <Icon name={s.icon} size={16} />
                    <span className="pm-label">{tx(s.name)}</span>
                  </button>
                ))
              ) : (
                <div className="pm-empty">{t('No skills yet.', 'لا مهارات بعد.')}</div>
              )}
              <hr />
              <button type="button" role="menuitem" className="pm-row" onClick={act(() => navigate('/skills'))}>
                <Icon name="layout-grid" size={16} />
                <span className="pm-label">{t('Browse all skills', 'كل المهارات')}</span>
                <span className="pm-kbd">/</span>
              </button>
            </>,
          )}
          {desks &&
            desks.length > 0 &&
            parent(
              'desk',
              'briefcase-business',
              t('Desk', 'المكتب'),
              <>
                <button type="button" role="menuitemradio" aria-checked={!deskId} className="pm-row" onClick={act(() => onDesk(null))}>
                  <Icon name="circle-dashed" size={16} />
                  <span className="pm-label">{t('No desk', 'دون مكتب')}</span>
                  {!deskId && <Icon name="check" size={15} className="pm-check" />}
                </button>
                {desks.map((d) => (
                  <button key={d.id} type="button" role="menuitemradio" aria-checked={d.id === deskId} className="pm-row" onClick={act(() => onDesk(d.id))}>
                    <Icon name="briefcase-business" size={16} />
                    <span className="pm-label">{tx(d.name)}</span>
                    {d.id === deskId && <Icon name="check" size={15} className="pm-check" />}
                  </button>
                ))}
              </>,
            )}
          <hr />
          {web !== null && (
            <button type="button" role="menuitemcheckbox" aria-checked={web} className="pm-row" title={t('Search the web before answering, and answer from what it finds.', 'ابحث في الويب قبل الإجابة، وأجب مما تجده.')} onClick={act(() => onWeb(!web))} onMouseEnter={() => setSub(null)}>
              <Icon name="globe" size={16} />
              <span className="pm-label">{t('Search the web', 'ابحث في الويب')}</span>
              {web && <Icon name="check" size={15} className="pm-check" />}
            </button>
          )}
          {background !== null && (
            <button type="button" role="menuitemcheckbox" aria-checked={background} className="pm-row" title={t('Sullam works on it by itself and tells you when it is done.', 'يعمل سُلّم عليها وحده ويخبرك حين ينتهي.')} onClick={act(() => onBackground(!background))} onMouseEnter={() => setSub(null)}>
              <Icon name="bot" size={16} />
              <span className="pm-label">{t('Work on it in the background', 'اعمل عليها في الخلفية')}</span>
              {background && <Icon name="check" size={15} className="pm-check" />}
            </button>
          )}
          {parent(
            'more',
            'ellipsis',
            t('More', 'المزيد'),
            <>
              <button type="button" role="menuitem" className="pm-row" disabled={full} title={fullTitle} onClick={act(onLink)}>
                <Icon name="link" size={16} />
                <span className="pm-label">{t('Add a web link', 'إضافة رابط')}</span>
              </button>
              {canShoot && (
                <button type="button" role="menuitem" className="pm-row" disabled={full} title={fullTitle} onClick={act(onShot)}>
                  <Icon name="monitor" size={16} />
                  <span className="pm-label">{t('Take a screenshot', 'لقطة شاشة')}</span>
                </button>
              )}
              <hr />
              {canRunDesk && (
                <button type="button" role="menuitem" className="pm-row" onClick={act(onTask)}>
                  <Icon name="play" size={16} />
                  <span className="pm-label">{t('Run a desk task', 'تشغيل مهمة مكتب')}</span>
                </button>
              )}
              <button type="button" role="menuitem" className="pm-row" onClick={act(onWorkflow)}>
                <Icon name="workflow" size={16} />
                <span className="pm-label">{t('Make it a workflow', 'اجعلها سير عمل')}</span>
              </button>
            </>,
          )}
        </div>
      )}
    </div>
  );
}

// ---- voice note ---------------------------------------------------------------------------------------
/** Records from the microphone; stop() hands back a file the composer attaches (and the server transcribes). */
export function useVoiceNote(onFile: (f: File) => void) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'recording'>('idle');
  const [secs, setSecs] = useState(0);
  const [level, setLevel] = useState(0);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; keep: boolean; timer: number; raf: number; ctx?: AudioContext } | null>(null);

  const cleanup = () => {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    cancelAnimationFrame(r.raf);
    r.stream.getTracks().forEach((tr) => tr.stop());
    r.ctx?.close().catch(() => {});
    rec.current = null;
    setState('idle');
    setLevel(0);
  };
  useEffect(() => cleanup, []);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast(t('This browser cannot record audio. Attach a recording instead.', 'لا يدعم هذا المتصفح التسجيل. أرفق تسجيلًا بدلًا من ذلك.'), { tone: 'danger' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ['audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].find((x) => MediaRecorder.isTypeSupported(x)) || '';
      const mr = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const r = { mr, stream, chunks: [] as Blob[], keep: false, timer: 0, raf: 0, ctx: undefined as AudioContext | undefined };
      mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
      mr.onstop = () => {
        if (r.keep && r.chunks.length) {
          const mime = mr.mimeType || type || 'audio/webm';
          const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
          const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
          onFile(new File(r.chunks, `${t('Voice note', 'ملاحظة صوتية')} ${stamp}.${ext}`, { type: mime.split(';')[0] }));
        }
        cleanup();
      };
      // A small level meter so people can see the microphone hears them.
      try {
        const ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        const tick = () => {
          an.getByteTimeDomainData(buf);
          let peak = 0;
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          setLevel(Math.min(1, peak / 64));
          r.raf = requestAnimationFrame(tick);
        };
        r.ctx = ctx;
        tick();
      } catch {
        /* no meter */
      }
      rec.current = r;
      setSecs(0);
      r.timer = window.setInterval(() => setSecs((s) => (s >= 600 ? (stop(), s) : s + 1)), 1000);
      mr.start(1000);
      setState('recording');
    } catch {
      toast(t('Sullam needs permission to use the microphone.', 'يحتاج سُلّم إلى إذن استخدام الميكروفون.'), { tone: 'danger' });
    }
  };
  const stop = () => {
    const r = rec.current;
    if (!r) return;
    r.keep = true;
    r.mr.state !== 'inactive' ? r.mr.stop() : cleanup();
  };
  const cancel = () => {
    const r = rec.current;
    if (!r) return;
    r.keep = false;
    r.mr.state !== 'inactive' ? r.mr.stop() : cleanup();
  };
  return { state, secs, level, start, stop, cancel };
}

export function RecordingBar({ secs, level, onStop, onCancel }: { secs: number; level: number; onStop: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return (
    <div className="cm-rec" role="status">
      <span className="cm-rec-dot" />
      <span className="cm-rec-wave" aria-hidden>
        {Array.from({ length: 24 }).map((_, i) => (
          <i key={i} style={{ transform: `scaleY(${0.18 + level * (0.5 + 0.5 * Math.abs(Math.sin(i * 1.7 + secs)))})` }} />
        ))}
      </span>
      <span className="cm-rec-time mono">{mm}</span>
      <span className="grow small muted">{t('Recording a voice note. Sullam transcribes it when you stop.', 'يجري تسجيل ملاحظة صوتية، ويفرّغها سُلّم عند الإيقاف.')}</span>
      <button type="button" className="btn sm ghost" onClick={onCancel}>
        {t('Discard', 'تجاهل')}
      </button>
      <button type="button" className="btn sm primary" onClick={onStop}>
        <Icon name="check" />
        {t('Attach', 'إرفاق')}
      </button>
    </div>
  );
}

// ---- screenshot ---------------------------------------------------------------------------------------
/** One frame of a screen or window the person picks, as a PNG file. */
export async function captureScreen(name: string): Promise<File | null> {
  if (!navigator.mediaDevices?.getDisplayMedia) return null;
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 180));
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    return blob ? new File([blob], name, { type: 'image/png' }) : null;
  } finally {
    stream.getTracks().forEach((tr) => tr.stop());
  }
}

// ---- run a desk task ----------------------------------------------------------------------------------
interface DeskTasks {
  desks: { id: string; name: Bi; member: boolean; tasks: { id: string; name: Bi; rung: string; inbox: number; hasSkill: boolean }[] }[];
}
export function TaskDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, tx, num } = useI18n();
  const { data } = useApi<DeskTasks>(open ? 'desks' : null);
  const [busy, setBusy] = useState<string | null>(null);
  const desks = (data?.desks || []).filter((d) => d.member && d.tasks.some((x) => x.hasSkill));
  const run = async (deskId: string, taskId: string) => {
    setBusy(taskId);
    try {
      const r = await api<{ jobId: string }>(`desks/${deskId}/tasks/${taskId}/run`, { body: {} });
      openJob(r.jobId);
      refreshSummary();
      onClose();
      toast(t('Started. Follow the steps in the panel; drafts wait in the desk’s review queue.', 'بدأ العمل. تابع الخطوات في اللوحة، وتنتظر المسودات في قائمة المراجعة.'));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('Run a desk task', 'تشغيل مهمة مكتب')} icon={<Icon name="play" />}>
      {!data && <Spinner />}
      {data && !desks.length && <p className="muted">{t('You are not a member of a desk with runnable tasks.', 'لست عضوًا في مكتب لديه مهام قابلة للتشغيل.')}</p>}
      <div className="col" style={{ gap: 14 }}>
        {desks.map((d) => (
          <div key={d.id}>
            <div className="caps mb-8">{tx(d.name)}</div>
            <div className="col" style={{ gap: 6 }}>
              {d.tasks
                .filter((x) => x.hasSkill)
                .map((x) => (
                  <button key={x.id} type="button" className="cm-task" onClick={() => run(d.id, x.id)} disabled={!!busy}>
                    <Icon name="play" size={14} />
                    <span className="grow">{tx(x.name)}</span>
                    {x.inbox > 0 && <span className="badge">{t(`${num(x.inbox)} waiting`, `${num(x.inbox)} بالانتظار`)}</span>}
                    {busy === x.id && <Spinner />}
                  </button>
                ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
