// SPDX-License-Identifier: Apache-2.0
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { vistaService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { VistaSettingsDto } from '@/shared/ipc/contracts';

/** Enabling sign-in can revoke access even when there was no operator to sign out. */
export function useVistaAccessKey() {
  return useOperatorSessionStore(({ actorGeneration, status }) => `${actorGeneration}:${status?.enabled ?? false}`);
}

/**
 * Owns the Vista sharing settings: the draft with the sharing state, read when the panel mounts, and the apply
 * command, which answers with the new state.
 */
export function useVistaSettings() {
  const { busy, error, setError, run } = useAsyncAction();
  const query = useScopedQuery<VistaSettingsDto>('installation', {
    fetch: async () => unwrap(await vistaService.getSettings()),
    setError,
  });
  const settings = query.data;
  const setSettings = query.set;
  const save = async () => {
    if (!settings) return;
    await run(async () => {
      const response = await vistaService.setSettings({ enabled: settings.enabled, port: settings.port });
      setSettings(unwrap(response));
    });
  };
  return { settings, setSettings, busy, error, save };
}
