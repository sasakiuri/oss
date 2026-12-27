// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { EstComplaintSignalPayloadSchema } from '../src/EstComplaintSignal';
import { QualificationMalfunctionSignalPayloadSchema } from '../src/QualificationMalfunctionSignal';

const publishedAt = '2026-09-04T00:00:01.000Z';
const laneId = '11111111-1111-4111-8111-111111111111';
const signalId = '22222222-2222-4222-8222-222222222222';
const context = {
  competitionId: '33333333-3333-4333-8333-333333333333',
  sessionId: '44444444-4444-4444-8444-444444444444',
  participantId: 'athlete',
  participantName: 'Athlete',
  startNumber: null,
  phase: 'MATCH',
  stageIndex: 1,
  seriesIndex: 2,
  seriesShotLimit: 5,
  recordedShots: 3,
  timedTargetProgramId: null,
  exposureIndex: null,
};

describe.each([
  {
    signal: 'EST complaint',
    schema: EstComplaintSignalPayloadSchema,
    observation: { issue: 'SHOT_VALUE', context: { ...context, lastShot: null } },
    empty: { issue: null, context: null },
    activeError: 'An active signal requires identity, issue, context and time',
  },
  {
    signal: 'Qualification malfunction',
    schema: QualificationMalfunctionSignalPayloadSchema,
    observation: { context },
    empty: { context: null },
    activeError: 'An active signal requires identity, context and time',
  },
])('$signal history', ({ schema, observation, empty, activeError }) => {
  const cleared = {
    schemaVersion: 1,
    laneId,
    status: 'CLEARED',
    signalId,
    ...observation,
    message: null,
    signalledAt: publishedAt,
    clearedAt: publishedAt,
    clearedBy: 'Jury',
    publishedAt,
  };

  it('keeps a cleared history with the original observation', () => {
    expect(schema.parse(cleared)).toEqual(cleared);
  });

  it('reports incomplete active data before unexpected clearance data', () => {
    const result = schema.safeParse({ ...cleared, status: 'ACTIVE', ...empty });
    expect(result.error?.issues).toEqual([
      { code: 'custom', path: [], message: activeError },
      { code: 'custom', path: [], message: 'An active signal cannot contain clearance data' },
    ]);
  });

  it.each(['context', 'signalledAt', 'clearedAt', 'clearedBy'])('requires %s in a cleared history', (field) => {
    const result = schema.safeParse({ ...cleared, [field]: null });
    expect(result.error?.issues).toEqual([
      { code: 'custom', path: [], message: 'A cleared signal history is incomplete' },
    ]);
  });

  it('distinguishes an empty retained message from nonempty history without a signal', () => {
    const initial = {
      ...cleared,
      signalId: null,
      ...empty,
      message: '',
      signalledAt: null,
      clearedAt: null,
      clearedBy: null,
    };
    expect(schema.parse(initial)).toEqual(initial);
    const result = schema.safeParse({ ...initial, message: 'retained' });
    expect(result.error?.issues).toEqual([
      { code: 'custom', path: [], message: 'An empty cleared state cannot contain signal history' },
    ]);
  });

  it('keeps context diagnostics under the nested fields', () => {
    const result = schema.safeParse({
      ...cleared,
      context: { ...observation.context, recordedShots: 6, exposureIndex: 2 },
    });
    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['context', 'recordedShots'],
      ['context', 'exposureIndex'],
    ]);
  });
});

it('requires an issue on an EST history and strips that field from a malfunction', () => {
  const history = {
    schemaVersion: 1,
    laneId,
    status: 'CLEARED',
    signalId,
    issue: null,
    context: { ...context, lastShot: null },
    message: null,
    signalledAt: publishedAt,
    clearedAt: publishedAt,
    clearedBy: 'Jury',
    publishedAt,
  };
  expect(EstComplaintSignalPayloadSchema.safeParse(history).error?.issues).toEqual([
    { code: 'custom', path: [], message: 'A cleared signal history is incomplete' },
  ]);
  expect(QualificationMalfunctionSignalPayloadSchema.parse({ ...history, issue: 'OTHER' })).not.toHaveProperty('issue');
});
