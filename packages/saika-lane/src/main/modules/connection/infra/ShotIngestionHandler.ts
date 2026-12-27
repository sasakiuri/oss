// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import { receivedObservation } from '@/main/modules/connection/application/ShotObservationJournal';
import { ShotRoutingService, type ShotRoutingDeps } from '@/main/modules/connection/application/ShotRoutingService';
import type { ShotData } from '@/main/modules/connection/domain/ShotData';

/** Feeds shots decoded from the target port to shot routing in receipt order. */
export function createShotIngestionHandler(deps: ShotRoutingDeps): (shotData: ShotData) => Promise<void> {
  const routing = new ShotRoutingService(deps);
  // A protocol session can emit multiple complete frames from one serial chunk.
  // Keep repository read-modify-write operations in receipt order so concurrent
  // callbacks cannot reconstruct the same session state and reuse a shot number.
  const receipts = new SerialQueue();
  return async (shotData) => {
    // Capture the frame and its receipt time before another shot's writes can delay routing.
    const observation = receivedObservation(shotData);
    await receipts.run(() => routing.route(observation));
  };
}
