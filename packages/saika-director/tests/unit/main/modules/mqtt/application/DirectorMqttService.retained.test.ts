// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  COMPETITION_ID,
  SECOND_LANE_ID,
  acknowledgeCompetitionCommand,
  competitionCommandTopic,
  createCompetition,
  createService,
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

function holdPublication(transport: FakeMqttTransport) {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = vi.fn((topic: string) => (topic === stateTopic ? waiting : null));
  transport.publishBarrierForTopic = held;
  return { release, entered: () => vi.waitFor(() => expect(held).toHaveBeenCalledWith(stateTopic), { interval: 1 }) };
}

describe('DirectorMqttService retained competition state', () => {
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
