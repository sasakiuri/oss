// SPDX-License-Identifier: Apache-2.0
import { planFinalRecoveryFiring, planQualificationMalfunctionFiring } from '@sasakiuri/saika-rules';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';

import type { IMalfunctionFiringContextSource, MalfunctionFiringRequest } from '../domain/MalfunctionFiring';

export class AssignedMalfunctionFiringContextSource implements IMalfunctionFiringContextSource {
  constructor(
    private readonly competitions: ICompetitionRepository,
    private readonly assignments: Pick<ILaneAssignmentReader, 'current'>,
    private readonly mayFire: () => boolean,
  ) {}

  async prepare(request: MalfunctionFiringRequest) {
    const final = request.workflow === 'FINAL_RECOVERY';
    if (request.workflow && !final) throw new Error('Qualification context cannot authorize Final firing');
    const competition = await this.competitions.findActive();
    const incident = final ? request.finalIncident : undefined;
    if (
      !competition ||
      competition.id !== request.competitionId ||
      !['ACTIVE', 'SERIES_COMPLETE'].includes(competition.phase) ||
      (final ? !incident || !competition.isFinal() : !competition.isQualification())
    )
      throw new Error(
        final
          ? 'Recovery firing requires the active Final competition'
          : 'Malfunction firing requires the active Qualification competition',
      );
    if (
      competition.sessionId !== request.sessionId ||
      competition.currentStageIndex !== request.stageIndex ||
      competition.currentSeriesIndex !== request.seriesIndex ||
      competition.seriesShotCount !== request.recordedShots
    )
      throw new Error(
        final
          ? 'Recovery authorization differs from the current Final series'
          : 'Malfunction firing does not match the current Lane series and session',
      );
    if (this.assignments.current(competition.id)?.athlete?.id !== request.participantId)
      throw new Error(final ? 'The assigned finalist has changed' : 'The assigned athlete has changed');
    const config = competition.config;
    if (config.rulePackIdentity?.fingerprint.value !== request.rulePackFingerprint)
      throw new Error(
        final ? 'The Final Rule Pack has changed' : 'The Lane Rule Pack does not match the authorization',
      );
    const stage = competition.currentStageConfig;
    const matchProgram = competition.timedTargetProgram(competition.currentSeriesConfig.timedTargetProgramId);
    const targetProfileId = competition.effectiveTargetProfileId;
    const unavailable = final
      ? 'This stage has no 25m Final recovery firing capability'
      : 'The Lane has no malfunction firing capability for this stage';
    if (!stage.scored || !matchProgram || !targetProfileId) throw new Error(unavailable);
    const series = {
      matchProgram,
      seriesShotLimit: competition.currentSeriesConfig.maxShots,
      recordedShots: request.recordedShots,
    };
    if (incident) {
      const recovery = config.timedTarget?.recovery;
      if (recovery?.procedure !== 'FINAL') throw new Error(unavailable);
      this.assertMayFire();
      return { targetProfileId, plan: planFinalRecoveryFiring({ ...series, incidentType: incident, recovery }) };
    }
    const stageRule = config.qualificationMalfunction?.stages.find((rule) => rule.stageId === stage.id);
    if (!stageRule) throw new Error(unavailable);
    this.assertMayFire();
    return { targetProfileId, plan: planQualificationMalfunctionFiring({ ...series, stageRule }) };
  }

  private assertMayFire(): void {
    if (!this.mayFire()) throw new Error('Range safety STOP is active');
  }
}
