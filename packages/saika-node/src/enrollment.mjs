// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { grantTerms, permissions } from './auth.mjs';
import { measureOriginal } from './office-upload.mjs';
import { checkPostponedOfficeWindow } from './postponed-office-window.mjs';
import { utcInstantKey } from './utc-instant.mjs';
import { validateRecord } from './wire.mjs';

const fingerprint = /^(?:[A-F\d]{2}:){31}[A-F\d]{2}$/;
const tokenHash = /^[a-f\d]{64}$/;
const maxGrantMs = 7 * 24 * 60 * 60 * 1000;

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing ' + field);
  return value;
}

function syncDirectory(directory) {
  // Windows does not expose directory fsync through Node.
  if (process.platform === 'win32') return;
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function privateFile(filename, data) {
  const fd = openSync(filename, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeBearer(filename, token) {
  if (process.platform === 'win32') {
    // FileStream installs the protected DACL atomically with CreateNew. The bearer travels only on stdin.
    const script = `
      $ErrorActionPreference = 'Stop'
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl = [Security.AccessControl.FileSecurity]::new()
      $acl.SetAccessRuleProtection($true, $false)
      $acl.SetOwner($sid)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
      $stream = [IO.FileStream]::new($env:SAIKA_ENROLLMENT_OUTPUT, [IO.FileMode]::CreateNew,
        [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None, 4096,
        [IO.FileOptions]::WriteThrough, $acl)
      try { [Console]::OpenStandardInput().CopyTo($stream); $stream.Flush($true) } finally { $stream.Dispose() }
    `;
    const child = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      {
        input: token + '\n',
        windowsHide: true,
        env: { ...process.env, SAIKA_ENROLLMENT_OUTPUT: resolve(filename) },
      },
    );
    if (child.status !== 0) throw new Error('Could not create a new private bearer file');
  } else {
    privateFile(filename, token + '\n');
    syncDirectory(dirname(filename));
  }
}

function verifyIssuedBearer(filename, expectedHash) {
  let fd;
  let matches = false;
  try {
    fd = openSync(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const state = fstatSync(fd);
    if (state.isFile() && state.size > 0 && state.size <= 514) {
      const bytes = Buffer.alloc(515);
      const size = readSync(fd, bytes, 0, bytes.length, 0);
      const token = bytes.toString('utf8', 0, size).trim();
      matches =
        size === state.size &&
        /^[A-Za-z0-9._~-]{32,512}$/.test(token) &&
        createHash('sha256').update(token).digest('hex') === expectedHash;
    }
  } catch {
    // Report every unusable local file without disclosing its contents.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (!matches)
    throw new Error(
      'The token file does not match the issued grant. Locate the original or revoke the grant and issue a new one.',
    );
}

function storeGrants(path, grants) {
  const temporary = join(dirname(path), '.saika-grants-' + randomUUID());
  try {
    privateFile(temporary, JSON.stringify(grants, null, 2) + '\n');
    renameSync(temporary, path);
    syncDirectory(dirname(path));
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function trustedAt(certificate, ca, purpose, instant, chainFile) {
  // -trusted limits verification to this installation's CA. Pass the selected leaf via stdin.
  const result = spawnSync(
    'openssl',
    [
      'verify',
      '-purpose',
      purpose,
      '-trusted',
      ca,
      ...(chainFile ? ['-untrusted', chainFile] : []),
      '-attime',
      String(Math.floor(instant / 1000)),
    ],
    { input: certificate.toString(), windowsHide: true },
  );
  if (result.error) throw new Error('OpenSSL is required to verify office certificates');
  return result.status === 0;
}

function checkCertificate(filename, ca, request) {
  const certificate = new X509Certificate(readFileSync(filename));
  if (certificate.ca || certificate.fingerprint256 !== request.certificateFingerprint256) {
    throw new Error('Client certificate differs from the separately confirmed fingerprint');
  }
  const starts = Date.parse(request.validFrom);
  const ends = Date.parse(request.validUntil);
  if (
    starts >= ends ||
    ends <= Date.now() ||
    ends - starts > maxGrantMs ||
    starts < Date.parse(certificate.validFrom) ||
    ends > Date.parse(certificate.validTo)
  ) {
    throw new Error('Grant validity must fit the certificate and the seven-day offline limit');
  }
  for (const instant of [Date.now(), starts, ends - 1]) {
    if (!trustedAt(certificate, ca, 'sslclient', instant))
      throw new Error('Client certificate failed chain, purpose or time verification');
  }
}

function readGrants(path) {
  const grants = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(grants)) throw new Error('Invalid grant file');
  const ids = new Set();
  const hashes = new Set();
  for (const item of grants) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.certificateFingerprint256 !== 'string' ||
      !permissions.has(item.permission) ||
      !fingerprint.test(item.certificateFingerprint256) ||
      !(Date.parse(item.validFrom) < Date.parse(item.validUntil))
    ) {
      throw new Error('Invalid stored grant');
    }
    grantTerms(item);
    for (const key of ['workspaceId', 'meetId']) validateRecord('Id', item[key]);
    requiredText(item.principalId, 'stored principal');
    if ('grantId' in item) {
      validateRecord('Id', item.grantId);
      if (ids.has(item.grantId)) throw new Error('Duplicate grant ID');
      ids.add(item.grantId);
    }
    const revoked = 'revokedAt' in item;
    const hash = revoked ? item.revokedTokenSha256 : item.tokenSha256;
    if (
      typeof hash !== 'string' ||
      !tokenHash.test(hash) ||
      hashes.has(hash) ||
      (revoked ? 'tokenSha256' in item || !Number.isFinite(Date.parse(item.revokedAt)) : 'revokedTokenSha256' in item)
    ) {
      throw new Error('Invalid or ambiguous stored bearer hash');
    }
    if (revoked) {
      validateRecord('Timestamp', item.revokedAt);
      validateRecord('Id', item.revokedBy);
      requiredText(item.revocationAuthorizationRef, 'recorded revocation authorization');
    }
    hashes.add(hash);
  }
  return grants;
}

function findGrant(grants, request) {
  const entry = grants.find((item) =>
    request.grantId !== undefined
      ? item.grantId === request.grantId
      : (item.tokenSha256 ?? item.revokedTokenSha256) === request.tokenSha256,
  );
  if (entry && (entry.workspaceId !== request.workspaceId || entry.meetId !== request.meetId))
    throw new Error('Grant belongs to another installation scope');
  return entry;
}

function grantStatus(entry, request, now) {
  const { grantId, workspaceId, meetId } = request;
  const identity = { grantId, workspaceId, meetId };
  if (!entry) return { ...identity, state: 'NOT_ISSUED' };
  const { principalId, permission, validFrom, validUntil } = entry;
  let state = 'ACTIVE';
  if (entry.revokedAt) state = 'REVOKED';
  else if (now >= Date.parse(validUntil)) state = 'EXPIRED';
  else if (now < Date.parse(validFrom)) state = 'SCHEDULED';
  return { ...identity, state, principalId, permission, validFrom, validUntil };
}

function compareClock(now, reference) {
  const source = requiredText(reference?.source, 'clock reference source');
  const earliest = validateRecord('Timestamp', reference.earliest);
  const latest = validateRecord('Timestamp', reference.latest);
  const lower = utcInstantKey(earliest),
    upper = utcInstantKey(latest);
  if (lower > upper) throw new Error('Invalid clock reference interval.');
  const checkedAt = new Date(now).toISOString();
  const key = utcInstantKey(checkedAt);
  const state = lower <= key && key <= upper ? 'WITHIN_REFERENCE_WINDOW' : 'OUTSIDE_REFERENCE_WINDOW';
  return { source, earliest, latest, checkedAt, state };
}

function checkOfficeWindow({ status, entry, now, plannedEnd, clientFile, ca, serverFile, clockReference }) {
  validateRecord('Timestamp', plannedEnd);
  const end = Date.parse(plannedEnd);
  const clockComparison = clockReference === undefined ? undefined : compareClock(now, clockReference);
  const until = end + 86400000;
  const issues = [];
  if (clockComparison?.state === 'OUTSIDE_REFERENCE_WINDOW') issues.push('LOCAL_CLOCK_OUTSIDE_REFERENCE_WINDOW');
  if (end <= now) {
    if (!issues.length) throw new Error('Specify a planned end in the future.');
    issues.push('PLANNED_END_PASSED_ON_LOCAL_CLOCK');
  }
  if (status.state !== 'ACTIVE') issues.push('GRANT_' + status.state);
  if (entry && Date.parse(entry.validUntil) < until) issues.push('GRANT_ENDS_EARLY');

  const client = new X509Certificate(readFileSync(clientFile));
  if (entry && client.fingerprint256 !== entry.certificateFingerprint256) issues.push('CLIENT_CERTIFICATE_MISMATCH');
  const server = new X509Certificate(readFileSync(serverFile));
  for (const [leaf, file, purpose, issue] of [
    [client, clientFile, 'sslclient', 'CLIENT_CERTIFICATE_WINDOW'],
    [server, serverFile, 'sslserver', 'SERVER_CERTIFICATE_WINDOW'],
  ]) {
    if (leaf.ca || ![now, until - 1].every((time) => trustedAt(leaf, ca, purpose, time, file))) issues.push(issue);
  }
  return {
    ...status,
    plannedEnd,
    requiredUntil: new Date(until).toISOString(),
    ...(clockComparison && { clockComparison }),
    coversWindow: !issues.length,
    issues,
  };
}

/** Change only the local authorization file. A previously checked certificate grants no rights on its own. */
export function enroll(
  action,
  { config: configFile, request: requestFile, certificate, tokenFile, plannedEnd, postponement },
) {
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  const request = JSON.parse(readFileSync(requestFile, 'utf8'));
  const base = dirname(resolve(configFile));
  const ledger = realpathSync(resolve(base, requiredText(config.grants, 'grants')));
  for (const key of ['workspaceId', 'meetId']) {
    validateRecord('Id', request[key]);
    if (request[key] !== config[key]) throw new Error('Grant scope differs from this installation');
  }
  validateRecord('Id', request.operatorId);
  requiredText(request.authorizationRef, 'authorizationRef');
  if (postponement !== undefined && action !== 'check-window')
    throw new Error('Use the postponement with check-window.');
  if (plannedEnd !== undefined && action !== 'check-window') throw new Error('Use check-window with a planned end.');
  if (action === 'status' || action === 'check-window') {
    validateRecord('Id', request.grantId);
    const now = Date.now();
    const entry = findGrant(readGrants(ledger), request);
    const status = grantStatus(entry, request, now);
    if (action === 'status') {
      if (certificate || tokenFile) throw new Error('Status uses the grant ID in the request file');
      return status;
    }
    if (tokenFile || !certificate || !plannedEnd)
      throw new Error('Check-window requires a client certificate and a planned end in UTC.');
    const window = checkOfficeWindow({
      status,
      entry,
      now,
      plannedEnd,
      clockReference: request.clockReference,
      clientFile: certificate,
      ca: resolve(base, requiredText(config.ca, 'ca')),
      serverFile: resolve(base, requiredText(config.cert, 'cert')),
    });
    return postponement === undefined
      ? window
      : checkPostponedOfficeWindow(
          { ...config, database: resolve(base, requiredText(config.database, 'database')) },
          entry,
          postponement,
          window,
          now,
        );
  }
  let terms;
  if (action === 'issue') {
    for (const key of ['grantId', 'principalId']) validateRecord('Id', request[key]);
    for (const key of ['validFrom', 'validUntil']) validateRecord('Timestamp', request[key]);
    if (!permissions.has(request.permission) || !fingerprint.test(request.certificateFingerprint256)) {
      throw new Error('Invalid permission or confirmed certificate fingerprint');
    }
    requiredText(tokenFile, 'token-file');
    checkCertificate(requiredText(certificate, 'certificate'), resolve(base, requiredText(config.ca, 'ca')), request);
    terms = Object.fromEntries(
      [
        'grantId',
        'workspaceId',
        'meetId',
        'principalId',
        'permission',
        'certificateFingerprint256',
        'validFrom',
        'validUntil',
        'operatorId',
        'authorizationRef',
      ].map((key) => [key, request[key]]),
    );
    Object.assign(terms, grantTerms(request));
    if (
      [
        terms.referralOwner,
        terms.manualOutcomeOwner,
        terms.exhibitionClockOwner,
        terms.appealDispositionOwner,
        terms.admissibilityOwner,
        terms.reconsiderationOwner,
        terms.stayOwner,
      ].some((binding) => binding && (binding.nodeId !== config.nodeId || binding.epoch !== config.ownerEpoch))
    )
      throw new Error('The requested target owner differs from the registered local Node or epoch');
  } else if (action === 'revoke') {
    if (certificate || tokenFile || (request.grantId !== undefined) === (request.tokenSha256 !== undefined)) {
      throw new Error('Revoke by one grant ID or legacy bearer hash');
    }
    if (request.grantId !== undefined) validateRecord('Id', request.grantId);
    else if (!tokenHash.test(request.tokenSha256)) throw new Error('Invalid bearer hash');
  } else {
    throw new Error('Expected issue, revoke, status or check-window');
  }

  return withEnrollmentGrants(ledger, (grants) => {
    const entry = findGrant(grants, request);
    if (action === 'revoke') {
      if (!entry) throw new Error('Grant not found');
      if (entry.revokedAt) return 'already-revoked';
      entry.revokedTokenSha256 = entry.tokenSha256;
      delete entry.tokenSha256;
      Object.assign(entry, {
        revokedAt: new Date().toISOString(),
        revokedBy: request.operatorId,
        revocationAuthorizationRef: request.authorizationRef,
      });
      storeGrants(ledger, grants);
      return 'revoked';
    }
    if (entry) {
      const storedTerms = { ...entry, ...grantTerms(entry) };
      if (
        entry.revokedAt ||
        !isDeepStrictEqual(entry.resultOwner, terms.resultOwner) ||
        !isDeepStrictEqual(entry.referralOwner, terms.referralOwner) ||
        !isDeepStrictEqual(entry.manualOutcomeOwner, terms.manualOutcomeOwner) ||
        !isDeepStrictEqual(entry.exhibitionClockOwner, terms.exhibitionClockOwner) ||
        !isDeepStrictEqual(entry.stayOwner, terms.stayOwner) ||
        !isDeepStrictEqual(entry.appealDispositionOwner, terms.appealDispositionOwner) ||
        !isDeepStrictEqual(entry.admissibilityOwner, terms.admissibilityOwner) ||
        !isDeepStrictEqual(entry.reconsiderationOwner, terms.reconsiderationOwner) ||
        Object.entries(terms).some(([key, value]) => !isDeepStrictEqual(storedTerms[key], value))
      ) {
        throw new Error('Grant ID has already been used with revoked or different terms');
      }
      verifyIssuedBearer(tokenFile, entry.tokenSha256);
      return 'already-issued';
    }
    const bearer = randomBytes(32).toString('base64url');
    // A crash before publication can leave an inert private file. Never adopt preexisting token files.
    writeBearer(tokenFile, bearer);
    grants.push({
      ...terms,
      tokenSha256: createHash('sha256').update(bearer).digest('hex'),
      issuedAt: new Date().toISOString(),
    });
    storeGrants(ledger, grants);
    return 'issued';
  });
}

// Enrollment changes and result certification share this lock through the ledger COMMIT.
export function withEnrollmentGrants(path, operation) {
  const ledger = realpathSync(path);
  const lock = new DatabaseSync(ledger + '.enrollment-lock.sqlite');
  try {
    lock.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    return operation(readGrants(ledger));
  } finally {
    lock.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['config', 'request', 'certificate', 'token-file', 'planned-end', 'postponement', 'timetable'].map((key) => [
          key,
          { type: 'string' },
        ]),
      ),
    });
    if (positionals.length !== 1 || !values.config || !values.request)
      throw new Error(
        'Usage: enrollment.mjs issue|revoke|status|check-window --config node.json --request request.json [--certificate client.pem] [--token-file new.token] [--planned-end UTC] [--postponement DECISION_ID --timetable FILE]',
      );
    let postponement;
    if (values.postponement !== undefined || values.timetable !== undefined) {
      if (positionals[0] !== 'check-window' || !values.postponement || !values.timetable)
        throw new Error('Use --postponement DECISION_ID and --timetable FILE together with check-window.');
      const decisionId = validateRecord('Id', values.postponement);
      const file = await open(values.timetable, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      try {
        postponement = { decisionId, timetableDigest: (await measureOriginal(file)).expectedDigest };
      } finally {
        await file.close();
      }
    }
    const result = enroll(positionals[0], {
      ...values,
      tokenFile: values['token-file'],
      plannedEnd: values['planned-end'],
      postponement,
    });
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
    if (positionals[0] === 'check-window' && !result.coversWindow) process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
