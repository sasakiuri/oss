import type { CompetitionStartReadinessDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';

import { useCompetitionStartReadiness } from './useCompetitionStartReadiness';
type Issues = CompetitionStartReadinessDto['issues'];

function IssueList({ issues }: { issues: Issues }) {
  if (!issues.length) return null;
  return (
    <ul className="space-y-1">
      {issues.map((issue, index) => (
        <li key={`${issue.code}:${index}`}>
          <strong className={issue.blocking ? 'text-vscode-error' : 'text-vscode-text-muted'}>
            {issue.blocking ? 'Required' : 'Advisory'}:
          </strong>{' '}
          {issue.message}
        </li>
      ))}
    </ul>
  );
}

function CompactChecks({ issues }: { issues: Issues }) {
  const advisory = issues.filter((issue) => !issue.blocking);
  return (
    <>
      <IssueList issues={issues.filter((issue) => issue.blocking)} />
      {advisory.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium text-vscode-warning">
            Review advisory checks ({advisory.length})
          </summary>
          <div className="mt-1 max-h-56 overflow-auto">
            <IssueList issues={advisory} />
          </div>
        </details>
      )}
    </>
  );
}

export function CompetitionStartReadinessPanel({
  competitionId,
  phase,
  compact = false,
}: {
  compact?: boolean;
  competitionId: string;
  phase: 'SIGHTING' | 'MATCH';
}) {
  const { current, error, refresh } = useCompetitionStartReadiness(competitionId, phase);
  return (
    <section aria-label="Pre-start checks" className="mt-4 space-y-2 border-t border-vscode-border pt-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Pre-start checks: {phase === 'SIGHTING' ? 'sighting' : 'match'}</h3>
        <Button size="sm" variant="secondary" onClick={refresh}>
          Refresh checks
        </Button>
      </div>
      <p className="text-vscode-text-muted">
        Relay, EST inspection, clock and timed target settings for the joined Lanes. Firing commands check the current
        conditions again. Timed target checks apply when a target program starts.
      </p>
      {error ? (
        <p role="alert">Could not check readiness: {error}</p>
      ) : !current ? (
        <p>Checking…</p>
      ) : (
        <>
          <p className="text-vscode-text-muted">
            {current.laneIds.length} joined Lanes · Checked {new Date(current.checkedAt).toLocaleTimeString()}
          </p>
          {current.laneIds.length === 0 ? (
            <p>Join Lanes before checking their readiness.</p>
          ) : current.issues.length === 0 ? (
            <p>No outstanding configured checks.</p>
          ) : compact ? (
            <CompactChecks issues={current.issues} />
          ) : (
            <IssueList issues={current.issues} />
          )}
        </>
      )}
    </section>
  );
}
