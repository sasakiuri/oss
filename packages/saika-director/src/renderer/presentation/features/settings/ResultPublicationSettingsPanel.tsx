import { Button } from '../shared/common/Button';

import { useResultPublicationSettings } from './useResultPublicationSettings';

export function ResultPublicationSettingsPanel() {
  const { settings, busy, error, saved, edit, save } = useResultPublicationSettings();
  return (
    <section aria-label="Official result checks" className="mt-6 space-y-3 border-t border-vscode-border py-4">
      <h3 className="text-sm font-semibold text-vscode-text">Official result checks</h3>
      <p className="text-xs text-vscode-text-muted">
        These checks apply to official result publication, Final declarations, and Results Books. Each can be enabled
        independently for this installation; the underlying records remain available for review.
      </p>
      {error && (
        <p role="alert" className="text-xs text-vscode-error">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-xs text-vscode-success">
          Official result checks saved.
        </p>
      )}
      {settings && (
        <fieldset disabled={busy} className="space-y-2">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.requireObservationReviews}
              onChange={(event) => edit({ ...settings, requireObservationReviews: event.target.checked })}
            />
            Require official review of unscored shots and firing-window evidence
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.requireEquipmentChecksComplete}
              onChange={(event) => edit({ ...settings, requireEquipmentChecksComplete: event.target.checked })}
            />
            Require completed equipment checks and recorded Jury adjudications
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.requireProtestCasesComplete}
              onChange={(event) => edit({ ...settings, requireProtestCasesComplete: event.target.checked })}
            />
            Require closed or voided protest and appeal cases
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.requireIncidentReports}
              onChange={(event) => edit({ ...settings, requireIncidentReports: event.target.checked })}
            />
            Require current Incident Reports for substantive scoring decisions
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.requireFinalRecoveriesComplete}
              onChange={(event) => edit({ ...settings, requireFinalRecoveriesComplete: event.target.checked })}
            />
            Require completed or voided Final recovery cases
          </label>
          <Button size="sm" onClick={() => void save()}>
            Save official result checks
          </Button>
        </fieldset>
      )}
    </section>
  );
}
