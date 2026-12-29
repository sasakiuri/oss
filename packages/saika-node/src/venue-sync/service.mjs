// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { connect } from 'mqtt';

import { VenueDataDispatch } from './dispatch.mjs';
import { VenueExchange } from './exchange.mjs';
import { topic } from './wire.mjs';

export function startVenueSync(store, connectBroker = connect) {
  const { config } = store;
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
  if (store.identityConflict()) return { close: () => observe('STOPPED') };
  let retryBaseMs = 1000;
  const retryDelay = () => retryBaseMs + Math.floor(Math.random() * retryBaseMs);
  const client = connectBroker(config.broker, {
    ...config.tls,
    ...(config.broker?.startsWith('wss:') && { wsOptions: { minVersion: 'TLSv1.2', followRedirects: false } }),
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    protocolVersion: 5,
    clientId: config.self.id,
    clean: true,
    reconnectPeriod: retryDelay(),
    resubscribe: false,
    properties: { maximumPacketSize: 262144, receiveMaximum: 8 },
    queueQoSZero: false,
  });
  let ready = false,
    closed = false,
    quarantined = false;
  let pendingSubscription;
  const inFlight = new Map();
  let dataInFlight;
  const data = new VenueDataDispatch((frame) => {
    const flight = Symbol();
    dataInFlight = flight;
    publish(frame, () => {
      if (dataInFlight === flight) dataInFlight = undefined;
    });
  });

  function publish({ channel, bytes }, completed) {
    const message = Symbol();
    inFlight.set(channel, message);
    const release = () => {
      if (inFlight.get(channel) === message) inFlight.delete(channel);
      completed?.();
    };
    try {
      client.publish(channel, bytes, { qos: 1, retain: false, properties: { messageExpiryInterval: 120 } }, (error) => {
        release();
        if (error && !closed) warn(error);
        schedule();
      });
    } catch (error) {
      // There may be no callback. Let the next timed tick retry without spinning on the failed send.
      release();
      throw error;
    }
  }

  const exchange = new VenueExchange(store, (frame, kind) => {
    if (!ready || !client.connected) return false;
    if (kind === 'notice' || kind === 'record') {
      const accepted = data.offer(kind, frame);
      if (accepted) schedule();
      return accepted;
    }
    if (inFlight.has(frame.channel)) return false;
    publish(frame);
    return true;
  });
  observe('CONNECTING');
  const tick = () => {
    if (ready && !closed) {
      try {
        if (newFiling) {
          newFiling = false;
          exchange.filed();
        }
        exchange.tick();
        if (!dataInFlight) data.drain();
      } catch (error) {
        warn(error);
      }
    }
  };
  let scheduled = false;
  function schedule() {
    if (!ready || closed || scheduled) return;
    scheduled = true;
    // Read the durable queue after the filing transaction has returned.
    queueMicrotask(() => {
      scheduled = false;
      tick();
    });
  }
  let newFiling = false;
  store.onEnqueue = () => {
    if (!ready) return;
    newFiling = true;
    schedule();
  };
  client.on('reconnect', () => {
    retryBaseMs = Math.min(15_000, retryBaseMs * 2);
    client.options.reconnectPeriod = retryDelay();
  });
  client.on('connect', () => {
    if (closed || quarantined) return;
    ready = false;
    const subscription = Symbol();
    pendingSubscription = subscription;
    const channels = [...config.peers.keys()].map((id) => topic(config.workspaceId, id, config.self.id, '+'));
    const subscribed = (error, grants) => {
      // A delayed callback can arrive after the same client has already opened a different stream.
      if (pendingSubscription !== subscription || closed || quarantined || !client.connected) return;
      pendingSubscription = undefined;
      if (error || grants?.length !== channels.length || grants.some((g) => g.qos !== 1)) {
        warn(new Error('Venue subscription was refused'));
        client.stream.destroy();
        return;
      }
      retryBaseMs = 1000;
      client.options.reconnectPeriod = retryDelay();
      ready = true;
      observe('CONNECTED');
      tick();
    };
    try {
      client.subscribe(channels, { qos: 1, rap: true, rh: 2 }, subscribed);
    } catch (error) {
      if (pendingSubscription !== subscription) throw error;
      subscribed(error, undefined);
    }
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
    if (!closed && !quarantined) observe('DISCONNECTED');
    pendingSubscription = undefined;
    ready = false;
    inFlight.clear();
    data.clear();
    dataInFlight = undefined;
    newFiling = false;
    exchange.disconnect();
  });
  client.on('error', warn);
  const timer = setInterval(tick, 1000);
  timer.unref();
  client.on('disconnect', ({ reasonCode }) => {
    if (closed || quarantined || reasonCode !== 0x8e) return;
    quarantined = true;
    ready = false;
    clearInterval(timer);
    try {
      store.recordIdentityConflict();
    } catch (error) {
      warn(error, true);
    } finally {
      client.end(true);
    }
  });
  return {
    close() {
      if (closed) return;
      closed = true;
      store.onEnqueue = undefined;
      observe('STOPPED');
      ready = false;
      clearInterval(timer);
      data.clear();
      exchange.reset();
      if (!quarantined) client.end(true);
    },
  };
}
