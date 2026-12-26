// SPDX-License-Identifier: Apache-2.0
// Characterizes the archive commands that replay and re-rank an issued final qualification result, end to end
// through `archive.mjs` as an operator runs them: `verify --publication` and `compare-rules`. The exit status, the
// printed JSON and its top-level keys are the operator's contract. The ledger comes from support/issued-meet.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { resultOffice } from './support/issued-meet.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (/** @type {Buffer} */ bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const hex = (/** @type {string} */ prefixed) => prefixed.slice('sha256:'.length);
const keys = (/** @type {object} */ value) => Object.keys(value).sort();

/** Asserts a refused command: exit 1, no output and the message on stderr. */
function assertRefused(run, message) {
  assert.equal(run.status, 1, run.stdout);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, message);
}

test('an operator replays and re-ranks an issued final qualification result from the archive', async (t) => {
  const dir = testDirectory(t, 'archive-publication');
  const results = resultOffice(t);
  const first = await results.publishFirst();
  const issued = await archiveLedger(results.office.config.database, dir, 'issued');
  const second = await results.publishCorrection(first);
  const corrected = await archiveLedger(results.office.config.database, dir, 'corrected');
  const meet = { ...results, first, second };
  const file = (/** @type {string} */ name, /** @type {Buffer | string} */ bytes) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  // The replay reports the hash of the wire schema the reader validated the archive with.
  const readerSchemaSha256 = createHash('sha256')
    .update(readFileSync(new URL(import.meta.resolve('@sasakiuri/saika-protocol/v3/contracts/wire.schema.json'))))
    .digest('hex');
  const rule = {
    kind: 'RULE',
    id: meet.manifest.manifestId,
    revision: '1',
    digest: digest(meet.manifest),
    procedureBundleDigest: meet.manifest.procedureBundleDigest,
    documents: meet.manifest.documents,
  };
  /** The replay of one certified edition: its reservation, sealed artifact, adopted rules and venue edition. */
  const replay = (edition) => ({
    publicationId: edition.publicationId,
    edition: edition.receipt.edition,
    candidateId: edition.candidateId,
    sourceCutDigest: edition.candidate.result.sourceCutDigest,
    artifact: edition.artifact,
    readerSchemaSha256,
    calculationBundleDigest: meet.manifest.calculationBundleDigest,
    rules: [rule],
    sources: [
      {
        submissionId: edition.submissionId,
        venueId: meet.ids.venueId,
        manifestDigest: edition.manifestDigest,
        resultOwner: null,
        signingKeySha256: null,
      },
    ],
  });
  const manifestKeys = ['createdAt', 'file', 'format', 'metadata', 'runtime', 'state', 'verifiedPublication'];

  await t.test('verify --publication replays the issued edition and adds it to the archive manifest', async () => {
    const run = await runArchive(
      'verify',
      issued.path,
      '--sha256',
      issued.sha256,
      '--publication',
      meet.first.publicationId,
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    // The output is the archive's own manifest, without an archivedAt/archiveSha256/workspaceId/meetId envelope.
    assert.deepEqual(keys(run.output), manifestKeys);
    const { verifiedPublication, ...manifest } = run.output;
    assert.deepEqual(manifest, issued.manifest);
    assert.equal(manifest.state, 'COMPLETE');
    assert.equal(verifiedPublication.edition, '1');
    assert.deepEqual(verifiedPublication, replay(meet.first));
  });

  await t.test(
    'verify --publication replays both editions of a corrected result and checks the document digest',
    async () => {
      const current = await runArchive(
        'verify',
        corrected.path,
        '--publication',
        meet.second.publicationId,
        '--document-sha256',
        hex(meet.second.artifact.digest),
      );
      assert.equal(current.status, 0, current.stderr);
      assert.deepEqual(keys(current.output), manifestKeys);
      assert.equal(current.output.verifiedPublication.edition, '2');
      assert.deepEqual(current.output.verifiedPublication, replay(meet.second));

      // A superseded edition still replays from the archive that holds its successor.
      const superseded = await runArchive('verify', corrected.path, '--publication', meet.first.publicationId);
      assert.equal(superseded.status, 0, superseded.stderr);
      assert.deepEqual(superseded.output.verifiedPublication, replay(meet.first));
    },
  );

  await t.test(
    'verify --publication refuses a different document digest and an edition issued after the archive',
    async () => {
      assertRefused(
        await runArchive(
          'verify',
          issued.path,
          '--publication',
          meet.first.publicationId,
          '--document-sha256',
          'a'.repeat(64),
        ),
        'Reproduced document differs from the independent digest',
      );
      assertRefused(
        await runArchive('verify', issued.path, '--publication', meet.second.publicationId),
        'Archived publication: no issued results for ' + meet.second.publicationId,
      );
    },
  );

  const compareKeys = [
    'archiveSha256',
    'comparisonInputDigest',
    'comparisonPolicyDigest',
    'comparisonRendererDigest',
    'comparisonRuleRef',
    'edition',
    'entryCount',
    'issuedDocumentDigest',
    'issuedPolicyDigest',
    'issuedRendererDigest',
    'meetId',
    'publicationId',
    'purpose',
    'scopeId',
    'sourceCutDigest',
    'state',
  ];
  /** What compare-rules reports about the first edition for the trial policy file `bytes`. */
  function comparison(bytes) {
    const basis = {
      publicationId: meet.first.publicationId,
      edition: '1',
      scopeId: meet.scopeId,
      sourceCutDigest: meet.first.candidate.result.sourceCutDigest,
      issuedDocumentDigest: meet.first.artifact.digest,
      issuedRendererDigest: meet.first.artifact.rendererDigest,
      issuedPolicyDigest: meet.manifest.calculationBundleDigest,
      // Every trial of a qualification policy renders with the qualification renderer that issued the edition.
      comparisonRendererDigest: meet.first.artifact.rendererDigest,
      comparisonPolicyDigest: sha256(bytes),
    };
    return {
      archiveSha256: issued.sha256,
      workspaceId: meet.workspaceId,
      meetId: meet.meetId,
      purpose: 'COMPARISON_ONLY',
      comparisonInputDigest: digest(basis),
      ...basis,
      comparisonRuleRef: meet.rankingPolicy.ruleRef,
      entryCount: 6,
    };
  }
  const compareRules = (/** @type {string} */ policy, /** @type {string[]} */ ...options) =>
    runArchive('compare-rules', issued.path, '--publication', meet.first.publicationId, '--policy', policy, ...options);

  await t.test('compare-rules finds no rank change under the adopted policy', async () => {
    const run = await compareRules(file('adopted.json', meet.policyBytes), '--sha256', issued.sha256);
    assert.equal(run.status, 0, run.stderr);
    // The envelope names the archive and the meet but not when it was archived.
    assert.deepEqual(keys(run.output), [...compareKeys, 'changes', 'workspaceId'].sort());
    assert.equal(run.output.state, 'COMPARED');
    assert.equal(run.output.comparisonPolicyDigest, run.output.issuedPolicyDigest);
    assert.deepEqual(run.output, { ...comparison(meet.policyBytes), state: 'COMPARED', changes: [] });
  });

  await t.test('compare-rules lists the ranks a changed policy would have issued', async () => {
    // Inner tens separate the tie that the adopted policy shared at fourth place: E has fewer than D.
    const bytes = Buffer.from(JSON.stringify({ ...meet.rankingPolicy, tieBreaks: ['INNER_TENS'] }));
    const run = await compareRules(
      file('inner-tens.json', bytes),
      '--document-sha256',
      hex(meet.first.artifact.digest),
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(keys(run.output), [...compareKeys, 'changes', 'workspaceId'].sort());
    const { e } = meet.first.rows;
    assert.deepEqual(run.output, {
      ...comparison(bytes),
      state: 'COMPARED',
      changes: [
        {
          entryId: meet.entries.e,
          submissionId: meet.first.submissionId,
          resultRevisionId: e.resultRevisionId,
          sourceDigest: e.qualification.sourceDigest,
          issuedRank: 4,
          comparisonRank: 5,
        },
      ],
    });
  });

  await t.test('compare-rules reports a policy that cannot rank the issued entries as unresolved', async () => {
    const bytes = Buffer.from(JSON.stringify({ ...meet.rankingPolicy, completeTie: 'REQUIRE_DECISION' }));
    const run = await compareRules(file('decision.json', bytes));
    assert.equal(run.status, 2, run.stderr);
    assert.deepEqual(keys(run.output), [...compareKeys, 'detail', 'reason', 'workspaceId'].sort());
    // The renderer names the first tied entry in the order of the venue's entry IDs.
    const [tied] = [meet.entries.d, meet.entries.e].sort();
    assert.deepEqual(run.output, {
      ...comparison(bytes),
      state: 'UNRESOLVED',
      reason: 'QUALIFICATION_TIE_DECISION_REQUIRED',
      detail: 'An appointed decision is required for the tie including entry ' + tied,
    });
  });

  await t.test('compare-rules refuses a different issued document and a policy for another scope', async () => {
    const adopted = file('adopted.json', meet.policyBytes);
    assertRefused(
      await compareRules(adopted, '--document-sha256', 'b'.repeat(64)),
      'Issued document differs from the independent digest',
    );
    const elsewhere = file('elsewhere.json', JSON.stringify({ ...meet.rankingPolicy, scopeId: meet.ids.venueId }));
    assertRefused(
      await compareRules(elsewhere),
      'Comparison policy scope or series count differs from the qualification contract',
    );
  });
});
