// SPDX-License-Identifier: MIT
// Golden record of what each permission can do over HTTP under a grant that satisfies all its terms:
// the commands it is offered, whether its capabilities name the person, the resource kinds it can list
// and how each answers a filter on its assigned (filed) case. Kinds that answer 404 NOT_FOUND are not
// readable and are omitted.
// A changed snapshot means a changed access contract. Refresh it only for an intended change:
//   node --test --test-update-snapshots packages/saika-node/tests/capabilities.test.mjs
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import resources from '@sasakiuri/saika-protocol/v3/contracts/resource-registry.json' with { type: 'json' };

import { permissions } from '../src/auth.mjs';

import { startTestNode } from './support/node-harness.mjs';
import { prepareRecordsOffice } from './support/records-office.mjs';

const outcome = ({ status, body }) => (status === 200 ? 200 : `${status} ${body.code}`);

test('each permission keeps its commands, person exposure, readable resources and case filters', async (t) => {
  const node = await startTestNode(t, { mode: null });
  const ledger = { ...node.config, database: join(node.dir, node.config.database) };
  const office = prepareRecordsOffice(ledger);
  Object.assign(node.config, ledger, { database: node.config.database });
  node.approve(...office.approvals);
  await node.start();
  const golden = {};
  for (const permission of [...permissions].sort()) {
    node.saveGrants({
      ...node.grant,
      ...office.principal,
      ...office.terms,
      grantId: randomUUID(),
      permission,
    });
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
