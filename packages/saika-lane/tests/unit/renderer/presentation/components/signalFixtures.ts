// SPDX-License-Identifier: Apache-2.0
import {
  mqttContract,
  type EstComplaintSignalDto,
  type QualificationMalfunctionSignalDto,
  type RangeOfficerRequestDto,
} from '@/shared/ipc/contracts/mqtt.contract';

import { serviceData } from '../../../../helpers/serviceData';

const base = {
  schemaVersion: 1 as const,
  laneId: '11111111-1111-4111-8111-111111111111',
  message: null,
  clearedAt: null,
  clearedBy: null,
  publishedAt: '2026-09-04T00:00:00.000Z',
};

export const context = {
  competitionId: '33333333-3333-4333-8333-333333333333',
  sessionId: '44444444-4444-4444-8444-444444444444',
  participantId: 'participant-12',
  participantName: 'Test Athlete',
  startNumber: '12',
  phase: 'MATCH' as const,
  stageIndex: 1,
  seriesIndex: 2,
  seriesShotLimit: 5,
  recordedShots: 3,
  timedTargetProgramId: null,
  exposureIndex: null,
};

export const signalId = '22222222-2222-4222-8222-222222222222';

const procedures = mqttContract.procedures;

export const idleRequest = serviceData(procedures.getRangeOfficerRequest, {
  ...base,
  status: 'CLEARED',
  requestId: null,
  category: null,
  requestedAt: null,
});

export const idleMalfunction = serviceData(procedures.getQualificationMalfunctionSignal, {
  ...base,
  status: 'CLEARED',
  signalId: null,
  context: null,
  signalledAt: null,
});

export const idleComplaint = serviceData(procedures.getEstComplaintSignal, {
  ...base,
  status: 'CLEARED',
  signalId: null,
  issue: null,
  context: null,
  signalledAt: null,
});

export function request(overrides: Partial<RangeOfficerRequestDto> = {}): RangeOfficerRequestDto {
  return serviceData(procedures.requestRangeOfficer, {
    ...base,
    status: 'ACTIVE',
    requestId: signalId,
    category: 'ASSISTANCE',
    requestedAt: base.publishedAt,
    ...overrides,
  });
}

export function malfunction(
  overrides: Partial<QualificationMalfunctionSignalDto> = {},
): QualificationMalfunctionSignalDto {
  return serviceData(procedures.declareQualificationMalfunction, {
    ...base,
    status: 'ACTIVE',
    signalId,
    context,
    signalledAt: base.publishedAt,
    ...overrides,
  });
}

export function complaint(overrides: Partial<EstComplaintSignalDto> = {}): EstComplaintSignalDto {
  return serviceData(procedures.declareEstComplaint, {
    ...base,
    status: 'ACTIVE',
    signalId,
    issue: 'TARGET_FAILURE',
    context: { ...context, lastShot: null },
    signalledAt: base.publishedAt,
    ...overrides,
  });
}

export const cleared = {
  status: 'CLEARED',
  clearedAt: '2026-09-04T00:01:00.000Z',
  clearedBy: 'Lane user',
} as const;
