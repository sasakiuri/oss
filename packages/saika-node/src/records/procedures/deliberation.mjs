// SPDX-License-Identifier: MIT
// @ts-check
import { hasTable, writeTransaction } from '../../ledger/ledger-transaction.mjs';
import { requireValue } from '../../wire.mjs';

import { caseDesk, listProcedureResources, procedureResource } from './case-desk.mjs';
import { recordEntryApplications, signedEntryOrder } from './entry-decision-application.mjs';
import { executeProcedureCommand } from './procedure-operations.mjs';

/**
 * The procedure store of a ledger: the commands of procedure officials (procedure-operations.mjs), their reads and
 * case desk (case-desk.mjs), and the entry orders venues apply (entry-decision-application.mjs). The modules of
 * this folder receive the store as `store` and use its ledger, collaborators, owner identity and clock.
 */
export class DeliberationStore {
  /**
   * Receives each procedural case revision as a venue case marker. The composition connects venue replication.
   * @type {((marker: { caseId: string, receiptNumber: string, caseRevision: string, caseDigest: string }) => void) | undefined}
   */
  onCaseRevision;
  /**
   * The appointments read during the current call, by workspace and scope (procedure-mandates.mjs). A command or
   * read checks several mandates against the same appointment list.
   * @type {Map<string, any[]> | undefined}
   */
  appointments;
  /** @type {any} */ db;
  /** @type {any} */ entries;
  /** @type {any} */ blobs;
  /** @type {any} */ resolvePolicy;
  /** @type {any} */ scheduledRuns;
  /** @type {any} */ venueResults;
  /** @type {any} */ exhibitionClocks;
  /** @type {boolean} */ readOnly;
  /** @type {string | undefined} */ ownerNodeId;
  /** @type {string | undefined} */ ownerEpoch;
  /** @type {() => number} */ clock;
  /** @type {boolean} */ available;

  constructor(
    db,
    {
      entries,
      blobs,
      venueResults,
      exhibitionClocks,
      scheduledRuns,
      resolvePolicy,
      readOnly = false,
      ownerNodeId,
      ownerEpoch,
      clock = Date.now,
    },
  ) {
    Object.assign(this, {
      db,
      entries,
      blobs,
      resolvePolicy,
      scheduledRuns,
      venueResults,
      exhibitionClocks,
      readOnly,
      ownerNodeId,
      ownerEpoch,
      clock,
    });
    this.available = hasTable(db, 'procedure_records');
  }
  /** Runs one call of the store with its own appointment reads. */
  #call(task) {
    if (this.appointments) return task();
    this.appointments = new Map();
    try {
      return task();
    } finally {
      this.appointments = undefined;
    }
  }
  apply(w, actor, cmd, bytes = Buffer.from(JSON.stringify(cmd))) {
    requireValue(!this.readOnly, 'READ_ONLY_MODE', 403);
    return this.#call(() => writeTransaction(this.db, () => executeProcedureCommand(this, w, actor, cmd, bytes)));
  }
  get(w, actor, kind, id, revision) {
    return this.#call(() => procedureResource(this, w, actor, kind, id, revision));
  }
  list(w, actor, kind, after, limit) {
    return this.#call(() => listProcedureResources(this, w, actor, kind, after, limit));
  }
  caseDesk(w, actor, id) {
    return this.#call(() => caseDesk(this, w, actor, id));
  }
  signedEntryOrder(actor, decisionId, entryId) {
    return this.#call(() => signedEntryOrder(this, actor, decisionId, entryId));
  }
  recordEntryApplications(edition, entries, actor) {
    this.#call(() => recordEntryApplications(this, edition, entries, actor));
  }
}
