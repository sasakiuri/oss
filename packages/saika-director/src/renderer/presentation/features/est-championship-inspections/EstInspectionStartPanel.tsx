import type { EstInspectionStartSettingsDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

import { useEstInspectionStart } from './useEstInspectionStart';

export function EstInspectionStartPanel({
  competitionId,
  lanes,
  refreshSignal,
}: {
  competitionId: string;
  lanes: readonly { laneId: string; label: string }[];
  /** Another panel changed the stored policy, such as an applied operational profile: a new value reloads it. */
  refreshSignal?: number;
}) {
  const { settings, championships, championshipId, inspection, busy, error, saved, update, save, refreshInspection } =
    useEstInspectionStart(competitionId, lanes, refreshSignal);
  return (
    <section aria-label="EST inspection start checks" className="space-y-3">
      <h2 className="text-sm font-semibold text-vscode-text">EST inspection start checks</h2>
      <p className="text-xs text-vscode-text-muted">
        Required mode checks the latest championship inspection plan and these Lane target assignments before START.
        Configure this separately from relay readiness.
      </p>
      {error && (
        <p role="alert" className="text-xs text-vscode-error">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-xs text-vscode-success">
          Inspection start policy saved.
        </p>
      )}
      {settings && (
        <fieldset disabled={busy} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs">
              Inspection policy
              <select
                className={inputClass}
                value={settings.mode}
                onChange={(event) => update({ mode: event.target.value as EstInspectionStartSettingsDto['mode'] })}
              >
                <option value="ADVISORY">Advisory</option>
                <option value="REQUIRED">Required</option>
                <option value="DISABLED">Disabled</option>
              </select>
            </label>
            <label className="text-xs">
              Inspection championship
              <select
                className={inputClass}
                value={settings.championshipId ?? ''}
                onChange={(event) => update({ championshipId: event.target.value || null, laneTargets: [] })}
              >
                <option value="">Select championship</option>
                {championships.map((value) => (
                  <option key={value.id} value={value.id}>
                    {value.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {championshipId && (
            <div className="flex items-center gap-3 text-xs">
              <p>
                {inspection
                  ? inspection.plan
                    ? `Plan ${inspection.plan.versionNumber} · ${inspection.ready ? 'all targets passed' : 'checks outstanding'}`
                    : 'Create a target inspection plan in the championship.'
                  : 'Loading inspection…'}
              </p>
              <Button size="sm" variant="secondary" onClick={refreshInspection}>
                Refresh inspection
              </Button>
            </div>
          )}
          {inspection?.plan && (
            <>
              <p className="text-xs text-vscode-text-muted">
                Select the physical targets used by each Lane. Use Ctrl or Command to select multiple targets for a
                rapid-fire bank.
              </p>
              <div className="grid gap-3 md:grid-cols-2">
                {lanes.map((lane) => (
                  <label key={lane.laneId} className="text-xs">
                    Targets · {lane.label}
                    <select
                      multiple
                      className={inputClass}
                      value={
                        settings.laneTargets.find((binding) => binding.laneId === lane.laneId)?.targetIdentifiers ?? []
                      }
                      onChange={(event) => {
                        const ids = Array.from(event.target.selectedOptions).map((option) => option.value);
                        update({
                          laneTargets: [
                            ...settings.laneTargets.filter((binding) => binding.laneId !== lane.laneId),
                            ...(ids.length ? [{ laneId: lane.laneId, targetIdentifiers: ids }] : []),
                          ],
                        });
                      }}
                    >
                      {inspection.targets.map((target) => (
                        <option key={target.targetIdentifier} value={target.targetIdentifier}>
                          {target.targetIdentifier} · {target.status}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </>
          )}
          <Button size="sm" disabled={Boolean(championshipId) && !inspection?.plan} onClick={() => void save()}>
            Save inspection start policy
          </Button>
        </fieldset>
      )}
    </section>
  );
}
const inputClass = 'mt-1 block min-h-8 w-full border border-vscode-border bg-vscode-input px-2 py-1 text-vscode-text';
