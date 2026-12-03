// What is wrong now, in plain words, with one thing to do about each: goals that keep failing, sources a
// watch cannot read, connections and the AI model not answering, the phone link, storage and memory.
// Nothing is shown while all is well.
import { useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Icon, toast, toastError } from '../../ui/index.tsx';

interface Concern {
  key: string;
  kind: 'goal' | 'watch' | 'connection' | 'tool' | 'model' | 'phone' | 'storage' | 'growth' | 'memory';
  id?: string;
  name?: string;
  message?: string;
  n?: number;
  since?: string;
}

const ICON: Record<Concern['kind'], string> = {
  goal: 'repeat',
  watch: 'radar',
  connection: 'plug-zap',
  tool: 'plug-zap',
  model: 'cpu',
  phone: 'phone-off',
  storage: 'database',
  growth: 'trending-up',
  memory: 'gauge',
};

export function ConcernsCard({ onChange }: { onChange: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const q = useApi<{ concerns: Concern[] }>('resident/concerns');
  useEvents([`user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'agent.changed' || (ev.type === 'notification' && ev.data?.kind === 'agent.concern')) q.reload(true);
  });
  const [busy, setBusy] = useState(false);
  const list = q.data?.concerns || [];
  if (!list.length) return null;
  const again = async () => {
    setBusy(true);
    try {
      const r = await api<{ concerns: Concern[] }>('resident/concerns/check', { body: {} });
      q.setData(r);
      if (!r.concerns.length) toast(t('All clear now.', 'كل شيء على ما يرام الآن.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const pause = async (c: Concern) => {
    setBusy(true);
    try {
      await api(`resident/goals/${c.id}`, { method: 'PATCH', body: { status: 'off' } });
      onChange();
      q.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>
          {t('Concerns', 'ما يقلق')} <span className="ag2-n attn">{list.length}</span>
        </h2>
        <button className="btn sm ghost" disabled={busy} onClick={again}>
          <Icon name="refresh-cw" />
          {t('Check again', 'تحقّق مجددًا')}
        </button>
      </div>
      <div className="ag2-list">
        {list.map((c) => (
          <ConcernRow key={c.key} c={c} busy={busy} onPause={() => pause(c)} />
        ))}
      </div>
    </section>
  );
}

function ConcernRow({ c, busy, onPause }: { c: Concern; busy: boolean; onPause: () => void }) {
  const { t, rel } = useI18n();
  const name = c.name || '';
  const [title, hint] = ((): [string, string] => {
    switch (c.kind) {
      case 'model':
        return [t('Your AI model is not answering', 'نموذج الذكاء الاصطناعي لا يجيب'), t(`The last ${c.n} pieces of work failed. Check the account or pick another model.`, `فشلت آخر ${c.n} أعمال. تحقّق من الحساب أو اختر نموذجًا آخر.`)];
      case 'goal':
        return [t(`“${name}” failed ${c.n} times in a row`, `«${name}» فشل ${c.n} مرات متتالية`), t('Open its last run to see why, or pause it until you can.', 'افتح آخر تشغيل لترى السبب، أو أوقفه مؤقتًا حتى تتفرّغ له.')];
      case 'watch':
        return [t(`“${name}” cannot read what it watches`, `«${name}» لا يستطيع قراءة ما يراقبه`), t('The connection it reads from may need signing in again.', 'قد يحتاج الاتصال الذي يقرأ منه إلى تسجيل الدخول مجددًا.')];
      case 'connection':
        return [t(`${name} is not answering`, `${name} لا يستجيب`), t('Test it in AI models.', 'اختبره في نماذج الذكاء الاصطناعي.')];
      case 'tool':
        return [t(`The tool “${name}” is not answering`, `أداة «${name}» لا تستجيب`), t('Check it in Connections.', 'تحقّق منها في الاتصالات.')];
      case 'phone':
        return [t('Sullam cannot reach Telegram', 'تعذّر على سُلّم الوصول إلى تيليجرام'), t('Reminders and reports wait in Sullam until it can. Check this computer’s internet, or connect the bot again.', 'تنتظر التذكيرات والتقارير في سُلّم حتى يعود الاتصال. تحقّق من إنترنت هذا الحاسوب، أو اربط البوت من جديد.')];
      case 'storage':
        return [t(`The database is ${c.n} MB`, `حجم قاعدة البيانات ${c.n} م.ب`), t('Trimming old step details frees space without losing answers.', 'تقليم تفاصيل الخطوات القديمة يحرّر مساحة دون فقدان الإجابات.')];
      case 'growth':
        return [t(`The database grew ${c.n} MB in a day`, `زادت قاعدة البيانات ${c.n} م.ب في يوم`), t('A goal or a watch may be running far more often than it should.', 'قد يكون هدف أو مراقبة يعمل أكثر بكثير مما ينبغي.')];
      case 'memory':
        return [t(`Sullam is using ${c.n} MB of memory`, `يستخدم سُلّم ${c.n} م.ب من الذاكرة`), t('Goals, watches and noticing wait until it drops; what you ask for still runs. Restarting Sullam clears it.', 'تنتظر الأهداف والمراقبة والملاحظة حتى تنخفض؛ وما تطلبه يعمل كالمعتاد. إعادة تشغيل سُلّم تعالج ذلك.')];
    }
  })();
  const link = (href: string, label: string) => (
    <a className="btn sm ghost" href={href}>
      {label}
    </a>
  );
  return (
    <div className="ag2-rem due ag2-concern">
      <Icon name={ICON[c.kind]} size={15} className="ag2-rem-icon" />
      <div className="ag2-rem-txt">
        <b dir="auto">{title}</b>
        <span className="tiny muted">
          {hint}
          {c.since && ` · ${t('since', 'منذ')} ${rel(c.since)}`}
        </span>
        {c.message && (
          <span className="tiny muted mono ag2-concern-msg" dir="auto">
            {c.message}
          </span>
        )}
      </div>
      <div className="ag2-rem-acts">
        {(c.kind === 'model' || c.kind === 'connection') && link('#/settings/me', t('AI models', 'نماذج الذكاء الاصطناعي'))}
        {c.kind === 'tool' && link('#/settings/integrations', t('Connections', 'الاتصالات'))}
        {(c.kind === 'storage' || c.kind === 'growth' || c.kind === 'memory') && link('#/settings/overview', t('Storage', 'التخزين'))}
        {(c.kind === 'goal' || c.kind === 'watch') && (
          <button className="btn sm ghost" disabled={busy} onClick={onPause}>
            <Icon name="pause" />
            {t('Pause it', 'أوقفه مؤقتًا')}
          </button>
        )}
      </div>
    </div>
  );
}
