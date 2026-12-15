// SPDX-License-Identifier: MIT
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { localLedgerPath } from './ledger-location.mjs';
import { encodedKey, verificationKey } from './venue-authority-fence.mjs';
import { ApiError, readCommand, validateRecord } from './wire.mjs';

export const claimFormat = 'saika.solo.simulator-claim.v1';

function requireClaim(ok, code) {
  if (!ok) throw new ApiError(409, code);
}

function signMessage(key, message) {
  const body = { format: claimFormat, ...message };
  return { ...body, signature: sign(null, canonical(body), key).toString('base64') };
}

function verified(message, key, kind, enrollment) {
  requireClaim(message && typeof message === 'object', 'SIMULATOR_MESSAGE_UNVERIFIED');
  const { signature, ...body } = message;
  requireClaim(
    body.format === claimFormat &&
      body.kind === kind &&
      body.enrollment === enrollment &&
      typeof signature === 'string' &&
      verify(null, canonical(body), verificationKey(key), Buffer.from(signature, 'base64')),
    'SIMULATOR_MESSAGE_UNVERIFIED',
  );
  return body;
}

function signingKey(dir, expected) {
  const key = createPrivateKey(readFileSync(join(dir, 'source-signing.pem')));
  requireClaim(encodedKey(createPublicKey(key)) === expected, 'SIMULATOR_KEY_CHANGED');
  return key;
}

// The registry and the recorder have separate ledgers and one signing key each.
// Only the public enrollment travels with the personal profile.
export function enrollSharedSimulator(dir, config, writeNewFile) {
  const registry = join(dir, 'registry');
  mkdirSync(registry, { mode: 0o700 });
  function enroll(path) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    writeNewFile(join(path, 'source-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    return encodedKey(publicKey);
  }
  const source = {
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    nodeId: config.nodeId,
    profileId: config.profileId,
    attemptId: config.attemptId,
    device: config.device,
    registryKey: enroll(registry),
    captureKey: enroll(dir),
  };
  const file = join(registry, 'registry.sqlite');
  writeNewFile(file, Buffer.alloc(0));
  const db = new DatabaseSync(file);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE source_registry (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), source TEXT NOT NULL, state TEXT NOT NULL
      ) STRICT;
      CREATE TABLE requests (id TEXT PRIMARY KEY, command TEXT NOT NULL, result TEXT NOT NULL) STRICT;`);
    db.prepare('INSERT INTO source_registry VALUES(1,?,?)').run(
      JSON.stringify(source),
      JSON.stringify({ claim: null, head: null, pending: null, hold: false }),
    );
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return source;
}

function requestTransition(source, state, command) {
  const { operation, payload, targetId, commandId } = command;
  requireClaim(!state.hold, 'SIMULATOR_RECOVERY_HOLD');
  requireClaim(command.workspaceId === source.workspaceId, 'SIMULATOR_WORKSPACE_MISMATCH');
  requireClaim(Date.parse(command.expiresAt) > Date.now(), 'COMMAND_EXPIRED');
  requireClaim(!state.pending, 'SIMULATOR_CLAIM_PENDING');
  const current = state.claim;
  if (operation === 'ClaimResource') {
    requireClaim(
      payload.resourceId === source.device.sourceInstanceId && targetId === payload.resourceId,
      'SIMULATOR_SOURCE_MISMATCH',
    );
    requireClaim(!current || current.state === 'RELEASED', 'SIMULATOR_SOURCE_IN_USE');
    requireClaim(
      BigInt(payload.requestedGeneration) === BigInt(current?.claimEpoch ?? 0) + 1n,
      'SIMULATOR_GENERATION_CONFLICT',
    );
    // Obtain a fresh independent reading before trusting an apparently free registry.
    return { phase: 'CHECKING', commandId, nonce: randomUUID() };
  }
  if (operation === 'ConfirmBinding') {
    const head = state.head;
    requireClaim(
      current?.state === 'HELD' &&
        current.claimId === payload.claimId &&
        head?.claimId === current.claimId &&
        !head.stationId &&
        head.receiptId === payload.captureAckId &&
        head.bindingRevision === command.expectedControlRevision &&
        digest(head.segment) === digest(payload.bindingSegment),
      'SIMULATOR_BINDING_CONFLICT',
    );
    return { phase: 'AWAITING_CAPTURE', commandId, nonce: randomUUID() };
  }
  requireClaim(
    current &&
      targetId === current.claimId &&
      current.claimId === payload.claimId &&
      payload.expectedClaimRevision === current.revision &&
      payload.claimEpoch === current.claimEpoch,
    'SIMULATOR_CLAIM_CONFLICT',
  );
  if (operation === 'BeginResourceRelease') {
    requireClaim(current.state === 'HELD', 'SIMULATOR_CLAIM_CONFLICT');
    state.claim = { ...current, state: 'RELEASING', revision: '2' };
    return { phase: 'AWAITING_CAPTURE', commandId, nonce: randomUUID() };
  }
  requireClaim(
    operation === 'ConfirmResourceReleased' &&
      current.state === 'RELEASING' &&
      state.head?.state === 'SEALED' &&
      state.head.claimId === current.claimId,
    'SIMULATOR_RELEASE_UNCONFIRMED',
  );
  const matches = (refs, receipt) =>
    refs.some((ref) => ref.kind === 'SOURCE_SNAPSHOT' && ref.digest === digest(receipt));
  requireClaim(
    matches(payload.captureStopEvidence, state.head.stop) && matches(payload.isolationEvidence, state.head),
    'SIMULATOR_RELEASE_EVIDENCE_REQUIRED',
  );
  state.claim = { ...current, state: 'RELEASED', revision: '3' };
  return { phase: 'CONFIRMED', commandId, claim: state.claim };
}

function applyReceipt(source, state, pending, command, message) {
  requireClaim(
    message.nonce === pending.nonce && message.commandId === command.commandId,
    'SIMULATOR_RECEIPT_MISMATCH',
  );
  const { head } = message;
  const previous = digest(state.head) === digest(head);
  if (pending.phase === 'CHECKING' && previous) {
    if (Date.parse(command.expiresAt) <= Date.now()) return { phase: 'REJECTED', code: 'COMMAND_EXPIRED' };
    const { ownerCellId, requestedGeneration, resourceId } = command.payload;
    state.claim = validateRecord('ResourceClaim', {
      claimId: randomUUID(),
      resourceId,
      ownerCellId,
      ownerNodeId: source.nodeId,
      claimEpoch: requestedGeneration,
      revision: '1',
      state: 'HELD',
      applicationEvidenceIds: [],
    });
    return { phase: 'AWAITING_CAPTURE', nonce: randomUUID() };
  }
  if (pending.phase === 'AWAITING_CAPTURE') {
    const claim = state.claim;
    if (previous) return pending;
    if (
      head?.commandId === command.commandId &&
      head.claimId === claim.claimId &&
      head.claimEpoch === claim.claimEpoch &&
      head.ownerCellId === claim.ownerCellId &&
      (command.operation !== 'ConfirmBinding' || head.stationId === command.targetId) &&
      head.state === (claim.state === 'HELD' ? 'HELD' : 'SEALED')
    ) {
      state.head = head;
      state.claim = { ...claim, applicationEvidenceIds: [...claim.applicationEvidenceIds, head.receiptId] };
      const result = { phase: 'CONFIRMED', claim: state.claim, receipt: message };
      if (head.state === 'SEALED')
        result.evidence = {
          captureStopEvidence: [{ kind: 'SOURCE_SNAPSHOT', digest: digest(head.stop) }],
          isolationEvidence: [{ kind: 'SOURCE_SNAPSHOT', digest: digest(head) }],
        };
      return result;
    }
  }
  state.hold = true;
  return { phase: 'RECONCILIATION_REQUIRED', code: 'SIMULATOR_RECOVERY_HOLD', receipt: message };
}

function registryAction(db, dir, action, input) {
  const record = db.prepare('SELECT source,state FROM source_registry WHERE singleton=1').get();
  const source = JSON.parse(record.source),
    state = JSON.parse(record.state);
  const key = signingKey(dir, source.registryKey);
  if (action === 'inspect') return { source, ...state };
  const incoming = action === 'submit' ? readCommand(input) : null;
  const receipt = action === 'receive' ? parseWireJson(input).response : null;
  if (action === 'receive') verified(receipt, source.captureKey, 'RECEIPT', digest(source));
  const id = validateRecord('Id', incoming?.commandId ?? receipt?.commandId ?? input);
  const prior = db.prepare('SELECT command,result FROM requests WHERE id=?').get(id);
  if (prior && incoming) requireClaim(digest(JSON.parse(prior.command)) === digest(incoming), 'COMMAND_ID_CONFLICT');
  if (!prior && !incoming) throw new ApiError(404, 'SIMULATOR_REQUEST_UNKNOWN');
  const command = prior ? JSON.parse(prior.command) : incoming;
  let result;
  if (!prior) {
    requireClaim(
      ['ClaimResource', 'ConfirmBinding', 'BeginResourceRelease', 'ConfirmResourceReleased'].includes(
        command.operation,
      ),
      'SIMULATOR_COMMAND_REQUIRED',
    );
    try {
      result = requestTransition(source, state, command);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      result = { phase: 'REJECTED', code: error.code };
    }
  } else {
    result = JSON.parse(prior.result);
    if (state.pending !== id) {
      if (receipt)
        requireClaim(result.receipt && digest(receipt) === digest(result.receipt), 'SIMULATOR_RECEIPT_MISMATCH');
      return { ...result, replayed: true };
    }
    if (receipt) result = applyReceipt(source, state, result, command, receipt);
  }
  const waiting = ['CHECKING', 'AWAITING_CAPTURE'].includes(result.phase);
  if (waiting) state.pending = id;
  else if (state.pending === id) state.pending = null;
  result.commandId = id;
  db.prepare('INSERT INTO requests VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET result=excluded.result').run(
    id,
    JSON.stringify(command),
    JSON.stringify(result),
  );
  db.prepare('UPDATE source_registry SET state=? WHERE singleton=1').run(JSON.stringify(state));
  if (!waiting) return result;
  const query = result.phase === 'CHECKING' || action === 'query';
  return {
    ...result,
    claim: state.claim,
    packet: signMessage(key, {
      kind: 'REQUEST',
      enrollment: digest(source),
      commandId: id,
      nonce: result.nonce,
      previous: digest(state.head),
      claim: query ? null : state.claim,
      stationId: !query && command.operation === 'ConfirmBinding' ? command.targetId : null,
    }),
  };
}

export function operateSimulatorRegistry(dir, action, input) {
  const path = localLedgerPath(join(dir, 'registry.sqlite'));
  requireClaim(statSync(path).isFile(), 'SIMULATOR_REGISTRY_REQUIRED');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    const result = registryAction(db, dir, action, input);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

export function openSimulatorClaims(db, config, dir) {
  const source = config.sharedSource;
  if (!source) return;
  requireClaim(
    config.profile === 'solo' &&
      config.device.kind === 'SIMULATOR' &&
      !config.simulatorExchange &&
      digest(config.device) === digest(source.device) &&
      ['workspaceId', 'meetId', 'nodeId', 'profileId', 'attemptId'].every((field) => source[field] === config[field]),
    'SIMULATOR_ENROLLMENT_MISMATCH',
  );
  const key = signingKey(dir, source.captureKey);
  db.exec(`CREATE TABLE IF NOT EXISTS simulator_claim_events (
      command TEXT PRIMARY KEY, head TEXT NOT NULL, previous TEXT NOT NULL, packet TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS simulator_claim_receipts (delivery TEXT PRIMARY KEY, response TEXT NOT NULL) STRICT;`);
  const current = () =>
    JSON.parse(db.prepare('SELECT head FROM simulator_claim_events ORDER BY rowid DESC LIMIT 1').get()?.head ?? 'null');
  function apply(delivery, packet) {
    const request = verified(packet, source.registryKey, 'REQUEST', digest(source));
    const { commandId, nonce, claim } = request;
    let head = current();
    if (claim && request.previous === digest(head)) {
      validateRecord('ResourceClaim', claim);
      requireClaim(
        claim.ownerNodeId === config.nodeId && claim.resourceId === config.device.sourceInstanceId,
        'SIMULATOR_SOURCE_MISMATCH',
      );
      const next = {
        commandId,
        receiptId: randomUUID(),
        claimId: claim.claimId,
        ownerCellId: claim.ownerCellId,
        claimEpoch: claim.claimEpoch,
      };
      if (request.stationId) {
        requireClaim(
          head?.state === 'HELD' &&
            head.claimId === claim.claimId &&
            head.ownerCellId === claim.ownerCellId &&
            !head.stationId,
          'SIMULATOR_BINDING_CONFLICT',
        );
        head = {
          ...head,
          ...next,
          stationId: request.stationId,
          bindingRevision: String(BigInt(head.bindingRevision) + 1n),
        };
      } else if (claim.state === 'HELD') {
        requireClaim(
          (!head || head.state === 'SEALED') && BigInt(claim.claimEpoch) === BigInt(head?.claimEpoch ?? 0) + 1n,
          'SIMULATOR_SOURCE_IN_USE',
        );
        const segment = validateRecord('Segment', {
          segmentId: head ? randomUUID() : config.segmentId,
          bindingId: head ? randomUUID() : config.bindingId,
          attemptId: config.attemptId,
          firstSeq: String(BigInt(head?.stop.finalSeq ?? 0) + 1n),
          sourceInstanceId: config.device.sourceInstanceId,
          sourceGeneration: config.device.sourceGeneration,
          streamId: config.device.streamId,
          requirement: 'REQUIRED',
          closureBasisAllowed: ['CAPTURE_BOUNDARY'],
        });
        head = { ...next, state: 'HELD', segment, bindingRevision: head?.bindingRevision ?? '0' };
      } else {
        requireClaim(
          claim.state === 'RELEASING' &&
            head?.state === 'HELD' &&
            head.claimId === claim.claimId &&
            head.ownerCellId === claim.ownerCellId &&
            head.claimEpoch === claim.claimEpoch,
          'SIMULATOR_CLAIM_CONFLICT',
        );
        const { last, visible } = db
          .prepare(
            `SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS last,
          (SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) FROM solo_history) AS visible FROM solo_capture`,
          )
          .get();
        requireClaim(last === visible, 'SIMULATOR_BUFFER_PENDING');
        head = {
          ...head,
          ...next,
          state: 'SEALED',
          stop: { claimId: claim.claimId, finalSeq: last, previous: digest(head) },
        };
      }
      db.prepare('INSERT INTO simulator_claim_events VALUES(?,?,?,?)').run(
        commandId,
        JSON.stringify(head),
        request.previous,
        JSON.stringify(packet),
      );
    }
    const response = signMessage(key, { kind: 'RECEIPT', enrollment: digest(source), commandId, nonce, head });
    db.prepare('INSERT INTO simulator_claim_receipts VALUES(?,?)').run(delivery, JSON.stringify(response));
  }
  function owner(sample) {
    const head = current();
    requireClaim(
      head?.state === 'HELD' && sample?.claimId === head.claimId && sample.cellId === head.ownerCellId,
      'SIMULATOR_CLAIM_REQUIRED',
    );
    requireClaim(head.stationId && sample.stationId === head.stationId, 'SIMULATOR_BINDING_REQUIRED');
    requireClaim(
      BigInt(validateRecord('PositiveCounter', sample.sequence)) >= BigInt(head.segment.firstSeq),
      'SIMULATOR_CLOSED_SEGMENT',
    );
    return head;
  }
  return { apply, owner };
}

export function sharedSimulatorSources(db, profile) {
  const bindings = new Map();
  for (const row of db.prepare('SELECT head FROM simulator_claim_events ORDER BY rowid').iterate()) {
    const head = JSON.parse(row.head);
    if (!head.stationId) continue;
    const { claimId, ownerCellId, stationId, segment } = head;
    const finalSeq = head.stop?.finalSeq;
    bindings.set(claimId, {
      device: profile.device,
      claimId,
      cellId: ownerCellId,
      stationId,
      segment,
      ...(finalSeq && { finalSeq }),
    });
  }
  return [...bindings.values()];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, dir, arg] = process.argv.slice(2);
  if (!dir || !['inspect', 'query', 'submit', 'receive'].includes(action))
    throw new Error(
      'Use inspect DIRECTORY, query DIRECTORY ID, submit DIRECTORY COMMAND.json or receive DIRECTORY RECEIPT.json.',
    );
  const input = ['submit', 'receive'].includes(action) ? readFileSync(arg) : arg;
  console.log(JSON.stringify(operateSimulatorRegistry(dir, action, input)));
}
