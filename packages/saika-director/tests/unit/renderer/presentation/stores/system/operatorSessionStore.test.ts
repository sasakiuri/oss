import { beforeEach, describe, expect, it } from 'vitest';

import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

const status = (actorId: string | null, overrides: Partial<OperatorAccessStatus> = {}): OperatorAccessStatus => ({
  enabled: true,
  setupRequired: false,
  actor: actorId
    ? { id: actorId, name: 'Operator', permissions: ['OPERATE'], officialRoles: [], disabled: false }
    : null,
  expiresAt: actorId ? '2026-12-16T10:30:00.000Z' : null,
  ...overrides,
});
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const generation = () => useOperatorSessionStore.getState().actorGeneration;
const set = (value: OperatorAccessStatus) => useOperatorSessionStore.getState().setStatus(value);

describe('operator session store', () => {
  beforeEach(() => useOperatorSessionStore.setState({ status: null, actorGeneration: 0 }));

  it('keeps the first status without counting an operator change', () => {
    set(status(A));
    expect(useOperatorSessionStore.getState().status).toEqual(status(A));
    expect(generation()).toBe(0);
  });

  it('counts each change of the operator: sign-out, sign-in and another operator', () => {
    set(status(A));
    set(status(null));
    set(status(B));
    set(status(A));
    expect(generation()).toBe(3);
  });

  it('does not count a status that keeps the operator', () => {
    set(status(A));
    set(status(A, { enabled: false }));
    set(status(A, { expiresAt: '2026-12-16T11:00:00.000Z' }));
    set(status(null));
    set(status(null, { setupRequired: true }));
    expect(generation()).toBe(1);
  });
});
