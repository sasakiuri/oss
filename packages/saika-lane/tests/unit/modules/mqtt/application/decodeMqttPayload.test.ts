// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { decodeMqttPayload } from '@/main/modules/mqtt/application/decodeMqttPayload';

const schema = z.object({ id: z.string() });

describe('decodeMqttPayload', () => {
  it('returns the validated payload', () => {
    expect(decodeMqttPayload(Buffer.from('{"id":"a","extra":1}'), schema)).toEqual({
      status: 'decoded',
      data: { id: 'a' },
    });
  });

  it('reports a payload that is not JSON', () => {
    expect(decodeMqttPayload(Buffer.from('{invalid'), schema)).toEqual({ status: 'invalid-json' });
    expect(decodeMqttPayload(Buffer.alloc(0), schema)).toEqual({ status: 'invalid-json' });
  });

  it('reports a JSON payload the schema rejects with the parsed value', () => {
    const decoded = decodeMqttPayload(Buffer.from('{"id":5}'), schema);
    expect(decoded).toMatchObject({ status: 'invalid-payload', raw: { id: 5 } });
    expect(decoded.status === 'invalid-payload' && decoded.error.issues[0]?.path).toEqual(['id']);
  });
});
