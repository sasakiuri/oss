// SPDX-License-Identifier: MIT
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { compareFiledReadings } from './archive-reading-comparison.mjs';
import { readRulingPapers } from './archive-ruling-papers.mjs';
import { authorityPayloadDigest, isAdoptedRuleRef } from './procedure-validation.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';
import { validateRecord } from './wire.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const engineDigest = digest(readFileSync(new URL(import.meta.url)));

function readExhibit(requireSource, key, type) {
  const file = requireSource(validateRecord('Digest', key), type);
  if (file.size > 262144) throw new Error('The assessment exhibit exceeds the wire document limit.');
  const bytes = Buffer.concat([...file.chunks]);
  if (digest(bytes) !== key) throw new Error('The assessment exhibit differs from its filed digest.');
  return bytes;
}

function verifySignature(key, bytes, signature) {
  if (typeof signature !== 'string') throw new Error('The archived source signature is missing.');
  const sig = Buffer.from(signature, 'base64');
  return sig.toString('base64') === signature && verify('sha256', bytes, key, sig);
}

// Only the frozen file format is interpreted here. Both axes and the scale must
// reproduce the publisher's reference data exactly, including signs.
export function verifyArchiveEdition(policy, original, fixture) {
  const fields = ['deviceId', 'outputRevision', 'sourceGeneration', 'coordinateUnit', 'axes'];
  if (
    fields.some((field) => fixture[field] !== policy[field] || original[field] !== policy[field]) ||
    fixture.capability !== 'ARCHIVED_COORDINATES' ||
    !['MICROMETRE', 'TENTH_MM'].includes(policy.coordinateUnit) ||
    !['RIGHT_UP', 'RIGHT_DOWN'].includes(policy.axes)
  )
    throw new Error('The archived source edition or coordinate capability is unconfirmed.');
  const scale = policy.coordinateUnit === 'TENTH_MM' ? 100 : 1;
  function decode(pair) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger))
      throw new Error('Invalid archived coordinate pair.');
    const [x, y] = pair;
    const point = [x * scale, (policy.axes === 'RIGHT_DOWN' ? -y : y) * scale];
    if (!point.every(Number.isSafeInteger)) throw new Error('The archived coordinate exceeds the supported precision.');
    return point.map((value) => value || 0);
  }
  if (!Array.isArray(fixture.samples)) throw new Error('Missing archived edition fixture.');
  const quadrants = new Set();
  for (const sample of fixture.samples) {
    const point = decode(sample.encoded);
    if (point.includes(0) || !isDeepStrictEqual(point, sample.expectedMicrometres))
      throw new Error('The archived edition fixture differs from its reference data.');
    quadrants.add(Math.sign(point[0]) + '/' + Math.sign(point[1]));
  }
  if (quadrants.size !== 4) throw new Error('The archived edition fixture lacks a verified quadrant.');
  return decode(original.position);
}

function nativeReading(requireSource, policy, original, capture, key, comparison, policyDigest) {
  const fixture = readExhibit(
    requireSource,
    policy.fixtureDigest,
    'application/vnd.saika.archive-coordinate-fixture+json',
  );
  if (!verifySignature(key, fixture, policy.fixtureSignature))
    throw new Error('The archived edition fixture signature is invalid.');
  const interpreted = verifyArchiveEdition(policy, original, parseWireJson(fixture));
  if (!isDeepStrictEqual(interpreted, capture.data.interpretedMicrometres))
    throw new Error('The filed interpretation differs from the verified source edition.');
  const [first] = comparison.designated;
  if (
    !first ||
    comparison.designated.some(
      (r) => r.profileDigest !== policyDigest || r.unit !== policy.unit || r.value !== first.value,
    )
  )
    throw new Error('A consistent filed recalculation under the adopted edition is required.');
  const value = Number(first.value);
  if (!Number.isSafeInteger(value)) throw new Error('The filed calculation exceeds the assessment range.');
  return { scale: 'TENTHS', value };
}

// The source is a signed, archived numerical return. The display precision is part of the adopted policy.
function score(value, unit) {
  const tenths = unit === 'TENTH_POINTS';
  if (
    !['TENTH_POINTS', 'WHOLE_POINTS', 'HIT_COUNT'].includes(unit) ||
    typeof value !== 'string' ||
    !(tenths ? /^(0|[1-9][0-9]*)\.[0-9]$/ : /^(0|[1-9][0-9]*)$/).test(value) ||
    value.length > 20
  )
    throw new Error('The reported value differs from the adopted scale or precision.');
  const number = Number(value.replace('.', ''));
  if (!Number.isSafeInteger(number)) throw new Error('The reported score exceeds the assessment range.');
  return { scale: tenths ? 'TENTHS' : unit === 'HIT_COUNT' ? 'HIT_COUNT' : 'INTEGER', value: number };
}

export function observationDisposition(policy, time) {
  if (!Object.hasOwn(policy, 'observationDeadline')) return 'ACCEPTED';
  const deadline = policy.observationDeadline;
  if (!['INCLUSIVE', 'EXCLUSIVE', 'OFFICIAL_REVIEW'].includes(deadline?.boundary))
    throw new Error('The archived observation deadline lacks its adopted boundary.');
  validateRecord('Timestamp', deadline.fixedAt);
  validateRecord('Id', deadline.clockModelId);
  validateRecord('Id', deadline.clockEpoch);
  if (
    deadline.boundary === 'OFFICIAL_REVIEW' ||
    time?.clockModelId !== deadline.clockModelId ||
    time?.clockEpoch !== deadline.clockEpoch ||
    time.uncertaintyMs == null ||
    time.occurredAt == null
  )
    return 'HELD';
  try {
    validateRecord('Timestamp', time.occurredAt);
    validateRecord('Counter', time.uncertaintyMs);
  } catch (error) {
    if (error.code === 'INVALID_RECORD') return 'HELD';
    throw error;
  }
  const observedMs = Date.parse(time.occurredAt);
  const cutoffMs = Date.parse(deadline.fixedAt);
  if (!Number.isFinite(observedMs) || !Number.isFinite(cutoffMs)) return 'HELD';
  // Both instants are UTC. A whole-millisecond uncertainty leaves the remaining fraction unchanged.
  const tail = (utc) => (utc.split('.')[1] ?? '').slice(3, -1).replace(/0+$/, '');
  const pointTail = tail(time.occurredAt);
  const cutoffTail = tail(deadline.fixedAt);
  const offset = BigInt(observedMs) - BigInt(cutoffMs);
  const uncertainty = BigInt(time.uncertaintyMs);
  const within = (ms) =>
    ms < 0n ||
    (ms === 0n && (pointTail < cutoffTail || (pointTail === cutoffTail && deadline.boundary === 'INCLUSIVE')));
  if (within(offset + uncertainty)) return 'ACCEPTED';
  return within(offset - uncertainty) ? 'HELD' : 'EXCLUDED';
}

export function assessArchivedObservation(db, identity, { decisionId, entryId, sourceDigest }) {
  const { decision, current, requireSource, papers } = readRulingPapers(
    db,
    identity,
    decisionId,
    'application/vnd.saika.filed-result-reading+json',
    'FiledResultReading',
  );
  const closed = db
    .prepare(
      `SELECT json_extract(record,'$.lifecycle') AS lifecycle FROM procedure_case_changes
    WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1`,
    )
    .get(identity.workspaceId, decision.proposal.caseId);
  if (!current || closed?.lifecycle !== 'CLOSED')
    throw new Error('Select the current issued decision in a closed case.');
  const { manifest } = resolveIssuedProcedure(db, identity.workspaceId, identity.meetId, decision);
  const native = manifest.scoreAuthority === 'NATIVE_VERIFIED';
  if (!native && manifest.scoreAuthority !== 'DEVICE_REPORTED')
    throw new Error('The issued rule does not designate the device return.');
  const policyDigest = manifest.calculationBundleDigest;
  const policyType = native ? 'archived-calculation-policy' : 'archived-display-policy';
  const policy = parseWireJson(
    readExhibit(requireSource, policyDigest, 'application/vnd.saika.' + policyType + '+json'),
  );
  if (
    policy.format !== 'saika-' + policyType + '-v1' ||
    (native && policy.unit !== 'TENTH_POINTS') ||
    !isAdoptedRuleRef(manifest, validateRecord('RuleRef', policy.ruleRef)) ||
    ![policy.deviceId, policy.outputRevision].every((s) => typeof s === 'string' && s.trim())
  )
    throw new Error('The archived display policy lacks its adopted edition and source definition.');
  for (const id of [policy.originSourceId, policy.streamId, policy.sourceGeneration]) validateRecord('Id', id);
  const capture = validateRecord(
    'CaptureRecord',
    parseWireJson(readExhibit(requireSource, sourceDigest, 'application/vnd.saika.capture-record+json')),
  );
  const { eventDigest, ...envelope } = capture;
  if (
    authorityPayloadDigest(envelope) !== eventDigest ||
    capture.workspaceId !== identity.workspaceId ||
    capture.recordKind !== 'MEASUREMENT' ||
    capture.payloadSchema !== 'saika.archived-display-return.v1' ||
    capture.originSourceId !== policy.originSourceId ||
    capture.streamId !== policy.streamId ||
    !capture.bindingSegmentId
  )
    throw new Error('The filed observation is outside the adopted display source.');
  const { originalDigest, signature } = capture.data;
  const bytes = readExhibit(requireSource, originalDigest, 'application/vnd.saika.archived-display-return+json');
  const key = createPublicKey(policy.publicKey);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error('The archived display source requires its registered P-256 signature.');
  if (!verifySignature(key, bytes, signature)) throw new Error('The numerical return signature is invalid.');
  const original = parseWireJson(bytes);
  if (
    original.workspaceId !== identity.workspaceId ||
    original.meetId !== identity.meetId ||
    original.entryId !== entryId ||
    original.observationId !== capture.eventId ||
    original.deviceId !== policy.deviceId ||
    original.outputRevision !== policy.outputRevision ||
    original.sourceGeneration !== policy.sourceGeneration ||
    original.originSourceId !== capture.originSourceId ||
    original.streamId !== capture.streamId ||
    original.bindingSegmentId !== capture.bindingSegmentId ||
    original.captureSeq !== capture.captureSeq ||
    original.unit !== policy.unit
  )
    throw new Error('The original return and the registered observation differ.');
  const reported = score(original.displayValue, original.unit);
  const readings = papers.filter((r) => r.entryId === entryId && r.sourceDigest === sourceDigest);
  const comparison = compareFiledReadings(manifest.scoreAuthority, readings, policyDigest);
  if (
    !native &&
    comparison.designated.some(
      (r) => r.profileDigest !== policyDigest || r.unit !== policy.unit || r.value !== String(reported.value),
    )
  )
    throw new Error('The designated reading in the issued decision differs from the original return.');
  for (const reading of readings) requireSource(reading.profileDigest);
  const selected = native
    ? nativeReading(requireSource, policy, original, capture, key, comparison, policyDigest)
    : reported;
  const disposition = observationDisposition(policy, original.observedTime);
  const reasons = {
    ACCEPTED: native
      ? 'The issued rule designates the filed recalculation under the verified archive edition.'
      : policy.observationDeadline
        ? 'The signed observation falls within the deadline of the issued rule.'
        : 'The issued rule designates the signed numerical return at its recorded precision.',
    EXCLUDED: 'The signed observation falls outside the deadline of the issued rule.',
    HELD: 'An official must review the observation time under the issued rule before adopting a score.',
  };
  const assessment = validateRecord('AssessmentInput', {
    disposition,
    score: disposition === 'ACCEPTED' ? selected : null,
    ruleFingerprint: decision.proposal.ruleManifestDigest,
    engineDigest,
    reason: reasons[disposition],
    evidenceRefs: [
      { kind: 'DEVICE_RECORD', digest: originalDigest },
      { kind: 'SOURCE_SNAPSHOT', digest: sourceDigest },
      { kind: 'DOCUMENT', digest: policyDigest },
      ...(native
        ? [
            { kind: 'DOCUMENT', digest: policy.fixtureDigest },
            { kind: 'DOCUMENT', digest: comparison.designated[0].documentDigest },
          ]
        : []),
    ],
  });
  return {
    decisionId,
    decisionRevision: decision.decisionRevision,
    entryId,
    manifestId: manifest.manifestId,
    manifestRevision: manifest.revision,
    authority: manifest.scoreAuthority,
    ruleRef: policy.ruleRef,
    policyDigest,
    originalDigest,
    original,
    capture,
    sourceDigest,
    comparison,
    ...(native && { reported, fixtureDigest: policy.fixtureDigest }),
    assessment,
  };
}
