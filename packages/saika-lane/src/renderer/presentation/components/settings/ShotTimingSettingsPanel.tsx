// SPDX-License-Identifier: Apache-2.0
import type { ShotTimingSettings } from '@sasakiuri/saika-protocol/ShotTimingSettings';

import { InlineError } from '@/renderer/presentation/components/common/InlineError';

import { TimingProfilesPanel } from './TimingProfilesPanel';
import { useShotTimingSettingsPanel } from './useShotTimingSettingsPanel';

export function ShotTimingSettingsPanel() {
  const { settings, busy, error, saved, profileGeneration, edit, save, applyProfileSettings } =
    useShotTimingSettingsPanel();
  return (
    <section aria-label="Shot timing" className="space-y-3 border-t border-zinc-700 p-4 text-sm">
      <h3 className="font-semibold text-zinc-100">Shot timing</h3>
      <p className="text-zinc-400">
        For timed target series, hold uncertain shots for Jury review. Enter measured upper bounds for this
        installation; leave unknown bounds blank. These values do not extend the firing time. Finish the competition
        before saving changes.
      </p>
      {error && <InlineError>{error}</InlineError>}
      {settings && (
        <fieldset disabled={busy} className="space-y-3">
          <label className="flex flex-col gap-1">
            Timing assessment
            <select
              className="rounded bg-zinc-900 p-2"
              value={settings.mode}
              onChange={(event) => edit({ ...settings, mode: event.target.value as ShotTimingSettings['mode'] })}
            >
              <option value="BOUNDED">Review uncertain timing</option>
              <option value="TIMESTAMP">Use the supplied timestamp</option>
            </select>
          </label>
          {settings.mode === 'TIMESTAMP' && (
            <p className="text-amber-300">Reception delay and clock uncertainty will not be considered.</p>
          )}
          {(
            [
              ['maximumReceiptDelayMilliseconds', 'Maximum reception delay (ms)'],
              ['clockUncertaintyMilliseconds', 'Clock uncertainty (ms)'],
            ] as const
          ).map(([key, label]) => (
            <label className="flex flex-col gap-1" key={key}>
              {label}
              <input
                className="rounded bg-zinc-900 p-2"
                type="number"
                min={0}
                max={60000}
                step={1}
                disabled={settings.mode === 'TIMESTAMP'}
                value={settings[key] ?? ''}
                placeholder="Unknown"
                onChange={(event) =>
                  edit({ ...settings, [key]: event.target.value === '' ? null : Number(event.target.value) })
                }
              />
            </label>
          ))}
          <button
            type="button"
            className="rounded bg-blue-600 px-3 py-2 disabled:opacity-50"
            onClick={() => void save()}
          >
            Save shot timing
          </button>
        </fieldset>
      )}
      {settings && <TimingProfilesPanel key={profileGeneration} settings={settings} onApplied={applyProfileSettings} />}
      {saved && (
        <p role="status" className="text-emerald-300">
          Shot timing saved.
        </p>
      )}
    </section>
  );
}
