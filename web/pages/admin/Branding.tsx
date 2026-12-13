// Settings → Branding: the organisation's name in both languages, a short logo mark and one brand
// colour. The palette engine derives the brand scale, hue-matched neutrals and the text colour on it
// for both themes; status colours stay fixed. Saving reaches every open tab at once (branding.changed).
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { BRAND_PRESETS, DEFAULT_BRAND, brandVars, contrast, isHex, luminance, type Theme } from '../../lib/palette.ts';
import { useSession } from '../../lib/session.tsx';
import { ErrorNote, Icon, Loading, Seg, Spinner, Switch, cx, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, useLive } from './shared.tsx';

interface Brand {
  orgName?: string;
  orgName_ar?: string;
  logoText?: string;
  accent?: string;
  attention?: string;
  showPoweredBy?: boolean;
  /** Which side a bilingual letter puts its Arabic on, whatever language the person printing uses. */
  letterArabicSide?: 'right' | 'left';
}

/** Text colour the app will put on the brand fill in light theme, and how well it reads. */
function inkOn(brand: string) {
  const v = brandVars(brand, 'light');
  const ink = v['--brand-on'];
  return { ink, ratio: Math.round(contrast(ink, v['--brand-9']) * 10) / 10, white: luminance(ink) > 0.9 };
}

/** One person's own assistant, or a team's. Changes wording and what the sidebar shows first, never what is allowed. */
function WhoFor() {
  const { t } = useI18n();
  const { me, reload } = useSession();
  const kind = me?.workspace?.kind || 'team';
  const [busy, setBusy] = useState(false);
  const change = async (next: 'personal' | 'team') => {
    if (next === kind || busy) return;
    setBusy(true);
    try {
      await api('workspace', { body: { kind: next } });
      await reload();
      toast(next === 'personal' ? t('Set to personal use.', 'ضُبط للاستخدام الشخصي.') : t('Set to team use.', 'ضُبط لاستخدام الفريق.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead icon="users-round" title={t('Who uses this installation', 'من يستخدم هذا التثبيت')} sub={t('Changes the wording and what the sidebar shows first. Nothing is removed and no permission changes.', 'يغيّر الصياغة وما يظهر أولًا في الشريط الجانبي. لا يُحذف شيء ولا تتغيّر أي صلاحية.')} />
      <div className="card-body col gap-8">
        <Seg
          options={[
            { id: 'personal', label: t('Just me', 'أنا فقط'), icon: 'user' },
            { id: 'team', label: t('A team or organisation', 'فريق أو جهة'), icon: 'building-2' },
          ]}
          value={kind}
          onChange={change}
        />
        <span className="hint">
          {kind === 'personal'
            ? t('Your own assistant: no organisation name on Home, and Desks appear with the first desk.', 'مساعدكم الخاص: لا اسم جهة في الرئيسية، وتظهر المكاتب مع أول مكتب.')
            : t('Shared by several people: the name below is shown on Home and at sign-in.', 'يتشاركه عدة أشخاص: يظهر الاسم أدناه في الرئيسية وعند تسجيل الدخول.')}
        </span>
      </div>
    </section>
  );
}

export function Branding() {
  const { t } = useI18n();
  const v = useApi<{ branding: Brand }>('admin/branding');
  const [form, setForm] = useState<Brand | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const base = v.data?.branding;
  useEffect(() => {
    if (base && !form) setForm({ accent: DEFAULT_BRAND, showPoweredBy: true, ...base });
  }, [base, form]);
  const dirty = !!form && !!base && JSON.stringify({ accent: DEFAULT_BRAND, showPoweredBy: true, ...base }) !== JSON.stringify(form);
  useLive(['branding.changed'], () => !dirty && v.reload(true).then(() => setForm(null)));

  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  if (!form)
    return (
      <div className="admin-stack">
        <Head id="branding" />
        <div className="card pad">
          <Loading />
        </div>
      </div>
    );

  const set = (p: Partial<Brand>) => {
    setForm({ ...form, ...p });
    setErr('');
  };
  const save = async () => {
    setSaving(true);
    setErr('');
    try {
      const r = await api<{ branding: Brand }>('admin/branding', { method: 'PUT', body: form });
      v.setData(r);
      setForm(null);
      toast(t('Branding saved. Every open screen has been updated.', 'حُفظت الهوية البصرية وتحدّثت كل الشاشات المفتوحة.'), { tone: 'ok' });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-stack">
      <Head id="branding" />
      <div className="admin-brand">
        <div className="col gap-16">
          <WhoFor />
          <section className="card">
            <CardHead icon="building" title={t('Organisation', 'الجهة')} />
            <div className="card-body admin-form">
              <label className="field span2">
                <span className="label">{t('Name in English', 'الاسم بالإنجليزية')}</span>
                <input className="input" dir="ltr" value={form.orgName || ''} onChange={(e) => set({ orgName: e.target.value })} maxLength={120} />
              </label>
              <label className="field span2">
                <span className="label">{t('Name in Arabic', 'الاسم بالعربية')}</span>
                <input className="input" dir="rtl" lang="ar" value={form.orgName_ar || ''} onChange={(e) => set({ orgName_ar: e.target.value })} maxLength={120} />
              </label>
              <label className="field">
                <span className="label">{t('Logo letters', 'أحرف الشعار')}</span>
                <input className="input" value={form.logoText || ''} onChange={(e) => set({ logoText: e.target.value.slice(0, 4) })} placeholder="WAN" maxLength={4} />
                <span className="hint">{t('Up to 4 letters, shown where a logo image would go.', 'حتى ٤ أحرف، تظهر مكان صورة الشعار.')}</span>
              </label>
              <div className="field">
                <span className="label">{t('Show "Powered by Sullam"', 'إظهار "بتقنية سُلّم"')}</span>
                <div className="row h-36">
                  <Switch on={form.showPoweredBy !== false} onChange={(on) => set({ showPoweredBy: on })} label={t('Powered by Sullam', 'بتقنية سُلّم')} />
                  <span className="small muted">{form.showPoweredBy !== false ? t('Shown', 'ظاهر') : t('Hidden', 'مخفي')}</span>
                </div>
              </div>
              <div className="field span2">
                <span className="label">{t('Arabic on bilingual letters', 'العربية في الخطابات ثنائية اللغة')}</span>
                <Seg
                  label={t('Arabic on bilingual letters', 'العربية في الخطابات ثنائية اللغة')}
                  value={form.letterArabicSide === 'left' ? 'left' : 'right'}
                  onChange={(v) => set({ letterArabicSide: v })}
                  options={[
                    { id: 'right', label: t('Right column', 'العمود الأيمن') },
                    { id: 'left', label: t('Left column', 'العمود الأيسر') },
                  ]}
                />
                <span className="hint">{t('Every printed letter has the same layout, whatever language the person printing uses.', 'كل خطاب مطبوع بالترتيب نفسه، أيًّا كانت لغة من يطبعه.')}</span>
              </div>
            </div>
          </section>

          <section className="card">
            <CardHead icon="palette" title={t('Colours', 'الألوان')} sub={t('One brand colour; status colours stay fixed.', 'لون واحد للهوية؛ وألوان الحالات ثابتة.')} />
            <div className="card-body col gap-16">
              <BrandField value={form.accent || DEFAULT_BRAND} onChange={(c) => set({ accent: c })} />
              <div className="field">
                <span className="label">{t('Status colours (fixed for accessibility)', 'ألوان الحالات (ثابتة لسهولة القراءة)')}</span>
                <div className="admin-status">
                  {STATUS_KEYS.map((s) => (
                    <span key={s.tone} className={cx('badge', s.tone)}>
                      <Icon name={s.icon} size={12} />
                      {t(s.en, s.ar)}
                    </span>
                  ))}
                </div>
                <span className="hint">{t('These mean the same thing in every installation, so people never have to relearn them. Each one always comes with an icon or a word.', 'تحمل المعنى نفسه في كل تثبيت كي لا يحتاج الناس إلى تعلّمها من جديد، وتأتي دائمًا مع أيقونة أو كلمة.')}</span>
              </div>
            </div>
          </section>
        </div>

        <Preview b={form} />
      </div>

      {err && (
        <div className="admin-test bad">
          <Icon name="circle-x" />
          <span className="grow">{err}</span>
        </div>
      )}
      {dirty && (
        <div className="admin-savebar">
          <Icon className="attn-text" name="circle-dot" />
          <span className="grow small">{t('Preview only. Save to apply for everyone.', 'معاينة فقط. احفظوا للتطبيق على الجميع.')}</span>
          <button className="btn ghost" onClick={() => setForm(null)}>
            {t('Discard', 'تجاهل')}
          </button>
          <button className="btn primary" onClick={save} disabled={saving || !form.orgName?.trim()}>
            {saving && <Spinner />}
            {t('Save branding', 'حفظ الهوية البصرية')}
          </button>
        </div>
      )}
    </div>
  );
}

const STATUS_KEYS = [
  { tone: 'ok', icon: 'circle-check', en: 'Done', ar: 'منجز' },
  { tone: 'attention', icon: 'clock', en: 'Waiting or due soon', ar: 'بانتظار أو قريب الموعد' },
  { tone: 'danger', icon: 'octagon-x', en: 'Stopped or failed', ar: 'متوقف أو أخفق' },
  { tone: 'info', icon: 'sparkles', en: 'Learning', ar: 'تعلّم' },
] as const;

function BrandField({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const { t, num, lang } = useI18n();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const brand = isHex(value) ? value : DEFAULT_BRAND;
  const { ratio, white } = inkOn(brand);
  const ok = ratio >= 4.5;
  const scale = useMemo(() => Array.from({ length: 12 }, (_, i) => brandVars(brand, 'light')[`--brand-${i + 1}`]), [brand]);
  return (
    <div className="field">
      <span className="label">{t('Brand colour', 'لون الهوية')}</span>
      <div className="admin-color">
        <input type="color" value={brand} onChange={(e) => onChange(e.target.value)} aria-label={t('Brand colour', 'لون الهوية')} />
        <input
          className="input mono"
          dir="ltr"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (isHex(e.target.value)) onChange(e.target.value.toLowerCase());
          }}
          maxLength={7}
          spellCheck={false}
        />
        <span className={cx('admin-contrast', ok ? 'ok' : 'bad')} title={t('Contrast of the text Sullam puts on this colour', 'تباين النص الذي يضعه سُلّم على هذا اللون')}>
          <Icon name={ok ? 'circle-check' : 'triangle-alert'} size={13} />
          {white ? t('White text', 'نص أبيض') : t('Dark text', 'نص داكن')} · {num(ratio)}:1
        </span>
      </div>
      <div className="admin-swatches">
        {BRAND_PRESETS.map((p) => (
          <button key={p.hex} type="button" className={cx(p.hex === value && 'on')} style={{ background: p.hex }} onClick={() => onChange(p.hex)} aria-label={lang === 'ar' ? p.ar : p.en} title={lang === 'ar' ? p.ar : p.en} />
        ))}
      </div>
      <div className="admin-scale" aria-hidden title={t('The 12-step scale generated from this colour', 'السلّم ذو الاثنتي عشرة درجة المولَّد من هذا اللون')}>
        {scale.map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </div>
      <span className="hint">
        {t('Your logo, Sullam’s presence and everything Sullam drafted, did or cited. Buttons and the rest of the frame stay neutral so your documents stand out. Text on it switches between white and dark automatically, and the dark theme gets its own lighter shade.', 'شعاركم وحضور سُلّم وكل ما صاغه أو أنجزه أو استشهد به. تبقى الأزرار وبقية الواجهة محايدة لتبرز مستنداتكم. يتبدّل النص عليه بين الأبيض والداكن تلقائيًا، ويحصل الوضع الداكن على درجة أفتح خاصة به.')}
        {!ok && ` ${t('Neither white nor dark text reaches 4.5:1 on this shade; pick a deeper or lighter one.', 'لا يبلغ النص الأبيض ولا الداكن ٤٫٥:١ على هذه الدرجة؛ اختاروا درجة أعمق أو أفتح.')}`}
      </span>
    </div>
  );
}

function Preview({ b }: { b: Brand }) {
  const { t, lang } = useI18n();
  const [theme, setTheme] = useState<Theme>('light');
  const brand = isHex(b.accent) ? b.accent : DEFAULT_BRAND;
  // The preview is its own theme scope, re-skinned with the same variables the app will use.
  const style = useMemo(() => brandVars(brand, theme) as CSSProperties, [brand, theme]);
  const org = lang === 'ar' ? b.orgName_ar || b.orgName : b.orgName || b.orgName_ar;
  const other = lang === 'ar' ? b.orgName : b.orgName_ar;
  return (
    <div className="col">
      <div className="row between">
        <span className="caps">{t('Preview', 'معاينة')}</span>
        <div className="seg">
          <button type="button" className={cx(theme === 'light' && 'on')} onClick={() => setTheme('light')}>
            <Icon name="sun" />
            {t('Light', 'فاتح')}
          </button>
          <button type="button" className={cx(theme === 'dark' && 'on')} onClick={() => setTheme('dark')}>
            <Icon name="moon" />
            {t('Dark', 'داكن')}
          </button>
        </div>
      </div>
      <div className={cx('admin-preview', `theme-${theme}`)} style={style} aria-hidden>
        <div className="p-rail">
          <span className="p-brand">
            <span className="p-logo">{b.logoText || 'S'}</span>
            <span className="p-line" style={{ width: 36 }} />
          </span>
          <span className="p-row on" />
          <span className="p-row" />
          <span className="p-row" />
          <span className="p-row short" />
          <span className="p-me" />
        </div>
        <div className="p-main">
          <div>
            <div className="p-org">{org}</div>
            {other && (
              <div className="tiny muted" dir="auto">
                {other}
              </div>
            )}
          </div>
          <div className="p-title">{t('Good morning, Aisha', 'صباح الخير يا عائشة')}</div>
          <div className="p-card">
            <span className="p-pill">{t('Needs you · 3', 'يحتاجك · ٣')}</span>
            <span className="p-line" style={{ width: '82%' }} />
            <span className="p-line" style={{ width: '64%' }} />
            <div className="row gap-8">
              <span className="p-btn">{t('Approve letters', 'اعتماد الخطابات')}</span>
              <span className="badge attention">
                <Icon name="clock" size={11} />
                {t('Due today', 'مستحق اليوم')}
              </span>
            </div>
          </div>
          <div className="p-card">
            <span className="p-line" style={{ width: '70%' }} />
            <span className="p-link">{t('Open the proof pack →', 'فتح ملف الإثبات ←')}</span>
          </div>
          {b.showPoweredBy !== false && <div className="p-foot">{t('Powered by Sullam', 'بتقنية سُلّم')}</div>}
        </div>
      </div>
    </div>
  );
}
