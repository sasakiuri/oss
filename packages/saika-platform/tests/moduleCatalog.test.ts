// SPDX-License-Identifier: Apache-2.0
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { moduleFactory, prepareModules } from '../src/moduleCatalog';

interface Services {
  reader: { version: number };
  writer: { save(): void };
  enabled: boolean;
}

const defineModule = moduleFactory<Services, number>();

describe('module catalog', () => {
  it('limits each context to declared services, read when that module registers', () => {
    const registry = { reader: { version: 1 }, writer: { save: vi.fn() }, enabled: false };
    const first = defineModule({
      name: 'first',
      deps: [],
      register(context) {
        expect(Object.keys(context)).toEqual([]);
        registry.reader = { version: 2 };
      },
    });
    const second = defineModule({
      name: 'second',
      deps: ['reader', 'enabled'],
      register(context) {
        expectTypeOf(context).toEqualTypeOf<Pick<Services, 'reader' | 'enabled'>>();
        expect(context).toEqual({ reader: registry.reader, enabled: false });
        expect(context.reader).toBe(registry.reader);
        return context.reader.version;
      },
    });

    const prepared = prepareModules([first, second], registry);
    expect(registry.reader.version).toBe(1);
    expect(prepared.map((mod) => mod.name)).toEqual(['first', 'second']);
    expect(prepared.map((mod) => mod.register())).toEqual([undefined, 2]);
  });

  it('rejects duplicate names before exposing a registration', () => {
    const register = vi.fn();
    const mod = { name: 'duplicate', deps: [], register };
    expect(() => prepareModules([mod, mod], {})).toThrow('Duplicate module name: "duplicate"');
    expect(register).not.toHaveBeenCalled();
  });

  it.each([
    ['inherited', Object.create({ reader: {} }) as Services],
    ['undefined', { reader: undefined }],
  ] as const)('rejects an %s service before any module registers', (_, registry) => {
    const register = vi.fn();
    const first = { name: 'first', deps: [], register };
    const last = { name: 'last', deps: ['reader'] as const, register };
    expect(() => prepareModules([first, last], registry)).toThrow('Module "last" requires service "reader"');
    expect(register).not.toHaveBeenCalled();
  });

  it('propagates registration errors without running later modules', () => {
    const error = new Error('handler unavailable');
    const register = vi.fn();
    const modules = [
      {
        name: 'first',
        deps: [],
        register: () => {
          throw error;
        },
      },
      { name: 'second', deps: [], register },
    ];
    expect(() => {
      for (const mod of prepareModules(modules, {})) mod.register();
    }).toThrow(error);
    expect(register).not.toHaveBeenCalled();
  });
});
