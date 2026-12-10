// SPDX-License-Identifier: MIT
import { parentPort } from 'node:worker_threads';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { validateRecord } from './wire.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';

function decode(bytes) {
  try {
    const value = parseWireJson(bytes);
    if (value && Object.hasOwn(value, 'recordKind')) {
      const { eventDigest, ...record } = validateRecord('CaptureRecord', value);
      if (
        record.recordKind !== 'EXTERNAL_RESULT' ||
        record.payloadSchema !== 'application/vnd.saika.venue-results+json' ||
        authorityPayloadDigest(record) !== eventDigest
      )
        throw new TypeError('Unrecognized archived result record');
      if (
        record.bindingSegmentId === null &&
        record.data.scopeId === null &&
        record.data.workspaceId === record.workspaceId &&
        record.data.venueId === record.originSourceId
      ) {
        const { workspaceId, streamId, captureSeq, eventId } = record;
        const { venueId, meetId, sourceEpoch } = record.data;
        validateRecord('Id', meetId);
        validateRecord('Id', sourceEpoch);
        return {
          unassigned: { workspaceId, venueId, meetId, sourceEpoch, streamId, captureSeq, eventId, eventDigest },
          sourceEventId: eventId,
        };
      }
      const map = validateRecord('VenueResultSheet', record.data);
      if (map.workspaceId !== record.workspaceId) throw new TypeError('Archived result belongs to another workspace');
      return { map, sourceEventId: record.eventId };
    } else {
      return { map: validateRecord('VenueResultSheet', value) };
    }
  } catch (error) {
    if (!(
      error instanceof SyntaxError ||
      error instanceof RangeError ||
      error instanceof TypeError ||
      error.code === 'INVALID_RECORD'
    ))
      throw error;
    return { issue: 'INVALID_ARCHIVE_RESULT_MAP' };
  }
}

parentPort.on('message', (bytes) => parentPort.postMessage(decode(bytes)));
