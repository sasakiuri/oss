// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { identify } from './auth.mjs';
import { candidateSources } from './candidate-sources.mjs';
import { bindServiceIdentity } from './ledger-format.mjs';
import { servedRosterRuling } from './office-roster-ruling.mjs';
import { publicationStatusResponse } from './publication-source.mjs';
import { coverageReviewPage } from './receipt-coverage.mjs';
import { ApiError, problem, readCommand, resourceRef, validateRecord } from './wire.mjs';

async function readBody(req, type, limit) {
  if (req.headers['content-type']?.split(';')[0]?.toLowerCase() !== type || req.headers['content-encoding'])
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE');
  if (Number(req.headers['content-length']) > limit) throw new ApiError(413, 'TOO_LARGE');
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > limit) throw new ApiError(413, 'TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function json(res, status, value, cacheControl = 'no-store') {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

async function sendFile(res, file) {
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': file.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  await pipeline(Readable.from(file.chunks), res);
}

function resourcePage(list, kind, params) {
  const rawLimit = params.get('limit') ?? '64';
  if (!/^([1-9]\d{0,2})$/.test(rawLimit) || Number(rawLimit) > 128) throw new ApiError(400, 'INVALID_LIMIT');
  const after = params.get('after');
  if (after !== null) validateRecord('Id', after);
  const limit = Number(rawLimit);
  const caseId = params.get('caseId');
  if (caseId !== null && !['ledger-outcomes', 'evidence-holds', 'fee-movements'].includes(kind))
    throw new ApiError(400, 'INVALID_CASE_FILTER');
  if (caseId !== null) validateRecord('Id', caseId);
  const ids = list(after, limit + 1, caseId);
  return {
    items: ids.slice(0, limit).map((id) => resourceRef(kind, id)),
    next: ids.length > limit ? ids[limit - 1] : null,
  };
}

function visibleResources(store, kind, principal) {
  const { workspaceId, principalId, permission } = principal;
  if (
    ['result-reviewer', 'result-publisher'].includes(permission) &&
    ['result-candidates', 'candidate-approvals', 'preliminary-issues', 'final-certifications', 'notices'].includes(kind)
  )
    return {
      list: (after, limit) => store.certification.list(principal, kind, after, limit),
      get: (id) => store.certification.get(principal, kind, id),
    };
  if (permission === 'meet-custodian' && kind === 'meet-closures')
    return {
      list: (after) => store.meetCloseout.list(principal, after),
      get: (id) => store.meetCloseout.get(principal, id),
    };
  if (permission === 'candidate-preparer' && ['jobs', 'result-candidates'].includes(kind))
    return {
      list: (after, limit) => store.candidates.list(principal, kind, after, limit),
      get: (id) => store.candidates.get(principal, kind, id),
    };
  if (permission === 'venue-result-submitter' && ['jobs', 'interpretations'].includes(kind))
    return {
      list: (after, limit) => store.archivedInputs.list(principal, kind, after, limit),
      get: (id) => store.archivedInputs.get(principal, kind, id),
    };
  if (kind === 'venue-submissions' && ['candidate-preparer', 'venue-result-submitter'].includes(permission))
    return {
      list: (after, limit) => store.venueResults.list(principal, after, limit),
      get: (id) => store.venueResults.get(principal, id),
    };
  if (permission === 'authority-registrar' && kind === 'case-coverages')
    return {
      list: (after, limit) => store.coverage.list(principal, after, limit),
      get: (id) => store.coverage.get(principal, id),
    };
  if (
    permission === 'authority-registrar' &&
    ['appointments', 'delegations', 'authority-policies', 'procedure-bundles', 'rules'].includes(kind)
  ) {
    return {
      list: (after, limit) => store.authority.list(workspaceId, principal, kind, after, limit),
      get: (id, revision) => store.authority.get(workspaceId, principal, kind, id, revision),
    };
  }
  if (
    permission === 'procedure-official' &&
    [
      'cases',
      'evidence-cuts',
      'panels',
      'decision-proposals',
      'deliberations',
      'ballot-cuts',
      'individual-reviews',
      'advancements',
      'decisions',
      'external-verifications',
      'decision-status',
      'consultations',
      'notices',
      'application-receipts',
    ].includes(kind)
  ) {
    return {
      list: (after, limit) => store.deliberations.list(workspaceId, principal, kind, after, limit),
      get: (id, revision) => store.deliberations.get(workspaceId, principal, kind, id, revision),
    };
  }
  if (permission === 'cashier' && kind === 'fee-movements') {
    return {
      list: (after, limit, caseId) => store.fees.list(principal, after, limit, caseId),
      get: (id) => store.fees.get(principal, id),
    };
  }
  if (permission === 'evidence-custodian' && kind === 'evidence-holds') {
    return {
      list: (after, limit, caseId) => store.blobs.holds.list(principal, after, limit, caseId),
      get: (id) => store.blobs.holds.get(principal, id),
    };
  }
  if (permission === 'report-official' && ['jobs', 'officials-reports', 'report-dispatches'].includes(kind))
    return {
      list: (after, limit) => store.reports.list(principal, kind, after, limit),
      get: (id) => store.reports.get(principal, kind, id),
    };
  if (permission === 'schedule-organizer' && kind === 'runs')
    return {
      list: (after, limit) => store.scheduledRuns.list(principal, after, limit),
      get: (id) => store.scheduledRuns.read(principal, id),
    };
  if (permission === 'schedule-organizer' && kind === 'schedule-proposals')
    return {
      list: (after, limit) => store.scheduleProposals.list(principal, after, limit),
      get: (id) => store.scheduleProposals.get(principal, id),
    };
  if (permission === 'meeting-recorder' && kind === 'technical-meetings') {
    return {
      list: (after, limit) => store.meetings.list(principal, after, limit),
      get: (id) => store.meetings.get(principal, id),
    };
  }
  if (permission === 'case-clerk' && kind === 'cases') {
    return {
      list: (after, limit) => store.cases.list(workspaceId, principal, after, limit),
      get: (id, revision) => {
        if (revision === undefined) return store.entries.getCase(workspaceId, principal, id);
        if (revision === '1') return store.cases.get(workspaceId, principal, id);
        throw new ApiError(400, 'INVALID_REVISION');
      },
    };
  }
  if (permission === 'venue-result-submitter' && kind === 'ledger-outcomes')
    return {
      list: (after, limit, caseId) => store.collectionSeals.list(principal, after, limit, caseId),
      get: (id) => store.collectionSeals.get(principal, id),
    };
  if (permission === 'case-clerk' && kind === 'ledger-outcomes') {
    return {
      list: (after, limit, caseId) => store.entries.list(workspaceId, principal, after, limit, caseId),
      get: (id) => store.entries.get(workspaceId, principal, id),
    };
  }
  if (permission === 'evidence-submitter' && kind === 'blob-uploads') {
    return {
      list: (after, limit) => store.blobs.list(workspaceId, principalId, after, limit),
      get: (id) => store.blobs.get(workspaceId, principalId, id),
    };
  }
  throw new ApiError(404, 'NOT_FOUND');
}

export function createNodeServer(config, tls, store) {
  const server = createServer(
    { ...tls, minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true },
    async (req, res) => {
      let submitted;
      try {
        const principal = identify(req, config);
        const { workspaceId, principalId } = principal;
        const url = new URL(req.url, 'https://saika.invalid');
        const path = url.pathname.split('/');
        if (path[1] !== 'api' || path[2] !== 'v3') throw new ApiError(404, 'NOT_FOUND');
        const [, , , route, id, suffix] = path;
        if (req.method === 'POST' && route === 'commands' && path.length === 4) {
          const bytes = await readBody(req, 'application/json', 262144);
          submitted = { workspaceId, principalId, bytes };
          return json(res, 200, await store.submitRequest(principal, bytes, () => identify(req, config)));
        }
        if (req.method === 'GET') {
          if (route === 'capabilities' && path.length === 4)
            return json(res, 200, {
              wireMajor: 3,
              ...([
                'procedure-official',
                'report-official',
                'meeting-recorder',
                'schedule-organizer',
                'venue-result-submitter',
                'candidate-preparer',
                'result-reviewer',
                'result-publisher',
                'evidence-custodian',
                'meet-custodian',
                'cashier',
              ].includes(principal.permission)
                ? { personId: principal.personId }
                : {}),
              workspaceId,
              meetId: principal.meetId,
              principalId,
              profileId: config.profileId,
              mode: config.mode,
              supportedCommands: store.supportedCommands(principal),
            });
          if (
            route === 'publications' &&
            path.length === 6 &&
            ['status', 'content', 'document'].includes(suffix) &&
            principal.permission === 'publication-reader' &&
            config.mode === 'ACTIVE'
          ) {
            const publicationId = validateRecord('Id', id);
            const native = store.published.read(publicationId, suffix, req.headers['if-none-match']);
            if (suffix !== 'status') {
              if (!native) throw new ApiError(404, 'NOT_FOUND');
              if (suffix === 'content') return json(res, 200, native);
              await sendFile(res, native);
              return;
            }
            if (!native && !config.directorPublicationSource) throw new ApiError(404, 'NOT_FOUND');
            const { value, etag, notModified } =
              native ??
              publicationStatusResponse(
                config.directorPublicationSource,
                principal.meetId,
                publicationId,
                req.headers['if-none-match'],
              );
            res.setHeader('etag', etag);
            res.setHeader('vary', 'Authorization');
            if (notModified) return res.writeHead(304, { 'cache-control': 'private, no-cache' }).end();
            return json(res, 200, value, 'private, no-cache');
          }
          if (
            route === 'result-scopes' &&
            ['candidate-sources', 'candidate-input'].includes(suffix) &&
            principal.permission === 'candidate-preparer' &&
            path.length === 6
          ) {
            const params = url.searchParams;
            if (params.size !== 2 || !params.has('purpose') || !params.has('caseCoverageId'))
              throw new ApiError(400, 'INVALID_CANDIDATE_SOURCE_QUERY');
            const scopeId = validateRecord('Id', id),
              purpose = validateRecord('PublicationPurpose', params.get('purpose')),
              coverageId = validateRecord('Id', params.get('caseCoverageId'));
            if (suffix === 'candidate-input') {
              const { cut, dependencyRevision } = store.candidates.input(principal, scopeId, purpose, coverageId);
              return json(res, 200, {
                scopeId,
                purpose,
                caseCoverageId: coverageId,
                cutDigest: cut.cutDigest,
                caseReview: cut.caseReview,
                dependencyRevision,
              });
            }
            return json(res, 200, candidateSources(store, principal, scopeId, purpose, coverageId));
          }
          if (route === 'resources' && id === 'venue-submissions' && path.length === 8 && path[6] === 'entries') {
            if (url.searchParams.size) throw new ApiError(400, 'INVALID_VENUE_ENTRY_QUERY');
            return json(
              res,
              200,
              store.venueResults.entry(principal, validateRecord('Id', suffix), validateRecord('Id', path[7])),
            );
          }
          if (route === 'resources' && id === 'decisions' && path.length === 7 && path[6] === 'entry-order') {
            if (url.searchParams.size !== 1 || !url.searchParams.has('entryId'))
              throw new ApiError(400, 'INVALID_ENTRY_ORDER_QUERY');
            return json(
              res,
              200,
              store.deliberations.signedEntryOrder(
                principal,
                validateRecord('Id', suffix),
                validateRecord('Id', url.searchParams.get('entryId')),
              ),
            );
          }
          if (route === 'result-scopes' && suffix === 'venue-results' && path.length === 6)
            return json(res, 200, store.venueResults.page(principal, validateRecord('Id', id), url.searchParams));
          if (
            route === 'result-scopes' &&
            suffix === 'receipt-coverage' &&
            path.length === 6 &&
            principal.permission === 'candidate-preparer'
          ) {
            const values = url.searchParams.getAll('caseCoverageId');
            if (values.length > 1 || [...url.searchParams.keys()].some((key) => key !== 'caseCoverageId'))
              throw new ApiError(400, 'INVALID_COVERAGE_QUERY');
            const expectedId = values.length ? validateRecord('Id', values[0]) : undefined;
            return json(res, 200, store.coverage.candidateInput(principal, validateRecord('Id', id), expectedId));
          }
          if (
            route === 'receipt-coverage-inputs' &&
            path.length === 5 &&
            principal.permission === 'authority-registrar'
          )
            return json(res, 200, store.coverage.inputs(validateRecord('Digest', id)));
          if (
            route === 'resources' &&
            id === 'case-coverages' &&
            path.length === 7 &&
            path[6] === 'review' &&
            principal.permission === 'authority-registrar'
          )
            return json(
              res,
              200,
              coverageReviewPage(store.coverage.review(principal, validateRecord('Id', suffix)), url.searchParams),
            );
          if (route === 'report-inputs' && path.length === 5 && principal.permission === 'report-official') {
            let scope;
            if (url.searchParams.has('scope')) {
              try {
                scope = JSON.parse(url.searchParams.get('scope'));
              } catch {
                throw new ApiError(400, 'INVALID_SCOPE');
              }
              validateRecord('Scope', scope);
            }
            return json(res, 200, store.reports.preview(principal, validateRecord('Id', id), scope));
          }
          if (
            route === 'resources' &&
            path.length === 7 &&
            id === 'result-candidates' &&
            path[6] === 'document' &&
            ['result-reviewer', 'result-publisher'].includes(principal.permission)
          ) {
            await sendFile(res, store.certification.document(principal, validateRecord('Id', suffix)));
            return;
          }
          if (
            route === 'resources' &&
            path.length === 7 &&
            id === 'jobs' &&
            path[6] === 'archived-input' &&
            principal.permission === 'venue-result-submitter'
          )
            return json(res, 200, store.archivedInputs.receipt(principal, validateRecord('Id', suffix)));
          if (route === 'resources' && path.length === 7 && principal.permission === 'candidate-preparer') {
            if (id === 'jobs' && path[6] === 'queue')
              return json(res, 200, store.candidates.queue(principal, validateRecord('Id', suffix)));
            if (id === 'jobs' && path[6] === 'progress')
              return json(res, 200, store.candidates.progress(principal, validateRecord('Id', suffix)));
            if (id === 'result-candidates' && path[6] === 'document') {
              await sendFile(res, store.candidates.document(principal, validateRecord('Id', suffix)));
              return;
            }
          }
          if (
            route === 'resources' &&
            id === 'officials-reports' &&
            path.length === 7 &&
            path[6] === 'document' &&
            principal.permission === 'report-official'
          ) {
            const bytes = store.reports.get(principal, 'document', validateRecord('Id', suffix));
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': bytes.length,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            });
            return res.end(bytes);
          }
          if (
            route === 'resources' &&
            id === 'appointments' &&
            path.length === 7 &&
            path[6] === 'athlete-review' &&
            principal.permission === 'authority-registrar'
          )
            return json(
              res,
              200,
              store.authority.athleteReview(
                workspaceId,
                principal,
                validateRecord('Id', suffix),
                url.searchParams.get('revision') ?? undefined,
              ),
            );
          if (
            route === 'resources' &&
            path.length === 7 &&
            id === 'cases' &&
            path[6] === 'recording-clock' &&
            principal.permission === 'case-clerk'
          ) {
            const from = validateRecord('Id', suffix);
            if (!url.searchParams.size) return json(res, 200, store.cases.recordingClock(workspaceId, principal, from));
            if (url.searchParams.size !== 2 || !url.searchParams.has('until') || !url.searchParams.has('maxDriftMs'))
              throw new ApiError(400, 'INVALID_RECEIPT_CLOCK_QUERY');
            const until = validateRecord('Id', url.searchParams.get('until'));
            const drift = validateRecord('Counter', url.searchParams.get('maxDriftMs'));
            return json(res, 200, store.cases.recordingInterval(workspaceId, principal, from, until, drift));
          }
          if (
            route === 'resources' &&
            path.length === 7 &&
            id === 'cases' &&
            path[6] === 'roster-ruling' &&
            principal.permission === 'case-clerk'
          ) {
            const receipt = store.cases.get(workspaceId, principal, validateRecord('Id', suffix));
            return json(res, 200, servedRosterRuling(store.db, principal, receipt));
          }
          if (
            route === 'resources' &&
            id === 'runs' &&
            path.length === 7 &&
            path[6] === 'collection' &&
            principal.permission === 'schedule-organizer'
          )
            return json(res, 200, store.scheduledRuns.collection(principal, validateRecord('Id', suffix)));
          if (
            route === 'resources' &&
            id === 'ledger-outcomes' &&
            path.length === 7 &&
            path[6] === 'recovery-request' &&
            principal.permission === 'venue-result-submitter'
          )
            return json(res, 200, store.collectionSeals.request(principal, validateRecord('Id', suffix)));
          if (route === 'commands' && path.length === 5)
            return json(res, 200, store.result(principal, validateRecord('Id', id)));
          if (route === 'resources' && (path.length === 5 || path.length === 6)) {
            const collection = visibleResources(store, id, principal);
            const revision = url.searchParams.get('revision');
            if (url.searchParams.has('deskActions')) {
              if (
                path.length !== 6 ||
                id !== 'cases' ||
                revision !== null ||
                url.searchParams.get('deskActions') !== '1'
              )
                throw new ApiError(400, 'INVALID_CASE_DESK_QUERY');
              if (principal.permission !== 'procedure-official') throw new ApiError(403, 'MANDATE_REQUIRED');
              return json(res, 200, store.deliberations.caseDesk(workspaceId, principal, validateRecord('Id', suffix)));
            }
            if (
              revision !== null &&
              ((![
                'authority-policies',
                'appointments',
                'procedure-bundles',
                'rules',
                'panels',
                'advancements',
              ].includes(id) &&
                !(id === 'cases' && principal.permission === 'case-clerk')) ||
                path.length !== 6)
            )
              throw new ApiError(400, 'INVALID_REVISION');
            if (path.length === 5) return json(res, 200, resourcePage(collection.list, id, url.searchParams));
            const value = collection.get(
              validateRecord('Id', suffix),
              revision === null ? undefined : validateRecord('Counter', revision),
            );
            res.setHeader('etag', '"' + createHash('sha256').update(JSON.stringify(value)).digest('hex') + '"');
            return json(res, 200, value);
          }
          if (
            route === 'resources' &&
            id === 'technical-meetings' &&
            path.length === 7 &&
            path[6] === 'minutes' &&
            principal.permission === 'meeting-recorder'
          ) {
            const record = store.meetings.get(principal, validateRecord('Id', suffix));
            await sendFile(res, store.blobs.content(workspaceId, principalId, record.minutesDigest, record.scope));
            return;
          }
          if (
            route === 'resources' &&
            id === 'evidence-holds' &&
            path.length === 9 &&
            path[6] === 'uploads' &&
            path[8] === 'received' &&
            principal.permission === 'evidence-custodian'
          ) {
            const file = store.blobs.receivedPrefix(
              principal,
              validateRecord('Id', suffix),
              validateRecord('Id', path[7]),
            );
            res.setHeader('Saika-Upload-State', file.state);
            res.setHeader('Saika-Expected-Digest', file.expectedDigest);
            res.setHeader('Saika-Expected-Size', String(file.expectedSize));
            await sendFile(res, file);
            return;
          }
          const scopedBlob = path.length === 7 && suffix === 'cases' && principal.permission === 'evidence-submitter';
          if (
            route === 'blobs' &&
            (path.length === 5 || scopedBlob) &&
            ['case-clerk', 'evidence-submitter'].includes(principal.permission)
          ) {
            validateRecord('Digest', id);
            const scope = scopedBlob
              ? store.cases.evidenceScope(workspaceId, principal, validateRecord('Id', path[6]))
              : undefined;
            const file =
              principal.permission === 'case-clerk'
                ? store.entries.content(workspaceId, principal, id)
                : store.blobs.content(workspaceId, principalId, id, scope);
            await sendFile(res, file);
            return;
          }
        }
        if (
          req.method === 'PUT' &&
          route === 'blob-uploads' &&
          path.length === 6 &&
          suffix === 'content' &&
          principal.permission === 'evidence-submitter'
        ) {
          if (config.mode !== 'ACTIVE') throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
          validateRecord('Id', id);
          const match = /^bytes (\d{1,16})-(\d{1,16})\/(\d{1,16})$/.exec(req.headers['content-range'] ?? '');
          if (!match) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
          const [start, end, total] = match.slice(1).map(Number);
          if (
            ![start, end, total].every(Number.isSafeInteger) ||
            start > end ||
            end >= total ||
            end - start + 1 > 1048576
          )
            throw new ApiError(400, 'INVALID_CONTENT_RANGE');
          const bytes = await readBody(req, 'application/octet-stream', 1048576);
          if (bytes.length !== end - start + 1) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
          // Recheck current access after receiving a potentially slow upload.
          const current = identify(req, config);
          if (current.principalId !== principalId || current.permission !== 'evidence-submitter')
            throw new ApiError(403, 'ACCESS_DENIED');
          return json(res, 200, store.blobs.put(workspaceId, principalId, id, start, total, bytes));
        }
        throw new ApiError(404, 'NOT_FOUND');
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const failure = problem(error);
        if (submitted) {
          const refused = failure.status === 403 || ['NOT_FOUND', 'CAPABILITY_UNAVAILABLE'].includes(failure.body.code);
          if (refused || failure.body.code === 'STORAGE_FAULT') {
            // These failures occur after wire validation. Keep the request body out of diagnostics.
            const { operation, targetId, commandId } = readCommand(submitted.bytes);
            const unrecordedStop =
              operation === 'RequestStop' && ['CAPABILITY_UNAVAILABLE', 'STORAGE_FAULT'].includes(failure.body.code);
            if (unrecordedStop) {
              Object.assign(failure.body, {
                commandId,
                targetId,
                requiredAction:
                  'Stop request unrecorded. Equipment status is unknown. Follow the venue emergency procedure and record the time and response separately.',
              });
            }
            if (refused || unrecordedStop) {
              console.warn(
                JSON.stringify({
                  event: unrecordedStop ? 'STOP_REQUEST_UNRECORDED' : 'COMMAND_REFUSED',
                  correlationId: failure.body.correlationId,
                  workspaceId: submitted.workspaceId,
                  principalId: submitted.principalId,
                  operation,
                  targetId,
                  commandId,
                  code: failure.body.code,
                }),
              );
            }
          }
        }
        if (!req.complete) res.setHeader('connection', 'close');
        json(res, failure.status, failure.body);
      }
    },
  );
  bindServiceIdentity(store.db, config, tls.cert);
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  return server;
}
