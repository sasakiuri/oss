// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The roles registry against the protocol registries. tests/capabilities.test.mjs pins what each permission is
// offered and can read over HTTP.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };
import resources from '@sasakiuri/saika-protocol/v3/contracts/resource-registry.json' with { type: 'json' };

import { permissions } from '../src/app/auth.mjs';
import { NodeStore } from '../src/app/node-store.mjs';
import { roles } from '../src/app/roles.mjs';
import { effectOwnerBindings } from '../src/records/authority/effect-owners.mjs';

import { prepareRecordsOffice } from './support/records-office.mjs';
import { testDirectory } from './support/work-dir.mjs';

const implemented = Object.keys(operations)
  .filter((op) => operations[op].status === 'IMPLEMENTED')
  .sort();

test('the registry assigns every implemented operation a handler and only registered resource kinds', () => {
  assert.deepEqual([...permissions], Object.keys(roles));
  const assigned = Object.values(roles).flatMap((role) => Object.keys(role.commands));
  assert.deepEqual([...new Set(assigned)].sort(), implemented);
  for (const [permission, role] of Object.entries(roles)) {
    assert.equal(typeof role.terms, 'function', permission);
    for (const [operation, command] of Object.entries(role.commands)) {
      assert.equal(typeof command.handle, 'function', `${permission} ${operation}`);
      assert.ok(!(command.prepare && command.enrollmentGrants), `${permission} ${operation} prepares once`);
    }
    for (const [kind, resource] of Object.entries(role.resources)) {
      assert.ok(Object.hasOwn(resources, kind), `${permission} reads unregistered kind ${kind}`);
      assert.equal(typeof resource.list, 'function');
      assert.equal(typeof resource.get, 'function');
    }
  }
});

test('procedure resource order, revision selectors and desk access are stable', () => {
  const { resources } = roles['procedure-official'];
  assert.deepEqual(Object.keys(resources), [
    'cases',
    'evidence-cuts',
    'panels',
    'decision-proposals',
    'deliberations',
    'ballot-cuts',
    'individual-reviews',
    'advancements',
    'decisions',
    'external-verifications',
    'decision-status',
    'consultations',
    'notices',
    'application-receipts',
  ]);
  assert.deepEqual(
    Object.keys(resources).filter((kind) => resources[kind].revisions),
    ['panels', 'advancements'],
  );
  assert.deepEqual(
    Object.keys(resources).filter((kind) => resources[kind].caseDesk),
    ['cases'],
  );
});
test('authority operations keep their offer order and publication dependencies', () => {
  const { commands } = roles['authority-registrar'];
  assert.deepEqual(Object.keys(commands), [
    'ConfirmReceiptCoverage',
    'ConfirmRuleManifest',
    'RegisterAuthorityPolicy',
    'RegisterProcedureBundle',
    'RegisterOfficialAppointment',
    'EndOfficialAppointment',
    'RecordDelegation',
  ]);
  assert.deepEqual(
    Object.entries(commands)
      .filter(([, spec]) => spec.reviewsPublications)
      .map(([operation, spec]) => [operation, spec.reviewsPublications]),
    [
      ['ConfirmReceiptCoverage', 'coverage'],
      ['ConfirmRuleManifest', 'rules'],
    ],
  );
});
test('owner bindings name distinct grant fields and refusal codes', () => {
  const bindings = Object.values(effectOwnerBindings);
  assert.equal(new Set(bindings.map(({ field }) => field)).size, bindings.length);
  assert.equal(new Set(bindings.map(({ invalidCode }) => invalidCode)).size, bindings.length);
});

test('every operation marked implemented is reachable under the scoped records-service capabilities', (t) => {
  const config = {
    mode: 'ACTIVE',
    database: join(testDirectory(t, 'roles'), 'registry.sqlite'),
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 60000,
  };
  const { principal, approvals, terms } = prepareRecordsOffice(config);
  const store = new NodeStore(config);
  try {
    const grants = [...permissions].flatMap((permission) =>
      store.supportedCommands({ ...principal, ...terms, permission, authorityApprovals: approvals }),
    );
    assert.deepEqual([...new Set(grants)].sort(), implemented);
  } finally {
    store.close();
  }
});
