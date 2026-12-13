// On the approval card for write_file: the file's text now and after the change, line by line, so the
// person sees exactly what will be written before approving. Unchanged stretches fold away.
import { errorText } from '../lib/errors.ts';
import { showHidden, showName } from '../../server/invisible.ts';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.ts';
import { lineDiff, linesOf } from '../lib/folders.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Icon, cx } from '../ui/index.tsx';

interface Peek {
  shown?: string;
  exists?: boolean;
  text?: string;
  binary?: boolean;
  large?: boolean;
  folder?: boolean;
  error?: string;
}

const CONTEXT = 2;
const FIRST = 40;

export function FileChange({ args, live }: { args: any; live: boolean }) {
  const { t, num } = useI18n();
  const [now, setNow] = useState<Peek | null>(null);
  const [all, setAll] = useState(false);
  const how: 'create' | 'replace' | 'append' = args?.how === 'replace' || args?.how === 'append' ? args.how : 'create';
  const content = String(args?.content ?? '');
  useEffect(() => {
    if (!live || how === 'create') return;
    let gone = false;
    api<Peek>('folders/peek', { method: 'POST', body: { path: args?.path } })
      .then((p) => !gone && setNow(p))
      .catch((e) => !gone && setNow({ error: errorText(e) }));
    return () => void (gone = true);
  }, [live, how, args?.path]);

  const rows = useMemo(() => {
    const old = now?.text;
    if (how === 'create' || old == null) return linesOf(content).map((text) => ({ op: '+' as const, text }));
    const next = how === 'append' ? old + (old && !old.endsWith('\n') ? '\n' : '') + content : content;
    return lineDiff(old, next);
  }, [now, how, content]);

  // Keep the changed lines and a little around them; fold the rest.
  const shown = useMemo(() => {
    const keep = rows.map((r) => r.op !== ' ');
    const near = rows.map((_, i) => keep.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some(Boolean));
    const out: ({ op: ' ' | '-' | '+'; text: string } | { fold: number })[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (near[i]) out.push(rows[i]);
      else {
        const last = out[out.length - 1];
        if (last && 'fold' in last) last.fold++;
        else out.push({ fold: 1 });
      }
    }
    return out;
  }, [rows]);
  const added = rows.filter((r) => r.op === '+').length;
  const removed = rows.filter((r) => r.op === '-').length;
  const cut = !all && shown.length > FIRST;
  const note = !live
    ? null
    : how === 'create'
      ? t('A new file.', 'ملف جديد.')
      : now?.error
        ? now.error
        : now && !now.exists
          ? t('The file does not exist yet; it will be created.', 'الملف غير موجود بعد؛ سيُنشأ.')
          : now?.binary || now?.large
            ? t('The file now is not plain text or is large, so only the new text is shown.', 'الملف الحالي ليس نصًا عاديًا أو كبير، لذا يظهر النص الجديد فقط.')
            : null;

  return (
    <div className="fc">
      <div className="fc-head tiny">
        <Icon name="file-pen-line" size={13} />
        <span className="grow" dir="ltr">
          {now?.shown || showName(String(args?.path || ''))}
        </span>
        {added > 0 && <span className="fc-n add">+{num(added)}</span>}
        {removed > 0 && <span className="fc-n del">−{num(removed)}</span>}
      </div>
      {note && <div className="tiny muted fc-note">{note}</div>}
      {live && how !== 'create' && !now ? (
        <div className="tiny muted fc-note">{t('Reading the file as it is now…', 'جارٍ قراءة الملف كما هو الآن…')}</div>
      ) : (
        <div className="fc-diff" dir="ltr" role="table" aria-label={t('Text before and after', 'النص قبل وبعد')}>
          {(cut ? shown.slice(0, FIRST) : shown).map((r, i) =>
            'fold' in r ? (
              <div key={i} className="fc-row fc-fold" role="row">
                {t(`${num(r.fold)} unchanged ${r.fold === 1 ? 'line' : 'lines'}`, `${num(r.fold)} سطر دون تغيير`)}
              </div>
            ) : (
              <div key={i} className={cx('fc-row', r.op === '+' && 'add', r.op === '-' && 'del')} role="row">
                <span className="fc-op" aria-hidden>
                  {r.op}
                </span>
                <span className="fc-text">{showHidden(r.text) || ' '}</span>
              </div>
            ),
          )}
        </div>
      )}
      {cut && (
        <button type="button" className="ag-link" onClick={() => setAll(true)}>
          {t(`Show all ${num(shown.length)} lines`, `عرض كل الأسطر (${num(shown.length)})`)}
        </button>
      )}
    </div>
  );
}
