// SPDX-License-Identifier: MIT
// @ts-check
import { ArchivedCollectionSeals } from './archive-collection-seals.mjs';
import { ArchivedResultInputs } from './archived-result-inputs.mjs';
import { AuthorityRegistry } from './authority-registry.mjs';
import { BlobStore } from './blob-store.mjs';
import { CaseEntries } from './case-entries.mjs';
import { CaseStore } from './case-store.mjs';
import { DeliberationStore } from './deliberation.mjs';
import { openExhibitionClocks } from './exhibition-timing.mjs';
import { FeeRegister } from './fee-register.mjs';
import { FinalCertification } from './final-certification.mjs';
import { MeetCloseout } from './meet-closeout.mjs';
import { OfficialsReports } from './officials-reports.mjs';
import { ReceiptCoverage } from './receipt-coverage.mjs';
import { ResultCandidates } from './result-candidates.mjs';
import { ScheduleProposals } from './schedule-proposals.mjs';
import { ScheduledRuns } from './scheduled-runs.mjs';
import { TechnicalMeetings } from './technical-meetings.mjs';
import { VenueResults } from './venue-results.mjs';
import { VenueStore } from './venue-sync/store.mjs';

/**
 * Builds the Node's stores on an open ledger. Each store is constructed as `new Store(db, { ...collaborators,
 * readOnly })` with the stores it uses, which are built before it; the self-hashed ArchivedResultInputs keeps its
 * positional signature. Constructors declare their tables, so this runs inside openLedger's initialization
 * transaction. tests/ledger-schema.test.mjs pins the resulting schema.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config The service configuration.
 * @param {boolean} readOnly
 * @param {{ commitDelivery: () => void }} receipts Commits a verified venue delivery together with the queued
 *   receipts.
 */
export function composeStores(db, config, readOnly, { commitDelivery }) {
  const meetCloseout = new MeetCloseout(db, { config });
  const cases = new CaseStore(db, { readOnly });
  const blobs = new BlobStore(db, {
    readOnly,
    quotaBytes: config.blobQuotaBytes,
    ownerQuotaBytes: config.blobOwnerQuotaBytes,
  });
  const venueResults = new VenueResults(db, { blobs, config });
  const archivedInputs = new ArchivedResultInputs(db, venueResults, readOnly, config.archiveQuarantineLimits);
  const coverage = new ReceiptCoverage(db, { blobs, config });
  // Result candidates and certification review the filed cases.
  const entries = new CaseEntries(db, { readOnly, cases, blobs });
  const candidates = new ResultCandidates(db, {
    config,
    venueResults,
    coverage,
    archivedInputs,
    blobs,
    entries,
    readOnly,
  });
  const certification = new FinalCertification(db, {
    config,
    candidates,
    venueResults,
    coverage,
    blobs,
    entries,
    readOnly,
  });
  const fees = new FeeRegister(db, { blobs, readOnly });
  const meetings = new TechnicalMeetings(db, { blobs, readOnly });
  const scheduledRuns = new ScheduledRuns(db, { config, readOnly });
  const collectionSeals = new ArchivedCollectionSeals(db, { venueResults, readOnly });
  const scheduleProposals = new ScheduleProposals(db, { blobs, readOnly });
  const authority = new AuthorityRegistry(db, { readOnly, blobs });
  const reports = new OfficialsReports(db, { entries, blobs, readOnly });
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
