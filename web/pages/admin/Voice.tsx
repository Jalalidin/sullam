// Settings → Voice (stage 8D): talking with Sullam out loud, on its own page instead of inside General: on or
// off, what it calls itself, which engine and voice it uses, and how it looks while you talk.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { Link } from '../../lib/router.tsx';
import { Icon, Switch, toastError } from '../../ui/index.tsx';
import { Head } from './shared.tsx';
import { CuesCard, LookCard } from '../../voice/CallScreen.tsx';

export function Voice() {
  // One copy for both cards, so the ways to call follow the download too.
  const voice = useApi<VoiceSettings>('voice');
  return (
    <div className="admin-stack">
      <Head id="voice" />
      <VoiceCard voice={voice} />
      <WaysCard v={voice.data} />
      <LookCard />
      <CuesCard />
    </div>
  );
}

interface VoiceSettings {
  enabled: boolean;
  name: string;
  engine: 'auto' | 'xai' | 'gemini' | 'local';
  voiceEn: string;
  voiceAr: string;
  liveVoice: string;
  xaiVoice: string;
  cutIn: boolean;
  /** Who types what is said into the message box: Grok when it can, or always this computer. */
  dictation: 'auto' | 'local';
  /** The engine a call started now would use; null when none is set up. */
  active: 'xai' | 'gemini' | 'local' | null;
  canEdit: boolean;
  /** blocked: Sullam is set to call only addresses inside its network, so this cloud voice is not used. */
  xai: { available: boolean; blocked?: boolean; connection: string | null; voices: string[] };
  gemini: { available: boolean; blocked?: boolean; connection: string | null; voices: string[] };
  local: {
    available: boolean;
    speech: 'system' | 'page';
    voices: { en: string[]; ar: string[] };
    /** The open-source voice: its models here, their download, its voices, and the quick talker if any. */
    models: boolean;
    download: { running: boolean; done: number; total: number; unpacking: boolean; error: string | null; bytes: number; auto: boolean };
    localVoices: { id: string; label: string }[];
    talker: string | null;
    /** A call now would use the basic voice; the natural one is on its way by itself; the disk has room for it. */
    basic: boolean;
    coming: boolean;
    room: boolean;
  };
  localVoice: string;
  /** Fetch the natural voice by itself when it is missing. */
  autoFetch: boolean;
}

/** Talking with Sullam out loud: on or off, what it calls itself, and which voice it uses. */
function VoiceCard({ voice }: { voice: ReturnType<typeof useApi<VoiceSettings>> }) {
  const { t } = useI18n();
  const [name, setName] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const v = voice.data;
  // While the voice downloads, the card follows it; while it is about to start by itself, now and then.
  const downloading = !!v?.local.download.running;
  const coming = !!v?.local.coming;
  useEffect(() => {
    if (!downloading && !coming) return;
    const timer = window.setInterval(() => void voice.reload(true), downloading ? 1000 : 5000);
    return () => window.clearInterval(timer);
  }, [downloading, coming]);
  // Only whoever may change it sees it; for everyone else the Talk button is simply there or not.
  if (!v || !v.canEdit) return null;
  const set = async (p: Partial<VoiceSettings>) => {
    voice.setData({ ...v, ...p });
    try {
      await api('voice', { method: 'PUT', body: p });
      await voice.reload(true);
    } catch (e) {
      toastError(e);
      await voice.reload(true);
    }
  };
  const hear = async (lang: 'en' | 'ar') => {
    setPlaying(true);
    try {
      const res = await fetch('/api/voice/speak', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lang, text: lang === 'ar' ? `مرحبًا، أنا ${v.name}. هكذا يبدو صوتي.` : `Hello, I am ${v.name}. This is how I sound.` }),
      });
      if (!res.ok) throw new Error(t('That voice could not be played.', 'تعذّر تشغيل هذا الصوت.'));
      const url = URL.createObjectURL(await res.blob());
      const audio = new Audio(url);
      audio.onended = audio.onerror = () => {
        URL.revokeObjectURL(url);
        setPlaying(false);
      };
      await audio.play();
    } catch (e) {
      setPlaying(false);
      toastError(e);
    }
  };
  /** One of the open-source voices saying a sentence, made on this computer. */
  const preview = async (id: string) => {
    setPlaying(true);
    try {
      const res = await fetch('/api/voice/preview', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ voice: id }) });
      if (!res.ok) throw new Error(t('That voice could not be played.', 'تعذّر تشغيل هذا الصوت.'));
      const url = URL.createObjectURL(await res.blob());
      const audio = new Audio(url);
      audio.onended = audio.onerror = () => {
        URL.revokeObjectURL(url);
        setPlaying(false);
      };
      await audio.play();
    } catch (e) {
      setPlaying(false);
      toastError(e);
    }
  };
  const download = async (stop = false) => {
    try {
      await api(stop ? 'voice/models/stop' : 'voice/models/download', { method: 'POST' });
    } catch (e) {
      toastError(e);
    }
    await voice.reload(true);
  };
  const mb = (n: number) => Math.round(n / 1_000_000);
  const via = (c: { connection: string | null }) => c.connection || t('your key', 'مفتاحك');
  // What a call uses now, in one sentence, with the fix when nothing can be used.
  const using =
    v.active === 'xai'
      ? t(`Calls use Grok Voice through ${via(v.xai)}. While you talk, your voice goes to xAI.`, `تستخدم المكالمات صوت Grok عبر ${via(v.xai)}. أثناء حديثك يُرسَل صوتك إلى xAI.`)
      : v.active === 'gemini'
        ? t(`Calls use Gemini Live through ${via(v.gemini)}. While you talk, your voice goes to Google.`, `تستخدم المكالمات Gemini Live عبر ${via(v.gemini)}. أثناء حديثك يُرسَل صوتك إلى Google.`)
        : v.active === 'local' && v.local.models
          ? v.local.talker
            ? t('Calls use the open-source voice on this computer: your voice is heard here, and quick replies come from your Claude plan.', 'تستخدم المكالمات الصوت مفتوح المصدر على هذا الحاسوب: يُسمع صوتك هنا، وتأتي الردود السريعة من اشتراك Claude الخاص بك.')
            : t('Calls use the open-source voice on this computer: your voice is heard here, and Sullam answers as in a chat.', 'تستخدم المكالمات الصوت مفتوح المصدر على هذا الحاسوب: يُسمع صوتك هنا، ويجيب سُلّم كما في المحادثة.')
          : v.active === 'local' && v.local.coming
            ? t('Calls use the basic voice on this computer until Sullam’s natural voice arrives. Nothing you say leaves it.', 'تستخدم المكالمات الصوت الأساسي على هذا الحاسوب حتى يصل صوت سُلّم الطبيعي. لا يغادره شيء مما تقول.')
          : v.active === 'local'
            ? t('Calls use the basic voice on this computer: its speech model and the Mac’s own voice. Nothing you say leaves it.', 'تستخدم المكالمات الصوت الأساسي على هذا الحاسوب: نموذج الكلام فيه وصوت الماك نفسه. لا يغادره شيء مما تقول.')
            : v.engine === 'local'
              ? t('The speech model on this computer is switched off.', 'نموذج الكلام على هذا الحاسوب متوقف.')
              : (v.engine === 'gemini' || v.engine === 'xai') && v[v.engine].blocked
                ? t('Sullam is set to call only addresses inside your network, so this voice cannot be used here. Choose Automatic or On this computer.', 'سُلّم مضبوط على ألا يتصل إلا بعناوين داخل شبكتك، لذلك لا يمكن استخدام هذا الصوت هنا. اختر «تلقائي» أو «على هذا الحاسوب».')
              : v.engine === 'auto' && v.xai.blocked && v.gemini.blocked
                ? t('A call needs a voice: download the free voice for this computer below.', 'تحتاج المكالمة إلى صوت: نزّل الصوت المجاني لهذا الحاسوب أدناه.')
              : v.engine === 'gemini'
                ? t('A call needs a Gemini key.', 'تحتاج المكالمة إلى مفتاح Gemini.')
                : v.engine === 'auto'
                  ? t('A call needs a voice: download the free voice for this computer below, or add a Grok or Gemini key.', 'تحتاج المكالمة إلى صوت: نزّل الصوت المجاني لهذا الحاسوب أدناه، أو أضف مفتاح Grok أو Gemini.')
                  : t('A call needs a realtime voice: add an xAI (Grok) key.', 'تحتاج المكالمة إلى صوت فوري: أضف مفتاح xAI (Grok).');
  const fix =
    v.active === null &&
    v.engine !== 'auto' &&
    !(v.engine !== 'local' && v[v.engine].blocked) &&
    (v.engine === 'local' ? (
      <Link to="/settings/reading">{t('Turn it on', 'شغّله')}</Link>
    ) : (
      <Link to="/settings/models?add=1">{t('Add a key', 'أضف مفتاحًا')}</Link>
    ));
  const onComputer = v.active === 'local';
  const typing =
    v.dictation === 'local' || v.xai.blocked
      ? t('The microphone in the message box types with the speech model on this computer. Nothing leaves it.', 'يكتب الميكروفون في مربع الرسالة بنموذج الكلام على هذا الحاسوب. لا يغادره شيء.')
      : v.xai.available
        ? t('The microphone in the message box types with Grok as you speak, in English, Chinese, Arabic and more. Your voice goes to xAI.', 'يكتب الميكروفون في مربع الرسالة بـ Grok وأنت تتكلم، بالعربية والإنجليزية والصينية وغيرها. يُرسَل صوتك إلى xAI.')
        : t('The microphone in the message box types with the speech model on this computer. With an xAI (Grok) key it types as you speak, faster and more accurately.', 'يكتب الميكروفون في مربع الرسالة بنموذج الكلام على هذا الحاسوب. مع مفتاح xAI (Grok) يكتب وأنت تتكلم، أسرع وأدق.');
  const voiceRow = (lang: 'en' | 'ar', label: string, list: string[], value: string, key: 'voiceEn' | 'voiceAr') =>
    list.length > 0 && (
      <div className="set-row">
        <div className="set-txt">
          <b>{label}</b>
          <span>{t('The voice of this computer that reads answers in a call.', 'صوت هذا الحاسوب الذي يقرأ الإجابات في المكالمة.')}</span>
        </div>
        <button type="button" className="btn icon" onClick={() => void hear(lang)} disabled={playing} aria-label={t('Hear this voice', 'استمع إلى هذا الصوت')} title={t('Hear this voice', 'استمع إلى هذا الصوت')}>
          <Icon name="volume-2" />
        </button>
        <select className="select" value={value} onChange={(e) => void set({ [key]: e.target.value })} aria-label={label}>
          <option value="">{t('Best available', 'أفضل المتاح')}</option>
          {list.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </div>
    );
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Voice call', 'المكالمة الصوتية')}</b>
          <span>{t('Talk to Sullam out loud from the message box. It answers by voice, works while you talk, and still asks on screen before anything is sent or changed.', 'تحدّث مع سُلّم بصوتك من مربع الرسالة. يجيبك بالصوت ويعمل وأنت تتحدث، ويظل يسألك على الشاشة قبل إرسال أو تغيير أي شيء.')}</span>
        </div>
        <Switch on={v.enabled} onChange={(on) => void set({ enabled: on })} label={t('Voice call', 'المكالمة الصوتية')} />
      </div>
      {v.enabled && (
        <>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Name in a call', 'الاسم في المكالمة')}</b>
              <span>{t('What the assistant calls itself when it speaks.', 'ما يسمّي به المساعد نفسه حين يتحدث.')}</span>
            </div>
            <input
              className="input set-name"
              value={name ?? v.name}
              maxLength={40}
              dir="auto"
              aria-label={t('Name in a call', 'الاسم في المكالمة')}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                if (name !== null && name.trim() && name.trim() !== v.name) void set({ name: name.trim() });
                setName(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Voice', 'الصوت')}</b>
              <span>
                {using} {fix}
              </span>
            </div>
            <select className="select" value={v.engine} disabled={onPhone()} title={onPhone() ? t('Change this on your Mac.', 'غيّر هذا من الماك.') : undefined} onChange={(e) => void set({ engine: e.target.value as VoiceSettings['engine'] })} aria-label={t('Voice', 'الصوت')}>
              <option value="auto">{t('Automatic', 'تلقائي')}</option>
              <option value="xai">Grok Voice</option>
              <option value="gemini">Gemini Live</option>
              <option value="local">{t('On this computer', 'على هذا الحاسوب')}</option>
            </select>
          </div>
          {(v.engine === 'auto' || v.engine === 'local') && !v.local.models && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Natural voice for this computer', 'الصوت الطبيعي لهذا الحاسوب')}</b>
                <span>
                  {v.local.download.running && v.local.download.unpacking
                    ? t('Unpacking… this takes about a minute.', 'جارٍ فك الضغط… يستغرق ذلك نحو دقيقة.')
                    : v.local.download.running
                    ? v.local.download.auto
                      ? t(`Sullam is getting it by itself… ${mb(v.local.download.done)} of ${mb(v.local.download.total)} MB.`, `يجلبه سُلّم بنفسه… ${mb(v.local.download.done)} من ${mb(v.local.download.total)} ميغابايت.`)
                      : t(`Downloading… ${mb(v.local.download.done)} of ${mb(v.local.download.total)} MB.`, `جارٍ التنزيل… ${mb(v.local.download.done)} من ${mb(v.local.download.total)} ميغابايت.`)
                    : v.local.download.error
                      ? t(`The download stopped: ${errorText(v.local.download.error)}`, `توقف التنزيل: ${errorText(v.local.download.error)}`)
                      : !v.local.room
                        ? t('This Mac needs at least 2 GB free for it. Free some space, then press Download.', 'يحتاج هذا الحاسوب إلى 2 غيغابايت فارغة على الأقل. أفرغ بعض المساحة ثم اضغط تنزيل.')
                        : v.local.coming
                          ? t(`Sullam gets it by itself in a moment: about ${mb(v.local.download.bytes)} MB, once, from GitHub and Hugging Face. Calls use the basic voice until then.`, `يجلبه سُلّم بنفسه بعد قليل: نحو ${mb(v.local.download.bytes)} ميغابايت، مرة واحدة، من GitHub وHugging Face. تستخدم المكالمات الصوت الأساسي حتى ذلك الحين.`)
                          : t(`Free, open-source speech models that hear you and speak on this Mac, in English and Arabic. About ${mb(v.local.download.bytes)} MB, downloaded once from GitHub and Hugging Face; about 0.9 GB on disk.`, `نماذج كلام مجانية مفتوحة المصدر تسمعك وتتحدث على هذا الحاسوب، بالعربية والإنجليزية. نحو ${mb(v.local.download.bytes)} ميغابايت، تُنزَّل مرة واحدة من GitHub وHugging Face، وتشغل نحو 0.9 غيغابايت على القرص.`)}
                  {onPhone() && !v.local.download.running && !v.local.coming && ` ${t('Download it on your Mac, in Settings → Voice.', 'نزّله من الماك، في الإعدادات ← الصوت.')}`}
                </span>
                {v.local.download.running && (
                  <span className="set-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((v.local.download.done / Math.max(1, v.local.download.total)) * 100)}>
                    <span style={{ width: `${Math.round((v.local.download.done / Math.max(1, v.local.download.total)) * 100)}%` }} />
                  </span>
                )}
              </div>
              {onPhone() ? null : v.local.download.running ? (
                <button type="button" className="btn" onClick={() => void download(true)}>
                  {t('Stop', 'إيقاف')}
                </button>
              ) : (
                <button type="button" className="btn primary" onClick={() => void download()}>
                  <Icon name="download" />
                  {v.local.download.error ? t('Try again', 'أعد المحاولة') : v.local.coming ? t('Download now', 'نزّله الآن') : t('Download', 'تنزيل')}
                </button>
              )}
            </div>
          )}
          {(v.engine === 'auto' || v.engine === 'local') && !v.local.models && !onPhone() && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Get it by itself', 'جلبه تلقائيًا')}</b>
                <span>{t('When the natural voice is missing, Sullam downloads it once, a minute after it starts. Off: only the Download button does.', 'حين يغيب الصوت الطبيعي، ينزّله سُلّم مرة واحدة بعد دقيقة من بدئه. عند الإيقاف: لا ينزّله إلا زر التنزيل.')}</span>
              </div>
              <Switch on={v.autoFetch} onChange={(on) => void set({ autoFetch: on })} label={t('Get it by itself', 'جلبه تلقائيًا')} />
            </div>
          )}
          {onComputer && v.local.models && v.local.localVoices.length > 0 && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('English voice', 'الصوت الإنجليزي')}</b>
                <span>{t('The voice Sullam speaks English with in a call. Arabic is read by the voice of this Mac.', 'الصوت الذي يتحدث به سُلّم بالإنجليزية في المكالمة. تُقرأ العربية بصوت هذا الحاسوب.')}</span>
              </div>
              <button type="button" className="btn icon" onClick={() => void preview(v.localVoice)} disabled={playing} aria-label={t('Hear this voice', 'استمع إلى هذا الصوت')} title={t('Hear this voice', 'استمع إلى هذا الصوت')}>
                <Icon name="volume-2" />
              </button>
              <select className="select" value={v.localVoice} onChange={(e) => void set({ localVoice: e.target.value })} aria-label={t('English voice', 'الصوت الإنجليزي')}>
                {v.local.localVoices.map((lv) => (
                  <option key={lv.id} value={lv.id}>
                    {lv.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {v.active === 'xai' && v.xai.voices.length > 0 && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Grok voice', 'صوت Grok')}</b>
                <span>{t('The voice Sullam speaks with in a call.', 'الصوت الذي يتحدث به سُلّم في المكالمة.')}</span>
              </div>
              <select className="select" value={v.xaiVoice} onChange={(e) => void set({ xaiVoice: e.target.value })} aria-label={t('Grok voice', 'صوت Grok')}>
                {(v.xai.voices.includes(v.xaiVoice) ? v.xai.voices : [v.xaiVoice, ...v.xai.voices]).map((id) => (
                  <option key={id} value={id}>
                    {id[0].toUpperCase() + id.slice(1)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {v.active === 'gemini' && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Gemini voice', 'صوت Gemini')}</b>
                <span>{t('The voice Sullam speaks with in a call.', 'الصوت الذي يتحدث به سُلّم في المكالمة.')}</span>
              </div>
              <select className="select" value={v.liveVoice} onChange={(e) => void set({ liveVoice: e.target.value })} aria-label={t('Gemini voice', 'صوت Gemini')}>
                {v.gemini.voices.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </div>
          )}
          {v.local.speech === 'system' && onComputer && !v.local.models && voiceRow('en', t('English voice', 'الصوت الإنجليزي'), v.local.voices.en, v.voiceEn, 'voiceEn')}
          {v.local.speech === 'system' && onComputer && voiceRow('ar', t('Arabic voice', 'الصوت العربي'), v.local.voices.ar, v.voiceAr, 'voiceAr')}
          {v.local.speech === 'system' && onComputer && v.local.voices.ar.length === 0 && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Arabic voice', 'الصوت العربي')}</b>
                <span>
                  {t(
                    'No Arabic voice is installed on this Mac, so Arabic answers are shown on screen and not read aloud. To add one, open macOS System Settings, search for “System voice”, then choose Manage Voices and pick an Arabic voice.',
                    'لا يوجد صوت عربي على هذا الحاسوب، لذا تُعرض الإجابات العربية على الشاشة ولا تُقرأ بصوت. لإضافة صوت، افتح إعدادات النظام في macOS وابحث عن «صوت النظام»، ثم اختر «إدارة الأصوات» وحدّد صوتًا عربيًا.',
                  )}
                </span>
              </div>
            </div>
          )}
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Cut in by speaking', 'المقاطعة بالكلام')}</b>
              <span>{t('Start talking and Sullam stops to listen. Switch it off on loud speakers, and use the Interrupt button instead.', 'ابدأ الكلام فيتوقف سُلّم ليستمع. أوقفها مع مكبّرات الصوت العالية واستخدم زر المقاطعة.')}</span>
            </div>
            <Switch on={v.cutIn} onChange={(on) => void set({ cutIn: on })} label={t('Cut in by speaking', 'المقاطعة بالكلام')} />
          </div>
        </>
      )}
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Voice typing', 'الكتابة بالصوت')}</b>
          <span>
            {typing}{' '}
            {v.dictation === 'auto' && !v.xai.available && !v.xai.blocked && <Link to="/settings/models?add=1">{t('Add a key', 'أضف مفتاحًا')}</Link>}
          </span>
        </div>
        <select className="select" value={v.dictation} onChange={(e) => void set({ dictation: e.target.value as VoiceSettings['dictation'] })} aria-label={t('Voice typing', 'الكتابة بالصوت')}>
          <option value="auto">{t('Automatic', 'تلقائي')}</option>
          <option value="local">{t('On this computer · offline', 'على هذا الحاسوب · دون اتصال')}</option>
        </select>
      </div>
    </section>
  );
}

/**
 * The ways to talk with Sullam, side by side: the free voice on this computer, and the two realtime
 * services with what it takes to use them. The keys are made by the person on the service's own site.
 */
function WaysCard({ v }: { v: VoiceSettings | null | undefined }) {
  const { t } = useI18n();
  if (!v || !v.canEdit || !v.enabled) return null;
  const here = v.local.models
    ? t('Ready.', 'جاهز.')
    : v.local.download.running || v.local.coming
      ? t('Basic voice for now; the natural voice is on its way.', 'صوت أساسي الآن؛ الصوت الطبيعي في الطريق.')
      : v.local.available
        ? t('Basic voice; the natural voice is one download away.', 'صوت أساسي؛ الصوت الطبيعي على بُعد تنزيل واحد.')
        : t('Needs a speech model.', 'يحتاج إلى نموذج كلام.');
  const service = (kind: 'gemini' | 'xai', name: string, about: string, keySite: string) => {
    const c = v[kind];
    return (
      <div className="set-row">
        <div className="set-txt">
          <b>{name}</b>
          <span>
            {about} {c.available ? t(`Connected through ${c.connection}.`, `متصل عبر ${c.connection}.`) : c.blocked ? t('Not available: Sullam is set to call only addresses inside your network.', 'غير متاح: سُلّم مضبوط على ألا يتصل إلا بعناوين داخل شبكتك.') : null}
          </span>
        </div>
        {!c.available && !c.blocked && !onPhone() && (
          <div className="row wrap justify-end set-keys">
            <a className="btn sm" href={keySite} target="_blank" rel="noopener noreferrer">
              <Icon name="external-link" size={14} />
              {kind === 'gemini' ? t('Get a free key', 'احصل على مفتاح مجاني') : t('Get a key', 'احصل على مفتاح')}
            </a>
            <Link className="btn sm" to={`/settings/models?add=${kind}`}>
              {t('Add the key', 'أضف المفتاح')}
            </Link>
          </div>
        )}
      </div>
    );
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Ways to call', 'طرق الاتصال')}</b>
          <span>{t('Automatic picks the first one ready: Grok, then Gemini, then the voice on this computer.', 'يختار «تلقائي» أول طريقة جاهزة: Grok، ثم Gemini، ثم الصوت على هذا الحاسوب.')}</span>
        </div>
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b>{t('On this computer', 'على هذا الحاسوب')}</b>
          <span>
            {t('Free and private, in English and Arabic: nothing you say leaves this Mac.', 'مجاني وخاص، بالعربية والإنجليزية: لا يغادر هذا الحاسوب شيء مما تقول.')} {here}
          </span>
        </div>
      </div>
      {service(
        'gemini',
        'Gemini Live',
        t('Google’s realtime voice. A key from Google AI Studio is free to start; on the free tier Google may review what is said.', 'الصوت الفوري من Google. مفتاح Google AI Studio مجاني للبدء؛ وفي الفئة المجانية قد تراجع Google ما يُقال.'),
        'https://aistudio.google.com/apikey',
      )}
      {service(
        'xai',
        'Grok Voice',
        t('xAI’s realtime voice, which can also search the web. New xAI accounts get credits to try it; after that it is paid by use.', 'الصوت الفوري من xAI، ويمكنه البحث في الويب أيضًا. تحصل حسابات xAI الجديدة على رصيد للتجربة، ثم يُدفع حسب الاستخدام.'),
        'https://console.x.ai',
      )}
    </section>
  );
}
