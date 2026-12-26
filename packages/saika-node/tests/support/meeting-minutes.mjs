// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export async function verifyMeetingMinutes({
  call,
  command,
  send,
  grant,
  saveGrants,
  register,
  registrar,
  appointment,
  manifest,
  refs,
}) {
  const scope = appointment.scope;
  const meetingId = randomUUID();
  const recorder = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    role: 'CLERK',
    eligibleFunctions: ['RecordTechnicalMeeting'],
  };
  saveGrants(registrar);
  await register('RegisterOfficialAppointment', { appointment: recorder }, recorder.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  saveGrants(grant);
  const minutes = Buffer.from(
    'Attendance: clerk and delegate. Proposal: change filing hours. Agreement: seek clarification. Formal decision reported: archive the minutes. No amendment adopted.',
  );
  const digest = 'sha256:' + createHash('sha256').update(minutes).digest('hex');
  const upload = { uploadId: randomUUID(), expectedSize: String(minutes.length), expectedDigest: digest };
  assert.equal((await send(command('BeginBlobUpload', { ...upload, scope, mediaType: 'text/plain' }))).status, 200);
  assert.equal(
    (
      await call('PUT', '/blob-uploads/' + upload.uploadId + '/content', minutes, {
        'content-type': 'application/octet-stream',
        'content-range': 'bytes 0-' + (minutes.length - 1) + '/' + minutes.length,
      })
    ).status,
    200,
  );
  assert.equal((await send(command('CompleteBlobUpload', upload))).status, 200);
  const enrollment = {
    ...grant,
    permission: 'meeting-recorder',
    personId: recorder.personId,
    appointmentId: recorder.appointmentId,
    appointmentGeneration: recorder.generation,
  };
  saveGrants(enrollment);
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, ['RecordTechnicalMeeting']);
  const when = new Date().toISOString();
  const payload = {
    meetingId,
    scope,
    minutesDigest: digest,
    attendeeAppointmentIds: [recorder.appointmentId, appointment.appointmentId],
    heldAt: { occurredAt: null, recordedAt: when, basis: 'DOCUMENT', uncertaintyMs: null, evidenceRefs: refs },
    minuteEntries: [
      { kind: 'PROPOSAL', statement: 'Change filing hours.' },
      { kind: 'AGREEMENT', statement: 'Seek clarification.' },
      { kind: 'REPORTED_FORMAL_DECISION', statement: 'Archive the minutes.' },
    ],
  };
  const make = (changes = {}) => ({
    ...command('RecordTechnicalMeeting', { ...payload, ...changes }),
    targetId: changes.meetingId ?? meetingId,
  });
  const invalidClock = make({
    heldAt: {
      ...payload.heldAt,
      recordedAt: '2026-11-13T00:00:00Z',
      recordedSource: { localTime: '2026-11-13T09:00', timeZone: 'America/New_York', offset: '+09:00' },
    },
  });
  assert.equal((await send(invalidClock)).status, 422);
  const original = make();
  assert.equal((await send(make({ minutesDigest: 'sha256:' + '1'.repeat(64) }))).status, 404);
  assert.equal((await send(make({ scope: { ...scope, meetId: randomUUID() } }))).status, 403);
  const filed = await send(original);
  assert.equal(filed.status, 200, JSON.stringify(filed.body));
  const path = filed.body.resultRef.href.slice('/api/v3'.length);
  assert.equal(filed.body.resultRef.id, meetingId);
  const read = await call('GET', path);
  assert.equal(read.status, 200);
  const record = read.body;
  assert.deepEqual((await call('GET', path + '/minutes')).body, minutes);
  assert.deepEqual(record.minuteEntries, payload.minuteEntries);
  assert.deepEqual(record.heldAt, payload.heldAt);
  assert.deepEqual(record.attendeeAppointmentIds, payload.attendeeAppointmentIds);
  assert.equal(record.minutesDigest, digest);
  assert.equal(record.recordedByPersonId, recorder.personId);
  assert.equal(record.recordedByPrincipalId, grant.principalId);
  assert.equal(record.recorderAppointmentGeneration, recorder.generation);
  assert.equal((await send(original)).body.replayed, true);
  assert.deepEqual((await send(make())).body.resultRef, filed.body.resultRef);
  assert.equal((await send(make({ minuteEntries: [] }))).status, 409);
  assert.deepEqual((await call('GET', '/resources/technical-meetings')).body.items, [filed.body.resultRef]);
  saveGrants({ ...enrollment, personId: randomUUID() });
  assert.equal((await call('GET', path)).status, 404);
  assert.equal((await call('GET', path + '/minutes')).status, 404);
  assert.equal((await call('GET', '/commands/' + original.commandId)).status, 404);
  assert.equal((await send(make({ meetingId: randomUUID() }))).status, 403);
  saveGrants(registrar);
  assert.deepEqual((await call('GET', '/resources/rules/' + manifest.manifestId)).body, manifest);
  await register(
    'EndOfficialAppointment',
    {
      appointmentId: recorder.appointmentId,
      expectedGeneration: recorder.generation,
      effectiveAt: new Date().toISOString(),
      reason: 'End of records duty.',
      evidenceRefs: refs,
    },
    recorder.appointmentId,
  );
  saveGrants(enrollment);
  assert.equal((await send(make({ meetingId: randomUUID() }))).status, 403);
  assert.deepEqual((await call('GET', path)).body, record);
  saveGrants(registrar);
  return { record, path, minutes, enrollment, original };
}
