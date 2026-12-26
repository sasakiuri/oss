// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Scenarios that start from a prepared meet (support/meeting-world.mjs) run without an earlier procedure.
import assert from 'node:assert/strict';
import test from 'node:test';

import { verifyMeetingMinutes } from './support/meeting-minutes.mjs';
import { meetingWorld } from './support/meeting-world.mjs';
import { startTestNode } from './support/node-harness.mjs';

test('a prepared meet has its filing, appointed official and confirmed rule edition', async (t) => {
  const node = await startTestNode(t);
  const world = await meetingWorld(node);
  const { registrar, appointment, manifest, bundle, routingPolicy } = world.meetingContext;
  node.saveGrants(registrar);
  const read = async (kind, id) => (await node.call('GET', `/resources/${kind}/${id}`)).body;
  assert.deepEqual(await read('appointments', appointment.appointmentId), appointment);
  assert.deepEqual(await read('authority-policies', routingPolicy.policyId), routingPolicy);
  assert.deepEqual(await read('procedure-bundles', bundle.bundleId), bundle);
  assert.deepEqual(await read('rules', manifest.manifestId), manifest);
  node.saveGrants({ ...node.grant, permission: 'case-clerk' });
  assert.deepEqual(await read('cases', world.filing.payload.caseId), world.record);
});

test('technical meeting minutes are recorded on a prepared meet', async (t) => {
  const node = await startTestNode(t);
  const { refs, meetingContext } = await meetingWorld(node);
  const { call, command, send, grant, saveGrants } = node;
  await verifyMeetingMinutes({ call, command, send, grant, saveGrants, refs, ...meetingContext });
});
