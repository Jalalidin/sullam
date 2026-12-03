// Settings → Reading files: how Sullam reads scans, photos of documents and recordings. Each engine is
// built in (runs on this server) or a model reached through the router, which applies the same
// data-class limits as everything else. "Try a file" reads one file without filing it.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { Badge, ErrorNote, Icon, Loading, Seg, Spinner, cx, toast, toastError } from '../../ui/index.tsx';
import { CLASS_TEXT, CardHead, Callout, ClassPicker, Head, ResidencyChip, Tile, useLive, type Bi2 } from './shared.tsx';

type Engine = 'builtin' | 'model' | 'off';
interface Settings {
  ocr: Engine;
  ocrLangs: string[];
  ocrAlias: string | null;
  maxPages: number;
  speech: Engine;
  speechAlias: string | null;
  maxMinutes: number;
}
interface RouteCell {
  ok: boolean;
  name: string | null;
  residency?: string;
  why?: string;
}
interface ReadingView {
  settings: Settings;
  locked: { ocr: boolean; speech: boolean };
  ocr: { installed: boolean; languages: { code: string; name: Bi2 }[] };
  speech: { ffmpeg: boolean; builtin: { ok: boolean; reason?: string; model?: string }; known: string[] };
  aliases: { vision: { id: string; name: string; purpose: string }[]; transcribe: { id: string; name: string; purpose: string }[] };
  routes: { dataClass: DataClass; vision: RouteCell; transcribe: RouteCell }[];
}
interface TryResult {
  kind: string;
  classification: DataClass;
  ms: number;
  ocr: { engine?: string; via?: string; note?: string; confidence?: number | null; pages?: number[]; lowConfidence?: number[]; notRead?: number[]; off?: boolean } | null;
  speech: { engine?: string; via?: string; language?: string; note?: string; truncated?: boolean } | null;
  duration: number | null;
  pages: number | null;
  passages: { label: string; t: number | null; text: string }[];
  more: number;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function Reading() {
  const { t } = useI18n();
  // One person's own assistant: no data classes or approvals in the words, and no routing table.
  const personal = useSession().me?.workspace?.kind === 'personal';
  const v = useApi<ReadingView>('library/reading');
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  useLive(['models.changed'], () => v.reload(true));
  useEffect(() => {
    if (v.data && !form) setForm(v.data.settings);
  }, [v.data, form]);

  if (v.error && !v.data) return <ErrorNote error={v.error} onRetry={() => v.reload()} />;
  if (!v.data || !form)
    return (
      <div className="admin-stack">
        <Head id="reading" />
        <div className="card pad">
          <Loading />
        </div>
      </div>
    );

  const d = v.data;
  const set = (p: Partial<Settings>) => setForm((f) => ({ ...(f as Settings), ...p }));
  const dirty = !same(form, d.settings);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<ReadingView>('library/reading', { method: 'PUT', body: form });
      v.setData(r);
      setForm(r.settings);
      toast(t('Reading settings saved.', 'حُفظت إعدادات القراءة.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-stack">
      <Head id="reading" />
      <Callout tone="info" icon="shield-check">
        {personal ? t('Text read by a machine is always marked as machine-read. Built-in readers never send a file anywhere.', 'يُعلَّم النص المقروء آليًا دائمًا بأنه مقروء آليًا. القارئات المدمجة لا ترسل أي ملف إلى أي مكان.') : t(
          'Text read by a machine is always marked as machine-read. Built-in engines never send a file anywhere; a model engine receives only the data classes it is approved for.',
          'يُعلَّم النص المقروء آليًا دائمًا بأنه مقروء آليًا. المحركات المدمجة لا ترسل أي ملف إلى أي مكان، ولا يتلقى محرك النموذج إلا فئات البيانات المعتمد لها.',
        )}
      </Callout>

      <div className="read-engines">
        <OcrCard d={d} form={form} set={set} />
        <SpeechCard d={d} form={form} set={set} />
      </div>

      {!personal && <RoutesCard d={d} />}
      <TryCard />

      {dirty && (
        <div className="admin-savebar">
          <Icon className="attn-text" name="circle-dot" />
          <span className="grow small">{t('You have unsaved changes.', 'لديكم تغييرات غير محفوظة.')}</span>
          <button className="btn ghost" onClick={() => setForm(d.settings)}>
            {t('Discard', 'تجاهل')}
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving && <Spinner />}
            {t('Save reading settings', 'حفظ إعدادات القراءة')}
          </button>
        </div>
      )}
    </div>
  );
}

function EngineSeg({ value, onChange, locked, builtinOk }: { value: Engine; onChange: (e: Engine) => void; locked: boolean; builtinOk: boolean }) {
  const { t } = useI18n();
  if (locked)
    return (
      <Badge tone="outline" icon="lock">
        {t('Switched off on the server', 'متوقف على الخادم')}
      </Badge>
    );
  return (
    <Seg<Engine>
      value={value}
      onChange={onChange}
      options={[
        { id: 'builtin', label: t('Built in', 'مدمج'), icon: builtinOk ? 'server' : 'triangle-alert' },
        { id: 'model', label: t('A model', 'نموذج'), icon: 'route' },
        { id: 'off', label: t('Off', 'متوقف'), icon: 'circle-off' },
      ]}
    />
  );
}

function AliasPick({ value, onChange, aliases, none }: { value: string | null; onChange: (id: string | null) => void; aliases: { id: string; name: string }[]; none: string }) {
  return (
    <select className="input" value={value || ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{none}</option>
      {aliases.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}

function OcrCard({ d, form, set }: { d: ReadingView; form: Settings; set: (p: Partial<Settings>) => void }) {
  const { t, tx, num } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const ok = d.ocr.installed && d.ocr.languages.length > 0;
  const toggleLang = (code: string) => {
    const has = form.ocrLangs.includes(code);
    const next = has ? form.ocrLangs.filter((c) => c !== code) : [...form.ocrLangs, code];
    if (next.length) set({ ocrLangs: next });
  };
  return (
    <section className={cx('card read-engine', form.ocr !== 'off' && 'on')}>
      <CardHead
        icon="scan-text"
        tone={form.ocr === 'off' ? undefined : 'info'}
        title={t('Scans and photos of documents', 'المسوحات الضوئية وصور المستندات')}
        sub={t('Reads the text on scanned PDF pages and in pictures so they can be searched and cited.', 'يقرأ النص في صفحات PDF الممسوحة وفي الصور كي يمكن البحث فيها والاقتباس منها.')}
      />
      <div className="card-body col">
        <EngineSeg value={form.ocr} onChange={(ocr) => set({ ocr })} locked={d.locked.ocr} builtinOk={ok} />
        {form.ocr === 'builtin' && (
          <>
            <div className={cx('read-status', ok ? 'ok' : 'bad')}>
              <span className={cx('dot', ok ? 'ok' : 'danger')} />
              {ok ? t('Tesseract is installed on this server. Files never leave it.', 'Tesseract مثبّت على هذا الخادم. لا تغادره الملفات.') : t('The built-in reader is not installed. Scans will be refused until it is.', 'القارئ المدمج غير مثبّت. ستُرفض المسوحات حتى يُثبّت.')}
            </div>
            <div className="field">
              <span className="label">{t('Languages, in the order they are tried', 'اللغات بالترتيب الذي تُجرّب به')}</span>
              <div className="admin-suggest plain">
                {d.ocr.languages.map((l) => (
                  <button key={l.code} type="button" className={cx(form.ocrLangs.includes(l.code) && 'on')} onClick={() => toggleLang(l.code)}>
                    {form.ocrLangs.includes(l.code) && <Icon name="check" size={12} />}
                    {tx(l.name)}
                  </button>
                ))}
              </div>
              <span className="hint">{t('IT can add more languages by placing language files in the models folder.', 'يمكن لفريق التقنية إضافة لغات أخرى بوضع ملفات اللغة في مجلد النماذج.')}</span>
            </div>
          </>
        )}
        {form.ocr === 'model' && (
          <label className="field">
            <span className="label">{t('Model that reads the page', 'النموذج الذي يقرأ الصفحة')}</span>
            <AliasPick value={form.ocrAlias} onChange={(ocrAlias) => set({ ocrAlias })} aliases={d.aliases.vision} none={personal ? t('Let Sullam choose a model that can see', 'دع سُلّم يختار نموذجًا يرى الصور') : t('Let Sullam choose an approved model that can see', 'دع سُلّم يختار نموذجًا معتمدًا يرى الصور')} />
            <span className="hint">{t('Vision models read handwriting, stamps and tables better. Each page is sent as a picture.', 'تقرأ نماذج الرؤية الخط اليدوي والأختام والجداول بشكل أفضل. تُرسل كل صفحة كصورة.')}</span>
          </label>
        )}
        {form.ocr === 'off' && <p className="small muted">{t('Scanned pages are listed as not read, and pictures are filed without their text.', 'تُدرج الصفحات الممسوحة على أنها لم تُقرأ، وتُحفظ الصور دون نصها.')}</p>}
        {form.ocr !== 'off' && (
          <label className="field read-limit">
            <span className="label">{t('Scanned pages read per document', 'الصفحات الممسوحة المقروءة لكل مستند')}</span>
            <div className="row gap-8">
              <input className="input" type="number" min={1} max={200} value={form.maxPages} onChange={(e) => set({ maxPages: Number(e.target.value) })} />
              <span className="small muted">{t(`About ${num(Math.round(form.maxPages * 1.5))} seconds on this server`, `نحو ${num(Math.round(form.maxPages * 1.5))} ثانية على هذا الخادم`)}</span>
            </div>
          </label>
        )}
      </div>
    </section>
  );
}

function SpeechCard({ d, form, set }: { d: ReadingView; form: Settings; set: (p: Partial<Settings>) => void }) {
  const { t } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const b = d.speech.builtin;
  return (
    <section className={cx('card read-engine', form.speech !== 'off' && 'on')}>
      <CardHead
        icon="audio-lines"
        tone={form.speech === 'off' ? undefined : 'info'}
        title={t('Recordings', 'التسجيلات')}
        sub={t('Turns meetings, voice notes and videos into a timed transcript that can be searched, cited and played from the moment quoted.', 'يحوّل الاجتماعات والملاحظات الصوتية والفيديو إلى نص مؤقّت يمكن البحث فيه والاقتباس منه وتشغيله من لحظة الاقتباس.')}
      />
      <div className="card-body col">
        <EngineSeg value={form.speech} onChange={(speech) => set({ speech })} locked={d.locked.speech} builtinOk={b.ok} />
        {form.speech === 'builtin' && (
          <div className="col gap-6">
            <div className={cx('read-status', b.ok ? 'ok' : 'bad')}>
              <span className={cx('dot', b.ok ? 'ok' : 'danger')} />
              {b.ok ? t(`${b.model} runs on this server. Recordings never leave it.`, `يعمل ${b.model} على هذا الخادم. لا تغادره التسجيلات.`) : b.reason === 'ffmpeg is not installed' ? t('ffmpeg is not installed on this server, so recordings cannot be decoded.', 'ffmpeg غير مثبّت على هذا الخادم، لذا لا يمكن فك ترميز التسجيلات.') : t('No speech model is in the models folder yet. IT can fetch one with the models download script.', 'لا يوجد نموذج كلام في مجلد النماذج بعد. يمكن لفريق التقنية تنزيله بأداة تنزيل النماذج.')}
            </div>
            <p className="tiny muted">{t('Arabic and English are detected automatically. Uses about 1.5 GB of memory while transcribing and frees it after two idle minutes.', 'تُكتشف العربية والإنجليزية تلقائيًا. يستخدم نحو 1.5 غيغابايت من الذاكرة أثناء التفريغ ويحررها بعد دقيقتين من الخمول.')}</p>
          </div>
        )}
        {form.speech === 'model' && (
          <label className="field">
            <span className="label">{t('Speech-to-text model', 'نموذج تحويل الكلام إلى نص')}</span>
            <AliasPick value={form.speechAlias} onChange={(speechAlias) => set({ speechAlias })} aliases={d.aliases.transcribe} none={personal ? t('Let Sullam choose a speech model', 'دع سُلّم يختار نموذج كلام') : t('Let Sullam choose an approved speech model', 'دع سُلّم يختار نموذج كلام معتمدًا')} />
            <span className="hint">
              {d.aliases.transcribe.length
                ? t('Any service with an OpenAI-style transcription endpoint works: vLLM, Speaches, Azure, OpenAI and others.', 'تعمل أي خدمة بواجهة تفريغ على نمط OpenAI: vLLM وSpeaches وAzure وOpenAI وغيرها.')
                : t('No model has the "Speech to text" purpose yet. Add one under Models.', 'لا يوجد نموذج بغرض "تحويل الكلام إلى نص" بعد. أضيفوا واحدًا من النماذج.')}
            </span>
          </label>
        )}
        {form.speech === 'off' && <p className="small muted">{t('Recordings can still be filed with a transcript file (.vtt or .srt) next to them.', 'لا يزال ممكنًا حفظ التسجيلات مع ملف نص (.vtt أو .srt) بجانبها.')}</p>}
        {form.speech !== 'off' && (
          <label className="field read-limit">
            <span className="label">{t('Longest recording transcribed (minutes)', 'أطول تسجيل يُفرَّغ (بالدقائق)')}</span>
            <input className="input" type="number" min={1} max={240} value={form.maxMinutes} onChange={(e) => set({ maxMinutes: Number(e.target.value) })} />
          </label>
        )}
        {!d.speech.ffmpeg && form.speech === 'model' && <p className="tiny muted">{t('Without ffmpeg only common audio files up to 25 MB can be sent as they are.', 'دون ffmpeg لا يمكن إرسال إلا ملفات الصوت الشائعة حتى 25 ميغابايت كما هي.')}</p>}
      </div>
    </section>
  );
}

function RouteText({ engine, cell, builtin }: { engine: Engine; cell: RouteCell; builtin: string }) {
  const { t } = useI18n();
  if (engine === 'off') return <span className="read-route off">{t('Not read', 'لا يُقرأ')}</span>;
  if (engine === 'builtin')
    return (
      <span className="read-route ok">
        <Icon name="server" size={13} />
        {builtin}
      </span>
    );
  if (cell.ok)
    return (
      <span className="read-route ok">
        <Icon name="route" size={13} />
        <span className="ellipsis">{cell.name}</span>
        {cell.residency && <ResidencyChip r={cell.residency} />}
      </span>
    );
  return (
    <span className="read-route fallback" title={cell.why}>
      <Icon name="corner-down-right" size={13} />
      {t(`Built in instead (${cell.why === 'cannot read images' ? 'model cannot see' : 'no approved model'})`, `المدمج بدلًا منه (${cell.why === 'cannot read images' ? 'النموذج لا يرى الصور' : 'لا نموذج معتمد'})`)}
    </span>
  );
}

function RoutesCard({ d }: { d: ReadingView }) {
  const { t, tx } = useI18n();
  const s = d.settings;
  return (
    <section className="card">
      <CardHead icon="split" title={t('Where each data class goes', 'إلى أين تذهب كل فئة بيانات')} sub={t('Worked out from the saved settings and the models approved for each class.', 'محسوب من الإعدادات المحفوظة والنماذج المعتمدة لكل فئة.')} />
      <div className="scroll-x">
        <table className="table admin-table read-table">
          <thead>
            <tr>
              <th>{t('Data class', 'فئة البيانات')}</th>
              <th>{t('Scans and photos', 'المسوحات والصور')}</th>
              <th>{t('Recordings', 'التسجيلات')}</th>
            </tr>
          </thead>
          <tbody>
            {d.routes.map((r) => (
              <tr key={r.dataClass}>
                <td>
                  <span className={cx('read-class', r.dataClass)}>{tx(CLASS_TEXT[r.dataClass].label)}</span>
                </td>
                <td>
                  <RouteText engine={s.ocr} cell={r.vision} builtin={t('This server (Tesseract)', 'هذا الخادم (Tesseract)')} />
                </td>
                <td>
                  <RouteText engine={s.speech} cell={r.transcribe} builtin={t('This server (Whisper)', 'هذا الخادم (Whisper)')} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TryCard() {
  const { t, num, lang: uiLang } = useI18n();
  const { me } = useSession();
  const ceiling = (me?.user?.clearance || 'internal') as DataClass;
  const [file, setFile] = useState<File | null>(null);
  const [cls, setCls] = useState<DataClass>('internal');
  const [lang, setLang] = useState<'en' | 'ar'>(uiLang === 'ar' ? 'ar' : 'en');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<TryResult | null>(null);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const run = async () => {
    if (!file) return;
    setBusy(true);
    setErr('');
    setRes(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('classification', cls);
      fd.append('lang', lang);
      setRes(await api<TryResult>('library/reading/try', { body: fd }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const meta = res?.speech || res?.ocr;
  const conf = res?.ocr?.confidence;
  const shown = useMemo(() => res?.passages || [], [res]);
  return (
    <section className="card">
      <CardHead icon="flask-conical" title={t('Try a file', 'جرّب ملفًا')} sub={me?.workspace?.kind === 'personal' ? t('Reads one file the way the Library would, without filing it.', 'يقرأ ملفًا واحدًا كما تفعل المكتبة دون حفظه.') : t('Reads one file the way the Library would, without filing it. The try is written to the ledger.', 'يقرأ ملفًا واحدًا كما تفعل المكتبة دون حفظه. تُسجّل التجربة في السجل.')} />
      <div className="card-body col">
        <div className="read-try">
          <button type="button" className={cx('read-drop', file && 'has')} onClick={() => input.current?.click()}>
            <Tile icon={file ? 'file-check-2' : 'upload'} tone={file ? 'info' : undefined} />
            <span className="grow">
              <b className="ellipsis block" dir="auto">
                {file ? file.name : t('Choose a scan, photo or recording', 'اختر مسحًا أو صورة أو تسجيلًا')}
              </b>
              <span className="tiny muted">{file ? `${num(Math.round(file.size / 1024))} KB` : t('PDF, PNG, JPG, MP3, M4A, WAV, MP4 … up to 25 MB', 'PDF وPNG وJPG وMP3 وM4A وWAV وMP4 … حتى 25 ميغابايت')}</span>
            </span>
          </button>
          <input
            ref={input}
            type="file"
            hidden
            accept=".pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp,.gif,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.mp4,.mov,.webm,.mkv"
            onChange={(e) => {
              setFile(e.target.files?.[0] || null);
              setRes(null);
              setErr('');
            }}
          />
          <div className="col gap-6">
            <span className="label">{t('Treat it as', 'عامله على أنه')}</span>
            <ClassPicker value={cls} onChange={setCls} ceiling={ceiling} ceilingWhy={t('Above your clearance', 'أعلى من صلاحيتك')} />
          </div>
          <div className="col gap-6">
            <span className="label">{t('Main language', 'اللغة الأساسية')}</span>
            <Seg value={lang} onChange={setLang} options={[{ id: 'en', label: 'English' }, { id: 'ar', label: 'العربية' }]} />
          </div>
          <button className="btn primary read-go" disabled={!file || busy} onClick={run}>
            {busy ? <Spinner /> : <Icon name="scan-text" />}
            {busy ? t('Reading…', 'جارٍ القراءة…') : t('Read it', 'اقرأه')}
          </button>
        </div>
        {err && (
          <div className="admin-test bad">
            <Icon name="circle-x" />
            <span className="grow">{err}</span>
          </div>
        )}
        {res && (
          <div className="read-result rise">
            <div className="read-result-head">
              <Icon name={res.speech ? 'audio-lines' : 'scan-text'} size={16} />
              <b className="grow" dir="auto">
                {meta?.engine ? t(`Read by ${meta.engine}`, `قرأه: ${meta.engine.replace(' (this server)', ' (خادم الجهة)')}`) : t('Nothing needed reading', 'لم يكن هناك ما يحتاج إلى قراءة')}
              </b>
              {meta?.via && (
                <Badge tone={meta.via === 'builtin' ? 'ok' : 'info'} icon={meta.via === 'builtin' ? 'server' : 'route'}>
                  {meta.via === 'builtin' ? t('Stayed on this server', 'بقي على خادم الجهة') : t('Approved model', 'نموذج معتمد')}
                </Badge>
              )}
              {conf != null && <Badge tone={conf < 60 ? 'attention' : 'outline'}>{t(`${num(Math.round(conf))}% sure`, `ثقة ${num(Math.round(conf))}٪`)}</Badge>}
              {res.speech?.language && <Badge tone="mono">{res.speech.language.toUpperCase()}</Badge>}
              {res.duration != null && <Badge tone="outline">{mmss(res.duration)}</Badge>}
              <span className="tiny muted nowrap">{t(`${num(res.ms / 1000, { maximumFractionDigits: 1 })} s`, `${num(res.ms / 1000, { maximumFractionDigits: 1 })} ث`)}</span>
            </div>
            {meta?.note && <p className="tiny muted">{meta.note}</p>}
            {res.speech?.truncated && <p className="tiny attn-text">{t('Longer than the limit; only the first part was transcribed.', 'أطول من الحد؛ فُرّغ الجزء الأول فقط.')}</p>}
            {shown.length ? (
              <ol className="read-passages">
                {shown.map((p, i) => (
                  <li key={i}>
                    <span className="read-label mono">{p.t != null ? mmss(p.t) : p.label}</span>
                    <span dir="auto">{p.text}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="small muted">{t('No text was found.', 'لم يُعثر على نص.')}</p>
            )}
            {res.more > 0 && <p className="tiny muted">{t(`and ${num(res.more)} more passages`, `و${num(res.more)} مقاطع أخرى`)}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
