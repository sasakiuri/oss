// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { canonicalJson } from '@sasakiuri/saika-rules';

import type { CompetitionSessionLink } from '@/main/modules/competition/domain/ICompetitionRepository';

/** Choose sessions in capture order. Only the generation prefix sorts reset markers by session ID. */
export function vistaSessionWindow(
  links: readonly CompetitionSessionLink[],
  sessionEpochs: readonly (string | null)[],
) {
  const resetStartIndex = sessionEpochs.reduce((last, epoch, index) => (epoch === null ? last : index), -1);
  // A reset starts a new display subject. Earlier stage sessions belong to
  // the saved subject, including their sightings during a later sighting window.
  const historyLinks = links.slice(Math.max(0, resetStartIndex));
  const resetMarkers = links
    .map((link, index) => [link.sessionId, sessionEpochs[index]] as const)
    .filter(([, epoch]) => epoch !== null)
    .sort(([left], [right]) => left.localeCompare(right));
  // New stages without a reset keep the existing generation prefix and archive format.
  const epochPrefix = resetMarkers.length
    ? `reset:${createHash('sha256').update(canonicalJson(resetMarkers)).digest('base64url')}:`
    : null;
  return {
    historyLinks,
    epochPrefix,
    includesStart: resetStartIndex >= 0 || historyLinks.some((link) => link.stage === 0),
  };
}
