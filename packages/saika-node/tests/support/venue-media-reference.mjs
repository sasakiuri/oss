// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import { openOfficeClient } from '../../src/client/office-client.mjs';
import { receiptEvidence } from '../../src/receipt-evidence.mjs';

export async function fileVenueMedia({ dir, common, cmd, receipt }) {
  const clerk = await openOfficeClient(common.clerk);
  const caseId = randomUUID();
  const venue = randomUUID();
  const partyId = randomUUID();
  const original = { ...receipt, caseId, facts: 'Two editions delivered to the central office on removable media.' };
  await clerk.command(cmd('RecordCaseReceipt', original), 'cases', caseId);
  const evidence = [];
  for (const edition of ['2', '1']) {
    // A superseded source edition can arrive later. The clerk preserves each original as opaque bytes.
    const file = join(dir, 'venue-' + edition + '.json.gz');
    const bytes = gzipSync(JSON.stringify({ venue, edition, resultSheet: ['A', 'B'] }));
    writeFileSync(file, bytes);
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const text =
      'Venue ' +
      venue +
      ', reported result sheet version ' +
      edition +
      ', delivered on removable media. Origin and signature pending review.';
    const submission = cmd('RecordPartySubmission', {
      caseId,
      partyId,
      submissionKind: 'EVIDENCE',
      text,
      received: receipt.receiptEvidence,
      expectedCaseRevision: String(evidence.length + 1),
      evidenceRefs: [{ kind: 'DOCUMENT', digest }],
    });
    const command = join(dir, 'venue-' + edition + '-entry.json');
    writeFileSync(command, JSON.stringify(submission));
    const options = { ...common, file, command };
    const cli = fileURLToPath(new URL('../../src/receipt-evidence.mjs', import.meta.url));
    const args = Object.entries(options).flatMap(([key, value]) => ['--' + key, value]);
    const item = JSON.parse((await promisify(execFile)(process.execPath, [cli, 'submit', ...args])).stdout);
    assert.equal(item.documentDigest, digest);
    assert.deepEqual(await receiptEvidence('submit', options), item);
    evidence.push({ ...item, file, text });
  }

  const submissionId = randomUUID();
  const venueResult = cmd('SubmitVenueResult', {
    submissionId,
    expectedMeetRevision: '0',
    manifest: {
      meetId: receipt.scope.meetId,
      venueId: venue,
      entryIds: [],
      resultRevisionIds: [],
      dependencies: [],
      unresolvedCaseIds: [caseId],
      artifactRefs: [],
    },
  });
  venueResult.targetId = submissionId;
  await assert.rejects(
    clerk.exchange('commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(venueResult),
    }),
    { code: 'CAPABILITY_UNAVAILABLE' },
  );

  async function verify() {
    const reader = await openOfficeClient(common.clerk);
    const caps = await reader.exchange('capabilities');
    assert.ok(!caps.supportedCommands.includes('SubmitVenueResult'));
    const entries = await reader.exchange('resources/ledger-outcomes?caseId=' + caseId);
    assert.deepEqual(
      entries.items.map((item) => item.id),
      evidence.map((item) => item.entryId),
    );
    for (const item of evidence) {
      const outcome = await reader.exchange('resources/ledger-outcomes/' + item.entryId);
      assert.equal(outcome.state, 'RECEIVED_PENDING_REVIEW');
      assert.equal(outcome.resourceKind, 'PARTY_SUBMISSION');
      const record = await reader.exchange('blobs/' + outcome.recordDigest, {
        content: 'record',
        expectedDigest: outcome.recordDigest,
      });
      assert.equal(record.text, item.text);
      assert.deepEqual(record.evidenceRefs, [{ kind: 'DOCUMENT', digest: item.documentDigest }]);
      const options = { ...common, file: item.file, case: caseId, entry: item.entryId };
      assert.equal((await receiptEvidence('compare', options)).comparison, 'MATCH');
    }
    const different = await receiptEvidence('compare', {
      ...common,
      case: caseId,
      entry: evidence[0].entryId,
      file: evidence[1].file,
    });
    assert.equal(different.comparison, 'DIFFERENT_BYTES');
    const persisted = await reader.exchange('resources/cases/' + caseId);
    assert.equal(persisted.caseRevision, '3');
    assert.equal(persisted.admissibility, 'UNDECIDED');
    assert.equal(persisted.decisionHeadId, null);
  }
  return verify;
}
