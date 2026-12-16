import { Button } from '../shared/common/Button';

import { useCompetitionStartReadiness } from './useCompetitionStartReadiness';

export function CompetitionStartReadinessPanel({
  competitionId,
  phase,
}: {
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
          ) : (
            <ul className="space-y-1">
              {current.issues.map((issue, index) => (
                <li key={`${issue.code}:${index}`}>
                  <strong className={issue.blocking ? 'text-vscode-error' : 'text-vscode-text-muted'}>
                    {issue.blocking ? 'Required' : 'Advisory'}:
                  </strong>{' '}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
