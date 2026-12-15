import type { IpcInvocation } from '@/main/shared-infra/ipc/IpcInvocationMiddleware';
import type { OperatorPermission } from '@/shared/ipc/contracts';
import type { directorBridgeContracts } from '@/shared/ipc/directorBridgeContracts';

import type { OperatorAccessRule } from './OperatorAccessService';

type DirectorContract = (typeof directorBridgeContracts)[keyof typeof directorBridgeContracts];
type DirectorContractNamespace = DirectorContract['namespace'];
type OperationOf<N extends DirectorContractNamespace> = Extract<
  keyof Extract<DirectorContract, { readonly namespace: N }>['procedures'],
  string
>;

/**
 * The access rule of a contract namespace's procedures.
 *
 * While operator sign-in is required, a command needs a signed-in operator with `permission` or ADMIN. A query is
 * open, so displays keep reading while signed out, unless `signedInQueries` names it.
 */
interface NamespaceAccess<N extends DirectorContractNamespace> {
  readonly permission: OperatorPermission;
  /** Commands and signed-in queries that need another permission than the namespace's. */
  readonly operations?: { readonly [O in OperationOf<N>]?: OperatorPermission };
  /** Queries that need sign-in like a command, because they show records reserved for that permission. */
  readonly signedInQueries?: readonly OperationOf<N>[];
  /** Commands that stay available while signed out. */
  readonly openCommands?: readonly OperationOf<N>[];
  /**
   * Every procedure needs a signed-in operator with the permission, also while sign-in is not required: the
   * receipt and ballot desks connect with the signed-in operator's enrollment.
   */
  readonly alwaysSignedIn?: true;
  /** The namespace checks its own callers and is never refused here. */
  readonly selfAuthorized?: true;
}

/**
 * Every namespace exposed to the renderer must be listed: a new contract without an entry fails typecheck instead
 * of silently requiring ADMIN, and an operation name that is not in its contract fails typecheck too.
 */
const directorAccess: { readonly [N in DirectorContractNamespace]: NamespaceAccess<N> } = {
  backupCaptureReadiness: { permission: 'OPERATE' },
  board: {
    permission: 'OPERATE',
    operations: { openProtestPrint: 'OFFICIATE', openEstBackupSourcePrint: 'OFFICIATE' },
  },
  competitionAnnouncements: { permission: 'OPERATE' },
  finalControl: { permission: 'OPERATE', operations: { recordDecision: 'OFFICIATE', voidDecision: 'OFFICIATE' } },
  finalOperations: { permission: 'OPERATE' },
  finalRecoveryFiring: { permission: 'OPERATE' },
  mixedTeamFinalControl: { permission: 'OPERATE', operations: { recordDecision: 'OFFICIATE' } },
  mixedTeamTimeouts: { permission: 'OPERATE' },
  mqtt: {
    permission: 'OPERATE',
    operations: { setBrokerConfig: 'ADMIN', connect: 'ADMIN' },
    // The safety stop must remain available even when signed out.
    openCommands: ['activateSafetyStop'],
  },
  operationalProfiles: { permission: 'OPERATE' },
  operationalTemplates: { permission: 'OPERATE' },
  productionOperations: { permission: 'OPERATE' },
  rangeInterruptions: {
    permission: 'OPERATE',
    operations: {
      appendEntry: 'OFFICIATE',
      recordTargetRecovery: 'OFFICIATE',
      recordQualificationTimedTargetRecoveryDecision: 'OFFICIATE',
      adjudicateQualificationRecoveryExecution: 'OFFICIATE',
      applyQualificationRecoverySettlement: 'OFFICIATE',
    },
  },
  relayAthleteLifecycle: { permission: 'OPERATE' },
  relayReadiness: { permission: 'OPERATE' },
  reserveLaneTransfers: { permission: 'OPERATE' },
  'unified-lane-control': { permission: 'OPERATE' },
  adjudicationCases: { permission: 'OFFICIATE' },
  athleteSanctions: { permission: 'OFFICIATE' },
  estBackupVerification: { permission: 'OFFICIATE' },
  estComplaints: { permission: 'OFFICIATE' },
  finalPlacementReview: { permission: 'OFFICIATE' },
  finalRecoveries: { permission: 'OFFICIATE' },
  incidentReports: { permission: 'OFFICIATE' },
  irregularShotCases: { permission: 'OFFICIATE' },
  malfunctionScoreApplications: { permission: 'OFFICIATE' },
  observationReviews: { permission: 'OFFICIATE' },
  protests: { permission: 'OFFICIATE' },
  receiptDesk: { permission: 'OFFICIATE', alwaysSignedIn: true },
  ballotDesk: { permission: 'OFFICIATE', alwaysSignedIn: true },
  publicationReviewPolicy: { permission: 'OFFICIATE' },
  qualificationMalfunctions: { permission: 'OFFICIATE' },
  resultPublication: { permission: 'OFFICIATE', signedInQueries: ['getNoticeRegister'] },
  resultVerification: { permission: 'OFFICIATE' },
  results: { permission: 'OFFICIATE' },
  resultsBooks: {
    permission: 'OFFICIATE',
    operations: { appointOfficial: 'ADMIN', revokeOfficial: 'ADMIN' },
    signedInQueries: ['getWorkspace', 'reviewAward'],
  },
  scoreCorrections: { permission: 'OFFICIATE' },
  scoringDecisions: { permission: 'OFFICIATE' },
  targetExaminations: { permission: 'OFFICIATE' },
  teamResults: { permission: 'OFFICIATE' },
  equipmentRegistry: { permission: 'EQUIPMENT' },
  estChampionshipInspections: { permission: 'EQUIPMENT' },
  postCompetitionEquipmentControl: { permission: 'EQUIPMENT' },
  championship: { permission: 'ADMIN' },
  eliminationPlanning: { permission: 'ADMIN' },
  evidenceFiles: { permission: 'ADMIN' },
  operationalArchives: { permission: 'ADMIN' },
  operatorAccess: { permission: 'ADMIN', selfAuthorized: true },
  squadding: { permission: 'ADMIN' },
  startLists: { permission: 'ADMIN' },
  updater: { permission: 'ADMIN' },
  // The settings carry the Vista pairing secret.
  vista: { permission: 'ADMIN', signedInQueries: ['getSettings'] },
};

/** The table above as the resolver reads it, by namespace and operation name. */
const accessByNamespace: Readonly<Record<string, ReadableAccess>> = directorAccess;

interface ReadableAccess extends Pick<NamespaceAccess<never>, 'permission' | 'alwaysSignedIn' | 'selfAuthorized'> {
  readonly operations?: Readonly<Record<string, OperatorPermission | undefined>>;
  readonly signedInQueries?: readonly string[];
  readonly openCommands?: readonly string[];
}

const open: OperatorAccessRule = { signIn: 'NONE' };

/** What the invoked procedure requires from the calling window's operator session. */
export function directorOperatorAccess({
  namespace,
  operation,
  kind,
}: Pick<IpcInvocation, 'namespace' | 'operation' | 'kind'>): OperatorAccessRule {
  if (!Object.hasOwn(accessByNamespace, namespace))
    return kind === 'query' ? open : { signIn: 'WHEN_REQUIRED', permission: 'ADMIN' };
  const access = accessByNamespace[namespace]!;
  if (access.selfAuthorized) return open;
  const permission = access.operations?.[operation] ?? access.permission;
  if (access.alwaysSignedIn) return { signIn: 'ALWAYS', permission };
  const isOpen =
    kind === 'query' ? !access.signedInQueries?.includes(operation) : access.openCommands?.includes(operation);
  return isOpen ? open : { signIn: 'WHEN_REQUIRED', permission };
}
