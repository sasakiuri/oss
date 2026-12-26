// SPDX-License-Identifier: Apache-2.0
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { DEVICE_DEFINITIONS, type TargetAdapterId } from '@/shared/target/targetDevices';

import { BPT216Adapter } from './adapters/BPT216Adapter';
import { DisagAdapter } from './adapters/DisagAdapter';
import type { ITargetAdapter } from './adapters/ITargetAdapter';
import { MT201Adapter } from './adapters/MT201Adapter';

export const targetModule = defineModule({
  name: 'target',
  deps: ['adapterRegistry'],
  register({ adapterRegistry }) {
    // One instance per adapter, shared by every device that names it.
    const adapters: Record<TargetAdapterId, ITargetAdapter> = {
      MT201: new MT201Adapter(),
      BPT216: new BPT216Adapter(),
      DISAG_RED_DOT: new DisagAdapter(),
    };

    // A profile saved without a device ID names only its manufacturer. Kohto
    // ones are MT-201 records; DISAG ones reach the RedDot protocol, which
    // rejects them for lack of a RedDot device ID.
    adapterRegistry.registerAdapter('DISAG', adapters.DISAG_RED_DOT);
    adapterRegistry.registerAdapter('KOHTO', adapters.MT201);

    // Register by device ID and alias as each definition declares.
    for (const definition of DEVICE_DEFINITIONS) {
      if (!definition.adapter) continue;
      for (const deviceId of [definition.id, ...(definition.aliases ?? [])]) {
        adapterRegistry.registerDeviceAdapter(deviceId, adapters[definition.adapter]);
      }
    }
  },
});
