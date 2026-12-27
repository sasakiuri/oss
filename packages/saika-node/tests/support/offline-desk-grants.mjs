// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { enroll } from '../../src/enrollment.mjs';

export async function verifyOfflineDeskGrants(t, { dir, grant, call, filing, record }) {
  const file = (name) => join(dir, name);
  const options = { config: file('node.json'), request: file('offline-request.json') };
  const localGrants = file('grants.json');
  const initial = readFileSync(localGrants);
  t.after(() => writeFileSync(localGrants, initial));
  const start = Date.now();
  const shiftEnd = start + 8 * 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: start });

  const receiptPath = '/resources/cases/' + record.caseId;
  const outsideCase = randomUUID();
  const pending = {
    ...filing,
    targetId: outsideCase,
    commandId: randomUUID(),
    payload: { ...filing.payload, caseId: outsideCase },
  };
  const paper = Buffer.from(JSON.stringify(pending));
  writeFileSync(file('offline-filing.json'), paper);
  function issueClerk(until, interval = {}) {
    const approval = {
      grantId: randomUUID(),
      operatorId: randomUUID(),
      authorizationRef: 'Synthetic regional office authorization',
      workspaceId: grant.workspaceId,
      meetId: grant.meetId,
      principalId: grant.principalId,
      permission: 'case-clerk',
      certificateFingerprint256: grant.certificateFingerprint256,
      validFrom: new Date().toISOString(),
      validUntil: new Date(until).toISOString(),
      ...interval,
    };
    writeFileSync(options.request, JSON.stringify(approval));
    const tokenFile = file(approval.grantId + '.token');
    assert.equal(enroll('issue', { ...options, certificate: file('client.pem'), tokenFile }), 'issued');
    return { authorization: 'Bearer ' + readFileSync(tokenFile, 'utf8').trim() };
  }
  const state = (config = options.config) => enroll('status', { ...options, config }).state;
  const revoke = (config) => enroll('revoke', { ...options, config });
  const get = (path, headers) => call('GET', path, null, headers);
  const submitPaper = (headers) => call('POST', '/commands', paper, { ...headers, 'content-type': 'application/json' });

  const fractional = (time) => new Date(time).toISOString().replace('Z', '1Z');
  const shortShift = issueClerk(start + 1, { validFrom: fractional(start), validUntil: fractional(start + 1) });
  assert.equal(state(), 'SCHEDULED');
  assert.equal((await get(receiptPath, shortShift)).status, 403);
  t.mock.timers.setTime(start + 1);
  assert.equal(state(), 'ACTIVE');
  assert.deepEqual((await get(receiptPath, shortShift)).body, record);
  t.mock.timers.setTime(start + 2);
  assert.equal(state(), 'EXPIRED');
  assert.equal((await get(receiptPath, shortShift)).status, 403);

  const withinTick = issueClerk(start + 3, { validUntil: fractional(start + 2) });
  assert.equal(state(), 'ACTIVE');
  assert.deepEqual((await get(receiptPath, withinTick)).body, record);
  t.mock.timers.setTime(start + 3);
  assert.equal(state(), 'EXPIRED');
  assert.equal((await get(receiptPath, withinTick)).status, 403);

  const original = issueClerk(shiftEnd);
  const central = file('central-node.json');
  writeFileSync(
    central,
    JSON.stringify({ ...JSON.parse(readFileSync(options.config)), grants: 'central-grants.json' }),
  );
  copyFileSync(localGrants, file('central-grants.json'));
  assert.equal(revoke(central), 'revoked');
  assert.equal(state(central), 'REVOKED');
  assert.equal(state(), 'ACTIVE');
  assert.deepEqual((await get(receiptPath, original)).body, record);
  assert.ok(!(await get('/capabilities', original)).body.supportedCommands.includes('RegisterOfficialAppointment'));

  assert.equal((await get('/resources/appointments', original)).status, 404);

  assert.equal(revoke(options.config), 'revoked');
  assert.equal(state(), 'REVOKED');
  assert.equal((await get(receiptPath, original)).status, 403);

  const shift = issueClerk(shiftEnd);
  t.mock.timers.setTime(shiftEnd - 1);
  assert.deepEqual((await get(receiptPath, shift)).body, record);
  t.mock.timers.setTime(shiftEnd);
  assert.equal(state(), 'EXPIRED');
  assert.equal((await get(receiptPath, shift)).status, 403);
  assert.equal((await submitPaper(shift)).status, 403);
  assert.deepEqual(readFileSync(file('offline-filing.json')), paper);

  const renewed = issueClerk(shiftEnd + 3600000);
  assert.deepEqual((await get(receiptPath, renewed)).body, record);
  assert.equal((await get('/commands/' + pending.commandId, renewed)).status, 404);
  assert.equal((await submitPaper(renewed)).body.code, 'COMMAND_EXPIRED');
  assert.equal((await get('/resources/cases/' + outsideCase, renewed)).status, 404);
  const reviewed = { ...pending, commandId: randomUUID(), expiresAt: fractional(shiftEnd) };
  const recordReviewed = () =>
    call('POST', '/commands', JSON.stringify(reviewed), {
      ...renewed,
      'content-type': 'application/json',
    });
  assert.equal((await recordReviewed()).status, 200);
  // A retry after the deadline returns the receipt of the timely original.
  t.mock.timers.setTime(shiftEnd + 1);
  assert.equal((await recordReviewed()).body.replayed, true);
  const accepted = (await get('/resources/cases/' + outsideCase, renewed)).body;
  assert.equal(accepted.caseRevision, '1');
  assert.equal(accepted.facts, filing.payload.facts);
  assert.deepEqual((await get(receiptPath, renewed)).body, record);
  assert.equal((await get(receiptPath, shift)).status, 403);
  assert.equal((await get(receiptPath, original)).status, 403);
}
