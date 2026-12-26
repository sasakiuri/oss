// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { eventsContract, mqttContract } from '@/shared/ipc/contracts';
import { DirectorMembershipDtoSchema } from '@/shared/ipc/contracts/mqtt.contract';

describe('Director membership contract', () => {
  it.each([null, 'competition-1'])('accepts membership %s in the query and event', (competitionId) => {
    const membership = { competitionId, revision: 1 };
    expect(
      mqttContract.procedures.getDirectorMembership.output.safeParse({ success: true, data: membership }).success,
    ).toBe(true);
    expect(eventsContract.events.directorMembershipChanged.schema.parse(membership)).toEqual(membership);
  });

  it.each([
    { competitionId: '', revision: 0 },
    { competitionId: null, revision: -1 },
    { competitionId: null, revision: 0.5 },
    { revision: 0 },
  ])('rejects invalid membership %j', (membership) => {
    expect(DirectorMembershipDtoSchema.safeParse(membership).success).toBe(false);
  });
});

describe('incident reports', () => {
  it.each([
    ['requestRangeOfficer', { category: 'SAFETY' }],
    ['declareQualificationMalfunction', {}],
    ['declareEstComplaint', { issue: 'SHOT_VALUE' }],
  ] as const)('limits %s messages after trimming', (command, fields) => {
    const { input } = mqttContract.procedures[command];
    const message = 'w'.repeat(500);
    expect(input.parse(fields)).toEqual(fields);
    expect(input.parse({ ...fields, message: ` ${message} ` })).toEqual({ ...fields, message });
    expect(input.safeParse({ ...fields, message: message + 'w' }).success).toBe(false);
  });
  it('requires a specific reason for a new request or complaint', () => {
    expect(mqttContract.procedures.requestRangeOfficer.input.safeParse({ category: null }).success).toBe(false);
    expect(mqttContract.procedures.declareEstComplaint.input.safeParse({ issue: null }).success).toBe(false);
  });
});
