// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { updaterFailureMessage } from '../src/updaterFailure';

describe('public update failures', () => {
  it('stops at the HTTP status before reading provider details', () => {
    const failure = Object.defineProperties(new Error(), {
      statusCode: { value: 429 },
      code: {
        get: () => {
          throw new Error('code must not be read');
        },
      },
      message: {
        get: () => {
          throw new Error('message must not be read');
        },
      },
    });
    expect(updaterFailureMessage(failure, true)).toBe('The update server returned HTTP 429.');
  });

  it('uses only the known code if the status is unusable', () => {
    const failure = Object.defineProperties(new Error(), {
      statusCode: { value: '503' },
      code: { value: 'ECONNRESET' },
      message: {
        get: () => {
          throw new Error('message must not be read');
        },
      },
    });
    expect(updaterFailureMessage(failure, true)).toBe('The update server could not be reached.');
  });

  it.each([
    ['ERR_UPDATER_INVALID_UPDATE_INFO', 'Update information is unavailable. Try again later.'],
    ['ERR_UPDATER_NO_PUBLISHED_VERSIONS', 'Update information is unavailable. Try again later.'],
    ['ECONNREFUSED', 'The update server could not be reached.'],
    ['ETIMEDOUT', 'The update server could not be reached.'],
    ['EACCES', 'The update files could not be accessed.'],
    ['EPERM', 'The update files could not be accessed.'],
    ['EROFS', 'The update files could not be accessed.'],
  ])('prefers %s to a matching local diagnostic', (code, expected) => {
    expect(updaterFailureMessage(Object.assign(new Error('cancelled'), { code }), false)).toBe(expected);
  });

  it('does not treat lookalikes or private suffixes as local diagnostics', () => {
    const generic = 'The update could not be completed.';
    expect(updaterFailureMessage({ code: 'ENOSPC', statusCode: 500 }, false)).toBe(generic);
    expect(updaterFailureMessage(Object.assign(new Error('private'), { code: 'constructor' }), false)).toBe(generic);
    expect(updaterFailureMessage(Object.assign(new Error('private'), { code: ['ENOSPC'] }), false)).toBe(generic);
    expect(updaterFailureMessage(new Error('cancelled\nprivate'), false)).toBe(generic);
    expect(
      updaterFailureMessage(new Error('The updater does not support a custom update provider.\nprivate'), false),
    ).toBe(generic);
    expect(updaterFailureMessage(new Error('AppImage installation and restoration failed. private'), true)).toBe(
      'The update could not be installed.',
    );
  });

  it('does not request absent provider fields from a wrapped local error', () => {
    const wrapped = new Proxy(new Error('cancelled'), {
      get(target, key, receiver) {
        if (key === 'code' || key === 'statusCode') throw new Error('absent provider field');
        return Reflect.get(target, key, receiver);
      },
    });
    expect(updaterFailureMessage(wrapped, false)).toBe('The update was cancelled.');
  });

  it('does not suggest restoring an AppImage for unrelated aggregate failures', () => {
    const error = new AggregateError([new Error('private')], 'Other installation failure');
    expect(updaterFailureMessage(error, true)).toBe('The update could not be installed.');
  });

  it('uses the install fallback for a non-text aggregate diagnostic', () => {
    const error = Object.defineProperty(new AggregateError([]), 'message', { value: null });
    expect(updaterFailureMessage(error, true)).toBe('The update could not be installed.');
  });
});
