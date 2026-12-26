// SPDX-License-Identifier: Apache-2.0
import { useMemo } from 'react';

import type { SelectOption } from '@/renderer/presentation/components/common/Select';
import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { connectionService } from '@/renderer/services/connectionService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { PortInfo } from '@/shared/ipc/contracts';

const NO_PORTS: PortInfo[] = [];

/** Lists USB ports on mount and on refresh; only the newest list is kept, and a failed one lists no port. */
export function usePortList() {
  const list = useLoadedValue(async () => (await connectionService.listPorts()).ports, []);
  const ports = list.error ? NO_PORTS : (list.value ?? NO_PORTS);
  const portError = list.error ? errorMessage(list.error, 'Failed to fetch port list') : null;

  const portOptions = useMemo<SelectOption[]>(
    () =>
      ports.map((port) => ({
        value: port.path,
        label: port.manufacturer ? `${port.path} (${port.manufacturer})` : port.path,
      })),
    [ports],
  );

  return { ports, portOptions, isLoadingPorts: list.loading, portError, refreshPorts: list.reload };
}
