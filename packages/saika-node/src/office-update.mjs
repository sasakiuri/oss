// SPDX-License-Identifier: MIT
// @ts-check
import { createHash, createVerify, X509Certificate } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { publishDirectory } from './archive.mjs';
import { readLocalRecord } from './office-client.mjs';

function checkSigningPeriod(certificate) {
  const now = Date.now();
  if (!(certificate.validFromDate.getTime() <= now && now < certificate.validToDate.getTime()))
    throw new Error('The approved update signing certificate is outside its validity period.');
}

export async function stageOfficeUpdate({ config, archive, signature, sha256, output }) {
  if (!config || !archive || !signature || !output || !/^[a-f0-9]{64}$/.test(sha256 ?? ''))
    throw new Error(
      'Usage: office-update.mjs --config CURRENT_CONFIG --archive PACKAGE --signature DETACHED_SIGNATURE --sha256 APPROVED_SHA256 --output NEW_DIRECTORY',
    );
  const { officeUpdateSigner: signer } = JSON.parse(await readFile(config, 'utf8'));
  if (
    !signer ||
    typeof signer.certificate !== 'string' ||
    !signer.certificate ||
    !/^[a-f0-9]{64}$/.test(signer.certificateSha256 ?? '')
  )
    throw new Error('The current office configuration needs an independently approved update signer.');
  const certificate = new X509Certificate(await readLocalRecord(resolve(dirname(config), signer.certificate)));
  const certificateSha256 = createHash('sha256').update(certificate.raw).digest('hex');
  if (certificateSha256 !== signer.certificateSha256)
    throw new Error('The update certificate differs from the approved fingerprint.');
  if (
    certificate.ca ||
    !certificate.keyUsage?.includes('1.3.6.1.5.5.7.3.3') ||
    !['rsa', 'rsa-pss', 'ec'].includes(certificate.publicKey.asymmetricKeyType)
  )
    throw new Error('Expected an RSA or EC end-entity certificate for code signing.');
  checkSigningPeriod(certificate);
  const detached = await readLocalRecord(signature);
  return publishDirectory(output, 'update', async (stage) => {
    const from = await open(archive, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await from.stat();
      if (!info.isFile() || !info.size) throw new Error('Expected a nonempty regular office package.');
      const verifier = createVerify('SHA256'),
        hash = createHash('sha256');
      const to = await open(join(stage, 'office.tgz'), 'wx', 0o600);
      let size = 0;
      try {
        for await (const chunk of from.createReadStream({ autoClose: false })) {
          size += chunk.length;
          if (size > info.size) throw new Error('The candidate package changed during verification.');
          verifier.update(chunk);
          hash.update(chunk);
          await to.writeFile(chunk);
        }
        if (size !== info.size) throw new Error('The candidate package changed during verification.');
        if (hash.digest('hex') !== sha256) throw new Error('The candidate differs from the approved archive digest.');
        if (!verifier.verify(certificate.publicKey, detached))
          throw new Error('The detached update signature did not verify with the approved signer.');
        await to.sync();
      } finally {
        await to.close();
      }
      checkSigningPeriod(certificate);
      return {
        state: 'SIGNATURE_VERIFIED',
        archiveSha256: sha256,
        sizeBytes: String(size),
        certificateSha256,
        verifiedAt: new Date().toISOString(),
      };
    } finally {
      await from.close();
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: {
        config: { type: 'string' },
        archive: { type: 'string' },
        signature: { type: 'string' },
        sha256: { type: 'string' },
        output: { type: 'string' },
      },
    });
    console.log(JSON.stringify(await stageOfficeUpdate(values)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
