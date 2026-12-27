import { scryptSync } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { InferHandlers } from '@sasakiuri/saika-ipc';
import { describe, expect, it, vi } from 'vitest';
import { operatorAccessModule } from '@/main/modules/operator-access/operatorAccess.module';
import {
  OperatorAccessService,
  type IOperatorAccessStore,
  type StoredOperatorAccount,
} from '@/main/modules/operator-access/application/OperatorAccessService';
import { directorOperatorAccess } from '@/main/modules/operator-access/application/DirectorOperatorAccess';
import { SqliteOperatorAccessStore } from '@/main/modules/operator-access/infra/SqliteOperatorAccessStore';
import {
  ManualAttestationSanctionAuthorizationResolver,
  SessionSanctionAuthorizationResolver,
} from '@/main/modules/athlete-sanctions';
import type { OperatorAuditEntry, operatorAccessContract } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';
import { directorProcedures } from '../../../../helpers/directorProcedures';

class MemoryStore implements IOperatorAccessStore {
  required = false;
  users: StoredOperatorAccount[] = [];
  entries: OperatorAuditEntry[] = [];
  enabled() {
    return this.required;
  }
  setEnabled(value: boolean) {
    this.required = value;
  }
  accounts() {
    return this.users;
  }
  saveAccount(account: StoredOperatorAccount) {
    this.users = [...this.users.filter((value) => value.id !== account.id), account];
  }
  appendAudit(entry: OperatorAuditEntry) {
    this.entries.push(entry);
  }
  audit() {
    return this.entries;
  }
}
const administrator = {
  id: null,
  name: 'Administrator',
  permissions: ['ADMIN' as const],
  officialRoles: [],
  disabled: false,
  password: 'correct horse battery',
};
// A low scrypt cost keeps these behaviour tests fast; one test below pins the production cost.
const testHashCost = 1024;
const request = { namespace: 'mqtt', operation: 'startMatch', kind: 'command' as const, senderId: 2 };
async function setup() {
  const store = new MemoryStore();
  let time = Date.parse('2026-09-08T12:00:00Z');
  const service = new OperatorAccessService(store, directorOperatorAccess, () => time, testHashCost);
  await service.saveAccount(1, administrator);
  service.setEnabled(1, true);
  return {
    store,
    service,
    advance: () => {
      time += 31 * 60_000;
    },
  };
}

describe('Operator access', { timeout: 30_000 }, () => {
  it('requires a current administrator when profiles change authentication, including while access control is disabled', async () => {
    const { service, store } = await setup();
    service.setEnabled(1, false);
    const profile = { ...request, namespace: 'operationalProfiles', operation: 'apply' };
    await expect(service.invoke(profile, async () => service.setEnabledForCurrentActor(true))).rejects.toThrow(
      'administrator',
    );
    expect(store.enabled()).toBe(false);
    await service.invoke({ ...profile, senderId: 1 }, async () => service.setEnabledForCurrentActor(true));
    expect(store.enabled()).toBe(true);
    expect(store.entries).toContainEqual(
      expect.objectContaining({
        actorName: administrator.name,
        operation: 'operatorAccess.setEnabled',
        outcome: 'ACCEPTED',
      }),
    );
    service.setEnabled(1, false);
    await service.invoke({ ...profile, senderId: 1 }, async () => {
      store.users[0]!.disabled = true;
      expect(() => service.setEnabledForCurrentActor(true)).toThrow('administrator');
    });
    expect(store.enabled()).toBe(false);
  });
  it('defaults to manual operation and hashes passwords without returning credentials', async () => {
    const store = new MemoryStore();
    const service = new OperatorAccessService(store, directorOperatorAccess);
    expect(await service.invoke(request, async () => 'allowed')).toBe('allowed');
    const result = await service.saveAccount(1, administrator);
    expect(result).toMatchObject({ enabled: false, setupRequired: false, actor: { name: administrator.name } });
    expect(JSON.stringify(result)).not.toContain('password');
    expect(JSON.stringify(store.users)).not.toContain(administrator.password);
    expect(store.users[0]!.passwordHash).toHaveLength(128);
    expect(store.users[0]!.passwordHash).toBe(
      scryptSync(administrator.password, store.users[0]!.salt, 64, {
        N: 131072,
        r: 8,
        p: 1,
        maxmem: 256 * 1024 * 1024,
      }).toString('hex'),
    );
    expect(service.signingAccounts()).toEqual([{ id: result.actor!.id, name: administrator.name }]);
    store.users[0]!.disabled = true;
    expect(service.signingAccounts()).toEqual([]);
  });
  it('checks permissions before invoking a handler, retains read access and always permits a safety stop', async () => {
    const { service, store } = await setup();
    const next = vi.fn(async () => 'executed');
    await expect(service.invoke(request, next)).rejects.toThrow('Sign in');
    expect(next).not.toHaveBeenCalled();
    expect(await service.invoke({ ...request, kind: 'query' }, next)).toBe('executed');
    expect(await service.invoke({ ...request, operation: 'activateSafetyStop' }, next)).toBe('executed');
    expect(store.entries.at(-1)).toMatchObject({ operation: 'mqtt.startMatch', outcome: 'DENIED' });
    await expect(service.invoke({ ...request, operation: 'clearSafetyStop' }, next)).rejects.toThrow('Sign in');
  });
  const signedInQueries = directorProcedures().flatMap(({ namespace, operation, kind }) => {
    const rule = directorOperatorAccess({ namespace, operation, kind });
    return kind === 'query' && rule.signIn !== 'NONE' ? [{ namespace, operation, rule }] : [];
  });
  it('names the reads that need sign-in', () => {
    expect(signedInQueries.map(({ namespace, operation }) => `${namespace}.${operation}`)).toEqual(
      expect.arrayContaining([
        'resultsBooks.getWorkspace',
        'resultsBooks.reviewAward',
        'resultPublication.getNoticeRegister',
        'vista.getSettings',
      ]),
    );
  });
  it.each(signedInQueries)(
    'requires a signed-in operator for the $namespace.$operation read and audits it',
    async ({ namespace, operation, rule }) => {
      const { service, store } = await setup();
      const read = { ...request, namespace, operation, kind: 'query' as const };
      const next = vi.fn(async () => 'read');
      await expect(service.invoke(read, next)).rejects.toThrow('Sign in');
      expect(store.entries.at(-1)).toMatchObject({ operation: `${namespace}.${operation}`, outcome: 'DENIED' });
      await service.saveAccount(1, { ...administrator, name: 'Clerk', permissions: [rule.permission] });
      await service.signIn(2, 'Clerk', administrator.password);
      expect(await service.invoke(read, next)).toBe('read');
      expect(store.entries.at(-1)).toMatchObject({ actorName: 'Clerk', outcome: 'RETURNED' });
      expect(next).toHaveBeenCalledOnce();
    },
  );
  it('requires a signed-in desk official also while operator sign-in is not required', async () => {
    const { service, store } = await setup();
    service.setEnabled(1, false);
    const desk = { ...request, namespace: 'receiptDesk', operation: 'list', kind: 'query' as const };
    const next = vi.fn(async () => 'cases');
    await expect(service.invoke(desk, next)).rejects.toThrow('Sign in');
    await service.saveAccount(1, { ...administrator, name: 'Range official', permissions: ['OPERATE'] });
    await service.signIn(2, 'Range official', administrator.password);
    await expect(service.invoke(desk, next)).rejects.toThrow('Sign in');
    expect(next).not.toHaveBeenCalled();
    await service.saveAccount(1, { ...administrator, name: 'Desk official', permissions: ['OFFICIATE'] });
    await service.signIn(2, 'Desk official', administrator.password);
    expect(await service.invoke(desk, next)).toBe('cases');
    expect(store.entries.at(-1)).toMatchObject({ actorName: 'Desk official', operation: 'receiptDesk.list' });
  });
  it('lets operator access authorize its own operations while signed out', async () => {
    const { service, store } = await setup();
    const audited = store.entries.length;
    const next = vi.fn(async () => 'status');
    for (const kind of ['query', 'command'] as const)
      expect(await service.invoke({ ...request, namespace: 'operatorAccess', operation: 'signIn', kind }, next)).toBe(
        'status',
      );
    expect(store.entries).toHaveLength(audited);
  });
  it('keeps publication status readable and requires an officiating account for signature and correction records', async () => {
    const { service } = await setup();
    const publicStatus = {
      ...request,
      namespace: 'resultsBooks',
      operation: 'getPublicationStatus',
      kind: 'query' as const,
    };
    const workspace = { ...publicStatus, operation: 'getWorkspace' };
    const read = vi.fn(async () => true);
    expect(await service.invoke(publicStatus, read)).toBe(true);
    await expect(service.invoke(workspace, read)).rejects.toThrow('Sign in');
    await service.saveAccount(1, { ...administrator, name: 'Clerk', permissions: ['EQUIPMENT'] });
    await service.signIn(2, 'Clerk', administrator.password);
    await expect(service.invoke(workspace, read)).rejects.toThrow('authorized');
    expect(await service.invoke({ ...workspace, senderId: 1 }, read)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('separates equipment access from competition operation and scopes sessions to the calling window', async () => {
    const { service } = await setup();
    await service.saveAccount(1, { ...administrator, name: 'Equipment official', permissions: ['EQUIPMENT'] });
    await service.signIn(2, 'Equipment official', administrator.password);
    await expect(service.invoke(request, async () => true)).rejects.toThrow('authorized');
    expect(
      await service.invoke(
        { ...request, namespace: 'equipmentRegistry', operation: 'recordInspection' },
        async () => true,
      ),
    ).toBe(true);
    await expect(
      service.invoke({ ...request, namespace: 'equipmentRegistry', senderId: 3 }, async () => true),
    ).rejects.toThrow('Sign in');
    expect(directorOperatorAccess({ ...request, namespace: 'finalControl', operation: 'recordDecision' })).toEqual({
      signIn: 'WHEN_REQUIRED',
      permission: 'OFFICIATE',
    });
    expect(directorOperatorAccess({ ...request, namespace: 'futureModule' })).toEqual({
      signIn: 'WHEN_REQUIRED',
      permission: 'ADMIN',
    });
    expect(directorOperatorAccess({ ...request, namespace: 'resultsBooks', operation: 'appointOfficial' })).toEqual({
      signIn: 'WHEN_REQUIRED',
      permission: 'ADMIN',
    });
    expect(directorOperatorAccess({ ...request, namespace: 'resultsBooks', operation: 'signBook' })).toEqual({
      signIn: 'WHEN_REQUIRED',
      permission: 'OFFICIATE',
    });
  });
  it('revokes sessions after account changes, expires inactive sessions and protects the last administrator', async () => {
    const { service, advance } = await setup();
    await service.saveAccount(1, { ...administrator, name: 'Range official', permissions: ['OPERATE'] });
    await service.signIn(2, 'Range official', administrator.password);
    const account = service.administration(1).accounts.find((value) => value.name === 'Range official')!;
    await service.saveAccount(1, { ...account, disabled: true, password: null });
    expect(service.status(2).actor).toBeNull();
    const admin = service.administration(1).accounts.find((value) => value.name === administrator.name)!;
    await expect(service.saveAccount(1, { ...admin, permissions: [], password: null })).rejects.toThrow('at least one');
    advance();
    expect(service.status(1).actor).toBeNull();
    expect(() => service.setEnabled(1, false)).toThrow('administrator');
  });
  it('reports every change that can alter a window status, and stops after unsubscribing', async () => {
    const { service } = await setup();
    const listener = vi.fn();
    const unsubscribe = service.onChange(listener);
    await service.signIn(2, administrator.name, administrator.password);
    await service.invoke(request, async () => service.setEnabledForCurrentActor(true));
    service.setEnabled(2, false);
    await service.saveAccount(2, { ...administrator, name: 'Second administrator' });
    service.signOut(2);
    await expect(service.signIn(2, administrator.name, 'wrong password')).rejects.toThrow('Invalid');
    service.status(2);
    expect(listener).toHaveBeenCalledTimes(6);
    unsubscribe();
    await service.signIn(2, administrator.name, administrator.password);
    expect(listener).toHaveBeenCalledTimes(6);
  });
  it('rate limits repeated incorrect passwords and cannot race two initial administrator accounts', async () => {
    const { service } = await setup();
    for (let count = 0; count < 5; count++)
      await expect(service.signIn(2, administrator.name, 'incorrect')).rejects.toThrow('Invalid');
    await expect(service.signIn(2, administrator.name, administrator.password)).rejects.toThrow('wait one minute');
    const store = new MemoryStore();
    const fresh = new OperatorAccessService(store, directorOperatorAccess, Date.now, testHashCost);
    const outcomes = await Promise.allSettled([
      fresh.saveAccount(1, administrator),
      fresh.saveAccount(2, { ...administrator, name: 'Second' }),
    ]);
    expect(outcomes.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
    expect(store.users).toHaveLength(1);
  });
  it('admits one credential operation at a time and retains the failed attempt during contention', async () => {
    const { service, advance } = await setup();
    await Promise.all([
      expect(service.signIn(2, administrator.name, 'wrong')).rejects.toThrow('Invalid'),
      expect(service.signIn(2, administrator.name, administrator.password)).rejects.toThrow('in progress'),
      expect(service.signIn(3, 'another name', 'wrong')).rejects.toThrow('in progress'),
      expect(service.saveAccount(1, { ...administrator, name: 'Second' })).rejects.toThrow('in progress'),
    ]);
    for (let count = 0; count < 4; count++)
      await expect(service.signIn(2, ' ADMINISTRATOR ', 'wrong')).rejects.toThrow('Invalid');
    await expect(service.signIn(2, administrator.name, administrator.password)).rejects.toThrow('wait one minute');
    advance();
    expect((await service.signIn(2, administrator.name, administrator.password)).actor?.name).toBe(administrator.name);
  });

  it('uses one bounded failure counter for unknown names without blocking a registered operator', async () => {
    const { service } = await setup();
    for (let count = 0; count < 5; count++)
      await expect(service.signIn(2, `unknown-${count}`, 'wrong')).rejects.toThrow('Invalid');
    await expect(service.signIn(2, 'other', 'wrong')).rejects.toThrow('wait one minute');
    expect((await service.signIn(2, administrator.name, administrator.password)).actor?.name).toBe(administrator.name);
  });

  it('never signs a window back in after it signed out during verification', async () => {
    const { service } = await setup();
    const pending = service.signIn(2, administrator.name, administrator.password);
    expect(service.signOut(2).actor).toBeNull();
    await expect(service.signIn(2, administrator.name, administrator.password)).rejects.toThrow('in progress');
    await expect(pending).rejects.toThrow('cancelled');
    expect(service.status(2).actor).toBeNull();
    expect((await service.signIn(2, administrator.name, administrator.password)).actor?.name).toBe(administrator.name);
  });

  it('observes window destruction before awaiting its first credential request', async () => {
    const { service } = await setup();
    const register =
      vi.fn<
        (contract: typeof operatorAccessContract, handlers: InferHandlers<typeof operatorAccessContract>) => void
      >();
    operatorAccessModule.register({
      ipcRouter: { register } as never,
      operatorAccessService: service,
      windowManager: { sendTo: vi.fn() } as never,
    });
    const handlers = register.mock.calls[0]![1];
    const sender = Object.assign(new EventEmitter(), { id: 2, isDestroyed: vi.fn(() => false) });
    const pending = handlers.signIn({ name: administrator.name, password: administrator.password }, { sender });
    sender.isDestroyed.mockReturnValue(true);
    sender.emit('destroyed');
    await expect(pending).rejects.toThrow('cancelled');
    expect(service.status(2).actor).toBeNull();
    expect(service.status(1).actor?.name).toBe(administrator.name);
  });

  it('does not let two setup requests from the same window create two administrators', async () => {
    const store = new MemoryStore();
    const service = new OperatorAccessService(store, directorOperatorAccess, Date.now, testHashCost);
    const first = service.saveAccount(1, administrator);
    await expect(service.saveAccount(1, { ...administrator, name: 'Second' })).rejects.toThrow('in progress');
    await first;
    expect(store.users.map((entry) => entry.name)).toEqual([administrator.name]);
  });

  it('cancels initial setup on sign-out without persisting an account or restoring a session', async () => {
    const store = new MemoryStore();
    const service = new OperatorAccessService(store, directorOperatorAccess, Date.now, testHashCost);
    const pending = service.saveAccount(1, administrator);
    service.signOut(1);
    await expect(pending).rejects.toThrow('cancelled');
    expect(store.users).toEqual([]);
    expect(service.status(1)).toMatchObject({ actor: null, setupRequired: true });
  });

  it('keeps concurrent request identities separate and checks assigned sanction roles', async () => {
    const { service, store } = await setup();
    await service.saveAccount(1, {
      ...administrator,
      name: 'Jury A',
      permissions: ['OFFICIATE'],
      officialRoles: ['JURY_MEMBER'],
    });
    await service.signIn(2, 'Jury A', administrator.password);
    const resolver = new SessionSanctionAuthorizationResolver(
      {
        currentActor: () => {
          const actor = service.currentActor();
          return actor && { id: actor.id, name: actor.name, roles: actor.officialRoles };
        },
        authenticationRequired: () => store.enabled(),
      },
      new ManualAttestationSanctionAuthorizationResolver(),
    );
    const sanction = {
      authorityBasis: 'JURY_MAJORITY' as const,
      authorityReference: 'Jury decision 1',
      officialName: 'Entered name',
      officialRole: 'JURY_MEMBER' as const,
    };
    const identities = await Promise.all([
      service.invoke({ ...request, namespace: 'athleteSanctions', operation: 'imposeSanction' }, async () => {
        await Promise.resolve();
        return resolver.resolve(sanction);
      }),
      service.invoke({ ...request, senderId: 1 }, async () => {
        await Promise.resolve();
        return service.currentActor()?.name;
      }),
    ]);
    expect(identities[0]).toMatchObject({ officialName: 'Jury A', mode: 'AUTHENTICATED_SESSION' });
    expect(identities[1]).toBe(administrator.name);
    expect(service.currentActor()).toBeNull();
    await expect(service.invoke({ ...request, senderId: 1 }, async () => resolver.resolve(sanction))).rejects.toThrow(
      'official role',
    );
    expect(() => resolver.resolve(sanction)).toThrow('authenticated');
  });
  it('persists enabled mode and audit evidence without restoring authenticated sessions on restart', async () => {
    const database = migratedDatabase();
    try {
      const store = new SqliteOperatorAccessStore(database);
      const service = new OperatorAccessService(store, directorOperatorAccess, Date.now, testHashCost);
      await service.saveAccount(1, administrator);
      service.setEnabled(1, true);
      await service.invoke({ ...request, senderId: 1 }, async () => undefined);
      const restarted = new OperatorAccessService(
        new SqliteOperatorAccessStore(database),
        directorOperatorAccess,
        Date.now,
        testHashCost,
      );
      expect(restarted.status(1)).toMatchObject({ enabled: true, actor: null });
      expect(store.audit()).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: 'RETURNED' })]));
      expect(() => database.exec('DELETE FROM operator_access_audit')).toThrow('append-only');
    } finally {
      database.close();
    }
  });
});
