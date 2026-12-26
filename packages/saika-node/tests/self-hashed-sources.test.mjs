// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Seven modules are identified by the SHA-256 of their own source bytes. Formatting, import order,
// comments and `// @ts-check` all change those bytes, so the lint, format and type-check tools skip
// these files (see the package README, "Self-hashed source files").
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { rendererFor } from '../src/records/results/result-renderers.mjs';

const fileDigest = (file) =>
  'sha256:' +
  createHash('sha256')
    .update(readFileSync(new URL('../src/' + file, import.meta.url)))
    .digest('hex');

test('the three renderer sources keep the digests stored on reservations and issued editions', () => {
  // These digests are compared, not just recorded: queued jobs fail RESERVED_RENDERER_UNAVAILABLE and
  // `archive.mjs verify --publication` cannot replay an issued edition when they change.
  const frozen = (files) =>
    `${files} identify the renderer of issued result documents and must stay byte-identical. ` +
    'Revert the change. Changing the renderer identity is a contract change outside routine refactoring.';
  assert.equal(
    rendererFor({ purpose: 'LIVE_INFORMATION' }).digest,
    'sha256:db666a64fd00d2975f51f4d37bb75c6a03d57da55ebbeacb02ce232cd33af4b3',
    frozen('src/venue-bulletin.mjs'),
  );
  assert.equal(
    rendererFor({ purpose: 'LIVE_INFORMATION', qualification: {} }).digest,
    'sha256:23c22a643117ea791f0777571dd3c043d99127f16f4f7af6c1b0f807256b5ba9',
    frozen('src/qualification-standings.mjs'),
  );
  assert.equal(
    rendererFor({ purpose: 'PRELIMINARY_RESULTS' }).digest,
    'sha256:4ec277be28c640812d0f6f6b9add2b2dfff73b1375251787f1054c0fc11bb908',
    frozen('src/preliminary-standings.mjs and src/qualification-standings.mjs'),
  );
});

test('the decoder and assessment engine sources keep their recorded provenance digests', () => {
  // The decoder digest (archived-result-inputs.mjs) covers the first three files and the engine digest
  // (archive-observation-assessment.mjs) the fourth. Both are only recorded with new archive imports and
  // assessments; nothing compares them. A deliberate edit is possible: update the value here and state in
  // the commit that new records carry a new decoder or engine digest.
  const recorded = {
    'archived-result-inputs.mjs': 'sha256:36d71731d5c502187fa89aaee99c5263b6b25a55b661aae464dc1ffd1326680f',
    'archive-map-worker.mjs': 'sha256:94eb651fde7134ebf8f8581b52b3e072b892ba88a603e19275cdd23530ac795c',
    'archive-scope-review.mjs': 'sha256:c6a32a352257fa9e9597a06348ce9006449fb669a04985b4978c7dc7cab2613a',
    'archive-observation-assessment.mjs': 'sha256:6f95f9b562edc9913147e49e308c0fccfacc503d592f7e00e70cc4e626f3ed7a',
  };
  for (const [file, digest] of Object.entries(recorded))
    assert.equal(
      fileDigest(file),
      digest,
      `src/${file} feeds the provenance digest recorded with new records. Leave it unchanged, or update ` +
        'this value deliberately and state the new recorded digest in the commit.',
    );
});
