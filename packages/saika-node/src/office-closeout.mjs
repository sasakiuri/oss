// SPDX-License-Identifier: MIT
import { canonicalizeWireJson, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectOfficeCloseout } from './archive.mjs';
import { readLocalRecord } from './office-client.mjs';

function signingBytes(statement) {
  return canonicalizeWireJson(Buffer.from(JSON.stringify({ domain: 'saika.office.archive-closeout.v1', statement })));
}

export function signOfficeCloseout(statement, key) {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519')
    throw new Error('Use the records custodian’s Ed25519 signing key.');
  return { statement, signature: sign(null, signingBytes(statement), key).toString('base64url') };
}

export function verifyOfficeCloseout(signed, statement, key) {
  const { signature } = signed;
  const expectedBytes = signingBytes(statement);
  if (
    key.type !== 'public' ||
    key.asymmetricKeyType !== 'ed25519' ||
    typeof signature !== 'string' ||
    Object.keys(signed).some((key) => !['signature', 'statement'].includes(key)) ||
    !Buffer.from(expectedBytes).equals(signingBytes(signed.statement))
  )
    throw new Error('The signed statement does not match the supplied archive or custodian key.');
  const bytes = Buffer.from(signature, 'base64url');
  if (bytes.length !== 64 || bytes.toString('base64url') !== signature || !verify(null, expectedBytes, key, bytes))
    throw new Error('The records custodian signature could not be verified.');
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        ...Object.fromEntries(['archive', 'sha256', 'key', 'statement'].map((k) => [k, { type: 'string' }])),
        original: { type: 'string', multiple: true },
      },
    });
    const [action] = positionals;
    if (
      positionals.length !== 1 ||
      !['sign', 'verify'].includes(action) ||
      !values.archive ||
      !values.key ||
      !/^[0-9a-f]{64}$/.test(values.sha256 ?? '') ||
      (action === 'verify') !== Boolean(values.statement)
    )
      throw new Error(
        'Use sign or verify with --archive DIRECTORY, --sha256 ARCHIVE_DIGEST and --key PEM. Verification also requires --statement FILE.',
      );
    const statement = await inspectOfficeCloseout(values.archive, values.sha256, values.original);
    const pem = await readLocalRecord(values.key);
    if (action === 'sign') console.log(JSON.stringify(signOfficeCloseout(statement, createPrivateKey(pem)), null, 2));
    else {
      const signed = parseWireJson(await readLocalRecord(values.statement));
      verifyOfficeCloseout(signed, statement, createPublicKey(pem));
      console.log(JSON.stringify({ verified: true, statement }, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
