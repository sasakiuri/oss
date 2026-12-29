// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { CheckpointWorker } from '../ledger/checkpoint-worker.mjs';
import { CommandLedger } from '../ledger/command-ledger.mjs';
import { bindServiceIdentity, checkLedgerFile, openLedger } from '../ledger/ledger-format.mjs';
import { localLedgerPath } from '../ledger/ledger-location.mjs';
import { hasTable } from '../ledger/ledger-transaction.mjs';
import { acquireWriterLease } from '../ledger/writer-lease.mjs';
import { utcClockTick } from '../records/cases/utc-instant.mjs';
import { servedRosterRuling } from '../records/procedures/office-roster-ruling.mjs';
import { NativePublicationReader } from '../records/results/native-publication-reader.mjs';
import { openVenueAuthorityFence } from '../venue-sync/venue-authority-fence.mjs';
import { ApiError, problem, readCommand } from '../wire.mjs';

import { composeStores } from './composition.mjs';
import { withEnrollmentGrants } from './grant-file.mjs';
import { ReceiptBatcher } from './receipt-batcher.mjs';
import { batchedOperations, commandOf, roleOf } from './roles.mjs';

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').CommandResult} CommandResult
 * @typedef {ReturnType<typeof composeStores>} Stores
 * @typedef {NodeStore} App The composed Node as the roles registry and the routes use it.
 */

/**
 * The Node on one ledger: the stores built by composeStores, command execution through the roles registry,
 * grouped receipt filing and the background checkpoint. Its store fields are those of composeStores, which the
 * constructor assigns; each field takes its type from Stores.
 */

export class NodeStore {
  /** @type {Stores['meetCloseout']} */
  meetCloseout;
  /** @type {Stores['cases']} */
  cases;
  /** @type {Stores['blobs']} */
  blobs;
  /** @type {Stores['venueResults']} */
  venueResults;
  /** @type {Stores['archivedInputs']} */
  archivedInputs;
  /** @type {Stores['coverage']} */
  coverage;
  /** @type {Stores['entries']} */
  entries;
  /** @type {Stores['candidates']} */
  candidates;
  /** @type {Stores['certification']} */
  certification;
  /** @type {Stores['fees']} */
  fees;
  /** @type {Stores['meetings']} */
  meetings;
  /** @type {Stores['scheduledRuns']} */
  scheduledRuns;
  /** @type {Stores['collectionSeals']} */
  collectionSeals;
  /** @type {Stores['scheduleProposals']} */
  scheduleProposals;
  /** @type {Stores['authority']} */
  authority;
  /** @type {Stores['reports']} */
  reports;
  /** @type {Stores['deliberations']} */
  deliberations;
  /** @type {Stores['venue']} */
  venue;
  /** @type {CommandLedger} */
  commands;
  #receipts;
  #checkpoint;
  #localIdentityConflict;
  #authorityFence;

  /** @param {import('./node-config.mjs').StoreConfig} config */
  constructor(config) {
    config = { ...config, database: localLedgerPath(config.database) };
    this.config = config;
    checkLedgerFile(config);
    this.lease = config.mode === 'ACTIVE' ? acquireWriterLease(config.database) : null;
    try {
      this.db = openLedger(config, (db, readOnly) => {
        this.commands = new CommandLedger(db);
        const receipts = (this.#receipts = new ReceiptBatcher(db));
        Object.assign(this, composeStores(db, config, readOnly, { commitDelivery: () => receipts.flush(true) }));
      });
      if (hasTable(this.db, 'venue_identity_conflicts')) {
        this.#localIdentityConflict = this.db.prepare(
          'SELECT 1 FROM venue_identity_conflicts JOIN venue_identities USING(node,epoch) WHERE is_local=1 AND active=1 LIMIT 1',
        );
      }
      if (this.#localIdentityConflict && config.mode === 'ACTIVE') {
        const local = this.db.prepare('SELECT node,epoch FROM venue_identities WHERE is_local=1 AND active=1').get();
        if (local) this.#authorityFence = openVenueAuthorityFence(this.db, config, local);
      }
      if (config.mode === 'ACTIVE') this.published = new NativePublicationReader(config);
      if (this.venue) {
        // Only an active service with a resolved venue configuration constructs a venue store.
        const venue = /** @type {ReturnType<typeof import('../venue-sync/venue-config.mjs').readVenueConfig>} */ (
          config.venueSync
        );
        this.#checkpoint = new CheckpointWorker(this.db, {
          database: config.database,
          nodeId: venue.self.id,
        });
      }
      this.candidates.schedule();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Binds the service's TLS identity to the ledger (see bindServiceIdentity). */
  bindServiceIdentity(certificate) {
    bindServiceIdentity(this.db, this.config, certificate);
  }

  /** The roster ruling filed with the clerk's case, as served to the receipt desk. */
  rosterRuling(principal, caseId) {
    return servedRosterRuling(this.db, principal, this.cases.get(principal.workspaceId, principal, caseId));
  }

  supportedCommands(principal) {
    const operations = this.#enrolledCommands(principal);
    // Original filings and their exhibits can still be collected at an isolated desk.
    if (roleOf(principal.permission)?.localFiling || !operations.length || !this.#authorityHold()) return operations;
    return [];
  }

  #authorityHold() {
    if (this.#localIdentityConflict?.get())
      return new ApiError(409, 'VENUE_IDENTITY_CONFLICT', 'Review the conflicting venue enrollment.');
    if (this.#authorityFence && !this.#authorityFence.permits())
      return new ApiError(
        409,
        'VENUE_AUTHORITY_FENCE_REQUIRED',
        'Obtain the independent witness permit for this Node process.',
      );
    return null;
  }

  #enrolledCommands(principal) {
    const role = roleOf(principal.permission);
    if (this.config.mode !== 'ACTIVE' || !role) return [];
    const operations = Object.keys(role.commands);
    return role.available ? role.available(this, principal, operations) : operations;
  }

  result(principal, id) {
    const outcome = this.commands.outcome(id, principal.principalId);
    if (!outcome) throw new ApiError(404, 'NOT_FOUND');
    const { result } = outcome;
    if (!commandOf(principal.permission, result.operation)) throw new ApiError(404, 'NOT_FOUND');
    this.checkResultAccess(principal, result);
    return result;
  }

  /** @param {CommandResult} result */
  checkResultAccess(principal, result) {
    commandOf(principal.permission, result.operation)?.resultAccess?.(this, principal, result);
  }

  submit(principal, bytes, currentPrincipal = () => principal) {
    return this.#submit(principal, bytes, currentPrincipal, false);
  }

  submitRequest(principal, bytes, identify) {
    return this.#submit(principal, bytes, identify, true);
  }

  #submit(principal, bytes, currentPrincipal, fromRequest) {
    const cmd = readCommand(bytes);
    // The HTTP handler authenticated before reading the body. Recheck when executing the command.
    const queueReceipt = fromRequest && batchedOperations.has(cmd.operation);
    if (fromRequest && !queueReceipt) principal = currentPrincipal();
    const { workspaceId } = this.config;
    if (cmd.workspaceId !== workspaceId) throw new ApiError(404, 'NOT_FOUND');
    if (!this.#enrolledCommands(principal).includes(cmd.operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    const command = commandOf(principal.permission, cmd.operation);
    if (queueReceipt) {
      this.#checkpoint?.noteFiling();
      return this.#receipts.queue(bytes.byteLength, () => {
        const actor = currentPrincipal();
        if (!command.batch.every((key) => actor[key] === principal[key])) throw new ApiError(412, 'PRINCIPAL_CHANGED');
        return this.#commitCommand(actor, cmd, bytes, { groupedReceipt: true });
      });
    }
    this.#receipts.flush();
    const { prepare } = command;
    if (prepare && (prepare.when?.(cmd) ?? true) && !this.commands.has(cmd.commandId)) {
      const hold = this.#authorityHold();
      if (hold) throw hold;
      if (utcClockTick(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      return prepare.run(this, principal, cmd).then((prepared) => {
        const actor = currentPrincipal();
        if (
          !prepare.rebind.every((field) => actor[field] === principal[field]) ||
          (prepare.recheckCapability && !this.supportedCommands(actor).includes(cmd.operation))
        )
          throw new ApiError(403, prepare.refusal);
        return this.#commitCommand(actor, cmd, bytes, { prepared });
      });
    }
    if (command.enrollmentGrants)
      return withEnrollmentGrants(this.config.grants, (grants) => {
        command.enrollmentGrants(this, principal, grants);
        return this.#commitCommand(principal, cmd, bytes, { prepared: grants });
      });
    return this.#commitCommand(principal, cmd, bytes);
  }

  /**
   * Executes the command once in its transaction (a savepoint of the receipt group when grouped) and records its
   * result, or replays the recorded result of the same command.
   * @param {import('./auth.mjs').Principal} principal
   * @param {ReturnType<typeof readCommand>} cmd
   * @param {Buffer} bytes
   * @param {{ prepared?: any, groupedReceipt?: boolean }} [options] `prepared`: the value of the command's
   *   preparation or enrollment-grant check.
   */
  #commitCommand(principal, cmd, bytes, { prepared, groupedReceipt = false } = {}) {
    const role = roleOf(principal.permission);
    const command = commandOf(principal.permission, cmd.operation);
    const digest = createHash('sha256').update(canonicalizeWireJson(bytes)).digest('hex');
    if (command.measure) prepared = command.measure(this, principal, cmd);
    /** @type {(status: number, result: CommandResult) => void} */
    const save = (status, result) =>
      this.commands.record(cmd.commandId, principal.principalId, digest, { status, result });
    this.db.exec(groupedReceipt ? 'SAVEPOINT office_receipt' : 'BEGIN IMMEDIATE');
    let open = true;
    const finish = () => {
      this.db.exec(groupedReceipt ? 'RELEASE office_receipt' : 'COMMIT');
      open = false;
    };
    try {
      const record = this.commands.find(cmd.commandId);
      if (record) {
        if (record.principal !== principal.principalId) throw new ApiError(404, 'NOT_FOUND');
        if (record.digest !== digest) throw new ApiError(409, 'COMMAND_ID_CONFLICT');
        const { status, result } = record.outcome;
        this.checkResultAccess(principal, result);
        finish();
        if (result.phase === 'REJECTED') {
          throw Object.assign(new ApiError(status, result.problem.code, result.problem.message), {
            recordedProblem: result.problem,
          });
        }
        return { ...result, replayed: true };
      }
      if (!role.localFiling) {
        const hold = this.#authorityHold();
        if (hold) throw hold;
      }
      if (utcClockTick(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      const ref = command.handle(this, principal, cmd, bytes, prepared);
      /** @satisfies {CommandResult} */
      const result = {
        commandId: cmd.commandId,
        operation: cmd.operation,
        targetId: cmd.targetId,
        phase: 'COMMITTED',
        resultRef: ref,
        replayed: false,
      };
      const dependency = command.reviewsPublications ?? role.reviewsPublications;
      if (dependency) this.certification.reviewPublications(principal, cmd, dependency);
      if (this.venue) command.replicate?.(this.venue, cmd, ref);
      save(200, result);
      finish();
      command.afterCommit?.(this);
      return result;
    } catch (error) {
      try {
        if (error.commitState === true) {
          const failure = problem(error);
          error.recordedProblem = { ...failure.body, commandId: cmd.commandId, targetId: cmd.targetId };
          save(failure.status, {
            commandId: cmd.commandId,
            targetId: cmd.targetId,
            operation: cmd.operation,
            phase: 'REJECTED',
            resultRef: null,
            replayed: false,
            problem: error.recordedProblem,
          });
          finish();
        }
      } finally {
        if (open && this.db.isTransaction)
          this.db.exec(groupedReceipt ? 'ROLLBACK TO office_receipt; RELEASE office_receipt' : 'ROLLBACK');
      }
      throw error;
    }
  }

  close() {
    try {
      this.#receipts?.flush();
      this.published?.close();
      this.candidates?.close();
      this.archivedInputs?.reader.close();
      // close() is synchronous. Keep the writer's lease while the checkpoint connection closes.
      this.#checkpoint?.close();
      this.#checkpoint = undefined;
      this.db?.close();
      this.#authorityFence?.stopped?.();
      this.#authorityFence = undefined;
    } finally {
      this.lease?.close();
    }
  }
}
