// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';
import { canonicalJson } from '@sasakiuri/saika-rules';

import type { CompetitionSessionLink } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { CompetitionShootOffWindow } from '@/main/modules/competition-shoot-off';
import type { Session } from '@/main/modules/session/domain/Session';

export interface LaneVistaShotContext {
  stage: number;
  series: number;
}

export interface VistaSessionHistory {
  session: Session;
  stage: number;
  shotContexts: ReadonlyMap<string, LaneVistaShotContext>;
  shootOffSeries: ReadonlyMap<string, number>;
}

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

type SavedShot = Pick<VistaParticipant['shots'][number], 'id' | 'stage' | 'series' | 'mode'>;

/**
 * Build fallback positions once per capture. A saved shoot-off remains in its original round
 * after another window opens. Recorded observations and the outbox take precedence for this session.
 */
export function createVistaShotHistory(
  previous: readonly SavedShot[],
  shootOff: Pick<CompetitionShootOffWindow, 'recordedShotIds' | 'iteration'> | null,
) {
  const positions = new Map<string, LaneVistaShotContext>();
  const rounds = new Map<string, number>();
  if (shootOff) {
    for (const id of shootOff.recordedShotIds ?? []) rounds.set(id, shootOff.iteration - 1);
  }
  for (const shot of previous) {
    if (shot.stage !== null && shot.series !== null) positions.set(shot.id, { stage: shot.stage, series: shot.series });
    if (shot.mode === 'shoot-off' && shot.series !== null) rounds.set(shot.id, shot.series);
  }

  return (
    shotIds: readonly string[],
    observed: ReadonlyMap<string, LaneVistaShotContext>,
    iterations: ReadonlyMap<string, number>,
  ) => {
    const shotContexts = new Map<string, LaneVistaShotContext>();
    const shootOffSeries = new Map<string, number>();
    for (const id of shotIds) {
      const context = observed.get(id) ?? positions.get(id);
      if (context) shotContexts.set(id, context);
      const iteration = iterations.get(id);
      const series = iteration === undefined ? rounds.get(id) : iteration - 1;
      if (series !== undefined) shootOffSeries.set(id, series);
    }
    return { shotContexts, shootOffSeries };
  };
}
