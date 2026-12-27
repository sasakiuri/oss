// SPDX-License-Identifier: MIT
import { RangeClockDisplay } from './RangeClockDisplay';
import { useSpectatorClockDisplay } from './useSpectatorClockDisplay';

export function SpectatorClockDisplay({ runId }: { runId: string }) {
  const clock = useSpectatorClockDisplay(runId);
  return <RangeClockDisplay compact clock={clock} />;
}
