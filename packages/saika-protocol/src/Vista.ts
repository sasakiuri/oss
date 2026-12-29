// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const Id = z.string().min(1).max(256);
const Text = z.string().max(2048);
const Count = z.number().int().nonnegative().safe();
const Score = z.number().nonnegative().finite().nullable();

/** Version of the Vista source API carried by every identity and snapshot. */
export const VISTA_PROTOCOL_VERSION = 1 as const;

/** The same bounds apply to stored pairings, user input and both ends of a connection. */
export const VistaPairingSecretSchema = z
  .string()
  .min(32)
  .max(256)
  .refine((value) => value.trim().length >= 32 && !/[\p{Cc}\p{Cs}]/u.test(value), 'Invalid Vista pairing secret');

export const VistaIdentitySchema = z.object({
  protocolVersion: z.literal(VISTA_PROTOCOL_VERSION),
  sourceId: Id,
  bootId: Id,
  kind: z.enum(['lane', 'director', 'display']),
  name: Text,
});
export type VistaIdentity = z.infer<typeof VistaIdentitySchema>;
/** A device found by LAN discovery, before pairing authenticates it. */
export interface VistaNode {
  identity: VistaIdentity;
  endpoint: string;
}

/** Events a Vista definition can describe: the standard individual 10m air and beam Qualifications and Finals. */
export const VISTA_EVENT_CODES = [
  'AR60',
  'AP60',
  'BR60S',
  'BP60',
  'AR60_FINAL',
  'AP60_FINAL',
  'BR60S_FINAL',
  'BP60_FINAL',
] as const;

export const VistaDefinitionSchema = z.object({
  id: Id,
  fingerprint: Id,
  eventCode: z.enum(VISTA_EVENT_CODES),
  name: Text,
  scoring: z.enum(['RING', 'DECIMAL']),
  target: z.object({
    profileId: Id,
    unit: z.literal('mm'),
    origin: z.literal('center'),
    xDirection: z.literal('right'),
    yDirection: z.literal('up'),
    rings: z
      .array(z.object({ score: z.number().int().min(1).max(10), diameter: z.number().positive().finite() }))
      .min(1)
      .max(10),
    blackDiameter: z.number().positive().finite(),
    outerDiameter: z.number().positive().finite(),
    shotDiameter: z.number().positive().finite(),
  }),
  stages: z.array(z.object({ name: Text, scored: z.boolean(), seriesShots: z.array(z.number().int().positive()) })),
});
export type VistaDefinition = z.infer<typeof VistaDefinitionSchema>;

const VistaClockSchema = z.object({
  generation: Id,
  revision: Count,
  label: Text,
  state: z.enum(['running', 'stopped', 'expired']),
  remainingMs: z.number().nonnegative().finite(),
  sampledAt: z.number().finite(),
});

export const VistaShotSchema = z
  .object({
    id: Id,
    sequence: Count,
    x: z.number().finite().nullable(),
    y: z.number().finite().nullable(),
    score: z.number().min(0).max(10.9).finite().nullable(),
    mode: z.enum(['sighting', 'match', 'shoot-off']),
    stage: Count.nullable(),
    series: Count.nullable(),
    recorded: z.boolean(),
    corrected: z.boolean(),
  })
  .refine((shot) => (shot.x === null) === (shot.y === null), 'Coordinates must both be present or absent')
  .refine((shot) => (shot.stage === null) === (shot.series === null), 'Stage and series must both be known or unknown');

const VistaParticipantSchema = z.object({
  id: Id,
  laneId: Id,
  laneName: Text,
  name: Text.nullable(),
  affiliation: Text.nullable(),
  assignmentRevision: Id,
  status: Text,
  dataState: z.enum(['live', 'stale', 'saved']),
  total: Score,
  shotCount: Count.nullable(),
  currentStage: Count,
  currentSeries: Count,
  mode: z.enum(['sighting', 'match', 'shoot-off']),
  series: z.array(z.object({ stage: Count, index: Count, total: Score })),
  shots: z.array(VistaShotSchema),
  historyComplete: z.boolean(),
  clock: VistaClockSchema.nullable(),
});
export type VistaParticipant = z.infer<typeof VistaParticipantSchema>;

const VistaSubjectSchema = z.object({
  id: Id,
  label: Text,
  eventCode: Text,
  competition: Text.nullable(),
  relay: Text.nullable(),
  availability: z.enum(['available', 'unsupported']),
  reason: Text.nullable(),
});
export const VistaCatalogSchema = z.object({
  identity: VistaIdentitySchema,
  // The snapshot path and saved selections use only the ID, including when
  // a subject becomes unavailable. A label can describe more than one run.
  subjects: z.array(VistaSubjectSchema).superRefine((subjects, context) => {
    const ids = new Set<string>();
    for (const [index, { id }] of subjects.entries()) {
      if (ids.has(id)) context.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate subject ID' });
      ids.add(id);
    }
  }),
});
export type VistaCatalog = z.infer<typeof VistaCatalogSchema>;

export const VistaSnapshotSchema = z
  .object({
    protocolVersion: z.literal(VISTA_PROTOCOL_VERSION),
    sourceId: Id,
    subjectId: Id,
    generation: Id,
    revision: Count,
    capturedAt: z.number().finite(),
    label: Text,
    phase: Text,
    finished: z.boolean(),
    definition: VistaDefinitionSchema,
    participants: z.array(VistaParticipantSchema),
    clock: VistaClockSchema.nullable(),
    ranking: z
      .object({
        scope: Text,
        kind: z.enum(['competition', 'live', 'reference']),
        revision: Id,
        state: z.enum([
          'DRAFT',
          'PRELIMINARY',
          'PROTEST_PENDING',
          'PROTEST_CLOSED',
          'OFFICIAL',
          'FINAL',
          'REVIEW_REQUIRED',
          'UNVERIFIED',
        ]),
        rows: z.array(
          z.object({
            id: Id,
            rank: z.number().int().positive().nullable(),
            name: Text,
            affiliation: Text.nullable(),
            total: Score,
            classification: Text.nullable(),
          }),
        ),
      })
      .nullable(),
  })
  .superRefine(({ definition, participants, ranking }, context) => {
    checkParticipants({ definition, context }, participants);

    const ranks = new Set<string>();
    for (const row of ranking?.rows ?? []) {
      if (ranks.has(row.id)) context.addIssue({ code: 'custom', message: 'Duplicate result row' });
      ranks.add(row.id);
    }
    checkTargetFace(definition.target, context);
  });
export type VistaSnapshot = z.infer<typeof VistaSnapshotSchema>;

interface SnapshotCheck {
  readonly definition: VistaDefinition;
  readonly context: z.core.$RefinementCtx;
}

function checkParticipants(check: SnapshotCheck, participants: VistaParticipant[]): void {
  const ids = new Set<string>();
  const lanes = new Set<string>();
  for (const [index, participant] of participants.entries()) {
    const path = ['participants', index];
    if (ids.has(participant.id)) check.context.addIssue({ code: 'custom', message: 'Duplicate participant' });
    ids.add(participant.id);
    // Vista can follow a lane as well as an athlete. Both must identify a single card.
    if (lanes.has(participant.laneId)) {
      check.context.addIssue({ code: 'custom', path: [...path, 'laneId'], message: 'Duplicate lane assignment' });
    }
    lanes.add(participant.laneId);
    checkPosition(
      check,
      participant.currentStage,
      participant.currentSeries,
      (field) => [...path, field === 'stage' ? 'currentStage' : 'currentSeries'],
      participant.mode === 'shoot-off',
    );
    checkSeriesTotals(check, participant.series, path);
    checkShots(check, participant.shots, path);
  }
}

function checkPosition(
  { definition, context }: SnapshotCheck,
  stage: number,
  series: number,
  pathFor: (field: 'stage' | 'series') => Array<string | number>,
  shootOff = false,
): void {
  const plan = definition.stages[stage];
  if (!plan) {
    context.addIssue({ code: 'custom', path: pathFor('stage'), message: 'Stage is outside the selected definition' });
    return;
  }
  // Empty shot plans represent unlimited sighting series. Shoot-off
  // iterations are independent of the ordinary competition series plan.
  if (!shootOff && plan.seriesShots.length > 0 && series >= plan.seriesShots.length) {
    context.addIssue({ code: 'custom', path: pathFor('series'), message: 'Series is outside the selected definition' });
  }
}

function checkSeriesTotals(
  check: SnapshotCheck,
  totals: VistaParticipant['series'],
  path: Array<string | number>,
): void {
  const positions = new Set<string>();
  for (const [index, series] of totals.entries()) {
    const position = `${series.stage}:${series.index}`;
    if (positions.has(position)) {
      check.context.addIssue({
        code: 'custom',
        path: [...path, 'series', index, 'index'],
        message: 'Duplicate series total',
      });
    }
    positions.add(position);
    checkPosition(check, series.stage, series.index, (field) => [
      ...path,
      'series',
      index,
      field === 'stage' ? 'stage' : 'index',
    ]);
  }
}

function checkShots(check: SnapshotCheck, shots: VistaParticipant['shots'], path: Array<string | number>): void {
  const ids = new Set<string>();
  for (const [index, shot] of shots.entries()) {
    if (ids.has(shot.id)) check.context.addIssue({ code: 'custom', message: 'Duplicate shot' });
    ids.add(shot.id);
    const message = shotScoreIssue(check.definition.scoring, shot.score);
    if (message) check.context.addIssue({ code: 'custom', path: [...path, 'shots', index, 'score'], message });
    if (shot.stage !== null && shot.series !== null) {
      checkPosition(
        check,
        shot.stage,
        shot.series,
        (field) => [...path, 'shots', index, field],
        shot.mode === 'shoot-off',
      );
    }
  }
}

function shotScoreIssue(scoring: VistaDefinition['scoring'], score: number | null): string | undefined {
  if (score === null) return undefined;
  if (scoring === 'RING') {
    if (!Number.isInteger(score) || score > 10) return 'Shot score must be an integer from 0 to 10 for RING scoring';
  } else if (score !== Math.round(score * 10) / 10) {
    return 'Shot score must use at most one decimal place for DECIMAL scoring';
  }
  return undefined;
}

function checkTargetFace(target: VistaDefinition['target'], context: z.core.$RefinementCtx): void {
  if (
    target.blackDiameter > target.outerDiameter ||
    target.rings.some((ring) => ring.diameter > target.outerDiameter)
  ) {
    context.addIssue({ code: 'custom', message: 'Target rings and black area must fit the declared face' });
  }
  if (new Set(target.rings.map((ring) => ring.score)).size !== target.rings.length)
    context.addIssue({ code: 'custom', message: 'Duplicate target ring' });
}

/** Base path of the released Vista HTTP API, including source and display routes. */
export const VISTA_API_BASE_PATH = '/vista/v1';

/** Read-only source API. Entire snapshots replace earlier revisions atomically. */
export const VISTA_CATALOG_PATH = `${VISTA_API_BASE_PATH}/catalog`;
const SNAPSHOT_PATH_PREFIX = `${VISTA_API_BASE_PATH}/snapshot/`;
export const vistaSnapshotPath = (subjectId: string): string =>
  `${SNAPSHOT_PATH_PREFIX}${encodeURIComponent(subjectId)}`;

type VistaSourceRequest = { readonly kind: 'catalog' } | { readonly kind: 'snapshot'; readonly subjectId: string };

/**
 * Reads a source API path built from `VISTA_CATALOG_PATH` or `vistaSnapshotPath`; any other path returns null.
 * A malformed percent-escape in the subject ID throws the `URIError` of `decodeURIComponent`.
 */
export function parseVistaSourcePath(path: string): VistaSourceRequest | null {
  if (path === VISTA_CATALOG_PATH) return { kind: 'catalog' };
  if (!path.startsWith(SNAPSHOT_PATH_PREFIX)) return null;
  const segment = path.slice(SNAPSHOT_PATH_PREFIX.length);
  if (segment === '' || segment.includes('/')) return null;
  return { kind: 'snapshot', subjectId: decodeURIComponent(segment) };
}
