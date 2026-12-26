// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import {
  DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE,
  canonicalJson,
  isTargetDiscipline,
  isTargetScoringProfileId,
  targetFaceGeometry,
} from '@sasakiuri/saika-rules';
import { VISTA_EVENT_CODES, VistaDefinitionSchema, type VistaDefinition } from '@sasakiuri/saika-protocol/Vista';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import type { CompetitionTypeDefinition, CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type { ResultScope } from '@/shared/ipc/contracts';
import { builtinCompetitionTypeDefinitions } from '@/shared/competitionTypes/builtinCompetitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { BP60_FINAL } from '@/shared/competitionTypes/definitions/BP60_FINAL';

export function vistaDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

const handWrittenDefinitions = [BR60S, BP60, BR60S_FINAL, BP60_FINAL];
// Only the Vista event codes without a hand-written definition come from the built-in Rule Pack definitions, so a later
// Rule Pack with one of the hand-written codes cannot replace that definition.
const rulePackEventCodes: readonly string[] = VISTA_EVENT_CODES.filter(
  (code) => !handWrittenDefinitions.some((definition) => definition.id === code),
);
const standardDefinitions = new Map<string, CompetitionTypeDefinition>([
  ...handWrittenDefinitions.map((definition) => [definition.id, definition] as const),
  ...builtinCompetitionTypeDefinitions()
    .filter((definition) => rulePackEventCodes.includes(definition.id))
    .map((definition) => [definition.id, definition] as const),
]);

/**
 * The result list a Vista subject shows. Vista event codes name their Final with `_FINAL`, and each standard
 * definition with that suffix is a Final (resultKindOf), so the code alone decides it.
 */
export function vistaResultScope(competitionTypeId: string): ResultScope {
  return competitionTypeId.endsWith('_FINAL') ? 'FINAL' : 'QUALIFICATION';
}

/** The face a standard definition's Lane protocol names, else the default face of its discipline. */
function standardTargetProfileId(definition: CompetitionTypeDefinition) {
  const discipline = definition.laneProtocol?.discipline ?? '';
  const profileId =
    definition.laneProtocol?.targetProfileId ??
    (isTargetDiscipline(discipline) ? DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE[discipline] : '');
  if (!isTargetScoringProfileId(profileId))
    throw new Error(`Standard definition ${definition.id} names no target face`);
  return profileId;
}

/** The target is the face the definition scores on, from the shared target face table Lane draws and scores with. */
export function directorVistaDefinition(
  competition: CompetitionStatePayload,
  registry: CompetitionTypeRegistry,
): VistaDefinition {
  const definition = registry.get(competition.competitionTypeId);
  const standard = standardDefinitions.get(definition.id);
  if (!standard || competition.competitionUnit === 'MIXED_TEAM' || definition.teamFormat) {
    throw new Error('Vista supports standard individual 10m air and beam competitions only');
  }
  if (vistaDigest(definition) !== vistaDigest(standard))
    throw new Error('Custom competition definition is unsupported');
  if (
    standard.rulePackIdentity &&
    vistaDigest(competition.definitionBinding?.rulePack ?? null) !== vistaDigest(standard.rulePackIdentity)
  ) {
    throw new Error('Exact competition Rule Pack identity is missing or differs from the selected definition');
  }
  const scoring = definition.laneProtocol?.acc ?? 'DECIMAL';
  if (competition.acc !== scoring) throw new Error('Source scoring mode does not match the standard definition');
  const target: VistaDefinition['target'] = targetFaceGeometry(standardTargetProfileId(standard));
  return VistaDefinitionSchema.parse({
    id: definition.rulePackId ?? `saika-standard:${definition.id}`,
    fingerprint: vistaDigest({ definition, target }),
    eventCode: definition.id,
    name: definition.name,
    scoring,
    target,
    stages: definition.config.stages.map((stage) => ({
      name: stage.name,
      scored: stage.type === 'match',
      seriesShots: stage.series.map((series) => series.shots).filter((shots) => shots > 0),
    })),
  });
}
