import { useState } from 'react';
import { Button } from '../shared/common/Button';
import { ResultsBookField } from './ResultsBookField';
import type { ResultsBookCommands } from './useResultsBookWorkspace';

export function ResultsBookWithdrawalForm({
  bookId,
  busy,
  withdraw,
}: {
  bookId: string;
  busy: boolean;
  withdraw: ResultsBookCommands['withdrawBook'];
}) {
  const [issuedBy, setIssuedBy] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [recorder, setRecorder] = useState('');
  return (
    <details className="mt-2">
      <summary>Withdraw this edition</summary>
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <ResultsBookField label="Withdrawal decision issued by" value={issuedBy} onChange={setIssuedBy} />
        <ResultsBookField label="Signed decision reference" value={reference} onChange={setReference} />
        <ResultsBookField label="Withdrawal reason" value={reason} onChange={setReason} />
        <ResultsBookField label="Recorded by (if signed out)" value={recorder} onChange={setRecorder} />
      </div>
      <Button
        className="mt-2"
        size="sm"
        variant="secondary"
        disabled={busy || !issuedBy.trim() || !reason.trim() || !reference.trim()}
        onClick={() =>
          void withdraw({
            bookId,
            issuedBy: issuedBy.trim(),
            reason: reason.trim(),
            evidenceReference: reference.trim(),
            recordedBy: recorder.trim() || undefined,
          })
        }
      >
        Record withdrawal
      </Button>
    </details>
  );
}
