// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { closeSync, openSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { runCli } from './app/cli.mjs';
import { localLedgerPath } from './ledger/ledger-location.mjs';
import { decodeSignature, encodeSignature, verifySignature } from './records/evidence/signed-statement.mjs';
import { encodedKey, fenceStatement, verificationKey } from './venue-sync/venue-authority-fence.mjs';
import { readVenueDocument } from './venue-sync/venue-config.mjs';
import { validateRecord } from './wire.mjs';

export function operateWitness(action, filename, input) {
  const path = localLedgerPath(filename);
  if (action === 'init') {
    validateRecord('Id', input.workspaceId);
    validateRecord('Id', input.nodeId);
    closeSync(openSync(path, 'wx', 0o600));
  } else if (!statSync(path).isFile()) throw new Error('Select the enrolled independent witness.');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    if (action === 'init') {
      const { privateKey } = generateKeyPairSync('ed25519');
      db.exec(`CREATE TABLE witness (singleton INTEGER PRIMARY KEY CHECK(singleton=1),workspace TEXT NOT NULL,node TEXT NOT NULL,key_pem TEXT NOT NULL) STRICT;
        CREATE TABLE sessions (key TEXT PRIMARY KEY,request TEXT NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1))) STRICT;
        CREATE UNIQUE INDEX single_active_writer ON sessions(active) WHERE active=1;`);
      db.prepare('INSERT INTO witness VALUES(1,?,?,?)').run(
        input.workspaceId,
        input.nodeId,
        privateKey.export({ format: 'pem', type: 'pkcs8' }),
      );
    }
    const enrollment = db.prepare('SELECT workspace,node,key_pem FROM witness WHERE singleton=1').get();
    const key = createPrivateKey(/** @type {string} */ (enrollment.key_pem));
    const witnessKey = encodedKey(createPublicKey(key));
    /**
     * The enrolled witness key, a signed permit or a released session.
     * @type {{ venueAuthorityWitnessPublicKey?: string, request?: object, signature?: string, released?: string }}
     */
    let output = { venueAuthorityWitnessPublicKey: witnessKey };
    if (action !== 'init' && action !== 'public') {
      if (!['permit', 'release'].includes(action)) throw new Error('Unknown witness operation.');
      const request = action === 'permit' ? input : input.request;
      const processKey = verificationKey(request.sessionKey);
      if (
        request.workspaceId !== enrollment.workspace ||
        request.nodeId !== enrollment.node ||
        request.witnessKey !== witnessKey
      )
        throw new Error('The request differs from the enrolled venue or witness.');
      const statement = fenceStatement('permit', request);
      const previous = db.prepare('SELECT request,active FROM sessions WHERE key=?').get(request.sessionKey);
      if (previous && !statement.equals(fenceStatement('permit', JSON.parse(/** @type {string} */ (previous.request)))))
        throw new Error('The recorded process enrollment differs.');
      if (action === 'permit') {
        if (previous?.active === 0) throw new Error('This process has already stopped.');
        const active = db.prepare('SELECT key FROM sessions WHERE active=1').get();
        if (active && active.key !== request.sessionKey)
          throw new Error('The previous authority holder has no verified stop.');
        if (!previous)
          db.prepare('INSERT INTO sessions VALUES(?,?,1)').run(request.sessionKey, JSON.stringify(request));
        output = { request, signature: encodeSignature(statement, key, 'base64') };
      } else {
        if (
          !previous ||
          !verifySignature(
            fenceStatement('stopped', request),
            processKey,
            decodeSignature(input.signature, 'base64', 'lenient'),
          )
        )
          throw new Error('The stop receipt must come from the enrolled process.');
        db.prepare('UPDATE sessions SET active=0 WHERE key=?').run(request.sessionKey);
        output = { released: request.sessionKey };
      }
    }
    db.exec('COMMIT');
    return output;
  } finally {
    db.close();
  }
}

runCli(import.meta.main, async () => {
  const [action, filename, argument, nodeId] = process.argv.slice(2);
  if (!filename || !['init', 'public', 'permit', 'release'].includes(action))
    throw new Error(
      'venue-authority-witness.mjs init DATABASE WORKSPACE_ID NODE_ID | public DATABASE | permit DATABASE REQUEST.json | release DATABASE STOPPED.json',
    );
  const input =
    action === 'init'
      ? { workspaceId: argument, nodeId }
      : action === 'public'
        ? null
        : readVenueDocument(argument, 8192);
  console.log(JSON.stringify(operateWitness(action, filename, input)));
});
