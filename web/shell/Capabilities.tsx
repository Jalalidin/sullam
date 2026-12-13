// "What Sullam can do" (stage 8D): one sheet built from what is switched on for you now (server/agent/routes.ts
// /capabilities): the AI that answers, what it can reach, the skills it knows, what it does by itself and what
// it may do without asking. Each line says where to change it; its own browser, while off, is switched on
// from its line. Opened from ⌘K and Settings → General.
import type { ReactNode } from 'react';
import { onPhone, useApi } from '../lib/api.ts';
import { errorText } from '../lib/errors.ts';
import { useI18n, type Bi } from '../lib/i18n.tsx';
import { Link } from '../lib/router.tsx';
import { cx, Icon, LoadError, Loading, Spinner, closeSheet, openSheet } from '../ui/index.tsx';
import { useReady } from './useReady.ts';

interface Caps {
  model: { name: string; plan: boolean } | null;
  can: { web: boolean; browser: 'off' | 'read' | 'act'; folders: string[]; code: boolean; files: boolean; library: boolean; memory: boolean; reminders: boolean };
  /** Rows the organisation's "never" rule switched off, with the rule's note. */
  orgOff?: Partial<Record<keyof Caps['can'], { note: string | null }>>;
  connectors: string[];
  agents: Bi[];
  skills: Bi[];
  byItself: { goals: number; workflows: number; agents: number };
  always: { what: Bi; place: string | null }[];
}

export function openCapabilities() {
  openSheet({ title: <Title />, width: 520, render: () => <Capabilities /> });
}

function Title() {
  const { t } = useI18n();
  return (
    <div className="col gap-4">
      <b>{t('What Sullam can do', 'ما يستطيع سُلّم فعله')}</b>
      <span className="tiny muted">{t('As it is set up for you now.', 'كما هو مُعدّ لك الآن.')}</span>
    </div>
  );
}

function Capabilities() {
  const { t, tx, num } = useI18n();
  const q = useApi<Caps>('capabilities');
  // What one tap switches on (server/agent/ready.ts). Switched on at the computer Sullam runs on, so a phone keeps the link to Settings.
  const ready = useReady(!onPhone());
  const d = q.data;
  if (!d) return q.error ? <LoadError error={q.error} onRetry={q.reload} /> : <Loading lines={8} />;
  // `more.action` stands in for the link to Settings; `more.note` is a line under the row.
  const row = (on: boolean, icon: string, what: string, detail: string | null, to: string, more?: { action?: ReactNode; note?: ReactNode }) => (
    <li className={cx('cando-row', !on && 'off')}>
      <span className="cando-ico" aria-hidden>
        <Icon name={on ? icon : 'circle-off'} size={15} />
      </span>
      <span className="grow">
        <b>{what}</b>
        {detail && (
          <span className="tiny muted" dir="auto">
            {detail}
          </span>
        )}
        {more?.note}
      </span>
      {more?.action || (
        <Link to={to} className="btn sm ghost" onClick={closeSheet}>
          {on ? t('Change', 'تغيير') : t('Turn on', 'تفعيل')}
        </Link>
      )}
    </li>
  );
  // A row the organisation's "never" rule switched off says so, with the rule's note, and offers no switch (#791).
  const ruled = (k: keyof Caps['can'], on: boolean, icon: string, what: string, detail: string | null, to: string, more?: { action?: ReactNode; note?: ReactNode }) => {
    const o = d.orgOff?.[k];
    if (!o) return row(on, icon, what, detail, to, more);
    const why = t(`Switched off by your organisation${o.note ? ` (${o.note})` : ''}`, `أوقفته مؤسستك${o.note ? ` (${o.note})` : ''}`);
    return row(false, icon, what, why, to, { action: <span className="tiny muted">{t('Set for everyone', 'مُعدّ للجميع')}</span> });
  };
  // Its own browser, while off: switched on here when this person may. After a refusal the row says why and goes back to the link.
  const browser = ready.view?.canSwitch ? ready.view.capabilities.find((c) => c.id === 'browser') : undefined;
  const browserRefused = ready.failed.browser !== undefined;
  const switchBrowser = async () => {
    if (!(await ready.switchOn('browser'))) return;
    q.setData({ ...d, can: { ...d.can, browser: 'act' } });
    void q.reload(true);
  };
  const browserMore = {
    action:
      d.can.browser === 'off' && browser && !browser.on && !browserRefused ? (
        <button type="button" className="btn sm" disabled={!!ready.busy} onClick={switchBrowser}>
          {ready.busy === 'browser' ? <Spinner /> : null}
          {t('Switch on', 'تفعيل')}
        </button>
      ) : undefined,
    note: browserRefused ? (
      <span className="tiny danger-text" role="alert" dir="auto">
        {errorText(ready.failed.browser)}
      </span>
    ) : undefined,
  };
  const n = d.byItself;
  return (
    <div className="cando">
      <section>
        <h3 className="cando-head caps">{t('Answers with', 'يجيب باستخدام')}</h3>
        <ul>{row(!!d.model, 'cpu', d.model ? d.model.name : t('No AI connected yet', 'لم يُربط ذكاء اصطناعي بعد'), d.model?.plan ? t('Your own plan', 'اشتراكك الشخصي') : null, '/settings/me')}</ul>
      </section>
      <section>
        <h3 className="cando-head caps">{t('Can reach', 'يستطيع الوصول إلى')}</h3>
        <ul>
          {ruled('web', d.can.web, 'search', t('The web: search and read pages', 'الويب: البحث وقراءة الصفحات'), null, '/settings/tools')}
          {ruled('browser', d.can.browser !== 'off', 'monitor', t('Its own browser', 'متصفحه الخاص'), d.can.browser === 'act' ? t('Reads pages and acts on them, asking before anything that counts', 'يقرأ الصفحات ويتصرف فيها، ويسأل قبل أي أمر مهم') : d.can.browser === 'read' ? t('Reads pages', 'يقرأ الصفحات') : null, '/settings/tools', browserMore)}
          {ruled('folders', d.can.folders.length > 0, 'folder-open', t('Folders on this computer', 'مجلدات على هذا الجهاز'), d.can.folders.join(', ') || null, '/settings/tools')}
          {ruled('code', d.can.code, 'square-terminal', t('Running code', 'تشغيل الشيفرة'), null, '/settings/tools')}
          {ruled('library', d.can.library, 'library', t('Your library', 'مكتبتك'), null, '/library')}
          {row(d.connectors.length > 0, 'plug-zap', t('Connectors', 'الموصّلات'), d.connectors.join(', ') || null, '/settings/integrations')}
          {d.agents.length > 0 && row(true, 'bot', t('Outside agents', 'وكلاء خارجيون'), d.agents.map((a) => tx(a)).join(', '), '/settings/agents')}
        </ul>
      </section>
      <section>
        <h3 className="cando-head caps">{t('Makes and keeps', 'يُنشئ ويحفظ')}</h3>
        <ul>
          {ruled('files', d.can.files, 'file-text', t('Files: documents, sheets, slides', 'ملفات: مستندات وجداول وشرائح'), null, '/settings/tools')}
          {ruled('memory', d.can.memory, 'brain', t('Memory of what matters to you', 'ذاكرة لما يهمك'), null, '/memory')}
          {ruled('reminders', d.can.reminders, 'alarm-clock', t('Reminders', 'التذكيرات'), null, '/agent?tab=reminders')}
          {row(d.skills.length > 0, 'wand-sparkles', t('Skills', 'المهارات'), d.skills.map((s) => tx(s)).join(', ') || null, '/skills')}
        </ul>
      </section>
      <section>
        <h3 className="cando-head caps">{t('Does by itself', 'يفعل وحده')}</h3>
        <ul>
          {row(
            n.goals + n.workflows > 0,
            'sunrise',
            n.goals + n.workflows > 0 ? t(`${n.goals} ${n.goals === 1 ? 'goal' : 'goals'} and ${n.workflows} ${n.workflows === 1 ? 'workflow' : 'workflows'} on`, `${num(n.goals)} من الأهداف و${num(n.workflows)} من مسارات العمل مفعّلة`) : t('Nothing yet', 'لا شيء بعد'),
            n.agents > 1 ? t(`${n.agents} assistants share the work`, `${num(n.agents)} مساعدين يتقاسمون العمل`) : null,
            '/agent?tab=goals',
          )}
        </ul>
      </section>
      <section>
        <h3 className="cando-head caps">{t('Does without asking', 'يفعل دون أن يسأل')}</h3>
        {d.always.length ? (
          <ul>
            {d.always.map((a, i) => (
              <li key={i} className="cando-row">
                <span className="cando-ico" aria-hidden>
                  <Icon name="check-check" size={15} />
                </span>
                <span className="grow">
                  <b>{tx(a.what)}</b>
                  {a.place && (
                    <span className="tiny muted" dir="ltr">
                      {a.place}
                    </span>
                  )}
                </span>
              </li>
            ))}
            <li className="cando-foot">
              <Link to="/settings/tools" className="btn sm ghost" onClick={closeSheet}>
                {t('Review what it may do without asking', 'مراجعة ما يجوز له دون سؤال')}
              </Link>
            </li>
          </ul>
        ) : (
          <p className="small muted">{t('Nothing: it asks before every action that changes or sends something.', 'لا شيء: يسأل قبل كل إجراء يغيّر شيئًا أو يرسله.')}</p>
        )}
      </section>
    </div>
  );
}
