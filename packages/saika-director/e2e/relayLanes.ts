// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';
import { mqttTopicFilters, mqttTopics, parseMqttTopic } from '@sasakiuri/saika-protocol/topics';
import { connectAsync, type MqttClient } from 'mqtt';

/** Respond only to setup commands on the newly launched Director's own embedded broker. */
export async function withRelayLanes(page: Page, verify: (actions: string[][]) => Promise<void>) {
  const port = await page.evaluate(async () => {
    const mqtt = window.electronAPI.mqtt;
    const config = await mqtt.getBrokerConfig();
    const status = await mqtt.getBrokerStatus();
    if (
      !config.success ||
      config.data.mode !== 'embedded' ||
      !status.success ||
      !status.data.brokerRunning ||
      !status.data.clientConnected ||
      status.data.brokerPort !== config.data.port
    )
      throw new Error('The test Director must have its own active embedded broker');
    return status.data.brokerPort;
  });
  const clients: MqttClient[] = [];
  const actions: string[][] = [[], []];
  try {
    for (const [index, received] of actions.entries()) {
      const laneId = randomUUID();
      const client = await connectAsync(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0, connectTimeout: 2000 });
      clients.push(client);
      client.on('message', (topic, payload) => {
        const command = parseMqttTopic(topic);
        if (!command || !('action' in command)) return;
        received.push(command.action);
        const { commandId, athlete } = JSON.parse(payload.toString());
        const now = new Date().toISOString();
        const ack = JSON.stringify({ commandId, laneId, status: 'done', acknowledgedAt: now });
        if (command.kind === 'laneCommand' && command.action === 'join-competition') {
          client.publish(mqttTopics.laneCommandAcknowledgement(laneId, command.action), ack, { qos: 1 });
        } else if (command.kind === 'laneCompetitionCommand' && command.action === 'assign-athlete') {
          const { competitionId } = command;
          client.publish(
            mqttTopics.laneAssignment(competitionId, laneId),
            JSON.stringify({ competitionId, laneId, athlete, assignedAt: now, publishedAt: now }),
            { qos: 1, retain: true },
          );
          client.publish(mqttTopics.laneCompetitionCommandAcknowledgement(competitionId, laneId, command.action), ack, {
            qos: 1,
          });
        }
      });
      await client.subscribeAsync([
        mqttTopicFilters.laneCommands(laneId),
        mqttTopicFilters.laneCompetitionCommands('+', laneId),
        mqttTopicFilters.competitionCommands('+'),
      ]);
      await client.publishAsync(
        mqttTopics.laneHardwareState(laneId),
        JSON.stringify({
          laneId,
          laneAlias: String(index + 1),
          connection: { status: 'connected' },
          appVersion: '1',
          publishedAt: new Date().toISOString(),
        }),
        { qos: 1, retain: true },
      );
    }
    await verify(actions);
  } finally {
    await Promise.all(clients.map((client) => client.endAsync(true)));
  }
}
