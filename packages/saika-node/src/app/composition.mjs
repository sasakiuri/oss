// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { ArchivedResultInputs } from '../archived-result-inputs.mjs';
import { AuthorityRegistry } from '../authority-registry.mjs';
import { ArchivedCollectionSeals } from '../records/archive/archive-collection-seals.mjs';
import { CaseEntries } from '../records/cases/case-entries.mjs';
import { CaseStore } from '../records/cases/case-store.mjs';
import { BlobStore } from '../records/evidence/blob-store.mjs';
import { FeeRegister } from '../records/office/fee-register.mjs';
import { MeetCloseout } from '../records/office/meet-closeout.mjs';
import { OfficialsReports } from '../records/office/officials-reports.mjs';
import { ReceiptCoverage } from '../records/office/receipt-coverage.mjs';
import { ScheduleProposals } from '../records/office/schedule-proposals.mjs';
import { ScheduledRuns } from '../records/office/scheduled-runs.mjs';
import { TechnicalMeetings } from '../records/office/technical-meetings.mjs';
import { DeliberationStore } from '../records/procedures/deliberation.mjs';
import { openExhibitionClocks } from '../records/procedures/exhibition-clocks.mjs';
import { FinalCertification } from '../records/results/final-certification.mjs';
import { ResultCandidates } from '../records/results/result-candidates.mjs';
import { VenueResults } from '../records/results/venue-results.mjs';
import { VenueStore } from '../venue-sync/store.mjs';

import { resultGrantDigest } from './auth.mjs';

/**
 * Builds the Node's stores on an open ledger. Each store is constructed as `new Store(db, { ...collaborators })`
 * with the stores it uses, which are built before it, and `readOnly` where it refuses writes; the self-hashed
 * ArchivedResultInputs keeps its positional signature. The ledger schema (ledger/schema.mjs) exists before the
 * stores are built; construction runs inside openLedger's initialization transaction, together with the sections
 * that configured features create.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {import('./node-config.mjs').StoreConfig} config
 * @param {boolean} readOnly
 * @param {{ commitDelivery: () => void, clock?: () => number }} options `commitDelivery` commits a verified venue
 *   delivery together with the queued receipts; `clock` is the time every case, register and procedure store
 *   records (default: Date.now).
 */
export function composeStores(db, config, readOnly, { commitDelivery, clock = () => Date.now() }) {
  const meetCloseout = new MeetCloseout(db, { config, clock });
  const cases = new CaseStore(db, { readOnly, clock });
  const blobs = new BlobStore(db, {
    readOnly,
    clock,
    quotaBytes: config.blobQuotaBytes,
    ownerQuotaBytes: config.blobOwnerQuotaBytes,
  });
  const venueResults = new VenueResults(db, { blobs, config });
  const archivedInputs = new ArchivedResultInputs(db, venueResults, readOnly, config.archiveQuarantineLimits);
  const coverage = new ReceiptCoverage(db, { blobs, config, clock });
  // Result candidates and certification review the filed cases.
  const entries = new CaseEntries(db, { readOnly, cases, blobs, clock });
  const candidates = new ResultCandidates(db, {
    config,
    venueResults,
    coverage,
    archivedInputs,
    blobs,
    entries,
  });
  const certification = new FinalCertification(db, {
    config,
    candidates,
    venueResults,
    coverage,
    blobs,
    entries,
    grantDigest: resultGrantDigest,
  });
  const fees = new FeeRegister(db, { blobs, readOnly, clock });
  const meetings = new TechnicalMeetings(db, { blobs, clock });
  const scheduledRuns = new ScheduledRuns(db, { config, readOnly, clock });
  const collectionSeals = new ArchivedCollectionSeals(db, { venueResults });
  const scheduleProposals = new ScheduleProposals(db, { blobs, clock });
  const authority = new AuthorityRegistry(db, { readOnly, blobs, clock });
  const reports = new OfficialsReports(db, { entries, blobs, clock });
  const deliberations = new DeliberationStore(db, {
    venueResults,
    exhibitionClocks: openExhibitionClocks(db, config, readOnly),
    scheduledRuns,
    entries,
    blobs,
    readOnly,
    resolvePolicy: (workspace, meet, policyId) => authority.resolvePolicy(workspace, meet, policyId),
    ownerNodeId: config.nodeId,
    ownerEpoch: config.ownerEpoch,
    clock,
  });
  const venue =
    !readOnly && config.venueSync ? new VenueStore(db, { config: config.venueSync, commitDelivery }) : undefined;

  // A filed venue submission updates the decisions, archived inputs and certifications that depend on it.
  venueResults.onSubmission = (edition, filed, actor) => {
    deliberations.recordEntryApplications(edition, filed, actor);
    archivedInputs.filed(edition, filed);
    certification.venueChanged(edition);
  };
  // A procedural case revision is replicated to the venues while the exchange sends.
  if (venue)
    deliberations.onCaseRevision = (marker) => {
      if (venue.sending) venue.enqueue(marker);
    };

  return {
    meetCloseout,
    cases,
    blobs,
    venueResults,
    archivedInputs,
    coverage,
    entries,
    candidates,
    certification,
    fees,
    meetings,
    scheduledRuns,
    collectionSeals,
    scheduleProposals,
    authority,
    reports,
    deliberations,
    venue,
  };
}
