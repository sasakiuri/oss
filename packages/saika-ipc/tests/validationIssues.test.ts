// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { validationIssues } from '../src/index';

describe('validationIssues', () => {
  it('lists each issue with its dotted path and message, without the rejected values', () => {
    const schema = z.object({ athlete: z.object({ name: z.string() }), scores: z.array(z.number()) });
    const result = schema.safeParse({ athlete: { name: 404 }, scores: [1, 'private value'] });
    const issues = validationIssues(result.error!);
    expect(issues.map((issue) => issue.path)).toEqual(['athlete.name', 'scores.1']);
    expect(issues.every((issue) => typeof issue.message === 'string')).toBe(true);
    expect(JSON.stringify(issues)).not.toContain('private value');
    expect(validationIssues(z.string().safeParse(1).error!)).toEqual([{ path: '', message: expect.any(String) }]);
  });
});
