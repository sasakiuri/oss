// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The grantable permissions, in the order capabilities and enrollment list them. Each role states:
// - terms: the assignment its grant binds, checked at enrollment and on each request;
// - personBound: requests may pin the person (If-Saika-Person) and capabilities name them;
// - resultGrant: the grant is pinned by ID and digest in result certification;
// - localApprovals: the principal reads the operator's local approval file;
// - localFiling: original filings that an isolated desk may still collect during an authority hold;
// - commands: the operations it may submit, in the order capabilities report them, and how each is executed;
// - available: which of these operations its current assignment offers;
// - resources: the resource kinds it can list and read.
import { authorityOperations } from '../authority-registry.mjs';
import { effectOwnerBindings } from '../records/authority/effect-owners.mjs';
import { publicProcedureKinds } from '../records/cases/procedure-records.mjs';
import { appliesEffect } from '../records/procedures/decision-effects.mjs';
import { procedureOperations } from '../records/procedures/procedure-operations.mjs';
import { ApiError, resourceRef, validateRecord } from '../wire.mjs';

/**
 * @typedef {import('./auth.mjs').Principal} Principal
 * @typedef {import('./node-store.mjs').App} App
 * @typedef {import('@sasakiuri/saika-protocol/v3').Command} Command
 * @typedef {import('@sasakiuri/saika-protocol/v3').CommandResult} CommandResult
 * @typedef {Command['operation']} Operation
 * @typedef {ReturnType<typeof resourceRef>} ResourceRef
 */
/**
 * @template {Operation} K
 * @typedef {Extract<Command,{operation:K}>} CommandFor
 */
/**
 * @template {Operation} K
 * @typedef {object} Preparation Asynchronous work before a command's first execution, outside the transaction.
 * @property {(cmd: CommandFor<K>) => boolean} [when] Prepare only these commands.
 * @property {(app: App, principal: Principal, cmd: CommandFor<K>) => Promise<any>} run Its value is passed to `handle`.
 * @property {readonly string[]} rebind Principal fields that must be unchanged when the command executes.
 * @property {string} refusal 403 code when they changed.
 * @property {boolean} [recheckCapability] The current principal must still be offered the command.
 */
/**
 * @template {Operation} K
 * @typedef {object} CommandSpec
 * @property {(app: App, actor: Principal, cmd: CommandFor<K>, bytes: Buffer, prepared?: any) => ResourceRef} handle
 *   Executes the command in its transaction and returns the result reference.
 * @property {(app: App, principal: Principal, cmd: CommandFor<K>) => any} [measure] Runs before the transaction on each
 *   execution; its value is passed to `handle`.
 * @property {Preparation<K>} [prepare]
 * @property {(app: App, principal: Principal, grants: any[]) => void} [enrollmentGrants] Runs under the enrollment
 *   lock on the stored grants and throws to refuse the command; `handle` receives the grants.
 * @property {PublicationDependency} [reviewsPublications] The dependency of current result publications that the
 *   command may change; they are reviewed after it commits. Default: the role's.
 * @property {readonly string[]} [batch] Requests are filed together in grouped transactions; these principal fields
 *   must be unchanged when each is filed.
 * @property {(venue: any, cmd: CommandFor<K>, ref: ResourceRef) => void} [replicate] Sends the filing to the venues.
 * @property {(app: App) => void} [afterCommit]
 * @property {(app: App, principal: Principal, result: CommandResult) => void} [resultAccess] Throws when the principal may no
 *   longer read the recorded result's resource.
 */
/**
 * @typedef {object} ResourceSpec
 * @property {(app: App, principal: Principal, after: string | null, limit: number, caseId: string | null) => string[]} list
 * @property {(app: App, principal: Principal, id: string, revision?: string) => any} get
 * @property {boolean} [caseFilter] The list accepts `caseId`.
 * @property {boolean} [revisions] An item can be read at a `revision`.
 * @property {(app: App, principal: Principal, id: string) => any} [caseDesk] Answers `deskActions=1`.
 *
 * @typedef {object} RoleSpec
 * @property {(grant: any) => Record<string, any>} terms
 * @property {boolean} [personBound]
 * @property {boolean} [resultGrant]
 * @property {boolean} [localApprovals]
 * @property {boolean} [localFiling]
 * @property {{ readonly [K in Operation]?:CommandSpec<K> }} commands
 * @property {(app: App, principal: Principal, operations: string[]) => string[]} [available]
 * @property {Readonly<Record<string, ResourceSpec>>} resources
 * @property {PublicationDependency} [reviewsPublications] The default of its commands.
 *
 * @typedef {'cases' | 'rules' | 'coverage'} PublicationDependency What a current result publication depends on:
 *   the cases of its scope, an adopted rule edition or the receipt coverage of its scope.
 */

function assignedCases(caseIds) {
  if (!Array.isArray(caseIds) || !caseIds.length || caseIds.length > 256 || new Set(caseIds).size !== caseIds.length)
    throw new ApiError(403, 'INVALID_CASE_ASSIGNMENT');
  for (const id of caseIds) validateRecord('Id', id);
  return [...caseIds].sort();
}

const noTerms = () => ({});

function resultOfficialTerms(grant) {
  const terms = {
    scopeId: validateRecord('Id', grant.scopeId),
    scopeDigest: validateRecord('Digest', grant.scopeDigest),
    personId: validateRecord('Id', grant.personId),
  };
  if (
    grant.permission === 'result-publisher' ||
    grant.appointmentId !== undefined ||
    grant.appointmentGeneration !== undefined
  )
    Object.assign(terms, {
      appointmentId: validateRecord('Id', grant.appointmentId),
      appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
    });
  return terms;
}

function venueSubmitterTerms(grant) {
  return {
    scopeId: validateRecord('Id', grant.scopeId),
    scopeDigest: validateRecord('Digest', grant.scopeDigest),
    venueId: validateRecord('Id', grant.venueId),
    sourceEpoch: validateRecord('Id', grant.sourceEpoch),
    ...(grant.resultOwner !== undefined && { resultOwner: validateRecord('VenueResultOwner', grant.resultOwner) }),
    personId: validateRecord('Id', grant.personId),
    appointmentId: validateRecord('Id', grant.appointmentId),
    appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
  };
}

function candidatePreparerTerms(grant) {
  const terms = {
    scopeId: validateRecord('Id', grant.scopeId),
    scopeDigest: validateRecord('Digest', grant.scopeDigest),
  };
  if (grant.prepareCandidates !== undefined && typeof grant.prepareCandidates !== 'boolean')
    throw new ApiError(403, 'INVALID_CANDIDATE_GRANT');
  if (grant.prepareCandidates)
    Object.assign(terms, {
      prepareCandidates: true,
      personId: grant.personId == null ? null : validateRecord('Id', grant.personId),
    });
  return terms;
}

function clerkTerms(grant) {
  return { personId: grant.personId == null ? null : validateRecord('Id', grant.personId) };
}

function appointedTerms(grant) {
  return {
    personId: validateRecord('Id', grant.personId),
    appointmentId: validateRecord('Id', grant.appointmentId),
    appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
  };
}

function appointedCaseTerms(grant) {
  return { ...appointedTerms(grant), caseIds: assignedCases(grant.caseIds) };
}

/** A procedure official is assigned cases and may carry one owner binding per owned decision effect. */
export function officialGrantTerms(grant) {
  const { caseIds, personId } = grant;
  const terms = { personId: validateRecord('Id', personId), caseIds: assignedCases(caseIds) };
  for (const { field, invalidCode } of Object.values(effectOwnerBindings)) {
    const binding = grant[field];
    if (binding === undefined) continue;
    if (!binding || Object.keys(binding).length !== 2) throw new ApiError(403, invalidCode);
    terms[field] = { nodeId: validateRecord('Id', binding.nodeId), epoch: validateRecord('Id', binding.epoch) };
  }
  return terms;
}

/** @returns {ResourceSpec} */
const certificationResource = (kind) => ({
  list: (app, principal, after, limit) => app.certification.list(principal, kind, after, limit),
  get: (app, principal, id) => app.certification.get(principal, kind, id),
});
const resultCertificationResources = Object.fromEntries(
  ['result-candidates', 'candidate-approvals', 'preliminary-issues', 'final-certifications', 'notices'].map((kind) => [
    kind,
    certificationResource(kind),
  ]),
);

/** The result official's grant must be unchanged when a certification command executes. */
const recheckResultGrant = (app, principal, grants) => app.certification.checkGrant(principal, grants);

/** @satisfies {CommandSpec<'ApproveCandidate'|'IssuePreliminaryResults'|'CertifyFinalResults'>} */
const certify = {
  handle: (app, actor, cmd, bytes, grants) => app.certification.apply(actor, cmd, bytes, grants),
  enrollmentGrants: recheckResultGrant,
  resultAccess: (app, principal, result) =>
    app.certification.get(principal, result.resultRef.kind, result.resultRef.id),
};

/** @type {ResourceSpec} */
const venueSubmissions = {
  list: (app, principal, after, limit) => app.venueResults.list(principal, after, limit),
  get: (app, principal, id) => app.venueResults.get(principal, id),
};

/** @returns {ResourceSpec} */
const authorityResource = (kind, revisions = true) => ({
  list: (app, principal, after, limit) => app.authority.list(principal.workspaceId, principal, kind, after, limit),
  get: (app, principal, id, revision) => app.authority.get(principal.workspaceId, principal, kind, id, revision),
  revisions,
  ...(kind === 'cases'
    ? { caseDesk: (app, principal, id) => app.deliberations.caseDesk(principal.workspaceId, principal, id) }
    : {}),
});

/** @satisfies {CommandSpec<keyof typeof authorityOperations>} */
const registerAuthority = {
  handle: (app, actor, cmd, bytes) => app.authority.apply(app.config.workspaceId, actor, cmd, bytes),
};

/** @satisfies {CommandSpec<keyof typeof procedureOperations>} */
const deliberate = {
  handle: (app, actor, cmd, bytes) => app.deliberations.apply(app.config.workspaceId, actor, cmd, bytes),
  resultAccess(app, principal, result) {
    if (!result.resultRef) throw new ApiError(404, 'NOT_FOUND');
    app.deliberations.get(app.config.workspaceId, principal, result.resultRef.kind, result.resultRef.id);
  },
};
/** @returns {ResourceSpec} */
const deliberationResource = (kind, revisions = false) => ({
  list: (app, principal, after, limit) => app.deliberations.list(principal.workspaceId, principal, kind, after, limit),
  get: (app, principal, id, revision) => app.deliberations.get(principal.workspaceId, principal, kind, id, revision),
  revisions,
  ...(kind === 'cases'
    ? { caseDesk: (app, principal, id) => app.deliberations.caseDesk(principal.workspaceId, principal, id) }
    : {}),
});

/** @satisfies {CommandSpec<'HoldEvidence'|'ReleaseEvidenceHold'>} */
const holdEvidence = {
  handle: (app, actor, cmd, bytes) => app.blobs.holds.apply(actor, cmd, bytes, app.blobs),
  resultAccess: (app, principal, result) => app.blobs.holds.get(principal, result.targetId),
};

/** @satisfies {CommandSpec<'GenerateOfficialsReport'|'RecordReportDispatch'>} */
const fileReport = {
  handle: (app, actor, cmd) =>
    cmd.operation === 'GenerateOfficialsReport' ? app.reports.generate(actor, cmd) : app.reports.dispatch(actor, cmd),
  resultAccess(app, principal, result) {
    if (!result.resultRef) throw new ApiError(404, 'NOT_FOUND');
    app.reports.get(principal, result.resultRef.kind, result.resultRef.id);
  },
};
/** @returns {ResourceSpec} */
const reportResource = (kind) => ({
  list: (app, principal, after, limit) => app.reports.list(principal, kind, after, limit),
  get: (app, principal, id) => app.reports.get(principal, kind, id),
});

/** @type {(venue: any, cmd: CommandFor<'RecordCaseReceipt'|'RecordAppealReceipt'>) => void} */
const replicateReceipt = (venue, cmd) => venue.replicateReceipt(cmd.payload.caseId);
/** @type {(venue: any, cmd: Command, ref: ResourceRef) => void} */
const replicateEntry = (venue, _cmd, ref) => venue.replicateEntry(ref.id);

/** @satisfies {CommandSpec<'RecordPartySubmission'|'RecordExternalDecisionEvidence'>} */
const appendCaseEntry = {
  handle: (app, actor, cmd, bytes) => app.entries.append(app.config.workspaceId, actor, cmd, bytes),
  replicate: replicateEntry,
};

/**
 * @param {{ nodeId: string, epoch: string } | undefined} binding
 * @param {Pick<import('./node-config.mjs').StoreConfig, 'nodeId' | 'ownerEpoch'>} config
 */
const ownedBy = (binding, { nodeId, ownerEpoch }) =>
  binding && binding.nodeId === nodeId && binding.epoch === ownerEpoch;
const issuingOperations = [
  'DraftDecision',
  'IssueDecision',
  'VerifyExternalDecision',
  'ConfirmDecisionApplication',
  'RecordDecisionApplication',
];

/** @type {Readonly<Record<string, RoleSpec>>} */
const definitions = {
  'publication-reader': { terms: noTerms, commands: {}, resources: {} },
  'result-reviewer': {
    terms: resultOfficialTerms,
    personBound: true,
    resultGrant: true,
    commands: { ApproveCandidate: certify },
    available: (app, principal, operations) => (app.certification.assigned(principal) ? operations : []),
    resources: resultCertificationResources,
  },
  'result-publisher': {
    terms: resultOfficialTerms,
    personBound: true,
    resultGrant: true,
    localApprovals: true,
    commands: {
      IssuePreliminaryResults: certify,
      CertifyFinalResults: certify,
      RecordOfficialPosting: {
        handle: (app, actor, cmd) => app.certification.recordPosting(actor, cmd),
        enrollmentGrants: recheckResultGrant,
        resultAccess: certify.resultAccess,
      },
    },
    available: (app, principal, operations) => (app.certification.assigned(principal) ? operations : []),
    resources: resultCertificationResources,
  },
  'candidate-preparer': {
    terms: candidatePreparerTerms,
    personBound: true,
    commands: {
      CreateResultCandidate: {
        handle: (app, actor, cmd, bytes) => app.candidates.reserve(actor, cmd, bytes),
        afterCommit: (app) => app.candidates.schedule(),
        resultAccess: (app, principal, result) => app.candidates.get(principal, 'jobs', result.resultRef.id),
      },
      CancelJob: {
        handle: (app, actor, cmd, bytes) => app.candidates.cancel(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.candidates.get(principal, 'jobs', result.resultRef.id),
      },
    },
    available(app, principal, operations) {
      if (app.candidates.assigned(principal)) return operations;
      return app.candidates.list(principal, 'jobs', null, 1).length ? ['CancelJob'] : [];
    },
    resources: {
      jobs: {
        list: (app, principal, after, limit) => app.candidates.list(principal, 'jobs', after, limit),
        get: (app, principal, id) => app.candidates.get(principal, 'jobs', id),
      },
      'result-candidates': {
        list: (app, principal, after, limit) => app.candidates.list(principal, 'result-candidates', after, limit),
        get: (app, principal, id) => app.candidates.get(principal, 'result-candidates', id),
      },
      'venue-submissions': venueSubmissions,
    },
  },
  'venue-result-submitter': {
    terms: venueSubmitterTerms,
    personBound: true,
    commands: {
      SubmitVenueResult: {
        handle: (app, actor, cmd, bytes) => app.venueResults.record(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.venueResults.get(principal, result.targetId),
      },
      ImportManualEvidence: {
        handle: (app, actor, cmd, bytes, decoded) =>
          cmd.payload.equivalenceReview
            ? app.archivedInputs.reviewEquivalence(actor, cmd)
            : app.archivedInputs.import(actor, cmd, bytes, decoded),
        prepare: {
          when: (cmd) => !cmd.payload.equivalenceReview,
          run: (app, principal, cmd) => app.archivedInputs.prepare(principal, cmd),
          rebind: [
            'principalId',
            'workspaceId',
            'meetId',
            'scopeId',
            'venueId',
            'sourceEpoch',
            'personId',
            'appointmentId',
            'appointmentGeneration',
          ],
          refusal: 'ARCHIVE_IMPORT_MANDATE_REQUIRED',
          recheckCapability: true,
        },
        resultAccess: (app, principal, result) => archivedJobAccess(app, principal, result),
      },
      CancelJob: {
        handle: (app, actor, cmd, bytes) => app.archivedInputs.cancel(actor, cmd, bytes),
        resultAccess: (app, principal, result) => archivedJobAccess(app, principal, result),
      },
      SubmitCaptureSeal: {
        handle: (app, actor, cmd, bytes) => app.collectionSeals.record(actor, cmd, bytes),
        resultAccess(app, principal, result) {
          if (result.resultRef) app.collectionSeals.get(principal, result.resultRef.id);
        },
      },
    },
    available(app, principal, operations) {
      if (!app.venueResults.assigned(principal, principal.scopeId)) return [];
      return app.collectionSeals.canRecord(principal)
        ? operations
        : operations.filter((op) => op !== 'SubmitCaptureSeal');
    },
    resources: {
      jobs: {
        list: (app, principal, after, limit) => app.archivedInputs.list(principal, 'jobs', after, limit),
        get: (app, principal, id) => app.archivedInputs.get(principal, 'jobs', id),
      },
      interpretations: {
        list: (app, principal, after, limit) => app.archivedInputs.list(principal, 'interpretations', after, limit),
        get: (app, principal, id) => app.archivedInputs.get(principal, 'interpretations', id),
      },
      'venue-submissions': venueSubmissions,
      'ledger-outcomes': {
        list: (app, principal, after, limit, caseId) => app.collectionSeals.list(principal, after, limit, caseId),
        get: (app, principal, id) => app.collectionSeals.get(principal, id),
        caseFilter: true,
      },
    },
  },
  'evidence-submitter': {
    terms: noTerms,
    localFiling: true,
    commands: {
      BeginBlobUpload: {
        handle(app, actor, cmd) {
          const { workspaceId, meetId, uploadLifetimeMs } = app.config;
          if (cmd.payload.scope.meetId !== meetId) throw new ApiError(403, 'SCOPE_DENIED');
          app.blobs.begin(
            workspaceId,
            actor.principalId,
            cmd.payload,
            new Date(Date.now() + uploadLifetimeMs).toISOString(),
          );
          return resourceRef('blob-uploads', cmd.payload.uploadId);
        },
      },
      CompleteBlobUpload: {
        measure: (app, principal, cmd) => app.blobs.measure(app.config.workspaceId, principal.principalId, cmd.payload),
        handle(app, actor, cmd, _bytes, measurement) {
          app.blobs.complete(app.config.workspaceId, actor.principalId, cmd.payload, measurement);
          return resourceRef('blob-uploads', cmd.payload.uploadId);
        },
      },
    },
    resources: {
      'blob-uploads': {
        list: (app, principal, after, limit) =>
          app.blobs.list(principal.workspaceId, principal.principalId, after, limit),
        get: (app, principal, id) => app.blobs.get(principal.workspaceId, principal.principalId, id),
      },
    },
  },
  'case-clerk': {
    terms: clerkTerms,
    localFiling: true,
    reviewsPublications: 'cases',
    commands: {
      RecordCaseReceipt: {
        handle(app, actor, cmd, bytes) {
          app.cases.receive(app.config.workspaceId, actor, cmd.payload, bytes);
          return resourceRef('cases', cmd.payload.caseId);
        },
        batch: ['principalId', 'personId', 'permission', 'workspaceId', 'meetId'],
        replicate: replicateReceipt,
      },
      RecordAppealReceipt: {
        handle(app, actor, cmd, bytes) {
          const { targetDecisionId, grounds, ...receipt } = cmd.payload;
          app.cases.receive(
            app.config.workspaceId,
            actor,
            { ...receipt, caseKind: 'APPEAL', facts: grounds, appealedDecisionId: targetDecisionId },
            bytes,
          );
          return resourceRef('cases', receipt.caseId);
        },
        replicate: replicateReceipt,
      },
      RecordPartySubmission: appendCaseEntry,
      RecordExternalDecisionEvidence: appendCaseEntry,
    },
    resources: {
      cases: {
        list: (app, principal, after, limit) => app.cases.list(principal.workspaceId, principal, after, limit),
        get(app, principal, id, revision) {
          if (revision === undefined) return app.entries.getCase(principal.workspaceId, principal, id);
          if (revision === '1') return app.cases.get(principal.workspaceId, principal, id);
          throw new ApiError(400, 'INVALID_REVISION');
        },
        revisions: true,
      },
      'ledger-outcomes': {
        list: (app, principal, after, limit, caseId) =>
          app.entries.list(principal.workspaceId, principal, after, limit, caseId),
        get: (app, principal, id) => app.entries.get(principal.workspaceId, principal, id),
        caseFilter: true,
      },
    },
  },
  'authority-registrar': {
    terms: noTerms,
    localApprovals: true,
    commands: {
      ConfirmReceiptCoverage: {
        handle: (app, actor, cmd, bytes) => app.coverage.record(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.coverage.get(principal, result.targetId),
        reviewsPublications: 'coverage',
      },
      ...Object.fromEntries(
        Object.keys(authorityOperations).map((operation) => [
          operation,
          operation === 'ConfirmRuleManifest'
            ? { ...registerAuthority, reviewsPublications: 'rules' }
            : registerAuthority,
        ]),
      ),
    },
    available(app, principal, operations) {
      const now = Date.now();
      return operations.filter(
        (operation) =>
          (operation !== 'ConfirmReceiptCoverage' || app.coverage.registers.size > 0) &&
          principal.authorityApprovals.some(
            (pin) =>
              pin &&
              !pin.revokedAt &&
              pin.operation === operation &&
              pin.workspaceId === principal.workspaceId &&
              pin.meetId === principal.meetId &&
              pin.principalId === principal.principalId &&
              Date.parse(pin.validFrom) <= now &&
              now < Date.parse(pin.validUntil),
          ),
      );
    },
    resources: {
      'case-coverages': {
        list: (app, principal, after, limit) => app.coverage.list(principal, after, limit),
        get: (app, principal, id) => app.coverage.get(principal, id),
      },
      appointments: authorityResource('appointments'),
      delegations: authorityResource('delegations', false),
      'authority-policies': authorityResource('authority-policies'),
      'procedure-bundles': authorityResource('procedure-bundles'),
      rules: authorityResource('rules'),
    },
  },
  'procedure-official': {
    terms: officialGrantTerms,
    personBound: true,
    localApprovals: true,
    reviewsPublications: 'cases',
    commands: Object.fromEntries(Object.keys(procedureOperations).map((operation) => [operation, deliberate])),
    // Issuing and applying decisions needs this Node's owner identity. Recording an application also needs a
    // binding to this Node and epoch for at least one owned effect kind.
    available(app, principal, operations) {
      const { nodeId, ownerEpoch } = app.config;
      return operations.filter((operation) => {
        if (issuingOperations.includes(operation) && !(nodeId && ownerEpoch)) return false;
        return (
          operation !== 'RecordDecisionApplication' ||
          Object.entries(effectOwnerBindings).some(
            ([kind, { field }]) => appliesEffect(app.deliberations, kind) && ownedBy(principal[field], app.config),
          )
        );
      });
    },
    resources: Object.fromEntries(
      Object.entries(publicProcedureKinds).map(([kind, { revisions }]) => [
        kind,
        deliberationResource(kind, revisions),
      ]),
    ),
  },
  'meeting-recorder': {
    terms: appointedTerms,
    personBound: true,
    commands: {
      RecordTechnicalMeeting: {
        handle: (app, actor, cmd, bytes) => app.meetings.record(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.meetings.get(principal, result.targetId),
      },
    },
    resources: {
      'technical-meetings': {
        list: (app, principal, after, limit) => app.meetings.list(principal, after, limit),
        get: (app, principal, id) => app.meetings.get(principal, id),
      },
    },
  },
  'schedule-organizer': {
    terms: appointedTerms,
    personBound: true,
    commands: {
      ProposeScheduleChange: {
        handle: (app, actor, cmd, bytes) => app.scheduleProposals.record(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.scheduleProposals.get(principal, result.targetId),
      },
      ChangeRunLifecycle: {
        handle: (app, actor, cmd, bytes) => app.scheduledRuns.change(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.scheduledRuns.read(principal, result.targetId),
      },
    },
    available: (app, _principal, operations) => (app.scheduledRuns.available ? operations : ['ProposeScheduleChange']),
    resources: {
      runs: {
        list: (app, principal, after, limit) => app.scheduledRuns.list(principal, after, limit),
        get: (app, principal, id) => app.scheduledRuns.read(principal, id),
      },
      'schedule-proposals': {
        list: (app, principal, after, limit) => app.scheduleProposals.list(principal, after, limit),
        get: (app, principal, id) => app.scheduleProposals.get(principal, id),
      },
    },
  },
  'report-official': {
    terms: appointedTerms,
    personBound: true,
    commands: { GenerateOfficialsReport: fileReport, RecordReportDispatch: fileReport },
    resources: {
      jobs: reportResource('jobs'),
      'officials-reports': reportResource('officials-reports'),
      'report-dispatches': reportResource('report-dispatches'),
    },
  },
  'evidence-custodian': {
    terms: appointedCaseTerms,
    personBound: true,
    localApprovals: true,
    commands: { HoldEvidence: holdEvidence, ReleaseEvidenceHold: holdEvidence },
    resources: {
      'evidence-holds': {
        list: (app, principal, after, limit, caseId) => app.blobs.holds.list(principal, after, limit, caseId),
        get: (app, principal, id) => app.blobs.holds.get(principal, id),
        caseFilter: true,
      },
    },
  },
  'meet-custodian': {
    terms: appointedTerms,
    personBound: true,
    localApprovals: true,
    commands: {
      CloseMeet: {
        handle: (app, actor, cmd, _bytes, closeout) => app.meetCloseout.record(actor, cmd, closeout),
        prepare: {
          run: (app, principal, cmd) => app.meetCloseout.prepare(principal, cmd),
          rebind: [
            'principalId',
            'workspaceId',
            'meetId',
            'permission',
            'personId',
            'appointmentId',
            'appointmentGeneration',
          ],
          refusal: 'MEET_CUSTODIAN_MANDATE_REQUIRED',
        },
        resultAccess: (app, principal, result) => app.meetCloseout.get(principal, result.targetId),
      },
    },
    available: (app, _principal, operations) => (app.config.meetCloseout ? operations : []),
    resources: {
      'meet-closures': {
        list: (app, principal, after) => app.meetCloseout.list(principal, after),
        get: (app, principal, id) => app.meetCloseout.get(principal, id),
      },
    },
  },
  cashier: {
    terms: appointedCaseTerms,
    personBound: true,
    localApprovals: true,
    commands: {
      RecordFeeMovement: {
        handle: (app, actor, cmd, bytes) => app.fees.record(actor, cmd, bytes),
        resultAccess: (app, principal, result) => app.fees.get(principal, result.resultRef.id),
      },
    },
    resources: {
      'fee-movements': {
        list: (app, principal, after, limit, caseId) => app.fees.list(principal, after, limit, caseId),
        get: (app, principal, id) => app.fees.get(principal, id),
        caseFilter: true,
      },
    },
  },
};
export const roles = Object.freeze(definitions);

// A rejected archive import records its problem without a result reference; its job is the command target.
/** @param {CommandResult} result */
function archivedJobAccess(app, principal, result) {
  if (result.resultRef || result.problem?.code === 'INVALID_ARCHIVE_RESULT_MAP')
    app.archivedInputs.get(principal, 'jobs', result.resultRef?.id ?? result.targetId);
}

/**
 * @param {string} permission
 * @returns {RoleSpec | undefined}
 */
export function roleOf(permission) {
  return Object.hasOwn(roles, permission) ? roles[permission] : undefined;
}

/**
 * @param {string} permission
 * @template {string} K
 * @param {K} operation
 * @returns {CommandSpec<Extract<Operation,K>> | undefined}
 */
export function commandOf(permission, operation) {
  const commands = roleOf(permission)?.commands;
  if (!commands || !Object.hasOwn(commands, operation)) return undefined;
  // The runtime key is checked above. The mapped type ties that key to its own validated command.
  return /** @type {CommandSpec<Extract<Operation,K>>} */ (
    /** @type {unknown} */ (commands[/** @type {Operation} */ (operation)])
  );
}

/**
 * @param {string} permission
 * @param {string} kind
 * @returns {ResourceSpec | undefined}
 */
export function resourceOf(permission, kind) {
  const resources = roleOf(permission)?.resources;
  return resources && Object.hasOwn(resources, kind) ? resources[kind] : undefined;
}

/** Operations whose requests are filed in grouped transactions, whichever principal submits them. */
export const batchedOperations = new Set(
  Object.values(roles).flatMap(({ commands }) =>
    Object.entries(commands)
      .filter(([, command]) => command.batch)
      .map(([operation]) => operation),
  ),
);
