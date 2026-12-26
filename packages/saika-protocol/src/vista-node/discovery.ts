// SPDX-License-Identifier: Apache-2.0
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

import { VistaIdentitySchema, type VistaIdentity, type VistaNode } from '../Vista';

const DISCOVERY_QUERY = 'saika-vista-discover/1';
const DISCOVERY_PROTOCOL = 'saika-vista-discovery/1';
const DISCOVERY_PORT = 45837;
const DISCOVERY_GROUP = '239.255.83.37';
const MAX_DISCOVERY_MS = 3000;

export function localAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address);
}

/** Discovery is unauthenticated candidate discovery only; pairing authenticates the selected device. */
export function createVistaDiscovery(identity: VistaIdentity, port: number): { close(): void } {
  const validated = VistaIdentitySchema.parse(identity);
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', () => {
    /* Manual endpoints remain usable when multicast is unavailable. */
  });
  socket.on('message', (message, peer) => {
    if (message.length > 256 || message.toString() !== DISCOVERY_QUERY) return;
    const payload = Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, identity: validated, port }));
    socket.send(payload, peer.port, peer.address);
  });
  socket.bind(DISCOVERY_PORT, '0.0.0.0', () => {
    const addresses = localAddresses();
    for (const address of addresses.length ? addresses : [undefined]) {
      try {
        socket.addMembership(DISCOVERY_GROUP, address);
      } catch {
        /* One unavailable interface must not hide devices on the remaining LANs. */
      }
    }
  });
  return {
    close: () => {
      try {
        socket.close();
      } catch {
        /* Already closed. */
      }
    },
  };
}

export async function discoverVistaNodes(timeoutMs = 1200): Promise<VistaNode[]> {
  return await new Promise((resolve) => {
    const nodes = new Map<string, VistaNode>();
    const socket = createSocket('udp4');
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      try {
        socket.close();
      } catch {
        /* Bind may have failed. */
      }
      resolve([...nodes.values()]);
    };
    const deadline = setTimeout(finish, Math.max(100, Math.min(timeoutMs, MAX_DISCOVERY_MS)));
    socket.on('error', finish);
    socket.on('message', (message, peer) => {
      if (message.length > 8192) return;
      try {
        const value = JSON.parse(message.toString()) as Record<string, unknown>;
        if (
          value.protocol !== DISCOVERY_PROTOCOL ||
          !Number.isInteger(value.port) ||
          (value.port as number) < 1 ||
          (value.port as number) > 65535
        )
          return;
        const identity = VistaIdentitySchema.parse(value.identity);
        const endpoint = `http://${peer.address}:${String(value.port)}`;
        nodes.set(`${identity.sourceId}:${endpoint}`, { identity, endpoint });
      } catch {
        /* Ignore unrelated or malformed LAN packets. */
      }
    });
    socket.bind(0, '0.0.0.0', () => {
      if (finished) return;
      const query = Buffer.from(DISCOVERY_QUERY);
      void (async () => {
        socket.setMulticastTTL(1);
        for (const address of [undefined, ...localAddresses()]) {
          if (finished) return;
          try {
            if (address !== undefined) socket.setMulticastInterface(address);
            // Node sends asynchronously; keep this interface selected until the send completes.
            await new Promise<void>((sent) => socket.send(query, DISCOVERY_PORT, DISCOVERY_GROUP, () => sent()));
          } catch {
            /* Discovery can continue on other interfaces after a local network failure. */
          }
        }
      })().catch(finish);
    });
  });
}
