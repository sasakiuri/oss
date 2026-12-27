// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  COMPETITION_ID,
  LANE_ID,
  SECOND_COMPETITION_ID,
  SECOND_LANE_ID,
  acknowledgeCompetitionCommand,
  acknowledgeLaneCommand,
  competitionCommandTopic,
  createCompetition,
  createService,
  laneCommandTopic,
  waitForPublication,
} from '../../../../../helpers/mqtt/directorMqttFixtures';

const stateTopic = `saika/competition/${COMPETITION_ID}/state`;
const sighting = { competitionId: COMPETITION_ID, durationSeconds: 60 };

async function setup() {
  const transport = new FakeMqttTransport();
  const service = createService(transport);
  await service.connect('mqtt://localhost:1883');
  return { transport, service };
}

async function completedCompetition() {
  const { transport, service } = await setup();
  const created = await createCompetition(service);
  const completed = {
    ...created,
    phase: 'MATCH_COMPLETE',
    finishedAt: created.publishedAt,
    cleanupPreparedAt: created.publishedAt,
  };
  transport.emitMessage(stateTopic, completed);
  return { transport, service, completed };
}

function holdPublication(transport: FakeMqttTransport, target = stateTopic) {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = vi.fn((topic: string) => (topic === target ? waiting : null));
  transport.publishBarrierForTopic = held;
  return { release, entered: () => vi.waitFor(() => expect(held).toHaveBeenCalledWith(target), { interval: 1 }) };
}

describe('DirectorMqttService retained competition state', () => {
  it.each(['a millisecond', 'a fraction of a millisecond'])('ignores membership older by %s', async (gap) => {
    const { transport, service } = await setup();
    const created = await createCompetition(service);
    const publishedAt =
      gap === 'a millisecond'
        ? new Date(Date.parse(created.publishedAt) + 1).toISOString()
        : created.publishedAt.replace('Z', '0001Z');
    const current = { ...created, laneIds: [SECOND_LANE_ID], publishedAt };
    transport.emitMessage(stateTopic, current);
    transport.emitMessage(stateTopic, created);

    expect(service.getCompetition(COMPETITION_ID)).toEqual(current);
    expect(service.getSnapshot().competitions).toEqual([current]);
    await service.disconnect();
  });

  it('resolves equivalent timestamps on two retained competitions by the same ID order as Lane ownership', async () => {
    const { transport, service } = await setup();
    const first = await createCompetition(service);
    const second = {
      ...first,
      competitionId: SECOND_COMPETITION_ID,
      publishedAt: first.publishedAt.replace('Z', '0000Z'),
    };
    transport.emitMessage(`saika/competition/${SECOND_COMPETITION_ID}/state`, second);
    expect(service.getSnapshot()).toMatchObject({
      activeCompetitionId: COMPETITION_ID,
      competitions: [first, second],
    });
    await service.disconnect();
  });

  it('does not backdate local timer updates when the Director clock has moved backwards', async () => {
    const { transport, service } = await setup();
    const created = await createCompetition(service);
    const publishedAt = new Date(Date.parse(created.publishedAt) + 60_000).toISOString();
    transport.emitMessage(stateTopic, { ...created, publishedAt });

    const starting = service.startSighting(sighting);
    const { command } = await waitForPublication(transport, competitionCommandTopic('start-sighting'));
    const intent = service.getCompetition(COMPETITION_ID)!;
    acknowledgeCompetitionCommand(transport, 'start-sighting', command.commandId);
    await expect(starting).resolves.toMatchObject({ success: true });
    expect(intent.publishedAt).toBe(publishedAt);
    expect(service.getCompetition(COMPETITION_ID)).toMatchObject({ phase: 'SIGHTING', publishedAt });
    await service.disconnect();
  });

  it('keeps the latest competition active, first in the list and in control of its Lane within a millisecond', async () => {
    const { transport, service } = await setup();
    const first = await createCompetition(service);
    const second = {
      ...first,
      competitionId: SECOND_COMPETITION_ID,
      publishedAt: first.publishedAt.replace('Z', '1Z'),
    };
    transport.emitMessage(`saika/competition/${SECOND_COMPETITION_ID}/state`, second);
    transport.emitMessage(`saika/competition/${SECOND_COMPETITION_ID}/lane/${LANE_ID}/assignment`, {
      competitionId: SECOND_COMPETITION_ID,
      laneId: LANE_ID,
      athlete: { startNumber: 3, id: 'entrant', name: 'Current athlete' },
      assignedAt: second.publishedAt,
      publishedAt: second.publishedAt,
    });
    transport.emitMessage(stateTopic, first);

    expect(service.getSnapshot()).toMatchObject({
      activeCompetitionId: SECOND_COMPETITION_ID,
      competitions: [second, first],
      lanes: [{ assignment: { athlete: { id: 'entrant' } } }],
    });
    await service.disconnect();
  });

  it('does not release a changed membership after the data-clear check, and retries with the new Lanes', async () => {
    const { transport, service, completed } = await completedCompetition();
    const beforeDataClear = () => transport.emitMessage(stateTopic, { ...completed, laneIds: [SECOND_LANE_ID] });
    const leave = laneCommandTopic(LANE_ID, 'leave-competition');
    transport.publishErrorForTopic = (topic) => (topic === leave ? new Error('A stale leave was sent') : null);
    await expect(service.finishCompetition({ competitionId: COMPETITION_ID, beforeDataClear })).rejects.toThrow(
      /competition state changed/i,
    );
    transport.publishErrorForTopic = null;
    const retry = service.finishCompetition({ competitionId: COMPETITION_ID });
    const { command } = await waitForPublication(transport, laneCommandTopic(SECOND_LANE_ID, 'leave-competition'));
    acknowledgeLaneCommand(transport, SECOND_LANE_ID, 'leave-competition', command.commandId);
    await expect(retry).resolves.toMatchObject({ success: true });
    expect(transport.publications.map(({ topic }) => topic)).not.toContain(leave);
    await service.disconnect();
  });

  it.each(['leave', 'lane topics', 'competition state'] as const)(
    'keeps a replacement observed during cleanup of %s',
    async (stage) => {
      const { transport, service, completed } = await completedCompetition();
      const scoreTopic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`;
      const hold =
        stage === 'leave' ? null : holdPublication(transport, stage === 'lane topics' ? scoreTopic : stateTopic);
      const finishing = service.finishCompetition({ competitionId: COMPETITION_ID });
      const { command } = await waitForPublication(transport, laneCommandTopic(LANE_ID, 'leave-competition'));
      const acknowledge = () => acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', command.commandId);
      if (hold) {
        acknowledge();
        await hold.entered();
      }
      transport.emitMessage(stateTopic, { ...completed, laneIds: [SECOND_LANE_ID] });
      if (hold) hold.release();
      else acknowledge();
      await expect(finishing).rejects.toThrow(/competition state changed/i);
      expect(service.getCompetition(COMPETITION_ID)?.laneIds).toEqual([SECOND_LANE_ID]);
      const cleared = transport.publications.filter(({ payload }) => payload === '').map(({ topic }) => topic);
      expect(cleared.includes(scoreTopic)).toBe(stage !== 'leave');
      expect(cleared.includes(stateTopic)).toBe(stage === 'competition state');
      await service.disconnect();
    },
  );

  it('does not forget identical state restored on another connection while the final deletion is pending', async () => {
    const { transport, service, completed } = await completedCompetition();
    const hold = holdPublication(transport);
    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID });
    const { command } = await waitForPublication(transport, laneCommandTopic(LANE_ID, 'leave-competition'));
    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', command.commandId);
    await hold.entered();
    transport.emitDisconnected();
    transport.emitConnected();
    await vi.waitFor(() => expect(service.getSnapshot().connected).toBe(true), { interval: 1 });
    transport.emitMessage(stateTopic, completed);
    hold.release();
    await expect(finishing).rejects.toThrow(/session changed/i);
    expect(service.getCompetition(COMPETITION_ID)).toMatchObject(completed);
    await service.disconnect();
  });

  it('accepts a retained deletion echoed before the final cleanup acknowledgement', async () => {
    const { transport, service } = await completedCompetition();
    const hold = holdPublication(transport);
    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID });
    const { command } = await waitForPublication(transport, laneCommandTopic(LANE_ID, 'leave-competition'));
    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', command.commandId);
    await hold.entered();
    transport.emitRawMessage(stateTopic, Buffer.alloc(0));
    hold.release();
    await expect(finishing).resolves.toMatchObject({ success: true });
    expect(service.getCompetition(COMPETITION_ID)).toBeUndefined();
    await service.disconnect();
  });

  it('accepts its own state echo even when it arrives before the publication acknowledgement', async () => {
    const { transport, service } = await setup();
    const publish = transport.publish.bind(transport);
    vi.spyOn(transport, 'publish').mockImplementation(async (topic, payload, options) => {
      if (topic === stateTopic) transport.emitRawMessage(topic, Buffer.from(payload));
      await publish(topic, payload, options);
    });
    const created = await createCompetition(service);
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: COMPETITION_ID, competitions: [created] });
    await service.disconnect();
  });

  it('does not activate a creation acknowledged after the connection dropped', async () => {
    const { transport, service } = await setup();
    const hold = holdPublication(transport);
    const creating = createCompetition(service);
    await hold.entered();
    transport.emitDisconnected();
    hold.release();
    await expect(creating).rejects.toThrow('MQTT client is not connected');
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
    await service.disconnect();
  });

  it('does not activate a creation acknowledged in a different broker session', async () => {
    const { transport, service } = await setup();
    const hold = holdPublication(transport);
    const creating = createCompetition(service);
    await hold.entered();
    transport.emitDisconnected();
    transport.emitConnected();
    await vi.waitFor(() => expect(service.getSnapshot().connected).toBe(true), { interval: 1 });
    hold.release();
    await expect(creating).rejects.toThrow(/session changed/i);
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
    await service.disconnect();
  });

  it('does not send a start if the competition was cleared while retaining its timer', async () => {
    const { transport, service } = await setup();
    await createCompetition(service);
    const hold = holdPublication(transport);
    const starting = service.startSighting(sighting);
    await hold.entered();
    transport.emitRawMessage(stateTopic, Buffer.alloc(0));
    hold.release();
    await expect(starting).rejects.toThrow(/competition state changed/i);
    expect(service.getCompetition(COMPETITION_ID)).toBeUndefined();
    expect(transport.publications.map(({ topic }) => topic)).not.toContain(competitionCommandTopic('start-sighting'));
    await service.disconnect();
  });

  it.each(['cleared', 'replaced'] as const)(
    'keeps a competition %s while the Lane acknowledges a start',
    async (change) => {
      const { transport, service } = await setup();
      await createCompetition(service);
      const starting = service.startSighting(sighting);
      const { command } = await waitForPublication(transport, competitionCommandTopic('start-sighting'));
      const pending = service.getCompetition(COMPETITION_ID)!;
      // The broker may deliver different membership with exactly the same publication timestamp.
      if (change === 'cleared') transport.emitRawMessage(stateTopic, Buffer.alloc(0));
      else transport.emitMessage(stateTopic, { ...pending, laneIds: [SECOND_LANE_ID] });
      const current = service.getCompetition(COMPETITION_ID);
      acknowledgeCompetitionCommand(transport, 'start-sighting', command.commandId);
      await expect(starting).rejects.toThrow(/competition state changed/i);
      expect(service.getCompetition(COMPETITION_ID)).toEqual(current);
      expect(transport.publications.filter(({ topic }) => topic === stateTopic)).toHaveLength(2);
      await service.disconnect();
    },
  );

  it('accepts the broker echo of its own timer intent before a Lane acknowledgement', async () => {
    const { transport, service } = await setup();
    await createCompetition(service);
    const starting = service.startSighting(sighting);
    const { command } = await waitForPublication(transport, competitionCommandTopic('start-sighting'));
    const intent = transport.publications.filter(({ topic }) => topic === stateTopic).at(-1)!;
    transport.emitRawMessage(stateTopic, Buffer.from(intent.payload));
    acknowledgeCompetitionCommand(transport, 'start-sighting', command.commandId);
    await expect(starting).resolves.toMatchObject({ success: true });
    expect(service.getCompetition(COMPETITION_ID)).toMatchObject({ phase: 'SIGHTING' });
    await service.disconnect();
  });
});
