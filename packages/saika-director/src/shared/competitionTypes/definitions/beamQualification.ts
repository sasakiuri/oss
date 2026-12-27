// SPDX-License-Identifier: Apache-2.0
import { LOCAL_BEAM_QUALIFICATIONS, type LocalBeamEvent } from '@sasakiuri/saika-rules/local-beam';

import type { CompetitionTypeDefinition } from '../CompetitionTypeDefinition';

export function beamQualification(id: LocalBeamEvent, name: string, description = name): CompetitionTypeDefinition {
  const course = LOCAL_BEAM_QUALIFICATIONS[id];
  const decimal = course.scoring === 'DECIMAL';
  return {
    id,
    name,
    laneProtocol: { discipline: course.discipline, acc: course.scoring },
    scoring: decimal ? { minScore: 0, maxScore: 109, precision: 1 } : { minScore: 0, maxScore: 100, precision: 0 },
    config: {
      name: 'Qualification',
      maxChannels: 10,
      hasRelay: true,
      stages: [
        {
          name: 'Preparation',
          type: 'preparation',
          series: [{ shots: 0 }],
          timer: { mode: 'series', durationSec: course.sightingSeconds },
        },
        {
          name: 'Match',
          type: 'match',
          series: Array.from({ length: course.seriesCount }, () => ({ shots: course.shotsPerSeries })),
          timer: { mode: 'stage', durationSec: course.matchSeconds },
        },
      ],
    },
    rankingStrategyId: 'standard',
    displayHints: { shortName: id, description },
    resultFormat: {
      totalShots: course.seriesCount * course.shotsPerSeries,
      totalSeries: course.seriesCount,
      tieBreakPolicy: decimal ? 'ISSF_DECIMAL_RIFLE' : 'ISSF_FULL_RING',
    },
    resultVerification: {
      topIndividualResults: 10,
      topTeamResults: 0,
    },
  };
}
