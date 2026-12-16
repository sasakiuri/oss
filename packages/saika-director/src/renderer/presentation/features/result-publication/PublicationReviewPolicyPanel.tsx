import { useState } from 'react';

import type { ResultPublicationReviewSettingsDto, ResultScope } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { usePublicationReviewPolicy } from './usePublicationReviewPolicy';

const checks: { key: keyof ResultPublicationReviewSettingsDto; label: string }[] = [
  { key: 'requireObservationReviews', label: 'Review unscored shots and firing-window evidence' },
  { key: 'requireIncidentReports', label: 'Complete incident reports' },
  { key: 'requireEquipmentChecksComplete', label: 'Complete equipment checks and adjudications' },
  { key: 'requireProtestCasesComplete', label: 'Complete protest cases' },
  { key: 'requireFinalRecoveriesComplete', label: 'Complete Final recoveries' },
];
const inputClass = 'w-full rounded-[3px] border border-vscode-border bg-vscode-input px-2 py-1.5 text-vscode-text';

export function PublicationReviewPolicyPanel({
  eventId,
  resultScope,
  onChanged,
}: {
  eventId: string;
  resultScope: ResultScope;
  onChanged: () => Promise<void>;
}) {
  const [officialName, setOfficialName] = useState('');
  const {
    status,
    mode,
    setMode,
    settings,
    setSettings,
    profileFile,
    setProfileFile,
    reason,
    setReason,
    error,
    saving,
    reload,
    save,
  } = usePublicationReviewPolicy(eventId, resultScope, onChanged);

  return (
    <section
      aria-label="Event publication review settings"
      className="space-y-3 rounded-[3px] border border-vscode-border p-3 text-xs text-vscode-text"
    >
      <p>Choose which additional reviews must be complete before this event's results become official.</p>
      <p className="text-vscode-text-muted">
        Fixed settings apply only to this event and round. Shared defaults follow the application settings. Saving here
        requires a new result-list approval and, if already posted, a revised preliminary posting. Individual result
        checks remain valid when the scores are unchanged.
      </p>
      {error && (
        <p role="alert" className="text-vscode-error">
          {error}
        </p>
      )}
      {!status && !error && <p>Loading event review settings…</p>}
      <Button size="sm" variant="secondary" disabled={saving} onClick={reload}>
        Reload event settings
      </Button>
      {status && settings && (
        <>
          {!status.editable && (
            <p>
              Settings can be edited only for the results of a Qualification or Final event, until their official
              publication or Final declaration.
            </p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save(officialName);
            }}
            className="space-y-3"
          >
            <fieldset disabled={!status.editable || saving} className="space-y-3">
              <label className="block">
                Settings source
                <select
                  className={`${inputClass} mt-1`}
                  value={mode}
                  onChange={(event) => setMode(event.target.value as typeof mode)}
                >
                  <option value="INHERIT">Follow shared defaults</option>
                  <option value="PINNED">Fixed for this event and round</option>
                </select>
              </label>
              {checks
                .filter(({ key }) => key !== 'requireFinalRecoveriesComplete' || resultScope === 'FINAL')
                .map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={(mode === 'INHERIT' ? status.defaults : settings)[key]}
                      disabled={mode === 'INHERIT'}
                      onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })}
                    />
                    {label}
                  </label>
                ))}
              {status.requiresProfileReview && (
                <label className="block">
                  External profile review file ID
                  <input
                    className={`${inputClass} mt-1`}
                    value={profileFile}
                    onChange={(event) => setProfileFile(event.target.value)}
                  />
                  <span className="text-vscode-text-muted">
                    Use the file ID from the closed event examination confirming the software edition, rules, equipment
                    and input precision.
                  </span>
                </label>
              )}
              <p className="text-vscode-text-muted">
                Personal changes require the RTS Jury role when access control is enabled. Otherwise, the entered name
                is recorded as a manual confirmation.
              </p>
              <label className="block">
                Responsible official
                <input
                  className={`${inputClass} mt-1`}
                  required
                  maxLength={200}
                  value={officialName}
                  onChange={(event) => setOfficialName(event.target.value)}
                />
              </label>
              <label className="block">
                Reason for these event settings
                <textarea
                  className={`${inputClass} mt-1`}
                  required
                  maxLength={2000}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <Button type="submit" size="sm" disabled={!officialName.trim() || !reason.trim()}>
                Save event settings
              </Button>
            </fieldset>
          </form>
          {status.history.length > 0 && (
            <details>
              <summary className="cursor-pointer">Event setting history ({status.history.length})</summary>
              <ol className="mt-2 space-y-2">
                {[...status.history].reverse().map((entry) => (
                  <li key={entry.id}>
                    <p>
                      {new Date(entry.recordedAt).toLocaleString()} ·{' '}
                      {entry.mode === 'PINNED' ? 'Fixed' : 'Shared defaults'} · {entry.signingEvidence.recordedBy} (
                      {entry.signingEvidence.method.toLowerCase()})
                    </p>
                    <p>{entry.reason}</p>
                    {entry.profileReview && <p>Profile review file {entry.profileReview.fileId}</p>}
                    <p className="text-vscode-text-muted">
                      Required when recorded:{' '}
                      {checks
                        .filter(
                          ({ key }) =>
                            entry.settings[key] &&
                            (key !== 'requireFinalRecoveriesComplete' || resultScope === 'FINAL'),
                        )
                        .map(({ label }) => label)
                        .join('; ') || 'No additional reviews'}
                    </p>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
