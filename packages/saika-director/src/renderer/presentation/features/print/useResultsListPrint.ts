import { useEffect, useState } from 'react';

import {
  championshipService,
  resultPublicationService,
  resultVerificationService,
  resultsService,
} from '@/renderer/services';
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

/**
 * Reads the results a results list prints: the Final results, or the Qualification results with the participants of
 * the relay, the display policy of the competition type and the certification of the published list. `loading` stays
 * true until the reads settled; a failed read becomes the error.
 */
export function useResultsListPrint({ eventId, relayNumber, isFinal, eventType }: ResultsListScope) {
  const [qualificationResults, setQualificationResults] = useState<RankedResultDto[]>([]);
  const [finalResults, setFinalResults] = useState<FinalRankedResultDto[]>([]);
  const [participants, setParticipants] = useState<ParticipantDto[]>([]);
  const [displayPolicy, setDisplayPolicy] = useState<ResultListDisplayPolicy | null>(null);
  const [certification, setCertification] = useState<ResultListCertification>({
    status: 'DRAFT',
    postedAt: null,
    protestEndsAt: null,
    approvalOfficialName: null,
    publicationCurrent: false,
  });
  const [rulePackId, setRulePackId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!eventId) {
      setError('No event was specified');
      setLoading(false);
      return;
    }

    const fetchResults = async () => {
      try {
        if (isFinal) {
          const response = await resultsService.getFinalByEvent({ eventId });
          setFinalResults(unwrap(response, 'Failed to retrieve results').results);
        } else {
          const [
            resultsResponse,
            participantsResponse,
            assignmentsResponse,
            competitionTypesResponse,
            publicationResponse,
            verificationResponse,
          ] = await Promise.all([
            relayNumber !== undefined
              ? resultsService.getByRelay({ eventId, relayNumber })
              : resultsService.getByEvent({ eventId }),
            championshipService.getParticipants({ eventId }),
            championshipService.getFiringPointAssignments({ eventId }),
            championshipService.getCompetitionTypes(),
            resultPublicationService.getStatus({ eventId, resultScope: 'QUALIFICATION' }),
            resultVerificationService.getStatus({ eventId, resultScope: 'QUALIFICATION' }),
          ]);
          const eventResults = unwrap(resultsResponse, 'Failed to retrieve results');
          const participantList = unwrap(participantsResponse);
          const assignmentList = unwrap(assignmentsResponse);
          const competitionTypeList = unwrap(competitionTypesResponse);
          const publication = unwrap(publicationResponse);
          const verification = unwrap(verificationResponse);
          const competitionType = competitionTypeList.types.find((type) => type.id === eventType);
          const totalSeries =
            competitionType?.totalSeries ??
            Math.max(1, ...eventResults.results.map((result) => result.seriesScores.length));
          const scoringPrecision =
            competitionType?.scoringPrecision ??
            (eventResults.results.some((result) =>
              [result.totalScore, ...result.seriesScores].some((score) => !Number.isInteger(score)),
            )
              ? 1
              : 0);
          setQualificationResults(eventResults.results);
          const relayParticipantIds =
            relayNumber === undefined
              ? null
              : new Set(
                  assignmentList.assignments
                    .filter((assignment) => assignment.relayNumber === relayNumber)
                    .map((assignment) => assignment.participantId),
                );
          setParticipants(
            relayParticipantIds
              ? participantList.participants.filter((participant) => relayParticipantIds.has(participant.id))
              : participantList.participants,
          );
          setDisplayPolicy(createResultListDisplayPolicy({ scoringPrecision, totalSeries }));
          setRulePackId(competitionType?.rulePackId ?? null);
          setCertification({
            status: publication.status,
            postedAt: publication.postedAt,
            protestEndsAt: publication.protestEndsAt,
            approvalOfficialName: verification.currentApproval?.officialName ?? null,
            publicationCurrent: publication.publicationCurrent,
            referenceOnly: publication.referenceOnly,
            protestPending: publication.openProtestReferences.length > 0,
          });
        }
        setLoading(false);
      } catch (err) {
        setError((err as Error)?.message || 'Failed to retrieve results');
        setLoading(false);
      }
    };

    fetchResults();
  }, [eventId, relayNumber, isFinal, eventType]);

  return {
    qualificationResults,
    finalResults,
    participants,
    displayPolicy,
    certification,
    rulePackId,
    loading,
    error,
  };
}
