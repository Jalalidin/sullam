// What to say when the microphone does not open, and what the person can press (stage 10). One place for
// dictation, calls and meetings, in the words of where the page runs: the Mac app opens the right pane of
// System Settings; an iPhone gets Safari's own steps (it has no System Settings → Privacy pane for a site);
// a plain browser points to its address bar.
import { onPhone } from '../lib/api.ts';
import { desktop } from '../lib/desktop.ts';
import type { MicError } from './capture.ts';

export interface MicHelp {
  text: string;
  action: { label: string; onClick: () => void } | null;
}
type T = (en: string, ar: string) => string;

const onIPhone = () => {
  if (onPhone()) return true;
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
};
const macApp = () => !!desktop?.privacy && desktop.platform === 'darwin';

export function micHelp(kind: MicError['kind'], t: T): MicHelp {
  const settings = macApp() ? { label: t('Open microphone settings', 'فتح إعدادات الميكروفون'), onClick: () => desktop?.privacy?.open('microphone') } : null;
  switch (kind) {
    case 'denied':
      if (macApp()) return { text: t('macOS has not allowed Sullam to use the microphone. Allow Sullam in System Settings → Privacy & Security → Microphone, then try again.', 'لم يسمح macOS لسُلّم باستخدام الميكروفون. اسمح لسُلّم من إعدادات النظام ← الخصوصية والأمان ← الميكروفون، ثم حاول مجددًا.'), action: settings };
      if (onIPhone())
        return {
          text: t('The iPhone has blocked the microphone for Sullam. In Safari, tap aA → Website Settings → Microphone → Allow. From the Home Screen: Settings → Apps → Safari → Microphone → Ask. Then try again.', 'حظر الآيفون الميكروفون عن سُلّم. في Safari اضغط aA ← إعدادات الموقع ← الميكروفون ← سماح. ومن الشاشة الرئيسية: الإعدادات ← التطبيقات ← Safari ← الميكروفون ← اسأل. ثم حاول مجددًا.'),
          action: null,
        };
      return { text: t('The browser has blocked the microphone. Allow it for this page from the address bar, then try again.', 'حظر المتصفح الميكروفون. اسمح به لهذه الصفحة من شريط العنوان، ثم حاول مجددًا.'), action: null };
    case 'timeout':
      if (macApp()) return { text: t('macOS did not answer about the microphone. Check that Sullam is allowed in System Settings → Privacy & Security → Microphone, then try again.', 'لم يُجب macOS بشأن الميكروفون. تحقّق من أن سُلّم مسموح له في إعدادات النظام ← الخصوصية والأمان ← الميكروفون، ثم حاول مجددًا.'), action: settings };
      return { text: t('The microphone did not open. Try again.', 'لم يُفتح الميكروفون. حاول مجددًا.'), action: null };
    case 'silent':
      if (macApp()) return { text: t('Sullam hears only silence from the microphone. macOS may be blocking it, or the input volume is down.', 'لا يسمع سُلّم من الميكروفون إلا الصمت. قد يكون macOS يحجبه، أو أن مستوى الإدخال منخفض.'), action: settings };
      return { text: t('Sullam hears only silence from the microphone. Check that it is not muted.', 'لا يسمع سُلّم من الميكروفون إلا الصمت. تأكّد من أنه غير مكتوم.'), action: null };
    case 'missing':
      return { text: t('No microphone was found. Connect one and try again.', 'لم يُعثر على ميكروفون. صِل ميكروفونًا وحاول مجددًا.'), action: null };
    case 'unsupported':
      return { text: t('This browser cannot use the microphone.', 'لا يستطيع هذا المتصفح استخدام الميكروفون.'), action: null };
    default:
      return { text: t('The microphone could not be opened. Try again.', 'تعذّر فتح الميكروفون. حاول مجددًا.'), action: null };
  }
}

/** Shown while macOS shows its own question about the microphone. */
export const askingText = (t: T) => t('macOS is asking about the microphone. Choose Allow.', 'يسأل macOS عن الميكروفون. اختر «سماح».');
