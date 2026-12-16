// SPDX-License-Identifier: MIT
import { Volume2 } from 'lucide-react';

import { ErrorAlert } from '@/renderer/presentation/components/common/ErrorAlert';

import { UpdateStatusPanel } from './UpdateStatusPanel';
import type { GeneralSettingsForm } from './useGeneralSettingsTab';

/** The application update, lane number and shot sound volume. Save closes the dialog once the preferences are saved. */
export function GeneralSettingsTab({ general, onClose }: { general: GeneralSettingsForm; onClose: () => void }) {
  const handleSave = async () => {
    if (await general.save()) onClose();
  };

  return (
    <>
      <div className="p-4">
        <div className="flex flex-col gap-4">
          <UpdateStatusPanel actionError={general.updateActionError} onActionError={general.setUpdateActionError} />

          {/* Lane Number Input */}
          <div className="flex flex-col gap-2">
            <label htmlFor="lane-number" className="text-sm font-medium text-zinc-300">
              Lane Number
            </label>
            <input
              id="lane-number"
              type="number"
              min="1"
              value={general.laneNumberInput}
              onChange={(e) => general.setLaneNumberInput(e.target.value)}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              aria-describedby="lane-number-help"
            />
            <span id="lane-number-help" className="text-xs text-zinc-400">
              Please enter an integer of 1 or greater
            </span>
          </div>

          {/* Audio Volume Slider */}
          <div className="flex flex-col gap-2">
            <label htmlFor="audio-volume" className="text-sm font-medium text-zinc-300">
              Shot Sound Volume
            </label>
            <div className="flex items-center gap-3">
              <input
                id="audio-volume"
                type="range"
                min="0"
                max="100"
                value={general.volume}
                onChange={(e) => general.setVolume(parseInt(e.target.value, 10))}
                className="h-2 flex-1 accent-blue-500"
              />
              <span className="w-10 text-right text-sm text-zinc-300">{general.volume}%</span>
              <button
                type="button"
                onClick={() => general.playTestSound(general.volume)}
                className="rounded bg-zinc-700 p-1.5 text-zinc-300 transition-colors hover:bg-zinc-600 hover:text-zinc-100"
                aria-label="Test sound"
                title="Test sound"
              >
                <Volume2 size={16} />
              </button>
            </div>
            <span className="text-xs text-zinc-400">MT-201 / BPT-216 / DISAG RedDot shot sound volume (0% = mute)</span>
          </div>
        </div>
      </div>

      {/* Save error */}
      {general.saveError && <ErrorAlert inset>{general.saveError}</ErrorAlert>}

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 border-t border-zinc-700 bg-zinc-900 px-4 py-3">
        <button
          onClick={onClose}
          className="rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-100 transition-colors hover:bg-zinc-600"
        >
          Cancel
        </button>
        <button
          onClick={handleSave}
          className="rounded bg-blue-600 px-4 py-2 text-sm text-white transition-colors hover:bg-blue-500"
        >
          Save
        </button>
      </div>
    </>
  );
}
