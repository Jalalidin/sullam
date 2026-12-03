// A decision or a question the work behind the call is waiting on, answered without leaving the call:
// the same cards as in the conversation, in a sheet. Still a tap, never by voice.
import { errorText } from '../lib/errors.ts';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { ApprovalCard, QuestionCard } from '../agent/parts.tsx';
import type { Approval, Question } from '../agent/useJob.ts';
import { Loading, Modal } from '../ui/index.tsx';

export function CallAsk({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<{ approvals: Approval[]; questions: Question[] } | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    api<{ approvals: Approval[]; questions: Question[] }>(`jobs/${jobId}`).then(
      (d) => setData(d),
      (e) => setError(errorText(e)),
    );
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);
  const approvals = (data?.approvals || []).filter((a: any) => a.status === 'pending');
  const questions = (data?.questions || []).filter((q: any) => q.status === 'pending');
  // Once nothing is pending any more the sheet closes by itself.
  useEffect(() => {
    if (data && !approvals.length && !questions.length) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, approvals.length, questions.length]);
  return (
    <Modal open onClose={onClose} title={t('Sullam needs you', 'سُلّم بحاجة إليك')}>
      {!data && !error && <Loading />}
      {error && <div className="small muted">{error}</div>}
      {approvals.map((a) => (
        <ApprovalCard key={a.id} a={a} onDone={() => void load()} />
      ))}
      {questions.map((q) => (
        <QuestionCard key={q.id} q={q} onDone={() => void load()} />
      ))}
    </Modal>
  );
}
