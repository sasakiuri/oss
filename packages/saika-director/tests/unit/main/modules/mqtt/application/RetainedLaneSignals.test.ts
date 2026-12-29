// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { DirectorMqttState } from '@/main/modules/mqtt/application/DirectorMqttState';
import type { RangeOfficerRequestPayload } from '@sasakiuri/saika-protocol/RangeOfficerRequest';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  COMPETITION_ID,
  LANE_ID,
  SECOND_LANE_ID,
  SESSION_ID,
  createService,
  hardwareState,
} from '../../../../../helpers/mqtt/directorMqttFixtures';

const signals = [
  ['rangeOfficerRequest', 'range-officer/request'],
  ['estComplaintSignal', 'est-complaint/signal'],
  ['qualificationMalfunctionSignal', 'qualification-malfunction/signal'],
] as const;
type Signal = (typeof signals)[number][0];
const first = '77777777-7777-4777-8777-777777777777';
const next = '88888888-8888-4888-8888-888888888888';

function signal(field: Signal, id: string, status: 'ACTIVE' | 'CLEARED', laneId = LANE_ID) {
  // The Lane's wall clock moved back before the new declaration.
  const time = id === first ? '2026-09-03T10:00:00.000Z' : '2026-09-03T09:55:00.000Z';
  const base = {
    schemaVersion: 1,
    laneId,
    status,
    message: null,
    publishedAt: time,
    clearedAt: status === 'CLEARED' ? time : null,
    clearedBy: status === 'CLEARED' ? 'Official' : null,
  };
  if (field === 'rangeOfficerRequest') return { ...base, requestId: id, category: 'ASSISTANCE', requestedAt: time };
  const context = {
    competitionId: COMPETITION_ID,
    sessionId: SESSION_ID,
    participantId: 'participant',
    participantName: 'Participant',
    startNumber: null,
    phase: 'MATCH',
    stageIndex: 1,
    seriesIndex: 2,
    seriesShotLimit: 5,
    recordedShots: 3,
    timedTargetProgramId: null,
    exposureIndex: null,
  };
  const observed = { ...base, signalId: id, signalledAt: time, context };
  return field === 'estComplaintSignal'
    ? { ...observed, issue: 'OTHER', context: { ...context, lastShot: null } }
    : observed;
}

describe.each(signals)('%s retained delivery', (field, suffix) => {
  it('keeps a cleared identity closed and a newer declaration visible through duplicate delivery', async ({
    onTestFinished,
  }) => {
    const transport = new FakeMqttTransport();
    const service = createService(transport);
    onTestFinished(() => service.disconnect());
    await service.connect('mqtt://localhost:1883');
    const topic = `saika/lane/${LANE_ID}/${suffix}`;
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, hardwareState());
    const active = signal(field, first, 'ACTIVE');
    const cleared = signal(field, first, 'CLEARED');
    const fresh = signal(field, next, 'ACTIVE');
    const current = () => service.getSnapshot().lanes.find((lane) => lane.laneId === LANE_ID)?.[field];

    transport.emitMessage(topic, active);
    expect(current()).toEqual(active);
    transport.emitMessage(topic, cleared);
    transport.emitMessage(topic, active);
    expect(current()).toEqual(cleared);
    transport.emitMessage(topic, fresh);
    expect(current()).toEqual(fresh);
    for (const duplicate of [cleared, active]) {
      transport.emitMessage(topic, duplicate);
      expect(current()).toEqual(fresh);
      expect(service.getSnapshot().lanes.find((lane) => lane.laneId === LANE_ID)?.lastSeenAt).toEqual(
        fresh.publishedAt,
      );
    }
    const completed = signal(field, next, 'CLEARED');
    transport.emitMessage(topic, completed);
    expect(current()).toEqual(completed);

    const other = signal(field, first, 'ACTIVE', SECOND_LANE_ID);
    transport.emitMessage(`saika/lane/${SECOND_LANE_ID}/hardware/state`, {
      ...hardwareState(),
      laneId: SECOND_LANE_ID,
    });
    transport.emitMessage(`saika/lane/${SECOND_LANE_ID}/${suffix}`, other);
    expect(service.getSnapshot().lanes.find((lane) => lane.laneId === SECOND_LANE_ID)?.[field]).toEqual(other);
    await service.disconnect();
    await service.connect('mqtt://localhost:1884');
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, hardwareState());
    transport.emitMessage(topic, active);
    expect(current()).toEqual(active);
  });
});

function request(id: string | null): RangeOfficerRequestPayload {
  return {
    schemaVersion: 1,
    laneId: LANE_ID,
    status: id ? 'ACTIVE' : 'CLEARED',
    requestId: id,
    category: id ? 'ASSISTANCE' : null,
    message: null,
    requestedAt: id ? '2026-09-03T10:00:00.000Z' : null,
    clearedBy: null,
    clearedAt: null,
    publishedAt: '2026-09-03T10:00:00.000Z',
  };
}

describe('retained signal history', () => {
  it('does not turn a missing history during restart into a permanent cancellation', () => {
    const state = new DirectorMqttState(1000, vi.fn());
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(first) });
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(null) });
    expect(state.getLane(LANE_ID)?.rangeOfficerRequest).toEqual(request(null));
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(first) });
    expect(state.getLane(LANE_ID)?.rangeOfficerRequest).toEqual(request(first));
    const cleared = {
      ...request(first),
      status: 'CLEARED' as const,
      clearedBy: 'Official',
      clearedAt: request(first).requestedAt,
    };
    state.updateLane(LANE_ID, { rangeOfficerRequest: cleared });
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(null) });
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(first) });
    expect(state.getLane(LANE_ID)?.rangeOfficerRequest).toEqual(request(null));
    state.reset();
    state.updateLane(LANE_ID, { rangeOfficerRequest: request(first) });
    expect(state.getLane(LANE_ID)?.rangeOfficerRequest).toEqual(request(first));
  });

  it('bounds the history by the number of distinct superseded identities', () => {
    const changed = vi.fn();
    const state = new DirectorMqttState(1000, changed);
    const publish = (id: string) => state.updateLane(LANE_ID, { rangeOfficerRequest: request(id) });
    publish(first);
    publish(next);
    for (let index = 0; index < 10_000; index++) {
      publish(`aaaaaaaa-aaaa-4aaa-8aaa-${index.toString().padStart(12, '0')}`);
    }
    changed.mockClear();
    publish(next);
    expect(changed).not.toHaveBeenCalled();
    publish(first);
    expect(changed).toHaveBeenCalledOnce();
    expect(state.getLane(LANE_ID)?.rangeOfficerRequest).toEqual(request(first));
  });
});
