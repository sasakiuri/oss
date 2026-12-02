// SPDX-License-Identifier: MIT
import { connect } from 'mqtt';
import { VenueExchange } from './exchange.mjs';
import { topic } from './wire.mjs';

export function startVenueSync(store, connectBroker = connect) {
  const { config } = store;
  const client = connectBroker(config.broker, {
    ...config.tls,
    ...(config.broker?.startsWith('wss:') && { wsOptions: { minVersion: 'TLSv1.2', followRedirects: false } }),
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    protocolVersion: 5,
    clientId: config.self.id,
    clean: true,
    reconnectPeriod: 3_000,
    resubscribe: false,
    properties: { maximumPacketSize: 262144, receiveMaximum: 8 },
    queueQoSZero: false,
  });
  let ready = false,
    closed = false;
  const inFlight = new Map();
  const exchange = new VenueExchange(store, ({ channel, bytes }) => {
    if (!ready || !client.connected || inFlight.has(channel)) return false;
    const message = Symbol();
    inFlight.set(channel, message);
    client.publish(channel, bytes, { qos: 1, retain: false, properties: { messageExpiryInterval: 120 } }, (error) => {
      if (inFlight.get(channel) === message) inFlight.delete(channel);
      if (error && !closed) warn(error);
    });
    return true;
  });
  let lastWarning = -Infinity;
  const warn = (error, force = false) => {
    if (force || Date.now() - lastWarning > 30_000) {
      lastWarning = Date.now();
      console.error('Venue exchange:', error.message);
    }
  };
  const observe = (state) => {
    try {
      store.observeTransport(state);
    } catch (error) {
      warn(error, state === 'STOPPED');
    }
  };
  observe('CONNECTING');
  const tick = () => {
    if (ready && !closed) {
      try {
        exchange.tick();
      } catch (error) {
        warn(error);
      }
    }
  };
  client.on('connect', () => {
    const channels = [...config.peers.keys()].map((id) => topic(config.workspaceId, id, config.self.id, '+'));
    client.subscribe(channels, { qos: 1, rap: true, rh: 2 }, (error, grants) => {
      if (closed || !client.connected) return;
      if (error || grants?.length !== channels.length || grants.some((g) => g.qos !== 1)) {
        warn(new Error('Venue subscription was refused'));
        client.stream.destroy();
        return;
      }
      ready = true;
      observe('CONNECTED');
      tick();
    });
  });
  client.on('message', (channel, bytes, packet) => {
    if (ready && !closed) {
      try {
        exchange.receive(channel, bytes, packet);
      } catch (error) {
        warn(error);
      }
    }
  });
  client.on('close', () => {
    if (!closed) observe('DISCONNECTED');
    ready = false;
    inFlight.clear();
    exchange.disconnect();
  });
  client.on('error', warn);
  const timer = setInterval(tick, 1000);
  timer.unref();
  return {
    close() {
      closed = true;
      observe('STOPPED');
      ready = false;
      clearInterval(timer);
      exchange.reset();
      client.end(true);
    },
  };
}
