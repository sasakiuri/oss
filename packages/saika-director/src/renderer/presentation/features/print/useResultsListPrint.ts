import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { championshipService, resultPublicationService, resultsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { FinalRankedResultDto, ParticipantDto, RankedResultDto } from '@/shared/ipc/contracts';

import {
  createResultListDisplayPolicy,
  type ResultListCertification,
  type ResultListDisplayPolicy,
} from './policies/resultListDisplayPolicy';

interface ResultsListScope {
  eventId: string | undefined;
  relayNumber: number | undefined;
  isFinal: boolean;
  eventType: string;
}

type PrintedResults =
  | { readonly kind: 'final'; readonly results: FinalRankedResultDto[] }
  | {
      readonly kind: 'qualification';
      readonly results: RankedResultDto[];
      readonly participants: ParticipantDto[];
      readonly displayPolicy: ResultListDisplayPolicy;
      readonly certification: ResultListCertification;
      readonly rulePackId: string | null;
    };

const noQualificationResults: RankedResultDto[] = [];
const noFinalResults: FinalRankedResultDto[] = [];
const noParticipants: ParticipantDto[] = [];
const draftCertification: ResultListCertification = {
  status: 'DRAFT',
  postedAt: null,
  protestEndsAt: null,
  approvalOfficialName: null,
  publicationCurrent: false,
};

async function readFinalResults(eventId: string): Promise<PrintedResults> {
  const response = await resultsService.getFinalByEvent({ eventId });
  return { kind: 'final', results: unwrap(response, 'Failed to retrieve results').results };
}

/**
 * Reads the Qualification results of the event or relay with their certification in one read of the current result
 * list, and beside it the participants of the relay and the display policy of the competition type.
 */
async function readQualificationResults(
  eventId: string,
  relayNumber: number | undefined,
  eventType: string,
): Promise<PrintedResults> {
  const [printableResponse, participantsResponse, assignmentsResponse, competitionTypesResponse] = await Promise.all([
    resultPublicationService.getPrintableList({ eventId, ...(relayNumber !== undefined && { relayNumber }) }),
    championshipService.getParticipants({ eventId }),
    championshipService.getFiringPointAssignments({ eventId }),
    championshipService.getCompetitionTypes(),
  ]);
  const { results, certification } = unwrap(printableResponse, 'Failed to retrieve results');
  const participantList = unwrap(participantsResponse);
  const assignmentList = unwrap(assignmentsResponse);
  const competitionTypeList = unwrap(competitionTypesResponse);
  const competitionType = competitionTypeList.types.find((type) => type.id === eventType);
  const totalSeries =
    competitionType?.totalSeries ?? Math.max(1, ...results.map((result) => result.seriesScores.length));
  const scoringPrecision =
    competitionType?.scoringPrecision ??
    (results.some((result) => [result.totalScore, ...result.seriesScores].some((score) => !Number.isInteger(score)))
      ? 1
      : 0);
  const relayParticipantIds =
    relayNumber === undefined
      ? null
      : new Set(
          assignmentList.assignments
            .filter((assignment) => assignment.relayNumber === relayNumber)
            .map((assignment) => assignment.participantId),
        );
  return {
    kind: 'qualification',
    results,
    participants: relayParticipantIds
      ? participantList.participants.filter((participant) => relayParticipantIds.has(participant.id))
      : participantList.participants,
    displayPolicy: createResultListDisplayPolicy({ scoringPrecision, totalSeries }),
    certification,
    rulePackId: competitionType?.rulePackId ?? null,
  };
}

/**
 * Reads the results a results list prints: the Final results, or the Qualification results with their certification
 * from one read of the current result list, the participants of the relay and the display policy of the competition
 * type. `loading` stays true until the reads settled; a failed read becomes the error. A response for a replaced
 * window scope changes nothing.
 */
export function useResultsListPrint({ eventId, relayNumber, isFinal, eventType }: ResultsListScope) {
  const [error, setError] = useState<string | null>(null);
  const query = useScopedQuery<PrintedResults>(JSON.stringify([eventId, relayNumber, isFinal, eventType]), {
    fetch: () => (isFinal ? readFinalResults(eventId!) : readQualificationResults(eventId!, relayNumber, eventType)),
    setError,
    describeFailure: (caught) => (caught as Error)?.message || 'Failed to retrieve results',
    // Without an event nothing is read.
    enabled: eventId !== undefined && eventId !== '',
  });
  const printed = query.data;
  const qualification = printed?.kind === 'qualification' ? printed : null;
  return {
    qualificationResults: qualification?.results ?? noQualificationResults,
    finalResults: printed?.kind === 'final' ? printed.results : noFinalResults,
    participants: qualification?.participants ?? noParticipants,
    displayPolicy: qualification?.displayPolicy ?? null,
    certification: qualification?.certification ?? draftCertification,
    rulePackId: qualification?.rulePackId ?? null,
    loading: query.loading,
    error: eventId ? error : 'No event was specified',
  };
}
