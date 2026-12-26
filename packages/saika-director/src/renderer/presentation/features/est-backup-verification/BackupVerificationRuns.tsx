// SPDX-License-Identifier: Apache-2.0
import type { EstBackupVerificationRunDto } from '@/shared/ipc/contracts';

import { EstBackupResultChecksPanel } from './EstBackupResultChecksPanel';

/** The retained comparisons, newest first, with the details of each compared subject. */
export function BackupVerificationRuns({ runs }: { runs: EstBackupVerificationRunDto[] }) {
  return (
    <div className="space-y-2">
      {[...runs].reverse().map((run) => (
        <div key={run.id} className="border-l-2 border-vscode-border pl-3 text-xs">
          <b className={run.verified ? 'text-vscode-success' : 'text-vscode-warning'}>
            {run.verified ? 'VERIFIED' : 'REVIEW REQUIRED'} · {run.resultKind}
          </b>
          <span className="block text-vscode-text-muted">
            {run.items.filter((item) => item.status === 'MATCH').length}/
            {run.items.filter((item) => item.officialRank !== null).length} official subjects match · {run.sourceName}
          </span>
          {run.sourceReference && <span className="block text-vscode-dimmed">{run.sourceReference}</span>}
          <span className="block text-vscode-dimmed">
            {run.officialName} · {new Date(run.verifiedAt).toLocaleString()} · snapshot{' '}
            {run.snapshotRevision.slice(0, 10)}
          </span>
          <details className="mt-2">
            <summary>Comparison details</summary>
            {run.items.map((item) => (
              <div key={item.key} className="my-2">
                <b>
                  {item.name} ({item.key}): {item.status}
                </b>
                <p>
                  Total: {item.officialTotalScore ?? 'Unavailable'} / {item.backupTotalScore ?? 'Missing'} · Rank:{' '}
                  {item.officialRank ?? '-'} / {item.backupRank ?? '-'}
                </p>
                {!item.detailChecks && <p>Historical aggregate comparison; no detail checks recorded.</p>}
                {item.detailChecks?.map((check) => (
                  <div key={check.kind}>
                    <span>
                      {check.kind}: {check.status}
                      {check.required ? ' (required)' : ''}
                    </span>
                    {check.values.length > 0 && (
                      <table className="w-full text-left">
                        <thead>
                          <tr>
                            <th>Position</th>
                            <th>Official</th>
                            <th>Backup</th>
                          </tr>
                        </thead>
                        <tbody>
                          {check.values.map((value) => (
                            <tr
                              key={value.position}
                              className={value.official === value.backup ? '' : 'text-vscode-warning'}
                            >
                              <td>{value.position}</td>
                              <td>{value.official ?? 'Unavailable'}</td>
                              <td>{value.backup ?? 'Missing'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </details>
          {(run.resultKind === 'INDIVIDUAL' || run.resultScope === 'FINAL') && run.verified && (
            <EstBackupResultChecksPanel run={run} />
          )}
        </div>
      ))}
    </div>
  );
}
