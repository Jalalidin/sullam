// The keyboard shortcuts, on one sheet (stage 8D): opened with "?" anywhere you are not typing, and from ⌘K.
// Only shortcuts that work where you are: the Mac app's own (New chat, Settings, the areas) appear in it.
import { useSyncExternalStore } from 'react';
import { useI18n } from '../lib/i18n.tsx';
import { desktop } from '../lib/desktop.ts';
import { Modal } from '../ui/index.tsx';

let open = false;
const subs = new Set<() => void>();
const set = (v: boolean) => {
  open = v;
  subs.forEach((f) => f());
};
export const openShortcuts = () => set(true);

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = mac ? '⌘' : 'Ctrl';

export function ShortcutsHost() {
  const { t } = useI18n();
  const shown = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => open,
  );
  if (!shown) return null;
  const groups: { title: string; rows: [string[], string][] }[] = [
    {
      title: t('Anywhere', 'في أي مكان'),
      rows: [
        [[MOD, 'K'], t('Search and commands', 'البحث والأوامر')],
        [['/'], t('Search, when you are not typing', 'البحث، حين لا تكتب')],
        [[MOD, '\\'], t('Show or hide the sidebar', 'إظهار الشريط الجانبي أو إخفاؤه')],
        [['?'], t('This list', 'هذه القائمة')],
        ...(desktop
          ? ([
              [[MOD, 'N'], t('New chat', 'محادثة جديدة')],
              [[MOD, ','], t('Settings', 'الإعدادات')],
              [[MOD, '1'], t('Chat', 'المحادثة')],
              [[MOD, '2'], t('Library', 'المكتبة')],
            ] as [string[], string][])
          : []),
      ],
    },
    {
      title: t('In the message box', 'في مربع الرسالة'),
      rows: [
        [['Enter'], t('Send', 'إرسال')],
        [['Shift', 'Enter'], t('A new line', 'سطر جديد')],
        [[MOD, 'Enter'], t('Send, on a touch keyboard too', 'إرسال، على لوحة اللمس أيضًا')],
        [[MOD, 'U'], t('Add files', 'إضافة ملفات')],
        [['/'], t('Choose a skill', 'اختيار مهارة')],
        [['@'], t('Mention a desk or an assistant', 'الإشارة إلى مكتب أو مساعد')],
        [['↑', '↓'], t('Move in a list; Enter or Tab picks', 'التنقل في قائمة؛ Enter أو Tab للاختيار')],
        [['Esc'], t('Close the list', 'إغلاق القائمة')],
      ],
    },
    {
      // Only the Activity page's cards take ⌘↵; the approval cards in a chat or a job do not, so the place is named.
      title: t('On the Activity page, in a card that needs your OK', 'في صفحة النشاط، في بطاقة تحتاج موافقتك'),
      rows: [[[MOD, 'Enter'], t('Approve the card you are on; move to it with Tab first', 'الموافقة على البطاقة التي أنت فيها؛ انتقل إليها بمفتاح Tab أولًا')]],
    },
    {
      title: t('In a voice call', 'في مكالمة صوتية'),
      rows: [[['Esc'], t('Make the call small and keep talking', 'تصغير المكالمة ومتابعة الحديث')]],
    },
  ];
  return (
    <Modal open onClose={() => set(false)} title={t('Keyboard shortcuts', 'اختصارات لوحة المفاتيح')}>
      <div className="keys">
        {groups.map((g) => (
          <section key={g.title} className="keys-group">
            <h3 className="caps">{g.title}</h3>
            <dl>
              {g.rows.map(([keys, what]) => (
                <div key={what} className="keys-row">
                  <dt dir="ltr">
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {desktop && <p className="tiny muted">{t('Quick ask has the shortcut you chose under Settings → General.', 'للسؤال السريع الاختصار الذي اخترته من الإعدادات ← عام.')}</p>}
      </div>
    </Modal>
  );
}
