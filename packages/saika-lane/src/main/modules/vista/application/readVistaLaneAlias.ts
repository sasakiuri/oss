// SPDX-License-Identifier: Apache-2.0
import { VistaIdentitySchema } from '@sasakiuri/saika-protocol/Vista';

import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';

/** Vista names and labels share one text limit. */
const VISTA_TEXT_LIMIT = VistaIdentitySchema.shape.name.maxLength ?? Number.POSITIVE_INFINITY;
/** Room for the " · <event>" that subject labels append to the Lane name. */
const LABEL_SUFFIX_ALLOWANCE = 256;

/**
 * Returns the saved Lane Alias when Vista can carry it in the source name and in subject labels;
 * otherwise null, so the caller keeps the numbered Lane name.
 */
export function readVistaLaneAlias(laneIdentity: Pick<LaneIdentity, 'laneAlias'>): string | null {
  const alias = laneIdentity.laneAlias();
  return alias && alias.length + LABEL_SUFFIX_ALLOWANCE <= VISTA_TEXT_LIMIT ? alias : null;
}
