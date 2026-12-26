// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { sessionContract, shotInjectionContract } from '@/shared/ipc/contracts/session.contract';

describe('sessionContract', () => {
  it('has the mode command and one shot history query', () => {
    const procs = sessionContract.procedures;
    const commands = Object.values(procs).filter((p) => p.kind === 'command');
    const queries = Object.values(procs).filter((p) => p.kind === 'query');

    expect(commands).toHaveLength(1);
    expect(queries).toEqual([procs.getShotHistory]);
  });
});

describe('shotInjectionContract', () => {
  it('has only the recordShot command', () => {
    expect(Object.keys(shotInjectionContract.procedures)).toEqual(['recordShot']);
  });

  it('recordShot input schema accepts valid data', () => {
    const schema = shotInjectionContract.procedures.recordShot.input;
    const result = schema.safeParse({
      sessionId: 'sess-1',
      impactPoint: { x: 1.5, y: -2.3 },
      timestamp: '2026-01-01T00:00:00Z',
    });
    expect(result.success).toBe(true);
  });
});
