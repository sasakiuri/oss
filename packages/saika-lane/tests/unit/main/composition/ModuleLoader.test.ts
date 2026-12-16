// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ModuleLoader } from '@/main/composition/ModuleLoader';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import type { ModuleDefinition } from '@/main/shared-infra/module/ModuleDefinition';

// ---------- logger mock ----------

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

// ---------- helpers ----------

/**
 * Build a mock ServiceRegistry with vi.fn() stubs for all keys.
 */
function buildMockRegistry(): ServiceRegistry {
  return {
    database: {} as ServiceRegistry['database'],
    commandBus: { register: vi.fn(), execute: vi.fn(), use: vi.fn() },
    queryBus: { register: vi.fn(), execute: vi.fn(), use: vi.fn() },
    eventBus: { publish: vi.fn(), subscribe: vi.fn() },
    ipcRouter: { register: vi.fn() },
    storage: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), has: vi.fn() },
    usbManager: { connect: vi.fn(), disconnect: vi.fn() },
    sessionRepository: { save: vi.fn(), findById: vi.fn() },
    connectionRepository: { save: vi.fn(), findById: vi.fn() },
    competitionRepository: { save: vi.fn(), findById: vi.fn() },
    printWindowService: { print: vi.fn() },
    adapterRegistry: { getAdapter: vi.fn(), getAdapterByDeviceId: vi.fn() },
    mainWindow: { isDestroyed: vi.fn(), webContents: { send: vi.fn() } },
  } as unknown as ServiceRegistry;
}

// ---------- tests ----------

describe('ModuleLoader', () => {
  let loader: ModuleLoader;
  let registry: ServiceRegistry;

  beforeEach(() => {
    loader = new ModuleLoader();
    registry = buildMockRegistry();
  });

  it('loads a single module and injects only the dependencies specified in deps', () => {
    const registerSpy = vi.fn();

    const mod: ModuleDefinition<'commandBus' | 'eventBus'> = {
      name: 'testModule',
      deps: ['commandBus', 'eventBus'],
      register: registerSpy,
    };

    loader.load([mod], registry);

    expect(registerSpy).toHaveBeenCalledTimes(1);

    const injected = registerSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(injected.commandBus).toBe(registry.commandBus);
    expect(injected.eventBus).toBe(registry.eventBus);
  });

  it('loads multiple modules sequentially', () => {
    const order: string[] = [];

    const mod1: ModuleDefinition<'commandBus'> = {
      name: 'first',
      deps: ['commandBus'],
      register: () => {
        order.push('first');
      },
    };

    const mod2: ModuleDefinition<'queryBus' | 'ipcRouter'> = {
      name: 'second',
      deps: ['queryBus', 'ipcRouter'],
      register: () => {
        order.push('second');
      },
    };

    const mod3: ModuleDefinition<'eventBus'> = {
      name: 'third',
      deps: ['eventBus'],
      register: () => {
        order.push('third');
      },
    };

    loader.load([mod1, mod2, mod3], registry);

    expect(order).toEqual(['first', 'second', 'third']);
  });

  it('does not throw when an empty array is passed', () => {
    expect(() => {
      loader.load([], registry);
    }).not.toThrow();
  });

  it('calls register even for modules with empty deps', () => {
    const registerSpy = vi.fn();

    const mod: ModuleDefinition = {
      name: 'noDeps',
      deps: [],
      register: registerSpy,
    };

    loader.load([mod], registry);

    expect(registerSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate module names before installing any handlers', () => {
    const register = vi.fn();
    const mod: ModuleDefinition = { name: 'duplicate', deps: [], register };
    expect(() => loader.load([mod, mod], registry)).toThrow('Duplicate module name: "duplicate"');
    expect(register).not.toHaveBeenCalled();
  });

  it('rejects missing dependencies anywhere in the catalog before registration starts', () => {
    const register = vi.fn();
    const modules: ModuleDefinition[] = [
      { name: 'first', deps: ['commandBus'], register },
      { name: 'missing', deps: ['settingsStore'], register },
    ];
    expect(() => loader.load(modules, registry)).toThrow('Module "missing" requires service "settingsStore"');
    expect(register).not.toHaveBeenCalled();
  });

  it("collects the modules' event forwarding in registration order", () => {
    const shotRecorded: EventForwardingRule = {
      eventType: 'ShotRecorded',
      event: 'shotRecorded',
      extractPayload: () => ({ sessionId: 'session-1', shot: {} as never }),
    };
    const sessionReset: EventForwardingRule = {
      eventType: 'SessionReset',
      event: 'sessionReset',
      extractPayload: (event) => ({ sessionId: event.aggregateId }),
    };
    const timerExpired: EventForwardingRule = {
      eventType: 'TimerExpired',
      event: 'timerExpired',
      extractPayload: (event) => ({ stageIndex: event.stageIndex }),
    };
    const modules: ModuleDefinition[] = [
      { name: 'first', deps: [], register: () => ({ eventForwarding: [shotRecorded, sessionReset] }) },
      { name: 'silent', deps: [], register: () => undefined },
      { name: 'second', deps: [], register: () => ({ eventForwarding: [timerExpired] }) },
    ];

    expect(loader.load(modules, registry).eventForwarding).toEqual([shotRecorded, sessionReset, timerExpired]);
  });

  it('disposes the modules only when asked, the last registered first', () => {
    const order: string[] = [];
    const disposing = (name: string) => () => ({ dispose: () => order.push(name) });
    const modules: ModuleDefinition[] = [
      { name: 'first', deps: [], register: disposing('first') },
      { name: 'no-teardown', deps: [], register: () => ({ eventForwarding: [] }) },
      { name: 'second', deps: [], register: disposing('second') },
    ];

    const loaded = loader.load(modules, registry);
    expect(order).toEqual([]);

    loaded.dispose();
    expect(order).toEqual(['second', 'first']);
  });
});
