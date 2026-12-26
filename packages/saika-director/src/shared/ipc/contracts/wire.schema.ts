// SPDX-License-Identifier: Apache-2.0
/**
 * Schemas for protocol v3 wire values that the receipt and ballot desks exchange with Saika Node.
 *
 * A schema that mirrors a wire record is linked to the type `saika-protocol` generates for it, so a wire change
 * that the schema no longer matches fails typecheck instead of failing to parse at the desk. Director may narrow a
 * wire string by format or length; the link checks the shape and the value sets.
 */
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';

import { sha256DigestSchema } from './primitives.schema';

/** A wire `Id`: a lower-case UUID. */
export const wireId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/) satisfies z.ZodType<v3.Id>;

/** A wire `Counter`: a decimal signed 64-bit integer that is not negative. */
export const wireCounter = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .refine(
    (value) => value.length < 19 || (value.length === 19 && value <= '9223372036854775807'),
  ) satisfies z.ZodType<v3.Counter>;

/** A wire `PositiveCounter`. */
export const wirePositiveCounter = wireCounter.refine((value) => value !== '0') satisfies z.ZodType<v3.PositiveCounter>;

/** A wire `Digest`: `sha256:` and 64 lower-case hexadecimal digits. */
export const wireDigest = sha256DigestSchema satisfies z.ZodType<v3.Digest>;

/** A wire `Timestamp`. */
export const wireTimestamp = z.iso.datetime() satisfies z.ZodType<v3.Timestamp>;

type MissingValues<U extends string, T extends readonly string[]> = [Exclude<U, T[number]>] extends [never]
  ? unknown
  : { readonly missingWireValues: Exclude<U, T[number]> };

/**
 * The values of a wire string union, listed once for `z.enum`. A value the wire does not define, or a wire value
 * missing from the list, fails typecheck.
 */
export function wireValues<U extends string>() {
  return <const T extends readonly U[]>(values: T & MissingValues<U, T>): T => values;
}

type FieldsUnknownToWire<S extends z.ZodType, W> = Exclude<keyof z.output<S>, keyof W>;

/** The wire record with the narrowed fields replaced by what the schema accepts for them. */
type Narrowed<S extends z.ZodType, W, N extends keyof W> = [N] extends [never]
  ? W
  : Omit<W, N> & Pick<z.input<S>, N & keyof z.input<S>>;

type ReadCheck<S extends z.ZodType, W, N extends keyof W> = [Narrowed<S, W, N>] extends [z.input<S>]
  ? [FieldsUnknownToWire<S, W>] extends [never]
    ? unknown
    : { readonly fieldsUnknownToWire: FieldsUnknownToWire<S, W> }
  : { readonly rejectsWireValues: W };

/**
 * Links a schema that parses a wire record from Saika Node to its wire type: it accepts every wire value and reads
 * no field the wire record does not have. Wire fields it does not declare are dropped as usual. `Narrowed` names
 * the fields where Director deliberately accepts fewer values than the wire, such as a required reference.
 */
export function readsWire<W, Narrowed extends keyof W = never>() {
  return <S extends z.ZodType>(schema: S & ReadCheck<S, W, Narrowed>): S => schema;
}

/** Links a schema of a value Director sends to Saika Node to its wire type: everything it accepts is a wire value. */
export function writesWire<W>() {
  return <S extends z.ZodType<W>>(schema: S): S => schema;
}

// ---------------------------------------------------------------------------
// Wire records the desk schemas share
// ---------------------------------------------------------------------------

export const evidenceKinds = wireValues<v3.EvidenceRef['kind']>()([
  'DOCUMENT',
  'SOURCE_SNAPSHOT',
  'OPERATOR_RECORD',
  'DEVICE_RECORD',
  'SIGNED_MINUTES',
  'NOTICE_PROOF',
  'RULE_EXTRACT',
  'PHYSICAL_CUSTODY',
  'EXTERNAL_DECISION',
]);
export const wireEvidenceRef = readsWire<v3.EvidenceRef>()(
  z.object({ kind: z.enum(evidenceKinds), digest: wireDigest }),
);
/** The evidence references of one record; Director reads at most 64. */
export const wireEvidenceRefs = z.array(wireEvidenceRef).max(64);

export const timeEvidenceBases = wireValues<v3.TemporalEvidence['basis']>()([
  'OFFICIAL_ATTESTATION',
  'DEVICE',
  'DOCUMENT',
  'RECEIPT',
  'UNKNOWN',
]);
export const wireSourceLocalTime = readsWire<v3.SourceLocalTime>()(
  z.object({
    localTime: z.string().min(1),
    timeZone: z.string().min(1).max(100),
    offset: z.string().min(1),
  }),
);
export const wireTemporalEvidence = readsWire<v3.TemporalEvidence>()(
  z.object({
    occurredSource: wireSourceLocalTime.optional(),
    recordedSource: wireSourceLocalTime.optional(),
    occurredAt: wireTimestamp.nullable(),
    recordedAt: wireTimestamp,
    uncertaintyMs: wireCounter.nullable(),
    basis: z.enum(timeEvidenceBases),
    evidenceRefs: wireEvidenceRefs,
  }),
);

export const wireRuleRef = readsWire<v3.RuleRef>()(
  z.object({
    documentId: wireId,
    documentDigest: wireDigest,
    edition: z.string().min(1).max(100),
    clause: z.string().min(1).max(100),
    applicabilityId: wireId,
    verification: z.enum(wireValues<v3.RuleRef['verification']>()(['TEXT_VERIFIED', 'EVENT_ADOPTED'])),
  }),
);

export const wireScope = readsWire<v3.Scope>()(
  z.object({
    meetId: wireId,
    coverage: z.enum(wireValues<v3.Scope['coverage']>()(['MEET', 'EVENTS', 'ROUNDS', 'TARGETS'])),
    eventIds: z.array(wireId).max(256),
    roundIds: z.array(wireId).max(256),
    attemptIds: z.array(wireId).max(10000),
    cellIds: z.array(wireId).max(256),
  }),
);
