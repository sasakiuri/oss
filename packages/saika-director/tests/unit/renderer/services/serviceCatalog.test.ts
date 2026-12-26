// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { directorBridgeContracts } from '@/shared/ipc/directorBridgeContracts';

vi.mock('@/renderer/services/createApiService', () => ({ createApiService: (namespace: string) => namespace }));

describe('renderer services', () => {
  it('offer one service for every bridge namespace', async () => {
    const services = Object.values(await import('@/renderer/services'));
    expect([...services].sort()).toEqual(Object.keys(directorBridgeContracts).sort());
  });
});
