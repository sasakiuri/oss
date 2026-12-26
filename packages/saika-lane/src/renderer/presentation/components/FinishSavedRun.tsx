// SPDX-License-Identifier: Apache-2.0
import { ModeSwitchConfirmation } from './ModeSwitchConfirmation';
import { useFinishSavedRun } from './useFinishSavedRun';

export function FinishSavedRun({
  competitionId,
  onFinished,
}: {
  competitionId: string;
  onFinished: () => Promise<void>;
}) {
  const { confirming, setConfirming, busy, error, finish } = useFinishSavedRun(competitionId, onFinished);

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => setConfirming(true)}
        className="rounded bg-red-800 px-4 py-2 text-white disabled:opacity-50"
      >
        Finish saved run
      </button>
      {error && <p role="alert">{error}</p>}
      <ModeSwitchConfirmation
        purpose="finish"
        message={confirming ? 'Finish the saved run? Recorded shots will be preserved.' : null}
        onConfirm={finish}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
