// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { EstComplaintSignalPayloadSchema } from '../src/EstComplaintSignal';
import { QualificationMalfunctionSignalPayloadSchema } from '../src/QualificationMalfunctionSignal';
import { RangeOfficerRequestPayloadSchema } from '../src/RangeOfficerRequest';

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

  it('does not change the clearance order when a sender pads the fractional seconds', () => {
    const padded = '2026-09-04T00:00:01.00012340000Z';
    expect(
      schema.safeParse({ ...cleared, signalledAt: padded, clearedAt: '2026-09-04T00:00:01.0001234Z' }).success,
    ).toBe(true);
    expect(schema.safeParse({ ...cleared, signalledAt: '2026-09-04T00:00:01.001Z', clearedAt: padded }).success).toBe(
      false,
    );
  });

  it('requires a named clearance at or after the original observation', () => {
    const raised = { ...cleared, signalledAt: '2026-09-04T00:00:01.0004Z' };
    expect(schema.safeParse({ ...raised, clearedAt: '2026-09-04T00:00:01.000399Z' }).success).toBe(false);
    expect(schema.safeParse({ ...raised, clearedAt: '2026-09-04T00:00:01.000400Z' }).success).toBe(true);
    expect(schema.safeParse({ ...cleared, clearedBy: '  ' }).success).toBe(false);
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

describe('Range Officer request history', () => {
  const schema = RangeOfficerRequestPayloadSchema;
  const active = {
    schemaVersion: 1,
    laneId,
    status: 'ACTIVE',
    requestId: signalId,
    category: 'ASSISTANCE',
    message: 'Please help',
    requestedAt: '2026-09-04T00:00:00.99999Z',
    clearedAt: null,
    clearedBy: null,
    publishedAt,
  };
  const cleared = { ...active, status: 'CLEARED', clearedAt: publishedAt, clearedBy: 'Official' };
  const empty = { ...active, status: 'CLEARED', requestId: null, category: null, message: null, requestedAt: null };

  it('accepts only a complete active request without clearance data', () => {
    expect(schema.parse(active)).toEqual(active);
    for (const field of ['requestId', 'requestedAt', 'category']) {
      expect(schema.safeParse({ ...active, [field]: null }).success).toBe(false);
    }
    for (const extra of [{ clearedAt: publishedAt }, { clearedBy: 'Jury' }, { clearedBy: '' }]) {
      expect(schema.safeParse({ ...active, ...extra }).success).toBe(false);
    }
  });

  it('keeps the initial state distinct from a partially cleared request', () => {
    expect(schema.parse(empty)).toEqual(empty);
    for (const field of ['category', 'message', 'requestedAt', 'clearedAt', 'clearedBy'] as const) {
      expect(schema.safeParse({ ...empty, [field]: cleared[field] }).success).toBe(false);
    }
  });

  it('keeps a named, complete, chronologically consistent clearance even if the publishing clock moved back', () => {
    expect(schema.parse(cleared)).toEqual(cleared);
    for (const field of ['category', 'requestedAt', 'clearedAt', 'clearedBy']) {
      expect(schema.safeParse({ ...cleared, [field]: null }).success).toBe(false);
    }
    expect(schema.safeParse({ ...cleared, clearedBy: '   ' }).success).toBe(false);
    expect(schema.safeParse({ ...cleared, clearedAt: '2026-09-04T00:00:00.99998Z' }).success).toBe(false);
    expect(schema.safeParse({ ...cleared, clearedAt: '2026-09-03T23:59Z' }).success).toBe(false);
    expect(schema.safeParse({ ...cleared, clearedAt: '2026-09-04T00:00:00.999990Z' }).success).toBe(true);
    expect(schema.safeParse({ ...cleared, publishedAt: '2026-09-03T23:52:00Z' }).success).toBe(true);
  });
});
