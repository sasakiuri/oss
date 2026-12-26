// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { FinishSavedRun } from '@/renderer/presentation/components/FinishSavedRun';
import { ModeSwitchConfirmation } from '@/renderer/presentation/components/ModeSwitchConfirmation';
import { SafetyStopOverlay } from '@/renderer/presentation/components/SafetyStopOverlay';
import { SettingsModal } from '@/renderer/presentation/components/SettingsModal';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';
import type { StartupStateDto } from '@/shared/ipc/contracts';

import { useStartupRecovery } from './useStartupRecovery';

export function StartupRecovery({ state, onRetry }: { state: StartupStateDto; onRetry: () => Promise<void> }) {
  const stopped = useSafetyStopStore((store) => store.state.status !== 'CLEAR');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { setAsideConfirmation, setSetAsideConfirmation, types, typeId, setTypeId, busy, error, setAside, create } =
    useStartupRecovery(state, onRetry);
  const membership = useDirectorMembershipStore((value) => value.membership);

  return (
    <main
      className={
        stopped
          ? 'flex h-screen flex-col items-center gap-5 overflow-y-auto bg-zinc-900 px-12 pb-12 pt-36 text-white'
          : 'flex h-screen flex-col items-center justify-center gap-5 bg-zinc-900 p-12 text-white'
      }
    >
      <SafetyStopOverlay recovery />
      <h1 className="text-3xl font-semibold">Saved run needs attention</h1>
      <p role="alert" className="max-w-2xl text-center">
        {state.error}
      </p>
      {error && <p role="alert">{error}</p>}
      <p>
        Competition: {state.competitionId ?? 'unavailable'} / Session: {state.sessionId ?? 'unavailable'}
      </p>
      <button type="button" className="rounded bg-blue-700 px-4 py-2" onClick={() => void onRetry()}>
        Retry
      </button>
      {state.canFinish && state.competitionId && membership?.competitionId === null && (
        <FinishSavedRun competitionId={state.competitionId} onFinished={onRetry} />
      )}
      {state.canSetAside && membership?.competitionId === null && (
        <>
          <button type="button" disabled={busy} onClick={() => setSetAsideConfirmation(true)}>
            Set aside saved run
          </button>
          <ModeSwitchConfirmation
            purpose="set-aside"
            message={
              setAsideConfirmation
                ? 'Set aside the saved run? Only its active reference will be cleared. Saved competitions, sessions and shots will be preserved.'
                : null
            }
            onConfirm={setAside}
            onCancel={() => setSetAsideConfirmation(false)}
          />
        </>
      )}
      {state.canChooseType && membership?.competitionId === null && (
        <div className="flex gap-3">
          <label>
            Competition type{' '}
            <select
              aria-label="Competition type"
              value={typeId}
              onChange={(event) => setTypeId(event.target.value)}
              className="bg-zinc-800"
            >
              {types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={busy || !typeId} onClick={() => void create()}>
            Create competition
          </button>
        </div>
      )}
      <button type="button" onClick={() => setSettingsOpen(true)}>
        MQTT settings
      </button>
      <SettingsModal
        className={stopped ? '!pt-36' : undefined}
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialTab="mqtt"
      />
    </main>
  );
}
