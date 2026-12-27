// SPDX-License-Identifier: Apache-2.0
import type { TimedTargetProgram, TimedTargetPurpose } from '../RulePack';

type SeriesTiming = { kind: 'single'; seconds: number } | { kind: 'duel' };
type CommandTiming = { start: 'LOAD'; unloadPauseRule?: string } | { start: 'READY'; pauseSeconds: number };

function exposure(nominalDurationMilliseconds: number, maximumShots: number) {
  return {
    nominalDurationMilliseconds,
    signalExtensionMilliseconds: 100,
    recordingAfterTimeMilliseconds: 200,
    maximumShots,
  };
}

/** A series has five shots, either in one exposure or in five appearances separated by red intervals. */
function program(
  description: Pick<TimedTargetProgram, 'id' | 'label' | 'purpose' | 'ruleReference'>,
  timing: SeriesTiming,
  command: CommandTiming,
): TimedTargetProgram {
  return {
    ...description,
    // Qualification starts with LOAD. In a Final the separate LOAD cue precedes this READY-based schedule.
    loadPreparationSeconds: command.start === 'LOAD' ? 60 : 20,
    attentionDelayMilliseconds: 7_000,
    attentionToleranceMilliseconds: 100,
    betweenExposuresMilliseconds: timing.kind === 'duel' ? 7_000 : 0,
    minimumPauseAfterSeconds: command.start === 'LOAD' ? 60 : command.pauseSeconds,
    exposures:
      timing.kind === 'single'
        ? [exposure(timing.seconds * 1_000, 5)]
        : Array.from({ length: 5 }, () => exposure(3_000, 1)),
    ...(command.start === 'LOAD' && command.unloadPauseRule
      ? { unloadPause: { minimumSeconds: 60, ruleReference: command.unloadPauseRule } }
      : {}),
  };
}

/** Each stage timer is a nominal fallback. The full program controls signal and recording windows. */
export function nominalSeconds(program: TimedTargetProgram): number {
  return program.exposures[0]!.nominalDurationMilliseconds / 1_000;
}

function singleExposureQualification(input: {
  prefix: string;
  seconds: readonly [number, ...number[]];
  sightingRule: string;
  matchRule: string;
  unloadPauseRule?: string;
}) {
  const command = { start: 'LOAD', unloadPauseRule: input.unloadPauseRule } as const;
  const first = input.seconds[0];
  const sighting = program(
    {
      id: `${input.prefix}_SIGHTING_${first}`,
      label: `${first} second sighting series`,
      purpose: 'SIGHTING',
      ruleReference: input.sightingRule,
    },
    { kind: 'single', seconds: first },
    command,
  );
  const matches = input.seconds.map((seconds) =>
    program(
      {
        id: `${input.prefix}_MATCH_${seconds}`,
        label: `${seconds} second competition series`,
        purpose: 'MATCH',
        ruleReference: input.matchRule,
      },
      { kind: 'single', seconds },
      command,
    ),
  );
  return { sighting, matches, programs: [sighting, ...matches] };
}

export const rapidFire = singleExposureQualification({
  prefix: 'RFP',
  seconds: [8, 6, 4],
  sightingRule: '6.4.12(a), 6.4.13, 8.7.6.3(b), 8.7.6.3(f-h)',
  matchRule: '6.4.12(a), 6.4.13, 8.7.6.3(a), 8.7.6.3(e-k)',
});

export const standard = singleExposureQualification({
  prefix: 'STDP',
  seconds: [150, 20, 10],
  sightingRule: '6.4.12(b), 6.4.13, 8.7.6.5(a)',
  matchRule: '6.4.12(b), 6.4.13, 8.7.6.5(b-g)',
  unloadPauseRule: '8.7.6.5(g)',
});

export function precisionRapidPrograms(prefix: 'P25' | 'CFP') {
  const command = { start: 'LOAD', unloadPauseRule: '8.7.6.4(d)' } as const;
  function precision(purpose: 'SIGHTING' | 'MATCH') {
    return program(
      {
        id: `${prefix}_${purpose}_PRECISION_240`,
        label: purpose === 'SIGHTING' ? 'Precision sighting series' : 'Precision competition series',
        purpose,
        ruleReference: purpose === 'SIGHTING' ? '6.4.13, 8.7.6.4(a,g)' : '6.4.13, 8.7.6.4(g)',
      },
      { kind: 'single', seconds: 240 },
      command,
    );
  }
  function rapid(purpose: 'SIGHTING' | 'MATCH') {
    return program(
      {
        id: `${prefix}_${purpose}_RAPID_3_7`,
        label: purpose === 'SIGHTING' ? 'Rapid-fire sighting series' : 'Rapid-fire competition series',
        purpose,
        ruleReference: '6.4.12(c), 6.4.13, 8.7.6.4(i)',
      },
      { kind: 'duel' },
      command,
    );
  }
  const precisionSighting = precision('SIGHTING');
  const precisionMatch = precision('MATCH');
  const rapidSighting = rapid('SIGHTING');
  const rapidMatch = rapid('MATCH');
  return {
    precisionSighting,
    precisionMatch,
    rapidSighting,
    rapidMatch,
    programs: [precisionSighting, precisionMatch, rapidSighting, rapidMatch],
  };
}

function finalPrograms(input: {
  event: string;
  suffix: string;
  label: string;
  timing: SeriesTiming;
  pauseSeconds: number;
  ruleReference: string;
  shootOffRule: string;
}) {
  function series(purpose: TimedTargetPurpose, label: string) {
    return program(
      {
        id: `${input.event}_${purpose}_${input.suffix}`,
        label: `Final ${input.label} ${label} series`,
        purpose,
        ruleReference: purpose === 'SHOOT_OFF' ? input.shootOffRule : input.ruleReference,
      },
      input.timing,
      { start: 'READY', pauseSeconds: input.pauseSeconds },
    );
  }
  const sighting = series('SIGHTING', 'sighting');
  const match = series('MATCH', 'match');
  return { sighting, match, programs: [sighting, match, series('SHOOT_OFF', 'shoot-off')] };
}

export const rapidFireFinal = finalPrograms({
  event: 'RFPM_FINAL',
  suffix: '4',
  label: 'four-second',
  timing: { kind: 'single', seconds: 4 },
  pauseSeconds: 10,
  ruleReference: '6.4.12(a), 6.4.13, 6.17.4(h-i)',
  shootOffRule: '6.4.12(a), 6.4.13, 6.17.4(i,k)',
});

export const pistolFinal = finalPrograms({
  event: 'P25_FINAL',
  suffix: 'RAPID_3_7',
  label: 'rapid-fire',
  timing: { kind: 'duel' },
  pauseSeconds: 15,
  ruleReference: '6.4.12(c), 6.4.13, 6.17.5(e-f)',
  shootOffRule: '6.4.12(c), 6.4.13, 6.17.5(f,h)',
});
