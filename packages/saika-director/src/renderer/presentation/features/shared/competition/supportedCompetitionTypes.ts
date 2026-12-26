import type {
  CompetitionTypeDefinition,
  PhaseStartRequirement,
  PhaseStartRequirements,
} from '@/shared/competitionTypes';
import { builtinCompetitionTypeDefinitions } from '@/shared/competitionTypes/builtinCompetitionTypes';

/**
 * Every built-in competition type, in the order Director offers them. The definitions come from
 * `builtinCompetitionTypeDefinitions()`; this list adds only the order, and its test fails until a new built-in type is
 * listed here.
 */
export const LANE_COMPETITION_TYPES = [
  'BR60S',
  'BP60',
  'BR60S_FINAL',
  'BP60_FINAL',
  'AR60',
  'AP60',
  'AR60_FINAL',
  'AP60_FINAL',
  'ARMIX30',
  'APMIX30',
  'ARMIX_FINAL',
  'APMIX_FINAL',
  'R3P60',
  'R3P60_ELIMINATION',
  'R3P60_INDOOR',
  'RPR60',
  'RPR60_ELIMINATION',
  'R3P_FINAL',
  'RFPM',
  'P25',
  'CFP',
  'STDP',
  'RFPM_FINAL',
  'P25_FINAL',
  'R300_3P60',
  'R300_3P60_ELIMINATION',
  'R300_PR60',
  'R300_PR60_ELIMINATION',
  'R300_STD60',
  'R300_STD60_ELIMINATION',
  'FP60',
  'FP60_ELIMINATION',
] as const;

export type SupportedLaneCompetitionType = (typeof LANE_COMPETITION_TYPES)[number];

const builtinDefinitions: ReadonlyMap<string, CompetitionTypeDefinition> = new Map(
  builtinCompetitionTypeDefinitions().map((definition) => [definition.id, definition]),
);

function definitionOf(competitionType: SupportedLaneCompetitionType): CompetitionTypeDefinition {
  const definition = builtinDefinitions.get(competitionType);
  if (!definition) throw new Error(`Competition type ${competitionType} is not built in`);
  return definition;
}

const definitions: Readonly<Record<SupportedLaneCompetitionType, CompetitionTypeDefinition>> = Object.freeze(
  Object.fromEntries(
    LANE_COMPETITION_TYPES.map((competitionType) => [competitionType, definitionOf(competitionType)]),
  ) as Record<SupportedLaneCompetitionType, CompetitionTypeDefinition>,
);

export interface LaneCompetitionTiming {
  readonly preparationAndSightingSeconds: number;
  /** Null when per-series timed-target programs own firing windows. */
  readonly matchSeconds: number | null;
  readonly phaseStartRequirements?: PhaseStartRequirements;
}

export function asSupportedLaneCompetitionType(value: string | undefined): SupportedLaneCompetitionType | null {
  return LANE_COMPETITION_TYPES.find((competitionType) => competitionType === value) ?? null;
}

/** Reads command defaults from the same definition used to configure Lane. */
export function getLaneCompetitionTiming(competitionType: SupportedLaneCompetitionType): LaneCompetitionTiming {
  const definition = definitions[competitionType];
  const preparation = definition.config.stages.find((stage) => stage.type === 'preparation');
  const match = definition.config.stages.find((stage) => stage.type === 'match');
  if (!preparation || !match) throw new Error(`Competition type ${competitionType} has no Lane timing`);
  return Object.freeze({
    preparationAndSightingSeconds: preparation.timer.durationSec,
    matchSeconds: definition.timedTarget ? null : match.timer.durationSec,
    ...(definition.phaseStartRequirements
      ? { phaseStartRequirements: copyPhaseStartRequirements(definition.phaseStartRequirements) }
      : {}),
  });
}

export function getLaneCompetitionDefinition(competitionType: SupportedLaneCompetitionType): CompetitionTypeDefinition {
  return definitions[competitionType];
}

function copyPhaseStartRequirements(requirements: PhaseStartRequirements): PhaseStartRequirements {
  return Object.freeze({
    ...(requirements.SIGHTING ? { SIGHTING: Object.freeze(requirements.SIGHTING.map(copyPhaseStartRequirement)) } : {}),
    ...(requirements.MATCH ? { MATCH: Object.freeze(requirements.MATCH.map(copyPhaseStartRequirement)) } : {}),
  });
}

function copyPhaseStartRequirement(requirement: PhaseStartRequirement): PhaseStartRequirement {
  return Object.freeze({
    id: requirement.id,
    description: requirement.description,
    ...(requirement.timing ? { timing: Object.freeze({ ...requirement.timing }) } : {}),
  });
}

/** Entry-order placement and single-operator setup use individual qualification relays. */
export function supportsLocalAssignment(competitionTypeId: string | undefined): boolean {
  const type = asSupportedLaneCompetitionType(competitionTypeId);
  if (!type) return false;
  const definition = getLaneCompetitionDefinition(type);
  return definition.config.name === 'Qualification' && !definition.teamFormat;
}
