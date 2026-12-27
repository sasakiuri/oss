import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';

import type { IpcInvocation, IpcInvocationMiddleware } from '@/main/shared-infra/ipc/IpcInvocationMiddleware';
import type {
  saveOperatorAccountSchema,
  OperatorAccount,
  OperatorAccessStatus,
  OperatorAuditEntry,
  OperatorPermission,
} from '@/shared/ipc/contracts';

export interface StoredOperatorAccount extends OperatorAccount {
  salt: string;
  passwordHash: string;
}
export interface IOperatorAccessStore {
  enabled(): boolean;
  setEnabled(enabled: boolean): void;
  accounts(): StoredOperatorAccount[];
  saveAccount(account: StoredOperatorAccount): void;
  appendAudit(entry: OperatorAuditEntry): void;
  audit(): OperatorAuditEntry[];
}
/** What a procedure requires from the calling window's operator session. */
export type OperatorAccessRule =
  /** Anyone may call it; the call is not audited. */
  | { readonly signIn: 'NONE' }
  /** While operator sign-in is required, the caller must be signed in with the permission or ADMIN. */
  | { readonly signIn: 'WHEN_REQUIRED'; readonly permission: OperatorPermission }
  /** The caller must be signed in with the permission or ADMIN, also while sign-in is not required. */
  | { readonly signIn: 'ALWAYS'; readonly permission: OperatorPermission };
export type OperatorAccessPolicy = (invocation: IpcInvocation) => OperatorAccessRule;
const sessionDurationMs = 30 * 60 * 1000;
// OWASP Password Storage Cheat Sheet: scrypt N >= 2^17, r = 8, p = 1.
// https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt
const passwordHashCost = 131072;

export class OperatorAccessService implements IpcInvocationMiddleware {
  private readonly sessions = new Map<number, { accountId: string; expiresAt: number }>();
  // Each account has one counter. Unknown names share a bucket instead of growing the map.
  private readonly attempts = new Map<string | undefined, { count: number; until: number }>();
  private pendingCredentials?: { senderId: number; controller: AbortController };
  private readonly context = new AsyncLocalStorage<OperatorAccount | null>();
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly store: IOperatorAccessStore,
    private readonly access: OperatorAccessPolicy,
    private readonly now: () => number = Date.now,
    /** scrypt N; stored hashes verify only with the cost that created them. */
    private readonly hashCost = passwordHashCost,
  ) {}

  /**
   * Calls `listener` after anything that can change a window's status: a sign-in or sign-out, an authorized operation
   * that extends a session, an account change and a change of the sign-in requirement. Expiry itself is noticed when a
   * status is read. Returns the unsubscribe function.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  currentActor(): OperatorAccount | null {
    return this.context.getStore() ?? null;
  }
  signingAccounts(): { id: string; name: string }[] {
    return this.store
      .accounts()
      .filter((account) => !account.disabled)
      .map(({ id, name }) => ({ id, name }));
  }
  status(senderId: number): OperatorAccessStatus {
    const actor = this.actor(senderId);
    return {
      enabled: this.store.enabled(),
      setupRequired: this.store.accounts().length === 0,
      actor,
      expiresAt: actor ? new Date(this.sessions.get(senderId)!.expiresAt).toISOString() : null,
    };
  }
  signIn(senderId: number, name: string, password: string) {
    return this.credentialOperation(senderId, (signal) => this.authenticate(senderId, name, password, signal));
  }
  private async authenticate(senderId: number, name: string, password: string, signal: AbortSignal) {
    const normalized = name.trim().toLowerCase();
    const account = this.store.accounts().find((value) => value.name.toLowerCase() === normalized);
    const key = account?.id;
    const attempt = this.attempts.get(key);
    if (attempt && attempt.count >= 5 && attempt.until > this.now())
      throw new Error('Too many sign-in attempts; wait one minute');
    const hash = await hashPassword(password, account?.salt ?? '0'.repeat(32), this.hashCost);
    signal.throwIfAborted();
    const valid =
      account &&
      !account.disabled &&
      timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(account.passwordHash, 'hex'));
    const latest = account && this.store.accounts().find((value) => value.id === account.id);
    if (
      !valid ||
      !latest ||
      latest.disabled ||
      latest.name !== account.name ||
      latest.salt !== account.salt ||
      latest.passwordHash !== account.passwordHash
    ) {
      this.attempts.set(key, {
        count: attempt && attempt.until > this.now() ? attempt.count + 1 : 1,
        until: this.now() + 60_000,
      });
      throw new Error('Invalid operator name or password');
    }
    this.attempts.delete(key);
    this.sessions.set(senderId, { accountId: account.id, expiresAt: this.now() + sessionDurationMs });
    this.changed();
    return this.status(senderId);
  }
  signOut(senderId: number) {
    this.endSession(senderId);
    this.changed();
    return this.status(senderId);
  }
  /** A destroyed window needs no notification or status lookup against a closing database. */
  endSession(senderId: number) {
    if (this.pendingCredentials?.senderId === senderId)
      this.pendingCredentials.controller.abort(new Error('Operator request cancelled'));
    this.sessions.delete(senderId);
  }

  // The local console accepts one credential change at a time. Hold the slot until scrypt
  // settles, even on sign-out. Safety commands and unrelated operations never wait for it.
  private async credentialOperation<T>(senderId: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.pendingCredentials) throw new Error('An operator sign-in or account change is already in progress');
    const controller = new AbortController();
    this.pendingCredentials = { senderId, controller };
    try {
      return await run(controller.signal);
    } finally {
      this.pendingCredentials = undefined;
    }
  }
  setEnabled(senderId: number, enabled: boolean) {
    this.assertAdmin(senderId);
    this.audit(this.actor(senderId), 'operatorAccess.setEnabled', 'ACCEPTED');
    this.store.setEnabled(enabled);
    this.changed();
    return this.status(senderId);
  }
  setEnabledForCurrentActor(enabled: boolean): void {
    const current = this.currentActor();
    const account = current && this.store.accounts().find((value) => value.id === current.id);
    if (!account || account.disabled || !account.permissions.includes('ADMIN'))
      throw new Error('Create and sign in as an administrator before changing access control');
    this.audit(publicAccount(account), 'operatorAccess.setEnabled', 'ACCEPTED');
    this.store.setEnabled(enabled);
    this.changed();
  }
  administration(senderId: number) {
    this.assertAdmin(senderId);
    return { accounts: this.store.accounts().map(publicAccount), audit: this.store.audit() };
  }
  saveAccount(senderId: number, data: z.infer<typeof saveOperatorAccountSchema>) {
    return this.credentialOperation(senderId, (signal) => this.updateAccount(senderId, data, signal));
  }
  private async updateAccount(senderId: number, data: z.infer<typeof saveOperatorAccountSchema>, signal: AbortSignal) {
    if (this.store.accounts().length > 0) this.assertAdmin(senderId);
    // Hash before the final state check so another request cannot race initial administrator setup.
    const salt = data.password ? randomBytes(16).toString('hex') : null;
    const passwordHash = data.password && salt ? await hashPassword(data.password, salt, this.hashCost) : null;
    signal.throwIfAborted();
    const accounts = this.store.accounts();
    const bootstrap = accounts.length === 0;
    if (!bootstrap) this.assertAdmin(senderId);
    if (bootstrap && (data.id || data.disabled || !data.permissions.includes('ADMIN')))
      throw new Error('The first account must be an active administrator');
    const previous = accounts.find((account) => account.id === data.id);
    if (data.id && !previous) throw new Error('Operator account not found');
    if (!previous && !passwordHash) throw new Error('A password is required for a new operator');
    if (accounts.some((account) => account.id !== data.id && account.name.toLowerCase() === data.name.toLowerCase()))
      throw new Error('Operator name already exists');
    const account: StoredOperatorAccount = {
      id: previous?.id ?? randomUUID(),
      name: data.name,
      permissions: [...new Set(data.permissions)],
      officialRoles: [...new Set(data.officialRoles)],
      disabled: data.disabled,
      salt: salt ?? previous!.salt,
      passwordHash: passwordHash ?? previous!.passwordHash,
    };
    if (
      ![...accounts.filter((value) => value.id !== account.id), account].some(
        (value) => !value.disabled && value.permissions.includes('ADMIN'),
      )
    )
      throw new Error('Keep at least one active administrator');
    this.audit(bootstrap ? publicAccount(account) : this.actor(senderId), 'operatorAccess.saveAccount', 'ACCEPTED');
    this.store.saveAccount(account);
    for (const [id, session] of this.sessions) if (session.accountId === account.id) this.sessions.delete(id);
    if (bootstrap) this.sessions.set(senderId, { accountId: account.id, expiresAt: this.now() + sessionDurationMs });
    this.changed();
    return this.status(senderId);
  }
  async invoke<T>(invocation: IpcInvocation, next: () => Promise<T>): Promise<T> {
    const rule = this.access(invocation);
    if (rule.signIn === 'NONE') return next();
    const actor = this.actor(invocation.senderId);
    const operation = `${invocation.namespace}.${invocation.operation}`;
    if (
      (rule.signIn === 'ALWAYS' || this.store.enabled()) &&
      (!actor || (!actor.permissions.includes('ADMIN') && !actor.permissions.includes(rule.permission)))
    ) {
      this.audit(actor, operation, 'DENIED');
      throw new Error('Sign in with an operator account authorized for this operation');
    }
    if (actor) {
      this.sessions.get(invocation.senderId)!.expiresAt = this.now() + sessionDurationMs;
      this.changed();
    }
    if (!this.store.enabled() && !actor) return this.context.run(null, next);
    this.audit(actor, operation, 'ACCEPTED');
    try {
      const result = await this.context.run(actor, next);
      this.audit(actor, operation, 'RETURNED');
      return result;
    } catch (error) {
      this.audit(actor, operation, 'THREW');
      throw error;
    }
  }
  private actor(senderId: number): OperatorAccount | null {
    const session = this.sessions.get(senderId);
    if (!session) return null;
    const account = this.store.accounts().find((value) => value.id === session.accountId);
    if (session.expiresAt <= this.now() || !account || account.disabled) {
      this.sessions.delete(senderId);
      return null;
    }
    return publicAccount(account);
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  private assertAdmin(senderId: number) {
    if (!this.actor(senderId)?.permissions.includes('ADMIN'))
      throw new Error('An authenticated administrator is required');
  }
  private audit(actor: OperatorAccount | null, operation: string, outcome: OperatorAuditEntry['outcome']) {
    this.store.appendAudit({
      id: randomUUID(),
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      operation,
      outcome,
      recordedAt: new Date(this.now()).toISOString(),
    });
  }
}
function publicAccount({ salt: _salt, passwordHash: _hash, ...account }: StoredOperatorAccount): OperatorAccount {
  return account;
}
function hashPassword(password: string, salt: string, cost: number): Promise<string> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 64, { N: cost, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key.toString('hex')),
    ),
  );
}
