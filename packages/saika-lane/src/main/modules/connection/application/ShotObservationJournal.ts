// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ShotData } from '@/main/modules/connection/domain/ShotData';
import type { IShotObservationRepository } from '@/main/modules/shot-observation/domain/IShotObservationRepository';
import { ShotObservation, createShotObservationOutcome } from '@/main/modules/shot-observation/domain/ShotObservation';
import {
  createShotObservationEvidence,
  type ShotObservationCompetitionContext,
} from '@/main/modules/shot-observation/domain/ShotObservationEvidence';
import type { IpcLogger } from '@/main/shared-infra/logging/IpcLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

type Outcome = Omit<Parameters<typeof createShotObservationOutcome>[0], 'observationId'>;

/** Capture the target frame before applying any session or competition guards. */
export function receivedObservation(shot: ShotData): ShotObservation {
  const timestampSource = shot.timestampSource ?? 'LANE_RECEIPT';
  return ShotObservation.create({
    x: shot.x,
    y: shot.y,
    deviceScoreX10: shot.score,
    firedAt: shot.timestamp,
    timestampSource,
    receivedAt: timestampSource === 'LANE_RECEIPT' ? shot.timestamp : new Date(),
    reportedMode: shot.mode,
    rawFrameHex: shot.raw?.toString('hex'),
  });
}

/** Tracks the outcome of one successfully appended observation, including its failure path. */
export class ShotObservationJournal {
  private context: ShotObservationCompetitionContext | null = null;
  private finalized = false;

  constructor(
    private readonly observation: ShotObservation,
    private readonly repository: Pick<IShotObservationRepository, 'appendOutcomeWithEvidence'>,
    private readonly logger: Pick<IpcLogger, 'warn' | 'error'>,
    private readonly notify: (evidenceId: string) => void,
  ) {}

  /** Preserve the stage at admission even if recording advances the competition. */
  captureCompetition(competition: CompetitionState | null): void {
    if (!competition) return;
    this.context = {
      competitionId: competition.id,
      phase: competition.phase,
      stageIndex: competition.currentStageIndex,
      seriesIndex: competition.currentSeriesIndex,
      stageScored: competition.currentStageConfig.scored,
    };
  }

  async finalize(props: Outcome): Promise<void> {
    const outcome = createShotObservationOutcome({ observationId: this.observation.id, ...props });
    const evidence = createShotObservationEvidence(this.observation, outcome, this.context);
    await this.repository.appendOutcomeWithEvidence(outcome, evidence);
    this.finalized = true;
    try {
      this.notify(evidence.evidenceId);
    } catch (error) {
      this.logger.warn('Shot observation evidence notification failed', 'usb', { error: errorMessage(error) });
    }
  }

  async recordFailure(error: unknown): Promise<void> {
    // A notification or post-recording reset cannot invalidate a committed outcome.
    if (this.finalized) return;
    try {
      await this.finalize({ type: 'PROCESSING_FAILED', detail: errorMessage(error) });
    } catch (outcomeError) {
      this.logger.error(
        'Failed to record shot observation outcome',
        'usb',
        outcomeError instanceof Error ? { error: outcomeError.stack } : { error: String(outcomeError) },
      );
    }
  }
}
