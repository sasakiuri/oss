// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The route table against the v3 OpenAPI contract, in both directions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { roles } from '../src/app/roles.mjs';
import { routes } from '../src/http/routes.mjs';

const template = (path) => path.replace(/\{\w+\}/g, '{}');

/** @returns {Set<string>} "METHOD /path" with `{}` for each parameter. */
function declaredOperations() {
  const api = readFileSync(new URL(import.meta.resolve('@sasakiuri/saika-protocol/v3/contracts/openapi.yaml')), 'utf8');
  const declared = new Set();
  let path;
  for (const line of api.split('\n')) {
    const item = /^ {2}(\/\S*):$/.exec(line);
    if (item) path = template(item[1]);
    else if (/^\S/.test(line)) path = undefined;
    const method = /^ {4}(get|put|post|delete|patch):$/.exec(line);
    if (path && method) declared.add(`${method[1].toUpperCase()} ${path}`);
  }
  return declared;
}

// A route with a {kind} segment serves the resource kinds of the roles registry.
function servedOperations() {
  const kinds = [...new Set(Object.values(roles).flatMap((role) => Object.keys(role.resources)))];
  return new Set(
    routes.flatMap(({ method, path }) =>
      path === '/resources/{kind}/{id}'
        ? kinds.map((kind) => `${method} /resources/${kind}/{}`)
        : [`${method} ${template(path)}`],
    ),
  );
}

test('every route is declared in the v3 OpenAPI contract with its method', () => {
  const declared = declaredOperations();
  assert.deepEqual(
    [...servedOperations()].filter((operation) => !declared.has(operation)),
    [],
  );
});

test('the contract declares only these operations that the Node does not serve', () => {
  const served = servedOperations();
  assert.deepEqual([...declaredOperations()].filter((operation) => !served.has(operation)).sort(), [
    'GET /resources/blocking-conditions/{}',
    'GET /resources/readiness/{}',
    'GET /resources/resource-claims/{}',
    'GET /subscriptions',
    'GET /views/{}/snapshot',
  ]);
});

test('routes with the same method and path differ in their permissions', () => {
  const seen = new Map();
  for (const { method, path, permissions } of routes) {
    const key = `${method} ${template(path)}`;
    for (const permission of permissions ?? ['*']) {
      assert.ok(!seen.get(key)?.has(permission) && !seen.get(key)?.has('*'), `${key} for ${permission}`);
      seen.set(key, (seen.get(key) ?? new Set()).add(permission));
    }
  }
});
