import { useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { mqttService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
// A schema value: imported from its file so the renderer bundle does not include every contract.
import { ClockQualitySettingsSchema, type ClockQualitySettingsDto } from '@/shared/ipc/contracts/mqtt.contract';

/**
 * Owns the clock quality settings: the draft, read when the panel mounts, and the save command, which checks the
 * tolerances first and reports a saved policy as the message.
 */
export function useClockQualitySettings() {
  const [settings, setSettings] = useState<ClockQualitySettingsDto | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    void mqttService
      .getClockQualitySettings()
      .then((response) => {
        if (disposed) return;
        if (response.success) setSettings(response.data);
        else setError(response.error.message);
      })
      .catch((caught: unknown) => {
        if (!disposed) setError(String(caught));
      });
    return () => {
      disposed = true;
    };
  }, []);

  const save = async () => {
    const parsed = ClockQualitySettingsSchema.safeParse(settings);
    if (!parsed.success) {
      setError('Enter positive whole numbers for clock tolerances.');
      return;
    }
    await run(async () => {
      setMessage(null);
      const response = await mqttService.setClockQualitySettings(parsed.data);
      setSettings(unwrap(response));
      setMessage('Clock policy saved. Probe the Lanes again before timed commands in Required mode.');
    });
  };

  return { settings, setSettings, busy, error, message, save };
}
