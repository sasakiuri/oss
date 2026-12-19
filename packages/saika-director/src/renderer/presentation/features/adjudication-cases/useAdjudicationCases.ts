import {
  adjudicationCasesService,
  finalRecoveriesService,
  incidentReportsService,
  protestsService,
  rangeInterruptionsService,
  scoringDecisionsService,
  targetExaminationsService,
} from '@/renderer/services';
import { unwrap, unwrapData } from '@/renderer/services/serviceError';
import type {
  AppendAdjudicationCaseEntryPayload,
  LinkAdjudicationArtifactPayload,
  UnlinkAdjudicationArtifactPayload,
} from '@/shared/ipc/contracts';

import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

import { type ArtifactCandidate, artifactCandidates } from './artifactCandidates';

const noCandidates: readonly ArtifactCandidate[] = [];

/**
 * Commands of the adjudication case workspace. One busy flag and one error cover the queries and every command. Each
 * resolves `true` when the command succeeded in the current workspace visit; a form then clears its draft.
 */
export type AdjudicationCaseCommands = Readonly<ReturnType<typeof useAdjudicationCases>['commands']>;

/**
 * Owns an event's adjudication cases and the official records they can link on the shared case workspace: the
 * queries, the selection (the newest case unless the selected one is still listed) and the commands. The cases and
 * the records are read together; one failed query fails them all.
 */
export function useAdjudicationCases(eventId: string) {
  const workspace = useCaseWorkspace(eventId, {
    load: async () => {
      const [
        caseResponse,
        incidentResponse,
        protestResponse,
        decisionResponse,
        recoveryResponse,
        interruptionResponse,
        examinationResponse,
      ] = await Promise.all([
        adjudicationCasesService.list({ scopeType: 'EVENT', scopeId: eventId }),
        incidentReportsService.listByEvent({ eventId }),
        protestsService.list({ scopeType: 'EVENT', scopeId: eventId }),
        scoringDecisionsService.listByEvent({ eventId }),
        finalRecoveriesService.listByEvent({ eventId }),
        rangeInterruptionsService.listByScope({ scopeType: 'EVENT', scopeId: eventId }),
        targetExaminationsService.listByScope({ scopeType: 'EVENT', scopeId: eventId }),
      ]);
      const cases = unwrap(caseResponse);
      const incidents = unwrap(incidentResponse);
      const protests = unwrap(protestResponse);
      const decisions = unwrap(decisionResponse);
      const recoveries = unwrap(recoveryResponse);
      const interruptions = unwrap(interruptionResponse);
      const examinations = unwrap(examinationResponse);
      return {
        cases,
        candidates: artifactCandidates({
          reports: incidents.reports,
          interruptions,
          examinations,
          decisions: decisions.decisions,
          protests,
          recoveries,
        }),
      };
    },
    casesOf: (data) => data.cases,
    isDefaultCandidate: () => true,
  });
  const { caseCommand, runMutation } = workspace;

  const change = (request: () => ReturnType<typeof adjudicationCasesService.appendEntry>) =>
    runMutation(async () => unwrapData(await request(), 'Case operation failed'));

  const commands = {
    create: caseCommand(() => adjudicationCasesService.create),
    linkArtifact: (payload: LinkAdjudicationArtifactPayload) =>
      change(() => adjudicationCasesService.linkArtifact(payload)),
    unlinkArtifact: (payload: UnlinkAdjudicationArtifactPayload) =>
      change(() => adjudicationCasesService.unlinkArtifact(payload)),
    appendEntry: (payload: AppendAdjudicationCaseEntryPayload) =>
      change(() => adjudicationCasesService.appendEntry(payload)),
  };

  return { ...workspace, candidates: workspace.data?.candidates ?? noCandidates, commands };
}
