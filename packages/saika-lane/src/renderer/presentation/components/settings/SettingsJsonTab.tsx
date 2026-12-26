// SPDX-License-Identifier: Apache-2.0
import { ErrorAlert } from '@/renderer/presentation/components/common/ErrorAlert';

import { useSettingsJsonTab } from './useSettingsJsonTab';

/** Edits the whole settings.json document; loads it each time the tab is shown and on Reload. */
export function SettingsJsonTab() {
  const { draft, error, settingsFilePath, editDraft, reload, save } = useSettingsJsonTab();
  return (
    <>
      <div className="flex flex-col gap-3 p-4">
        <div className="rounded border border-zinc-700 bg-zinc-900/60 p-3">
          <p className="text-xs uppercase tracking-wide text-zinc-500">settings.json</p>
          <p className="mt-1 break-all font-mono text-xs text-zinc-300">{settingsFilePath || 'Loading...'}</p>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="settings-json" className="text-sm font-medium text-zinc-300">
            Settings Document
          </label>
          <textarea
            id="settings-json"
            value={draft}
            onChange={(e) => editDraft(e.target.value)}
            spellCheck={false}
            className="h-72 resize-none rounded border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <span className="text-xs text-zinc-400">
            Updating the entire document applies the same validation as saving through the GUI. mqtt.laneId is managed
            automatically and retains its current value when saved.
          </span>
        </div>
      </div>

      {error && <ErrorAlert inset>{error}</ErrorAlert>}

      <div className="flex items-center justify-end gap-2 border-t border-zinc-700 bg-zinc-900 px-4 py-3">
        <button
          onClick={reload}
          className="rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-100 transition-colors hover:bg-zinc-600"
        >
          Reload
        </button>
        <button
          onClick={save}
          className="rounded bg-blue-600 px-4 py-2 text-sm text-white transition-colors hover:bg-blue-500"
        >
          Save JSON
        </button>
      </div>
    </>
  );
}
