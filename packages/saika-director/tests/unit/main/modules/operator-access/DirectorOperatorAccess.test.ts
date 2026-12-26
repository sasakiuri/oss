// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { directorOperatorAccess } from '@/main/modules/operator-access/application/DirectorOperatorAccess';

import { directorProcedures } from '../../../../helpers/directorProcedures';

describe('directorOperatorAccess', () => {
  it('resolves every procedure to its pinned access rule', async () => {
    const lines = directorProcedures()
      .map(({ namespace, operation, kind }) => {
        const rule = directorOperatorAccess({ namespace, operation, kind });
        return [`${namespace}.${operation}`, kind, rule.signIn, 'permission' in rule ? rule.permission : '-'].join(' ');
      })
      .sort();
    // A change here changes who may call a procedure: review the diff, then refresh it with `vitest -u`.
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('./operator-access-rules.txt');
  });

  it('requires administration for a command in a namespace it does not know and keeps its reads open', () => {
    for (const namespace of ['futureModule', 'constructor', 'toString']) {
      expect(directorOperatorAccess({ namespace, operation: 'run', kind: 'command' })).toEqual({
        signIn: 'WHEN_REQUIRED',
        permission: 'ADMIN',
      });
      expect(directorOperatorAccess({ namespace, operation: 'read', kind: 'query' })).toEqual({ signIn: 'NONE' });
    }
  });
});
