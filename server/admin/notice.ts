// The organisation's "How we use AI" notice (#291). An administrator writes it in English and Arabic and
// publishes it; each publication is a new version. Every person is shown the version once, at their next
// sign-in, and their acknowledgement is a line in the ledger (notice.accepted, naming the version), so who read
// which version cannot be changed afterwards. Nothing is shown until an administrator publishes a notice.
// /api/admin/notice is the administrator's page (the notice, the labels and who has read it);
// /api/notice is what each person reads and acknowledges.
import { Hono, type Context } from 'hono';
import { all, get, getSetting, setSetting, now, hydrate } from '../db.ts';
import { freshBody, requirePerm, requireUser, type AppEnv } from '../auth.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { plainError } from '../errors.ts';
import { DEFAULT_LABELS, getLabels, saveLabels } from '../labels.ts';

export interface Notice {
  version: number;
  en: string;
  ar: string;
  at: string;
  by: string;
  byName: string;
}

const MAX = 8000;
const text = (v: any) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, MAX) : '');

/** The blanks the starting text leaves in [brackets], in either language. A notice that still holds one is not published. */
export const STARTER_BLANKS = {
  org: { en: '[Organisation name]', ar: '[اسم الجهة]' },
  models: { en: '[Say which models you use and where they run.]', ar: '[اذكروا النماذج التي تستخدمونها وأين تعمل.]' },
  contact: { en: '[name, role and email]', ar: '[الاسم والمنصب والبريد الإلكتروني]' },
};
const ALL_BLANKS = Object.values(STARTER_BLANKS).flatMap((b) => [b.en, b.ar]);

/** The starter blanks this text still holds, in either language. */
export const blanksLeft = (n: { en: string; ar: string }) => ALL_BLANKS.filter((b) => n.en.includes(b) || n.ar.includes(b));

/** A starting point in plain words, with blanks in [brackets]. For counsel and a native Arabic reader to approve before use. */
export function starterNotice(org?: { en?: string; ar?: string }) {
  const B = STARTER_BLANKS;
  const en = `# How we use AI

${org?.en || B.org.en} uses Sullam, an AI assistant, to help staff with everyday work: finding answers in our documents, drafting letters, replies and files, and preparing cases for a person to decide.

## What this means for you
- When you write to Sullam, you are using an AI system, not talking to a person.
- What Sullam writes is a draft. A person reads it and decides before anything is sent, paid or signed off.
- Sullam can be wrong. Check what it says against the sources it shows.
- Every step Sullam takes, and who agreed to it, is kept in a record that cannot be changed.

## Your information
Sullam sends each piece of work only to the AI models allowed to see that kind of information. ${B.models.en}

## Questions, objections and a human review
If you have a question, want a person to review a decision that AI helped prepare, or want to object or complain, contact ${B.contact.en}.`;
  const ar = `# كيف نستخدم الذكاء الاصطناعي

تستخدم ${org?.ar || org?.en || B.org.ar} سُلّم، وهو مساعد يعمل بالذكاء الاصطناعي، لمساعدة الموظفين في عملهم اليومي: البحث عن الإجابات في مستنداتنا، وصياغة الخطابات والردود والملفات، وتجهيز الطلبات ليبتّ فيها شخص.

## ماذا يعني ذلك لك
- حين تكتب إلى سُلّم فأنت تستخدم نظام ذكاء اصطناعي، ولا تتحدث إلى شخص.
- ما يكتبه سُلّم مسودة. يقرؤها شخص ويقرر قبل أن يُرسَل أي شيء أو يُدفع أو يُعتمد.
- قد يخطئ سُلّم. تحقّق مما يقوله من المصادر التي يعرضها.
- كل خطوة يتخذها سُلّم، ومن وافق عليها، محفوظة في سجل لا يمكن تغييره.

## معلوماتك
لا يرسل سُلّم أي عمل إلا إلى نماذج الذكاء الاصطناعي المسموح لها برؤية هذا النوع من المعلومات. ${B.models.ar}

## الأسئلة والاعتراض والمراجعة البشرية
إن كان لديك سؤال، أو أردت أن يراجع شخص قرارًا ساعد الذكاء الاصطناعي في إعداده، أو أردت الاعتراض أو تقديم شكوى، فتواصل مع ${B.contact.ar}.`;
  return { en, ar };
}

export const currentNotice = () => getSetting<Notice | null>('ai_notice', null);

/** When this person acknowledged this version, or null. The ledger is the only record of it. */
export function acceptedAt(userId: string, version: number): string | null {
  return get<{ at: string }>("SELECT at FROM ledger WHERE action = 'notice.accepted' AND actor = ? AND json_extract(data_json, '$.version') = ? ORDER BY seq DESC LIMIT 1", userId, version)?.at || null;
}

/** What /api/me carries: the current notice and whether this person has acknowledged it. */
export function noticeFor(userId: string) {
  const n = currentNotice();
  if (!n) return null;
  const at = acceptedAt(userId, n.version);
  return { version: n.version, en: n.en, ar: n.ar, publishedAt: n.at, accepted: !!at, acceptedAt: at };
}

/** Everyone who signs in, with when they acknowledged the current version. Not-yet first. */
function readers(version: number) {
  const seen = new Map(
    all<{ actor: string; at: string }>("SELECT actor, MAX(at) AS at FROM ledger WHERE action = 'notice.accepted' AND json_extract(data_json, '$.version') = ? GROUP BY actor", version).map((r) => [r.actor, r.at]),
  );
  return all<any>("SELECT * FROM users WHERE source IS NOT 'removed' ORDER BY name")
    .map(hydrate)
    .filter((u) => !(u.roles || []).includes('service'))
    .map((u) => ({ id: u.id, name: u.name, name_ar: u.name_ar || null, acceptedAt: seen.get(u.id) || null }))
    .sort((a, b) => Number(!!a.acceptedAt) - Number(!!b.acceptedAt));
}

const json = (c: Context) => c.req.json().catch(() => ({}) as any);

/** Mounted at /api/admin/notice. Only an administrator sees who has and has not read the notice. */
export function noticeAdminRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('admin'));

  r.get('/', (c) => {
    const n = currentNotice();
    const b = getSetting<{ orgName?: string; orgName_ar?: string }>('branding', {}) || {};
    return c.json({ notice: n, starter: starterNotice({ en: b.orgName, ar: b.orgName_ar }), blanks: ALL_BLANKS, people: n ? readers(n.version) : [], labels: getLabels(), labelDefaults: DEFAULT_LABELS });
  });

  // Publishing a changed text makes a new version, which everyone is shown again.
  r.put('/', async (c) => {
    const b = await freshBody(c);
    const me = c.get('user');
    const en = text(b.en);
    const ar = text(b.ar);
    if (!en || !ar) return c.json({ error: 'Write the notice in both English and Arabic.', error_ar: 'اكتبوا الإشعار بالعربية والإنجليزية معًا.' }, 400);
    // The starting text's blanks are for the organisation to fill in; nobody is shown a notice that still has them.
    const left = blanksLeft({ en, ar });
    if (left.length) return c.json({ error: `Fill in the blanks in [brackets] before you publish: ${left.join(', ')}`, error_ar: `املؤوا الفراغات بين [قوسين] قبل النشر: ${left.join('، ')}`, blanks: left }, 400);
    const prev = currentNotice();
    if (prev && prev.en === en && prev.ar === ar) return c.json({ notice: prev, people: readers(prev.version) });
    const n: Notice = { version: (prev?.version || 0) + 1, en, ar, at: now(), by: me.id, byName: me.name };
    try {
      setSetting('ai_notice', n);
      record({ actor: me.id, actorType: 'user', action: 'notice.published', subject: 'ai_notice', summary: `${me.name} published version ${n.version} of the AI-use notice. Everyone will be shown it at their next sign-in.`, data: { version: n.version, en, ar } });
    } catch (e) {
      return c.json({ error: plainError(e, undefined, 'PUT /api/admin/notice') }, 500);
    }
    publish('global', 'notice.published', { version: n.version });
    return c.json({ notice: n, people: readers(n.version) });
  });

  // The optional AI labels on Word files and desk letters. Off unless turned on here.
  r.put('/labels', async (c) => {
    const b = await freshBody(c);
    const me = c.get('user');
    const before = getLabels();
    const after = saveLabels(b);
    const on = [after.docx && 'Word files', after.letters && 'desk letters'].filter(Boolean);
    record({ actor: me.id, actorType: 'user', action: 'notice.labels_changed', subject: 'ai_labels', summary: `${me.name} changed the AI labels: ${on.length ? `on for ${on.join(' and ')}` : 'off'}.`, data: { before, after } });
    return c.json({ labels: after });
  });

  return r;
}

/** Mounted at /api/notice: the current notice for the person signed in, and their acknowledgement. */
export function noticeRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requireUser);

  r.get('/', (c) => c.json({ notice: noticeFor(c.get('user').id) }));

  r.post('/accept', async (c) => {
    const u = c.get('user');
    const b = await json(c);
    const n = currentNotice();
    if (!n) return c.json({ error: 'There is no notice to acknowledge.', error_ar: 'لا يوجد إشعار للإقرار به.' }, 404);
    // The version the person read: a newer one published meanwhile must be read first.
    if (Number(b.version) !== n.version) return c.json({ error: 'A newer version of the notice was published. Read it first.', error_ar: 'نُشرت نسخة أحدث من الإشعار. اقرؤوها أولًا.', notice: noticeFor(u.id) }, 409);
    if (!acceptedAt(u.id, n.version)) {
      record({ actor: u.id, actorType: 'user', action: 'notice.accepted', subject: 'ai_notice', summary: `${u.name} read and acknowledged version ${n.version} of the AI-use notice.`, data: { version: n.version } });
      publish(`user:${u.id}`, 'me.changed', {});
    }
    return c.json({ notice: noticeFor(u.id) });
  });

  return r;
}
