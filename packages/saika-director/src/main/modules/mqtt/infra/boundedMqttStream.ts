// SPDX-License-Identifier: Apache-2.0
import { Duplex, Transform } from 'node:stream';

// MQTT 3.1.1 Remaining Length includes the topic length field, the topic and (at
// QoS 1 or 2) a packet identifier. Allow a 4 MiB publication even with all three.
const maxPublishBytes = 4 * 1024 * 1024 + 2 + 65_535 + 2;
const maxControlBytes = 64 * 1024;

/**
 * Aedes buffers packets before authentication and publish authorization. Check
 * only the size field on ingress, without retaining the payload or changing
 * outgoing data. A TCP chunk may contain any part of one or more packets.
 */
export function boundedMqttStream(socket: Duplex): Duplex {
  let bodyBytesLeft = 0;
  let multiplier = 0;
  let declaredBytes = 0;
  let limit = 0;
  const input = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let offset = 0;
      while (offset < chunk.length) {
        if (bodyBytesLeft > 0) {
          const consumed = Math.min(bodyBytesLeft, chunk.length - offset);
          bodyBytesLeft -= consumed;
          offset += consumed;
          continue;
        }

        const byte = chunk[offset++]!;
        if (multiplier === 0) {
          // PUBLISH is packet type 3. All other types, including CONNECT, are smaller.
          limit = byte >>> 4 === 3 ? maxPublishBytes : maxControlBytes;
          declaredBytes = 0;
          multiplier = 1;
          continue;
        }

        // Remaining Length is a base-128 integer of at most four bytes.
        declaredBytes += (byte & 0x7f) * multiplier;
        const more = (byte & 0x80) !== 0;
        if (declaredBytes > limit || (more && multiplier === 128 ** 3)) {
          done(new Error('MQTT packet exceeds the supported length.'));
          return;
        }
        if (more) multiplier *= 128;
        else {
          bodyBytesLeft = declaredBytes;
          multiplier = 0;
        }
      }
      done(null, chunk);
    },
  });
  return Duplex.from({ readable: socket.pipe(input), writable: socket });
}
