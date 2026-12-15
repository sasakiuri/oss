// SPDX-License-Identifier: MIT
import { createServer } from 'node:https';

import { identify } from './auth.mjs';
import { bindServiceIdentity } from './ledger-format.mjs';
import { json, matchRoute } from './routes.mjs';
import { ApiError, problem, readCommand } from './wire.mjs';

export function createNodeServer(config, tls, store) {
  const server = createServer(
    { ...tls, minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true },
    async (req, res) => {
      /** @type {import('./routes.mjs').RouteContext | undefined} */
      let ctx;
      try {
        const principal = identify(req, config);
        const url = new URL(req.url, 'https://saika.invalid');
        const path = url.pathname.split('/');
        if (path[1] !== 'api' || path[2] !== 'v3') throw new ApiError(404, 'NOT_FOUND');
        const { route, params } = matchRoute(req.method, path.slice(3), principal, config);
        ctx = { req, res, url, params, principal, config, store };
        await route.handle(ctx);
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const failure = problem(error);
        const submitted = ctx?.submitted;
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
