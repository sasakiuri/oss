// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Golden record of what each permission can do over HTTP under a grant that satisfies all its terms:
// the commands it is offered, whether its capabilities name the person, the resource kinds it can list
// and how each answers a filter on its assigned (filed) case. Kinds that answer 404 NOT_FOUND are not
// readable and are omitted.
// A changed snapshot means a changed access contract. Refresh it only for an intended change:
//   node --test --test-update-snapshots packages/saika-node/tests/capabilities.test.mjs
import test from 'node:test';

import resources from '@sasakiuri/saika-protocol/v3/contracts/resource-registry.json' with { type: 'json' };

import { permissions } from '../src/app/auth.mjs';

import { startRecordsOffice } from './support/records-office.mjs';

const outcome = ({ status, body }) => (status === 200 ? 200 : `${status} ${body.code}`);

test('each permission keeps its commands, person exposure, readable resources and case filters', async (t) => {
  const { node, office, grant } = await startRecordsOffice(t);
  const golden = {};
  for (const permission of [...permissions].sort()) {
    grant(permission);
    const capabilities = (await node.call('GET', '/capabilities')).body;
    const readable = {};
    for (const kind of Object.keys(resources).sort()) {
      const list = await node.call('GET', '/resources/' + kind);
      if (list.status === 404 && list.body.code === 'NOT_FOUND') continue;
      readable[kind] = {
        list: outcome(list),
        caseFilter: outcome(await node.call('GET', `/resources/${kind}?caseId=${office.terms.caseIds[0]}`)),
      };
    }
    golden[permission] = {
      personId: 'personId' in capabilities,
      supportedCommands: capabilities.supportedCommands,
      resources: readable,
    };
  }
  t.assert.snapshot(golden);
});
