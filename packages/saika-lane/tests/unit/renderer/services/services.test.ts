// SPDX-License-Identifier: Apache-2.0
/**
 * Each service is createLaneService over one `window.electronAPI` namespace (createServiceMethod.test.ts covers the
 * response handling); this pins that each one has a method for every procedure of its contract and forwards to the
 * bridge method of the same name.
 */
import { describe, expect, it, type Mock } from 'vitest';

import { competitionService } from '@/renderer/services/competitionService';
import { connectionService } from '@/renderer/services/connectionService';
import { mqttService } from '@/renderer/services/mqttService';
import { reportService } from '@/renderer/services/reportService';
import { sessionService } from '@/renderer/services/sessionService';
import { settingsService } from '@/renderer/services/settingsService';
import { startupService } from '@/renderer/services/startupService';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import { updateService } from '@/renderer/services/updateService';
import { vistaService } from '@/renderer/services/vistaService';
import { windowService } from '@/renderer/services/windowService';
import { laneBridgeContracts } from '@/shared/ipc/laneBridgeContracts';

import { installMockElectronAPI } from '../../../helpers/mockElectronAPI';

type Namespace = keyof typeof laneBridgeContracts;
type ServiceMethod = (...args: unknown[]) => Promise<unknown>;

const services = {
  startup: startupService,
  session: sessionService,
  usb: connectionService,
  competition: competitionService,
  settings: settingsService,
  report: reportService,
  window: windowService,
  mqtt: mqttService,
  timedTarget: timedTargetService,
  vista: vistaService,
  updates: updateService,
} satisfies Record<Namespace, object>;

const cases = Object.entries(services).flatMap(([namespace, service]) =>
  Object.entries(service).map(([method, call]) => [namespace as Namespace, method, call as ServiceMethod] as const),
);

describe('renderer services', () => {
  it.each(Object.keys(services) as Namespace[])('the %s service has one method per contract procedure', (namespace) => {
    expect(Object.keys(services[namespace]).sort()).toEqual(
      Object.keys(laneBridgeContracts[namespace].procedures).sort(),
    );
  });

  it.each(cases)(
    '%s.%s forwards its arguments to the bridge and returns the response data',
    async (namespace, method, call) => {
      const api = installMockElectronAPI();
      // This forwarding probe deliberately uses one arbitrary request and response for every method.
      const bridgeMethod = (api[namespace] as unknown as Record<string, Mock>)[method]!;
      const input = { probe: true };
      const data = { result: true };
      bridgeMethod.mockResolvedValue({ success: true, data });

      await expect(call(input)).resolves.toBe(data);
      expect(bridgeMethod).toHaveBeenCalledExactlyOnceWith(input);
    },
  );
});
