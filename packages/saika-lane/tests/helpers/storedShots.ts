// SPDX-License-Identifier: Apache-2.0
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';

/** A sighting shot with every optional field set, for pinning stored shot formats. */
export function shotWithEveryField(): Shot {
  return Shot.reconstruct({
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    impactPoint: new ImpactPoint(1.25, -0.5),
    score: new Score(104),
    mode: Mode.sighting(),
    timestamp: new Date('2026-12-17T01:00:01.000Z'),
    shotNumber: 1,
    seriesNumber: 0,
    innerTen: true,
    deviceScore: new Score(103),
    calculatedScore: new Score(105),
    receivedAt: new Date('2026-12-17T01:00:01.020Z'),
    sourceObservationId: 'bbbbbbbb-0000-4000-8000-000000000001',
    targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
    scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    competitionContext: { competitionId: 'competition-1', stageIndex: 0, seriesIndex: 2, athleteModeObserved: true },
  });
}

/** A missed match shot with no optional field set. */
export function shotWithoutOptionalFields(): Shot {
  return Shot.reconstruct({
    id: 'aaaaaaaa-0000-4000-8000-000000000002',
    impactPoint: null,
    score: new Score(0),
    mode: Mode.match(),
    timestamp: new Date('2026-12-17T01:00:02.000Z'),
    shotNumber: 2,
    seriesNumber: 1,
    innerTen: false,
  });
}

/** A match shot whose device reported zero and whose context has no observed mode. */
export function shotWithZeroDeviceScore(): Shot {
  return Shot.reconstruct({
    id: 'aaaaaaaa-0000-4000-8000-000000000003',
    impactPoint: new ImpactPoint(0, 0),
    score: new Score(98),
    mode: Mode.match(),
    timestamp: new Date('2026-12-17T01:00:03.000Z'),
    shotNumber: 3,
    seriesNumber: 1,
    innerTen: false,
    deviceScore: new Score(0),
    calculatedScore: new Score(98),
    receivedAt: new Date('2026-12-17T01:00:03.000Z'),
    competitionContext: { competitionId: 'competition-1', stageIndex: 1, seriesIndex: 0 },
  });
}
