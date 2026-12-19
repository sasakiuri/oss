export interface ParticipantEligibilityAssessment {
  readonly participantId: string;
  readonly eligible: boolean;
  readonly blockingCode: string | null;
  readonly decisionIds: readonly string[];
  readonly reason: string | null;
}

/** Consumer-neutral port used before assigning an official participant to a Lane. */
export interface IParticipantEligibilityReader {
  assess(participantId: string): ParticipantEligibilityAssessment;
  /** Only sanctioned entries, from the given event's current participants. */
  blockedForEvent(
    eventId: string,
    participantIds: readonly string[],
  ): ReadonlyMap<string, ParticipantEligibilityAssessment>;
}

export function assertParticipantEligible(reader: IParticipantEligibilityReader, participantId: string): void {
  const assessment = reader.assess(participantId);
  if (assessment.eligible) return;
  throw new Error(
    `Participant ${participantId} is not eligible for Lane assignment` +
      `${assessment.blockingCode ? ` (${assessment.blockingCode})` : ''}` +
      `${assessment.reason ? `: ${assessment.reason}` : ''}`,
  );
}
