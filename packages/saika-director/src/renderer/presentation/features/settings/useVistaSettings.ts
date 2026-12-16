// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { vistaService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { VistaSettingsDto } from '@/shared/ipc/contracts';

/**
 * Owns the Vista sharing settings: the draft with the sharing state, read when the panel mounts, and the apply
 * command, which answers with the new state.
 */
export function useVistaSettings() {
  const [settings, setSettings] = useState<VistaSettingsDto | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  useEffect(() => {
    let disposed = false;
    void vistaService
      .getSettings()
      .then((response) => {
        const loaded = unwrap(response);
        if (!disposed) setSettings(loaded);
      })
      .catch((caught: unknown) => {
        if (!disposed) setError(errorMessage(caught));
      });
    return () => {
      disposed = true;
    };
  }, []);
  const save = async () => {
    if (!settings) return;
    await run(async () => {
      const response = await vistaService.setSettings({ enabled: settings.enabled, port: settings.port });
      setSettings(unwrap(response));
    });
  };
  return { settings, setSettings, busy, error, save };
}
