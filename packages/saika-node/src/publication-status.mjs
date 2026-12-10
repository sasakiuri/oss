// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { readOfficeCandidate } from './result-candidate-desk.mjs';
import { validateRecord } from './wire.mjs';

function readStatus(value, publicationId, previous) {
  const status = validateRecord('PublicationStatus', value);
  if (status.publicationId !== publicationId) throw new Error('The notice belongs to another publication.');
  if (previous) {
    if (BigInt(status.statusRevision) < BigInt(previous.statusRevision))
      throw new Error('The authority returned an older status revision.');
    if (
      status.statusRevision === previous.statusRevision &&
      (status.currentStatus !== previous.currentStatus || status.headPublicationId !== previous.headPublicationId)
    )
      throw new Error('Conflicting publication states have the same status revision.');
  }
  return status;
}

export async function* publicationChecks({ reader, publication, notice, includeEdition = false }) {
  const publicationId = validateRecord('Id', publication);
  if (!reader) throw new Error('Specify a reader enrollment with --reader.');
  let lastKnown = notice ? readStatus(parseWireJson(await readLocalRecord(notice)), publicationId) : null;
  let authority, etag, edition;
  let lastCheckedAt = null;
  while (true) {
    let result;
    try {
      const client = await openOfficeClient(reader);
      const caps = await checkEnrollment(client);
      if (caps.mode !== 'ACTIVE') throw new Error('Current publication status requires an active authority.');
      const identity = JSON.stringify([
        client.origin,
        client.serverPublicKeySha256,
        client.workspaceId,
        client.meetId,
        client.principalId,
        validateRecord('Id', caps.profileId),
      ]);
      if (authority && authority !== identity)
        throw new Error('The enrolled publication authority changed. Start a new check.');
      authority = identity;
      const response = await client.exchange('publications/' + publicationId + '/status', {
        content: 'conditional-json',
        headers: { 'cache-control': 'no-cache', ...(etag && { 'if-none-match': etag }) },
      });
      if (response.notModified) {
        if (!etag || response.etag !== etag) throw new Error('The authority did not revalidate the requested status.');
      } else {
        const status = readStatus(response.value, publicationId, lastKnown);
        if (etag && response.etag === etag && status.statusRevision !== lastKnown.statusRevision)
          throw new Error('The status changed without a new validator.');
        lastKnown = status;
        // If-None-Match accepts a wildcard or list, whereas a response ETag identifies one representation.
        etag =
          typeof response.etag === 'string' && /^(?:W\/)?"[!#-~\x80-\xff]*"$/.test(response.etag)
            ? response.etag
            : undefined;
      }
      if (includeEdition && !edition) {
        const candidate = await readOfficeCandidate(client, publicationId, true);
        edition = validateRecord('Counter', candidate.result.plannedEdition);
      }
      lastCheckedAt = new Date().toISOString();
      result = {
        verification: 'CONFIRMED',
        checkedAt: lastCheckedAt,
        status: lastKnown,
        ...(includeEdition && { edition }),
      };
    } catch (error) {
      // A stored notice or a pre-disconnection validator cannot establish current status on reconnect.
      etag = undefined;
      result = { verification: 'UNCONFIRMED', publicationId, lastCheckedAt, lastKnown, error: error.message };
    }
    yield result;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: {
        reader: { type: 'string' },
        publication: { type: 'string' },
        notice: { type: 'string' },
        watch: { type: 'boolean' },
      },
    });
    for await (const result of publicationChecks(values)) {
      console.log(JSON.stringify(result));
      if (!values.watch) {
        if (result.verification === 'UNCONFIRMED') process.exitCode = 1;
        break;
      }
      await delay(5000);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
