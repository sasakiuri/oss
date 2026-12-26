// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';

import { useMqttStore } from '@/renderer/presentation/stores/mqttStore';

describe('mqttStore', () => {
  beforeEach(() => {
    useMqttStore.setState({ status: 'disconnected', error: null, revision: 0 });
  });

  it('starts disconnected without an error', () => {
    expect(useMqttStore.getState()).toMatchObject({ status: 'disconnected', error: null });
  });

  it('applies a status with its error and counts every applied status', () => {
    const before = useMqttStore.getState();
    useMqttStore.getState().applyStatus({ status: 'disconnected', error: 'Broker refused the connection' });
    expect(useMqttStore.getState()).toMatchObject({
      status: 'disconnected',
      error: 'Broker refused the connection',
      revision: 1,
    });
    useMqttStore.getState().applyStatus({ status: 'connected' });
    expect(useMqttStore.getState()).toMatchObject({ status: 'connected', error: null, revision: 2 });
    expect(before).toMatchObject({ status: 'disconnected', error: null, revision: 0 });
  });
});
