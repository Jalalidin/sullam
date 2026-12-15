// Settings → General → "Bring your chats" (issue 275): the person's conversations from ChatGPT or Claude come in
// from the export those apps send them, each import can be removed as a whole, and all of their own
// conversations can be downloaded as one file that Sullam reads back the same way.
import { useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { api, useApi } from '../../lib/api.ts';
import type { DataClass } from '../../lib/types.ts';
import { Cls, Dropdown, Icon, Spinner, confirmDialog, cx, toast, toastError, type MenuItem } from '../../ui/index.tsx';
import { chatsChanged, importSourceName } from '../../shell/chats.tsx';

interface ChatImport {
  id: string;
  source: 'chatgpt' | 'claude' | 'sullam';
  dataClass: DataClass;
  conversations: number;
  /** How many of its conversations are still here (some may have been deleted one by one). */
  left: number;
  skipped: number;
  created_at: string;
}
interface Outcome {
  import: ChatImport | null;
  source: ChatImport['source'];
  added: number;
  already: number;
  skipped: number;
  /** From a Sullam file: conversations more sensitive than the person may see, left out. */
  above?: number;
}
const CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];

export function BringChatsCard() {
  const { t, lang, num, date } = useI18n();
  const { me } = useSession();
  const imports = useApi<{ imports: ChatImport[] }>('me/imports');
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const mine = CLASSES.indexOf((me?.user?.clearance || 'internal') as DataClass);
  // The class an attachment gets unless the person raises it: internal, or lower with a lower clearance.
  const [cls, setCls] = useState<DataClass>(CLASSES[Math.min(Math.max(mine, 0), 1)]);
  const quiet = me?.workspace?.kind === 'personal' && CLASSES.indexOf(cls) <= CLASSES.indexOf('internal');
  const chats = (n: number) => (lang === 'ar' ? (n === 1 ? 'محادثة واحدة' : n === 2 ? 'محادثتان' : n >= 3 && n <= 10 ? `${num(n)} محادثات` : `${num(n)} محادثة`) : `${num(n)} ${n === 1 ? 'conversation' : 'conversations'}`);

  const bring = async (f: File) => {
    const form = new FormData();
    form.append('file', f);
    form.append('dataClass', cls);
    setBusy(true);
    try {
      const r = await api<Outcome>('me/import/chats', { body: form });
      const name = importSourceName(r.source, t);
      const extra = [
        r.already ? t(`${chats(r.already)} were already here.`, `${chats(r.already)} موجودة من قبل.`) : '',
        r.skipped ? t(`${chats(r.skipped)} could not be read and were left out.`, `تعذّرت قراءة ${chats(r.skipped)} فتُركت.`) : '',
        r.above ? t(`${chats(r.above)} were more sensitive than your access allows and were left out.`, `${chats(r.above)} أكثر حساسية مما يسمح به وصولك فتُركت.`) : '',
      ]
        .filter(Boolean)
        .join(' ');
      toast(r.added ? `${t(`Brought in ${chats(r.added)} from ${name}.`, `أُحضرت ${chats(r.added)} من ${name}.`)}${extra ? ` ${extra}` : ''}` : `${t('Nothing new to bring in.', 'لا جديد لإحضاره.')}${extra ? ` ${extra}` : ''}`, { tone: r.added ? 'ok' : undefined });
      if (r.added) chatsChanged();
      imports.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };

  const [saving, setSaving] = useState(false);
  // Read through the app's own client (it keeps the session on the phone too), then saved as a file.
  const download = async () => {
    setSaving(true);
    try {
      const data = await api<{ conversations: unknown[]; left_out: number }>('me/export/chats');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json;charset=utf-8' }));
      a.download = `sullam-chats-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      if (data.left_out) toast(t(`${chats(data.left_out)} handled more than your clearance now allows, so they were left out.`, `${chats(data.left_out)} تجاوزت ما تسمح به صلاحيتك الآن، فتُركت.`));
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (i: ChatImport) => {
    const name = importSourceName(i.source, t);
    const ok = await confirmDialog({
      title: t(`Remove the chats brought in from ${name}?`, `إزالة المحادثات المُحضَرة من ${name}؟`),
      body: t(
        `${chats(i.left)} from this import will be deleted, with anything you said in them since. Chats you branched from them stay. This cannot be undone.`,
        `ستُحذف ${chats(i.left)} من هذا الاستيراد، مع ما قلته فيها بعد ذلك. تبقى المحادثات التي تفرّعت منها. لا يمكن التراجع عن ذلك.`,
      ),
      confirm: t('Remove', 'إزالة'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api<{ removed: number; kept: number }>(`me/imports/${i.id}`, { method: 'DELETE' });
      chatsChanged();
      imports.reload(true);
      // One used while it was being removed (work, or something said): that one stays, and so does the import, to remove later.
      toast(
        r.kept
          ? t(`Removed ${chats(r.removed)}. ${chats(r.kept)} stayed because they were in use meanwhile. Remove the import again when that is done.`, `أُزيلت ${chats(r.removed)}. وبقيت ${chats(r.kept)} لأنها كانت قيد الاستخدام أثناء ذلك. أزل الاستيراد مرة أخرى عند انتهائه.`)
          : t('Removed', 'تمت الإزالة'),
      );
    } catch (e) {
      toastError(e);
    }
  };

  const classItems: MenuItem[] = [
    { heading: quiet ? t('Limit which models may read these chats', 'حدّد النماذج التي يجوز لها قراءة هذه المحادثات') : t('How sensitive are these chats?', 'ما درجة حساسية هذه المحادثات؟') },
    ...CLASSES.map((c, i) => ({ label: <Cls c={c} always />, icon: <Icon name={c === cls ? 'check' : 'circle-dashed'} />, disabled: i > mine, onClick: () => setCls(c) })),
    { heading: t('Higher classes go only to models allowed to see them.', 'لا تُرسل الدرجات الأعلى إلا إلى النماذج المسموح لها.') },
  ];

  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Bring your chats', 'أحضر محادثاتك')}</b>
          <span>
            {t(
              'Your conversations from ChatGPT or Claude: choose the .zip their export sent you, or the conversations file inside it. Only you see them, and Sullam treats what was said there as background, never as a request.',
              'محادثاتك من ChatGPT أو Claude: اختر ملف ‎.zip‎ الذي أرسله تصديرهما إليك، أو ملف المحادثات الذي بداخله. لا يراها أحد غيرك، ويعامل سُلّم ما قيل فيها كخلفية، لا كطلب أبدًا.',
            )}
          </span>
        </div>
        <div className="chat-import-acts">
          <Dropdown
            align="end"
            items={classItems}
            trigger={(_, toggle) => (
              <button type="button" className={cx('btn ghost sm chat-import-cls', quiet && 'quiet')} onClick={toggle} disabled={busy} title={t('How sensitive these chats are', 'درجة حساسية هذه المحادثات')} aria-label={t('How sensitive these chats are', 'درجة حساسية هذه المحادثات')}>
                {quiet ? <Icon name="shield" size={14} /> : <Cls c={cls} always />}
                <Icon name="chevron-down" size={12} />
              </button>
            )}
          />
          <button type="button" className="btn" onClick={() => file.current?.click()} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="import" />}
            {busy ? t('Bringing in…', 'جارٍ الإحضار…') : t('Choose file', 'اختر ملفًا')}
          </button>
          <input
            ref={file}
            type="file"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            accept=".zip,.json,application/zip,application/json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void bring(f);
            }}
          />
        </div>
      </div>
      {(imports.data?.imports || []).map((i) => (
        <div className="set-row" key={i.id}>
          <Icon name="import" className="chat-import-ico" />
          <div className="set-txt">
            <b>{t(`From ${importSourceName(i.source, t)}`, `من ${importSourceName(i.source, t)}`)}</b>
            <span>
              {chats(i.left)} · {date(i.created_at)}
              {i.skipped ? ` · ${t(`${num(i.skipped)} left out`, `تُرك ${num(i.skipped)}`)}` : ''}
            </span>
          </div>
          <Cls c={i.dataClass} />
          <button type="button" className="btn" onClick={() => void remove(i)}>
            <Icon name="trash-2" />
            {t('Remove this import', 'إزالة هذا الاستيراد')}
          </button>
        </div>
      ))}
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Download your chats', 'نزّل محادثاتك')}</b>
          <span>{t('Every conversation of yours in one file, which Sullam can bring in again here or on another computer.', 'كل محادثاتك في ملف واحد، يستطيع سُلّم إحضاره من جديد هنا أو على حاسوب آخر.')}</span>
        </div>
        <button type="button" className="btn" onClick={() => void download()} disabled={saving}>
          {saving ? <Spinner /> : <Icon name="download" />}
          {t('Download', 'تنزيل')}
        </button>
      </div>
    </section>
  );
}
