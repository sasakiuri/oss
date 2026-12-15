// SPDX-License-Identifier: MIT
import { hasTable, writeTransaction } from '../../ledger/ledger-transaction.mjs';

import { caseDesk, listProcedureResources, procedureResource } from './case-desk.mjs';
import { recordEntryApplications, signedEntryOrder } from './entry-decision-application.mjs';
import { requireValue } from './procedure-case.mjs';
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
  apply(w, actor, cmd, bytes = Buffer.from(JSON.stringify(cmd))) {
    requireValue(!this.readOnly, 'READ_ONLY_MODE', 403);
    return writeTransaction(this.db, () => executeProcedureCommand(this, w, actor, cmd, bytes));
  }
  get(w, actor, kind, id, revision) {
    return procedureResource(this, w, actor, kind, id, revision);
  }
  list(w, actor, kind, after, limit) {
    return listProcedureResources(this, w, actor, kind, after, limit);
  }
  caseDesk(w, actor, id) {
    return caseDesk(this, w, actor, id);
  }
  signedEntryOrder(actor, decisionId, entryId) {
    return signedEntryOrder(this, actor, decisionId, entryId);
  }
  recordEntryApplications(edition, entries, actor) {
    recordEntryApplications(this, edition, entries, actor);
  }
}
