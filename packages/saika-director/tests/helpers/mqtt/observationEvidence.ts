// SPDX-License-Identifier: Apache-2.0
import type { ShotObservationEvidencePayload } from '@sasakiuri/saika-protocol/Shots';

export const observationEvidence: ShotObservationEvidencePayload = {
  evidenceVersion: 1,
  evidenceId: '11111111-1111-4111-8111-111111111111',
  observationId: '22222222-2222-4222-8222-222222222222',
  outcomeId: '11111111-1111-4111-8111-111111111111',
  laneId: '33333333-3333-4333-8333-333333333333',
  outcome: 'REJECTED_COMPETITION_PHASE',
  x: 1,
  y: 2,
  deviceScoreX10: 104,
  firedAt: '2026-08-31T01:00:00.000Z',
  receivedAt: '2026-08-31T01:00:00.010Z',
  reportedMode: 'MATCH',
  rawFrameHex: 'aabb',
  decidedAt: '2026-08-31T01:00:00.020Z',
  sessionId: '44444444-4444-4444-8444-444444444444',
  detail: 'phase=SERIES_COMPLETE',
  competition: {
    competitionId: '55555555-5555-4555-8555-555555555555',
    phase: 'SERIES_COMPLETE',
    stageIndex: 1,
    seriesIndex: 5,
    stageScored: true,
  },
  publishedAt: '2026-08-31T01:00:01.000Z',
};
