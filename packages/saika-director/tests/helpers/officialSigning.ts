// SPDX-License-Identifier: Apache-2.0
import { OfficialSigningPolicy } from '@/main/modules/official-signing';

/** A signing policy without operator accounts or required sign-in: officials sign by name (MANUAL). */
export function manualSigning() {
  return new OfficialSigningPolicy({
    currentActor: () => null,
    authenticationRequired: () => false,
    findActiveAccount: () => null,
  });
}
