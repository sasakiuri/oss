// SPDX-License-Identifier: MIT
// @ts-check
// The Node's HTTP API below /api/v3, in matching order. A route matches on its method, its path (a `{name}`
// segment matches any one segment) and, when listed, the principal's permission; a request for a route of another
// permission continues to later routes and finally answers 404 NOT_FOUND. Routes without permissions leave the
// access check to the store, so identifier and query errors come first there. tests/routes.test.mjs compares
// the table with the v3 OpenAPI contract, and tests/http-precedence.test.mjs pins the order of the checks.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { identify } from './auth.mjs';
import { candidateSources } from './candidate-sources.mjs';
import { servedRosterRuling } from './office-roster-ruling.mjs';
import { publicationStatusResponse } from './publication-source.mjs';
import { coverageReviewPage } from './receipt-coverage.mjs';
import { resourceOf, roleOf } from './roles.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

/**
 * @typedef {import('node:http').IncomingMessage} Request
 * @typedef {import('node:http').ServerResponse} Response
 * @typedef {import('./auth.mjs').Principal} Principal
 * @typedef {import('./roles.mjs').App} App
 *
 * @typedef {object} RouteContext
 * @property {Request} req
 * @property {Response} res
 * @property {URL} url
 * @property {Record<string, string>} params The `{name}` segments of the matched path.
 * @property {Principal} principal
 * @property {any} config The service configuration.
 * @property {App} store
 * @property {{ workspaceId: string, principalId: string, bytes: Buffer }} [submitted] A command body, once read.
 *
 * @typedef {object} Route
 * @property {'GET' | 'POST' | 'PUT'} method
 * @property {string} path Below /api/v3.
 * @property {readonly string[]} [permissions]
 * @property {(config: any) => boolean} [when] A further condition on the service configuration.
 * @property {(ctx: RouteContext) => unknown} handle Writes the response.
 */

export async function readBody(req, type, limit) {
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

/**
 * @param {Response} res
 * @param {number} status
 * @param {unknown} value
 */
export function json(res, status, value, cacheControl = 'no-store') {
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

function visibleResource(principal, kind) {
  const resource = resourceOf(principal.permission, kind);
  if (!resource) throw new ApiError(404, 'NOT_FOUND');
  return resource;
}

/** @param {RouteContext} ctx */
async function publication({ req, res, params, principal, config, store }, suffix) {
  const publicationId = validateRecord('Id', params.id);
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

/** @param {RouteContext} ctx */
function candidateQuery({ url, params }) {
  const query = url.searchParams;
  if (query.size !== 2 || !query.has('purpose') || !query.has('caseCoverageId'))
    throw new ApiError(400, 'INVALID_CANDIDATE_SOURCE_QUERY');
  return {
    scopeId: validateRecord('Id', params.scopeId),
    purpose: validateRecord('PublicationPurpose', query.get('purpose')),
    coverageId: validateRecord('Id', query.get('caseCoverageId')),
  };
}

/** @type {readonly Route[]} */
export const routes = [
  {
    method: 'POST',
    path: '/commands',
    async handle(ctx) {
      const { req, res, principal, config, store } = ctx;
      const bytes = await readBody(req, 'application/json', 262144);
      ctx.submitted = { workspaceId: principal.workspaceId, principalId: principal.principalId, bytes };
      return json(res, 200, await store.submitRequest(principal, bytes, () => identify(req, config)));
    },
  },
  {
    method: 'GET',
    path: '/capabilities',
    handle: ({ res, principal, config, store }) =>
      json(res, 200, {
        wireMajor: 3,
        ...(roleOf(principal.permission).personBound ? { personId: principal.personId } : {}),
        workspaceId: principal.workspaceId,
        meetId: principal.meetId,
        principalId: principal.principalId,
        profileId: config.profileId,
        mode: config.mode,
        supportedCommands: store.supportedCommands(principal),
      }),
  },
  ...['status', 'content', 'document'].map(
    (suffix) =>
      /** @type {Route} */ ({
        method: 'GET',
        path: `/publications/{id}/${suffix}`,
        permissions: ['publication-reader'],
        when: (config) => config.mode === 'ACTIVE',
        handle: (ctx) => publication(ctx, suffix),
      }),
  ),
  {
    method: 'GET',
    path: '/result-scopes/{scopeId}/candidate-sources',
    permissions: ['candidate-preparer'],
    handle(ctx) {
      const { scopeId, purpose, coverageId } = candidateQuery(ctx);
      return json(ctx.res, 200, candidateSources(ctx.store, ctx.principal, scopeId, purpose, coverageId));
    },
  },
  {
    method: 'GET',
    path: '/result-scopes/{scopeId}/candidate-input',
    permissions: ['candidate-preparer'],
    handle(ctx) {
      const { scopeId, purpose, coverageId } = candidateQuery(ctx);
      const { cut, dependencyRevision } = ctx.store.candidates.input(ctx.principal, scopeId, purpose, coverageId);
      return json(ctx.res, 200, {
        scopeId,
        purpose,
        caseCoverageId: coverageId,
        cutDigest: cut.cutDigest,
        caseReview: cut.caseReview,
        dependencyRevision,
      });
    },
  },
  {
    method: 'GET',
    path: '/resources/venue-submissions/{id}/entries/{entryId}',
    handle({ res, url, params, principal, store }) {
      if (url.searchParams.size) throw new ApiError(400, 'INVALID_VENUE_ENTRY_QUERY');
      return json(
        res,
        200,
        store.venueResults.entry(principal, validateRecord('Id', params.id), validateRecord('Id', params.entryId)),
      );
    },
  },
  {
    method: 'GET',
    path: '/resources/decisions/{id}/entry-order',
    handle({ res, url, params, principal, store }) {
      if (url.searchParams.size !== 1 || !url.searchParams.has('entryId'))
        throw new ApiError(400, 'INVALID_ENTRY_ORDER_QUERY');
      return json(
        res,
        200,
        store.deliberations.signedEntryOrder(
          principal,
          validateRecord('Id', params.id),
          validateRecord('Id', url.searchParams.get('entryId')),
        ),
      );
    },
  },
  {
    method: 'GET',
    path: '/result-scopes/{scopeId}/venue-results',
    handle: ({ res, url, params, principal, store }) =>
      json(res, 200, store.venueResults.page(principal, validateRecord('Id', params.scopeId), url.searchParams)),
  },
  {
    method: 'GET',
    path: '/result-scopes/{scopeId}/receipt-coverage',
    permissions: ['candidate-preparer'],
    handle({ res, url, params, principal, store }) {
      const values = url.searchParams.getAll('caseCoverageId');
      if (values.length > 1 || [...url.searchParams.keys()].some((key) => key !== 'caseCoverageId'))
        throw new ApiError(400, 'INVALID_COVERAGE_QUERY');
      const expectedId = values.length ? validateRecord('Id', values[0]) : undefined;
      return json(res, 200, store.coverage.candidateInput(principal, validateRecord('Id', params.scopeId), expectedId));
    },
  },
  {
    method: 'GET',
    path: '/receipt-coverage-inputs/{scopeDigest}',
    permissions: ['authority-registrar'],
    handle: ({ res, params, store }) =>
      json(res, 200, store.coverage.inputs(validateRecord('Digest', params.scopeDigest))),
  },
  {
    method: 'GET',
    path: '/resources/case-coverages/{id}/review',
    permissions: ['authority-registrar'],
    handle: ({ res, url, params, principal, store }) =>
      json(
        res,
        200,
        coverageReviewPage(store.coverage.review(principal, validateRecord('Id', params.id)), url.searchParams),
      ),
  },
  {
    method: 'GET',
    path: '/report-inputs/{id}',
    permissions: ['report-official'],
    handle({ res, url, params, principal, store }) {
      let scope;
      if (url.searchParams.has('scope')) {
        try {
          scope = JSON.parse(url.searchParams.get('scope'));
        } catch {
          throw new ApiError(400, 'INVALID_SCOPE');
        }
        validateRecord('Scope', scope);
      }
      return json(res, 200, store.reports.preview(principal, validateRecord('Id', params.id), scope));
    },
  },
  {
    method: 'GET',
    path: '/resources/result-candidates/{id}/document',
    permissions: ['result-reviewer', 'result-publisher'],
    handle: ({ res, params, principal, store }) =>
      sendFile(res, store.certification.document(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/jobs/{id}/archived-input',
    permissions: ['venue-result-submitter'],
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.archivedInputs.receipt(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/jobs/{id}/queue',
    permissions: ['candidate-preparer'],
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.candidates.queue(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/jobs/{id}/progress',
    permissions: ['candidate-preparer'],
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.candidates.progress(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/result-candidates/{id}/document',
    permissions: ['candidate-preparer'],
    handle: ({ res, params, principal, store }) =>
      sendFile(res, store.candidates.document(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/officials-reports/{id}/document',
    permissions: ['report-official'],
    handle({ res, params, principal, store }) {
      const bytes = store.reports.get(principal, 'document', validateRecord('Id', params.id));
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(bytes);
    },
  },
  {
    method: 'GET',
    path: '/resources/appointments/{id}/athlete-review',
    permissions: ['authority-registrar'],
    handle: ({ res, url, params, principal, store }) =>
      json(
        res,
        200,
        store.authority.athleteReview(
          principal.workspaceId,
          principal,
          validateRecord('Id', params.id),
          url.searchParams.get('revision') ?? undefined,
        ),
      ),
  },
  {
    method: 'GET',
    path: '/resources/cases/{id}/recording-clock',
    permissions: ['case-clerk'],
    handle({ res, url, params, principal, store }) {
      const from = validateRecord('Id', params.id);
      const { workspaceId } = principal;
      if (!url.searchParams.size) return json(res, 200, store.cases.recordingClock(workspaceId, principal, from));
      if (url.searchParams.size !== 2 || !url.searchParams.has('until') || !url.searchParams.has('maxDriftMs'))
        throw new ApiError(400, 'INVALID_RECEIPT_CLOCK_QUERY');
      const until = validateRecord('Id', url.searchParams.get('until'));
      const drift = validateRecord('Counter', url.searchParams.get('maxDriftMs'));
      return json(res, 200, store.cases.recordingInterval(workspaceId, principal, from, until, drift));
    },
  },
  {
    method: 'GET',
    path: '/resources/cases/{id}/roster-ruling',
    permissions: ['case-clerk'],
    handle({ res, params, principal, store }) {
      const receipt = store.cases.get(principal.workspaceId, principal, validateRecord('Id', params.id));
      return json(res, 200, servedRosterRuling(store.db, principal, receipt));
    },
  },
  {
    method: 'GET',
    path: '/resources/runs/{id}/collection',
    permissions: ['schedule-organizer'],
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.scheduledRuns.collection(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/ledger-outcomes/{id}/recovery-request',
    permissions: ['venue-result-submitter'],
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.collectionSeals.request(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/commands/{id}',
    handle: ({ res, params, principal, store }) =>
      json(res, 200, store.result(principal, validateRecord('Id', params.id))),
  },
  {
    method: 'GET',
    path: '/resources/{kind}',
    handle({ res, url, params, principal, store }) {
      const resource = visibleResource(principal, params.kind);
      if (url.searchParams.has('deskActions')) throw new ApiError(400, 'INVALID_CASE_DESK_QUERY');
      if (url.searchParams.get('revision') !== null) throw new ApiError(400, 'INVALID_REVISION');
      const query = url.searchParams;
      const rawLimit = query.get('limit') ?? '64';
      if (!/^([1-9]\d{0,2})$/.test(rawLimit) || Number(rawLimit) > 128) throw new ApiError(400, 'INVALID_LIMIT');
      const after = query.get('after');
      if (after !== null) validateRecord('Id', after);
      const limit = Number(rawLimit);
      const caseId = query.get('caseId');
      if (caseId !== null && !resource.caseFilter) throw new ApiError(400, 'INVALID_CASE_FILTER');
      if (caseId !== null) validateRecord('Id', caseId);
      const ids = resource.list(store, principal, after, limit + 1, caseId);
      return json(res, 200, {
        items: ids.slice(0, limit).map((id) => resourceRef(params.kind, id)),
        next: ids.length > limit ? ids[limit - 1] : null,
      });
    },
  },
  {
    method: 'GET',
    path: '/resources/{kind}/{id}',
    handle({ res, url, params, principal, store }) {
      const resource = visibleResource(principal, params.kind);
      const revision = url.searchParams.get('revision');
      if (url.searchParams.has('deskActions')) {
        if (params.kind !== 'cases' || revision !== null || url.searchParams.get('deskActions') !== '1')
          throw new ApiError(400, 'INVALID_CASE_DESK_QUERY');
        if (!resource.caseDesk) throw new ApiError(403, 'MANDATE_REQUIRED');
        return json(res, 200, resource.caseDesk(store, principal, validateRecord('Id', params.id)));
      }
      if (revision !== null && !resource.revisions) throw new ApiError(400, 'INVALID_REVISION');
      const value = resource.get(
        store,
        principal,
        validateRecord('Id', params.id),
        revision === null ? undefined : validateRecord('Counter', revision),
      );
      res.setHeader('etag', '"' + createHash('sha256').update(JSON.stringify(value)).digest('hex') + '"');
      return json(res, 200, value);
    },
  },
  {
    method: 'GET',
    path: '/resources/technical-meetings/{id}/minutes',
    permissions: ['meeting-recorder'],
    handle({ res, params, principal, store }) {
      const record = store.meetings.get(principal, validateRecord('Id', params.id));
      return sendFile(
        res,
        store.blobs.content(principal.workspaceId, principal.principalId, record.minutesDigest, record.scope),
      );
    },
  },
  {
    method: 'GET',
    path: '/resources/evidence-holds/{id}/uploads/{uploadId}/received',
    permissions: ['evidence-custodian'],
    handle({ res, params, principal, store }) {
      const file = store.blobs.receivedPrefix(
        principal,
        validateRecord('Id', params.id),
        validateRecord('Id', params.uploadId),
      );
      res.setHeader('Saika-Upload-State', file.state);
      res.setHeader('Saika-Expected-Digest', file.expectedDigest);
      res.setHeader('Saika-Expected-Size', String(file.expectedSize));
      return sendFile(res, file);
    },
  },
  {
    method: 'GET',
    path: '/blobs/{digest}',
    permissions: ['case-clerk', 'evidence-submitter'],
    handle({ res, params, principal, store }) {
      const { workspaceId, principalId } = principal;
      validateRecord('Digest', params.digest);
      const file =
        principal.permission === 'case-clerk'
          ? store.entries.content(workspaceId, principal, params.digest)
          : store.blobs.content(workspaceId, principalId, params.digest, undefined);
      return sendFile(res, file);
    },
  },
  {
    method: 'GET',
    path: '/blobs/{digest}/cases/{caseId}',
    permissions: ['evidence-submitter'],
    handle({ res, params, principal, store }) {
      const { workspaceId, principalId } = principal;
      validateRecord('Digest', params.digest);
      const scope = store.cases.evidenceScope(workspaceId, principal, validateRecord('Id', params.caseId));
      return sendFile(res, store.blobs.content(workspaceId, principalId, params.digest, scope));
    },
  },
  {
    method: 'PUT',
    path: '/blob-uploads/{id}/content',
    permissions: ['evidence-submitter'],
    async handle({ req, res, params, principal, config, store }) {
      const { workspaceId, principalId } = principal;
      if (config.mode !== 'ACTIVE') throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
      validateRecord('Id', params.id);
      const match = /^bytes (\d{1,16})-(\d{1,16})\/(\d{1,16})$/.exec(req.headers['content-range'] ?? '');
      if (!match) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
      const [start, end, total] = match.slice(1).map(Number);
      if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total || end - start + 1 > 1048576)
        throw new ApiError(400, 'INVALID_CONTENT_RANGE');
      const bytes = await readBody(req, 'application/octet-stream', 1048576);
      if (bytes.length !== end - start + 1) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
      // Recheck current access after receiving a potentially slow upload.
      const current = identify(req, config);
      if (current.principalId !== principalId || current.permission !== 'evidence-submitter')
        throw new ApiError(403, 'ACCESS_DENIED');
      return json(res, 200, store.blobs.put(workspaceId, principalId, params.id, start, total, bytes));
    },
  },
];

const compiled = routes.map((route) => ({ route, segments: route.path.split('/').slice(1) }));

/**
 * Finds the first route for the request, or answers 404 NOT_FOUND.
 * @param {string} method
 * @param {string[]} segments The path segments below /api/v3.
 * @param {Principal} principal
 * @param {any} config
 * @returns {{ route: Route, params: Record<string, string> }}
 */
export function matchRoute(method, segments, principal, config) {
  for (const { route, segments: template } of compiled) {
    if (route.method !== method || template.length !== segments.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    const matches = template.every((part, i) => {
      if (!part.startsWith('{')) return part === segments[i];
      params[part.slice(1, -1)] = segments[i];
      return true;
    });
    if (!matches) continue;
    if (route.permissions && !route.permissions.includes(principal.permission)) continue;
    if (route.when && !route.when(config)) continue;
    return { route, params };
  }
  throw new ApiError(404, 'NOT_FOUND');
}
