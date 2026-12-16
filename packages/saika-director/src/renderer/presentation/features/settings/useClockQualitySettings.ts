import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mqttService } from '@/renderer/services';
import { ServiceError, unwrap } from '@/renderer/services/serviceError';
// A schema value: imported from its file so the renderer bundle does not include every contract.
import { ClockQualitySettingsSchema, type ClockQualitySettingsDto } from '@/shared/ipc/contracts/mqtt.contract';

/**
 * Owns the clock quality settings: the draft, read when the panel mounts, and the save command, which checks the
 * tolerances first and reports a saved policy as the message.
 */
export function useClockQualitySettings() {
  const { busy, error, setError, run } = useAsyncAction();
  const [message, setMessage] = useState<string | null>(null);
  const query = useScopedQuery<ClockQualitySettingsDto>('installation', {
    fetch: async () => unwrap(await mqttService.getClockQualitySettings()),
    setError,
    // A failed response shows its message; a rejected request shows as text, `Error: …` for an error.
    describeFailure: (caught) => (caught instanceof ServiceError ? caught.message : String(caught)),
  });
  const settings = query.data;

  const save = async () => {
    const parsed = ClockQualitySettingsSchema.safeParse(settings);
    if (!parsed.success) {
      setError('Enter positive whole numbers for clock tolerances.');
      return;
    }
    await run(async () => {
      setMessage(null);
      const response = await mqttService.setClockQualitySettings(parsed.data);
      query.set(unwrap(response));
      setMessage('Clock policy saved. Probe the Lanes again before timed commands in Required mode.');
    });
  };

  return { settings, setSettings: query.set, busy, error, message, save };
}
