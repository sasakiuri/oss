// SPDX-License-Identifier: Apache-2.0
import type { MqttCommandActionOf } from '@sasakiuri/saika-protocol/commands';
import { isFiringPhase } from '@/main/domain/competitionTimer';
import type { CompetitionPhase } from '@sasakiuri/saika-protocol/CompetitionState';

import type { FiringBoundarySignal, FiringCommandPhase } from '../domain/IFiringWindowJournal';

import type { MqttCommand, ValidatedCommand } from './DirectorCommandPort';

/** Competition commands that every joined Lane receives and that move the competition timer or phase. */
export type CompetitionBroadcastAction = Extract<
  MqttCommandActionOf<'competition'>,
  | 'start-sighting'
  | 'end-sighting'
  | 'start-match'
  | 'timer-started'
  | 'timer-expired'
  | 'advance-series'
  | 'finish-competition'
>;

type FiringBoundaryChange = Pick<FiringBoundarySignal, 'sourceAction' | 'phase' | 'transition' | 'occurredAt'>;

const change = (
  sourceAction: FiringBoundaryChange['sourceAction'],
  phase: FiringCommandPhase,
  transition: FiringBoundaryChange['transition'],
  occurredAt: string,
): FiringBoundaryChange => ({ sourceAction, phase, transition, occurredAt: new Date(occurredAt) });

/** Whether a broadcast opens or closes firing, given the competition phase when it is sent. */
const firingBoundaryChanges: {
  readonly [Action in CompetitionBroadcastAction]: (
    command: MqttCommand<Action>,
    phase: CompetitionPhase,
  ) => FiringBoundaryChange | null;
} = {
  'start-sighting': (command) => change('start-sighting', 'SIGHTING', 'OPEN', command.timerStartAt),
  'end-sighting': (command) => change('end-sighting', 'SIGHTING', 'CLOSE', command.issuedAt),
  // Without a generic timer, MATCH only arms the phase; the target program opens firing later.
  'start-match': (command) =>
    command.timerDurationSeconds === undefined ? null : change('start-match', 'MATCH', 'OPEN', command.timerStartAt),
  'timer-started': (command, phase) =>
    isFiringPhase(phase) ? change('timer-started', phase, 'OPEN', command.timerStartAt) : null,
  'timer-expired': (command, phase) =>
    isFiringPhase(phase) ? change('timer-expired', phase, 'CLOSE', command.expiredAt) : null,
  'advance-series': () => null,
  'finish-competition': (command, phase) =>
    phase === 'MATCH' ? change('finish-competition', 'MATCH', 'CLOSE', command.issuedAt) : null,
};

/** The firing boundary a broadcast records once the broker accepts it, given the competition phase. */
export function firingBoundaryOf<Action extends CompetitionBroadcastAction>(
  competitionId: string,
  phase: CompetitionPhase,
  { action, payload: command }: ValidatedCommand<Action>,
): FiringBoundarySignal | null {
  const boundaryChange = firingBoundaryChanges[action](command, phase);
  return (
    boundaryChange && {
      ...boundaryChange,
      competitionId,
      commandId: command.commandId,
      commandIssuedAt: new Date(command.issuedAt),
    }
  );
}
