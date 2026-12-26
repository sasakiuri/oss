// SPDX-License-Identifier: Apache-2.0
import { useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';

const screen = {
  backdrop: 'fixed inset-0 z-[1000] flex cursor-default items-center justify-center bg-red-950 text-white',
  panel: 'max-w-5xl border-8 border-white bg-red-700 px-16 py-12 text-center shadow-2xl',
  stop: 'text-8xl font-black tracking-[0.18em]',
  unload: 'mt-5 text-5xl font-black',
  instruction: 'mt-8 text-2xl font-semibold',
  unrecorded: 'mt-5 text-2xl font-bold',
  reason: 'mt-5 text-lg',
  reference: 'mt-8 text-sm opacity-90',
};
// Recovery must leave room for MQTT reconnection, including in the settings dialog.
const banner = {
  backdrop: 'fixed inset-x-0 top-0 z-[1000] h-32 overflow-y-auto border-b-4 border-white bg-red-700 text-white',
  panel: 'px-4 py-2 text-center',
  stop: 'mr-3 inline text-3xl font-black',
  unload: 'inline text-3xl font-black',
  instruction: 'font-semibold',
  unrecorded: 'font-bold',
  reason: 'inline break-words',
  reference: 'ml-3 inline text-sm',
};

/** Non-dismissible, top-most Lane indication required while the safety latch is active. */
export function SafetyStopOverlay({ recovery = false }: { recovery?: boolean } = {}) {
  const state = useSafetyStopStore((store) => store.state);
  if (state.status === 'CLEAR') return null;
  const style = recovery ? banner : screen;
  const unrecorded = state.status === 'STOP_REQUEST_UNRECORDED';

  return (
    <div className={style.backdrop} role="alert" aria-live="assertive" data-testid="safety-stop-overlay">
      <div className={style.panel}>
        <div className={style.stop}>STOP</div>
        <div className={style.unload}>UNLOAD</div>
        <div className={style.instruction}>Do not fire. Await Range Officer instructions.</div>
        {unrecorded && (
          <div className={style.unrecorded}>
            Stop request unrecorded. Equipment status is unknown. Follow the venue emergency procedure.
          </div>
        )}
        {state.reason && <div className={style.reason}>{state.reason}</div>}
        <div className={style.reference}>
          {unrecorded ? 'Request' : 'Safety stop'} {state.safetyStopId?.slice(0, 8)}
        </div>
      </div>
    </div>
  );
}
