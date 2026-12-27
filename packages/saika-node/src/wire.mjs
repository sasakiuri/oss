// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };
import resources from '@sasakiuri/saika-protocol/v3/contracts/resource-registry.json' with { type: 'json' };
import schema from '@sasakiuri/saika-protocol/v3/contracts/wire.schema.json' with { type: 'json' };
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import { procedureInvariants, utcInstantKey } from './procedure-validation.mjs';

/** @typedef {import('@sasakiuri/saika-protocol/v3').WireRecords} WireRecords */

/** The largest JSON record the Node reads in one piece: a command body, a filed paper or a local record. */
export const wireRecordLimit = 256 * 1024;

/** An error with the HTTP status and v3 problem code returned to the client. */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} [message]
   * @param {{ commitState?: boolean }} [options] With `commitState`, the changes made before the rejection are
   *   committed, and a command records the rejection as its result.
   */
  constructor(status, code, message = code, { commitState = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    if (commitState) this.commitState = true;
  }
}

/**
 * Throws ApiError(status, code) unless `condition` holds.
 * @param {unknown} condition
 * @param {string} code
 * @param {number} [status]
 * @returns {asserts condition}
 */
export function requireValue(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}

/**
 * A stored or filed record that does not match what it must, found by a reader of archived or issued records (an
 * issued decision, an archived publication or selection, a filed withdrawal register). An archive tool reports
 * its message. A live command that relies on the reader turns it into its own 409; uncaught, it is a 500.
 */
export class RecordIntegrityError extends Error {
  name = 'RecordIntegrityError';
}

/**
 * Whether reading a filed JSON document failed because the document is malformed: not wire JSON (the parser's
 * SyntaxError, RangeError or TypeError) or not the expected record (`INVALID_RECORD`).
 * @param {any} error
 */
export function isMalformedWireDocument(error) {
  return (
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    error instanceof TypeError ||
    error?.code === 'INVALID_RECORD'
  );
}

export function problem(error, correlationId = randomUUID()) {
  if (error?.recordedProblem) return { status: error.status, body: error.recordedProblem };
  // Extended SQLite result codes retain the primary code in the low byte.
  if (
    error?.code === 'ERR_SQLITE_ERROR' &&
    [3, 8, 10, 13, 14].includes(error.errcode & 0xff) // PERM, READONLY, IOERR, FULL, CANTOPEN
  )
    error = new ApiError(503, 'STORAGE_FAULT', 'Ledger storage is unavailable. Check the saved record after recovery.');
  const known =
    Number.isInteger(error?.status) && typeof error?.code === 'string' && error.status >= 400 && error.status <= 599;
  const status = known ? error.status : 500;
  return {
    status,
    body: {
      correlationId,
      code: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : 'The request could not be completed.',
      retryable: status >= 500 && status !== 501,
    },
  };
}

export function resourceRef(kind, id) {
  if (!Object.hasOwn(resources, kind)) throw new Error('Unknown resource kind');
  return { kind, id, schemaId: resources[kind], href: `/api/v3/resources/${kind}/${id}` };
}

const scopeFields = {
  MEET: [],
  EVENTS: ['eventIds'],
  ROUNDS: ['eventIds', 'roundIds'],
  TARGETS: ['eventIds', 'attemptIds'],
};
const invariants = {
  ...procedureInvariants,
  CaptureSeal: (v) => BigInt(v.finalSeq) >= BigInt(v.firstSeq) - 1n,
  Receipt: (v) => BigInt(v.persistedThrough) >= BigInt(v.fromSeq) - 1n,
  Delta: (v) => BigInt(v.toCursor) >= BigInt(v.fromCursor),
  Scope: (v) => scopeFields[v.coverage].every((field) => v[field].length > 0),
  CandidateReceiptInput(v) {
    if (v.coverageId === null) return v.dependency === null && isDeepStrictEqual(v.blockers, ['NO_CONFIRMATION']);
    if (v.blockers.length) return v.dependency === null && !v.blockers.includes('NO_CONFIRMATION');
    return v.dependency?.kind === 'CASE_COVERAGE' && v.dependency.id === v.coverageId && v.dependency.revision !== '0';
  },
  ResourceRef: (v) => Object.hasOwn(resources, v.kind) && isDeepStrictEqual(resourceRef(v.kind, v.id), v),
  Appointment: (v) => utcInstantKey(v.validFrom) < utcInstantKey(v.validUntil),
  DecisionProposal(v) {
    const targets = new Map(v.affectedTargets.map((target) => [target.targetId, target]));
    const effectIds = new Set(v.effects.map((effect) => effect.effectId));
    return (
      targets.size === v.affectedTargets.length &&
      new Set(v.effects.map((effect) => effect.target.targetId)).size === targets.size &&
      effectIds.size === v.effects.length &&
      v.effects.every((effect) => isDeepStrictEqual(effect.target, targets.get(effect.target.targetId)))
    );
  },
};

const compiler = new Ajv2020({ ownProperties: true, inlineRefs: false });
addFormats(compiler);
compiler.addKeyword({
  keyword: 'x-saika-semantic',
  type: 'string',
  validate: (_kind, value) => /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n,
});
compiler.addKeyword({
  keyword: 'saikaInvariant',
  post: true,
  compile: (kind) => (value) => {
    try {
      return invariants[kind](value);
    } catch {
      return false;
    }
  },
});
const contract = structuredClone(schema);
for (const kind of Object.keys(invariants)) contract.$defs[kind].saikaInvariant = kind;
compiler.addSchema(contract);

/**
 * Validates a value against one v3 wire definition, including its semantic invariant, and returns it.
 * @template {keyof WireRecords} K
 * @param {K} kind
 * @param {any} value
 * @returns {WireRecords[K]}
 */
export function validateRecord(kind, value) {
  if (!Object.hasOwn(contract.$defs, kind)) throw new Error('Unknown wire type');
  if (!compiler.getSchema(`${schema.$id}#/$defs/${kind}`)(value))
    throw new ApiError(422, 'INVALID_RECORD', `Invalid ${kind}.`);
  return value;
}

/**
 * Parses a command envelope as strict wire JSON and validates it against its operation's command type.
 * @param {Uint8Array} bytes
 * @returns {import('@sasakiuri/saika-protocol/v3').Command}
 */
export function readCommand(bytes) {
  /** @type {any} The envelope is checked field by field below. */
  let command;
  try {
    command = parseWireJson(bytes);
  } catch {
    throw new ApiError(400, 'INVALID_JSON');
  }
  if (command?.schemaVersion !== '3.0') throw new ApiError(400, 'UNSUPPORTED_VERSION');
  if (typeof command.operation !== 'string' || !Object.hasOwn(operations, command.operation))
    throw new ApiError(422, 'UNKNOWN_OPERATION');
  const kind = /** @type {keyof WireRecords} */ (`${command.operation}Command`);
  return /** @type {import('@sasakiuri/saika-protocol/v3').Command} */ (validateRecord(kind, command));
}
