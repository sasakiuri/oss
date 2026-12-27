// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';

import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';

import { openApi } from '../scripts/read-openapi.mjs';

const read = (name: string) => JSON.parse(readFileSync(new URL('../contracts/v3/' + name, import.meta.url), 'utf8'));
const schema = read('wire.schema.json') as { $id: string; $defs: Record<string, unknown> };
const registry = read('operation-registry.json') as Record<string, unknown>;
const fixtures = read('command-shape-fixtures.json') as Array<{
  operation: string;
  expected_shape_valid: boolean;
  value: Record<string, unknown> & { payload: Record<string, unknown> };
}>;

// Shape validation as saika-node applies it, without the semantic invariants that the Node adds.
const ajv = new Ajv2020({ ownProperties: true, inlineRefs: false });
addFormats(ajv);
ajv.addKeyword({
  keyword: 'x-saika-semantic',
  type: 'string',
  validate: (_kind: unknown, value: string) => /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n,
});
ajv.addSchema(schema);
const validator = (kind: string) => ajv.getSchema(`${schema.$id}#/$defs/${kind}`)!;

describe('v3 wire schema', () => {
  it('has one command shape fixture per registered operation', () => {
    expect(fixtures.map((fixture) => fixture.operation).sort()).toEqual(Object.keys(registry).sort());
  });

  it.each(fixtures.map((fixture) => [fixture.operation, fixture] as const))(
    '%s fixture matches its command shape, which is closed',
    (operation, { expected_shape_valid, value }) => {
      expect(validator('Command')(value)).toBe(expected_shape_valid);
      expect(validator(operation + 'Command')(value)).toBe(expected_shape_valid);
      expect(validator(operation + 'Command')({ ...value, extra: true })).toBe(false);
      expect(validator(operation + 'Command')({ ...value, payload: { ...value.payload, extra: true } })).toBe(false);
    },
  );

  it('defines each enumeration of three or more values once', () => {
    const seen = new Map<string, number>();
    (function walk(node: unknown) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const { enum: values, ...rest } = node as { enum?: unknown[] };
      if (values && values.length >= 3) seen.set(JSON.stringify(values), (seen.get(JSON.stringify(values)) ?? 0) + 1);
      Object.values(rest).forEach(walk);
    })(schema);
    expect([...seen].filter(([, count]) => count > 1)).toEqual([]);
  });

  it('matches every single-resource OpenAPI path to a registered wire type in both directions', () => {
    const { paths } = openApi as { paths: Record<string, unknown> };
    const resources = read('resource-registry.json') as Record<string, string>;
    const actual = Object.keys(paths).filter((path) => /^\/resources\/[^/]+\/\{id\}$/.test(path));
    expect(actual.sort()).toEqual(
      Object.keys(resources)
        .map((kind) => '/resources/' + kind + '/{id}')
        .sort(),
    );
    for (const [kind, type] of Object.entries(resources)) {
      expect(paths['/resources/' + kind + '/{id}']).toMatchObject({
        get: {
          responses: {
            '200': { content: { 'application/json': { schema: { $ref: './wire.schema.json#/$defs/' + type } } } },
          },
        },
      });
    }
  });

  it('declares every precondition header the Node checks on commands', () => {
    const api = openApi as {
      paths: Record<string, { post: { parameters: Array<{ name: string; in: string }> } }>;
    };
    const headers = api.paths['/commands']!.post.parameters.filter((parameter) => parameter.in === 'header');
    expect(headers.map((header) => header.name)).toEqual(['If-Saika-Profile', 'If-Saika-Principal', 'If-Saika-Person']);
  });

  it('declares the sealed segment fields of a run collection report', () => {
    const api = openApi as {
      paths: Record<string, { get: { responses: { '200': { content: { 'application/json': { schema: object } } } } } }>;
    };
    const response = (path: string) =>
      JSON.parse(
        JSON.stringify(api.paths[path]!.get.responses['200'].content['application/json'].schema).replaceAll(
          './wire.schema.json#',
          schema.$id + '#',
        ),
      );
    const id = '00000000-0000-4000-8000-000000000001';
    const recoveryRequest = {
      sealId: id,
      segmentId: id,
      streamId: id,
      sourceInstanceId: id,
      sourceGeneration: id,
      state: 'RETRANSMISSION_REQUESTED',
      missingRanges: [{ firstSeq: '2', finalSeq: '3' }],
    };
    expect(ajv.compile(response('/resources/ledger-outcomes/{id}/recovery-request'))(recoveryRequest)).toBe(true);
    const segment = {
      segmentId: id,
      attemptId: id,
      bindingId: id,
      sourceInstanceId: id,
      sourceGeneration: id,
      streamId: id,
      firstSeq: '1',
      requirement: 'REQUIRED',
      closureBasisAllowed: ['DEVICE_SEAL'],
    };
    const report = {
      runId: id,
      runState: 'PLANNED',
      revision: '1',
      caseId: id,
      planId: id,
      planDigest: 'sha256:' + 'a'.repeat(64),
      sources: [{ segment, firstObserved: null, recoveryRequest }],
      missingRequiredSegmentIds: [],
      invalidRecords: 0,
      unresolvedSealedSegmentIds: [id],
      state: 'SEALED_SOURCE_RECONCILIATION_REQUIRED',
    };
    const collection = ajv.compile(response('/resources/runs/{id}/collection'));
    expect(collection(report)).toBe(true);
    expect(collection({ ...report, state: 'REQUIRED_SOURCES_RECONCILED' })).toBe(true);
  });
});
