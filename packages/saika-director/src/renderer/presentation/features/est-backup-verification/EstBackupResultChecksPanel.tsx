import { useState } from 'react';
import type { EstBackupVerificationRunDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { type BackupEvidenceSource, useEstBackupResultChecks } from './useEstBackupResultChecks';

/** Optional handoff: comparison, individual/team checks and result-list approval remain independent. */
export function EstBackupResultChecksPanel({ run }: { run: EstBackupVerificationRunDto }) {
  const { preview, selected, setSelected, reviewed, setReviewed, receipt, busy, error, ...commands } =
    useEstBackupResultChecks(run);
  const [source, setSource] = useState<BackupEvidenceSource>('');
  const [official, setOfficial] = useState(run.officialName);
  const [statement, setStatement] = useState('');
  return (
    <section aria-label="Result checks from EST backup" className="mt-2 space-y-2">
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.previewChecks()}>
        {run.resultKind === 'MIXED_TEAM' ? 'Preview team RTS checks' : 'Preview individual RTS checks'}
      </Button>
      {error && (
        <p role="alert" className="text-vscode-error">
          {error}
        </p>
      )}
      {receipt && (
        <ul aria-label="Recorded check outcomes">
          {receipt.items.map((item) => (
            <li key={item.resultId}>
              {preview?.items.find((value) => value.resultId === item.resultId)?.name ?? item.resultId}:{' '}
              {item.state.replaceAll('_', ' ')}
              {item.issue && ` — ${item.issue}`}
            </li>
          ))}
        </ul>
      )}
      {preview && (
        <fieldset disabled={busy} className="space-y-2">
          <p>
            Review the retained source and manual interventions for each selected result. Successful entries become RTS
            checks. Approve the result list separately in Results verification.
          </p>
          <table className="w-full text-left">
            <thead>
              <tr>
                <th>Select</th>
                <th>Rank / athlete</th>
                <th>Total</th>
                <th>Interventions</th>
                <th>Check</th>
              </tr>
            </thead>
            <tbody>
              {preview.items.map((item) => (
                <tr key={item.key}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Verify ${item.name}`}
                      disabled={item.state !== 'READY'}
                      checked={!!item.resultId && selected.includes(item.resultId)}
                      onChange={(event) => {
                        const id = item.resultId!;
                        setSelected(
                          event.target.checked ? [...selected, id] : selected.filter((value) => value !== id),
                        );
                        setReviewed(false);
                      }}
                    />
                  </td>
                  <td>
                    {item.rank}. {item.name} ({item.key})
                  </td>
                  <td>{item.totalScore}</td>
                  <td>{item.interventionCount}</td>
                  <td>{item.issue ?? item.state.replaceAll('_', ' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label className="block">
            Backup evidence type
            <select
              aria-label="Backup evidence type"
              className="input-base block w-full"
              value={source}
              onChange={(event) => {
                setSource(event.target.value as typeof source);
                setReviewed(false);
              }}
            >
              <option value="">Select the retained source type</option>
              <option value="TARGET_PRINTOUT">EST target printout</option>
              <option value="INDEPENDENT_MEMORY">Independent memory</option>
            </select>
          </label>
          <label className="block">
            Checking official
            <input
              aria-label="Checking official"
              className="input-base block w-full"
              value={official}
              maxLength={200}
              onChange={(event) => setOfficial(event.target.value)}
            />
          </label>
          <label className="block">
            Source and intervention review
            <textarea
              aria-label="Source and intervention review"
              className="input-base block w-full"
              value={statement}
              maxLength={1500}
              onChange={(event) => setStatement(event.target.value)}
            />
          </label>
          <label className="flex gap-2">
            <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />I
            reviewed the backup evidence and all manual interventions for the selected results.
          </label>
          <Button
            size="sm"
            disabled={!source || !official.trim() || !statement.trim() || !reviewed || !selected.length}
            onClick={() =>
              void commands.recordChecks({
                digest: preview.digest,
                evidenceSource: source,
                officialName: official,
                statement,
              })
            }
          >
            Record selected RTS checks
          </Button>
        </fieldset>
      )}
    </section>
  );
}
