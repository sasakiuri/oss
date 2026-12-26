// SPDX-License-Identifier: Apache-2.0
import { updateErrorSummary, type AppUpdateStateDto } from '@sasakiuri/saika-updater';
import { useAppUpdate, type AppUpdateSource } from '@sasakiuri/saika-updater/renderer';

const labels: Record<AppUpdateStateDto['status'], string> = {
  unsupported: 'Updates are available in installed releases.',
  idle: 'Ready to check for updates.',
  checking: 'Checking for updates…',
  available: 'Update found. Starting download…',
  downloading: 'Downloading update…',
  downloaded: 'Update ready to install.',
  'no-update': 'Vista is up to date.',
  error: 'Update could not be completed.',
};

export function UpdateControls({ bridge = window.vistaUpdates }: { bridge?: AppUpdateSource }) {
  const { state, error: errorMessage, busy, check, install } = useAppUpdate(bridge);
  return (
    <section aria-label="Application updates" className="application-updates">
      <h3>Application updates</h3>
      {state && (
        <p className="field-help">
          Version {state.currentVersion}
          {state.targetVersion && ` · Update ${state.targetVersion}`}
        </p>
      )}
      <p role="status" className="field-help">
        {state
          ? state.status === 'unsupported'
            ? (state.errorMessage ?? labels.unsupported)
            : labels[state.status]
          : 'Reading update status…'}
      </p>
      {state?.status === 'downloading' && (
        <progress aria-label="Update download" max={100} value={state.downloadPercent ?? 0} />
      )}
      {errorMessage && (
        <div>
          <p role="alert" className="inline-error">
            {updateErrorSummary(errorMessage)}
          </p>
          {updateErrorSummary(errorMessage) !== errorMessage && (
            <details className="update-error-details">
              <summary>Technical details</summary>
              <pre>{errorMessage}</pre>
            </details>
          )}
        </div>
      )}
      <div className="inline-actions">
        <button className="secondary" disabled={busy || !state?.canCheckForUpdates} onClick={() => void check()}>
          Check for updates
        </button>
        {state?.canInstallUpdate && (
          <button disabled={busy} onClick={() => void install()}>
            Restart and install
          </button>
        )}
      </div>
      {state?.canInstallUpdate && (
        <p className="field-help">
          Restarting this PC’s Vista closes its audience windows and briefly disconnects its display PCs.
        </p>
      )}
    </section>
  );
}
