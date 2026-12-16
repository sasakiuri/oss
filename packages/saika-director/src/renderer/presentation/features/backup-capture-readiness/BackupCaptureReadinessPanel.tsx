import type { BackupCaptureReadinessSettings } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

import { useBackupCaptureReadiness } from './useBackupCaptureReadiness';

interface BackupCaptureReadinessPanelProps {
  competitionId: string;
  /**
   * Another panel changed the stored settings, such as an applied operational profile: a new value polls them at once.
   * The draft stays.
   */
  refreshSignal?: number;
}

export function BackupCaptureReadinessPanel({ competitionId, refreshSignal }: BackupCaptureReadinessPanelProps) {
  const { current, draft, sources, busy, error, pollError, saved, commands } = useBackupCaptureReadiness(
    competitionId,
    refreshSignal,
  );
  const { update, save } = commands;
  return (
    <section aria-label="Backup capture start checks" className="space-y-3 text-xs">
      <h2 className="text-sm font-semibold">Backup capture start checks</h2>
      <p>
        Check capture availability before START. Configure an independent source in the event's backup panel first.
        These checks do not compare scores or confirm that the source contains every shot.
      </p>
      {(error || pollError) && (
        <p role="alert" className="text-vscode-error">
          {error ?? pollError}
        </p>
      )}
      {saved && <p role="status">Backup capture settings saved.</p>}
      {draft && (
        <fieldset disabled={busy} className="space-y-3">
          <label className="block">
            Backup check mode
            <select
              aria-label="Backup check mode"
              value={draft.mode}
              onChange={(event) => update({ mode: event.target.value as BackupCaptureReadinessSettings['mode'] })}
              className="ml-2 border border-vscode-border bg-vscode-input p-1"
            >
              <option value="DISABLED">Disabled</option>
              <option value="ADVISORY">Advisory</option>
              <option value="REQUIRED">Required</option>
            </select>
          </label>
          <label className="block">
            Independent backup source
            <select
              aria-label="Independent backup source"
              value={draft.eventId ?? ''}
              onChange={(event) => update({ eventId: event.target.value || null })}
              className="ml-2 border border-vscode-border bg-vscode-input p-1"
            >
              <option value="">Select a source</option>
              {draft.eventId && !sources.some((source) => source.eventId === draft.eventId) && (
                <option value={draft.eventId}>Saved source unavailable</option>
              )}
              {sources.map((source) => (
                <option key={source.eventId} value={source.eventId}>
                  {source.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Maximum time since a retained snapshot was checked (seconds)
            <input
              aria-label="Maximum backup check age (seconds)"
              type="number"
              min={1}
              max={3600}
              value={draft.maximumAgeMilliseconds / 1000}
              onChange={(event) => update({ maximumAgeMilliseconds: Number(event.target.value) * 1000 })}
              className="ml-2 w-20 border border-vscode-border bg-vscode-input p-1"
            />
          </label>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={
                !Number.isInteger(draft.maximumAgeMilliseconds) ||
                draft.maximumAgeMilliseconds < 1000 ||
                draft.maximumAgeMilliseconds > 3_600_000
              }
              onClick={() => void save()}
            >
              Save backup checks
            </Button>
            <Button size="sm" variant="secondary" disabled={!current} onClick={commands.reloadSaved}>
              Reload saved settings
            </Button>
          </div>
        </fieldset>
      )}
      {current && (
        <p role="status">
          Saved policy: {current.settings.mode} · Capture: {current.health.state}
        </p>
      )}
      {!!current?.health.issues.length && (
        <div role="alert" className="text-vscode-error">
          {current.health.issues.join('; ')}
        </div>
      )}
    </section>
  );
}
