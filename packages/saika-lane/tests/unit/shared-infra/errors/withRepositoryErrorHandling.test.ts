// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { DomainError } from '@/main/shared-infra/errors/DomainError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { withRepositoryErrorHandling } from '@/main/shared-infra/errors/withRepositoryErrorHandling';

describe('withRepositoryErrorHandling', () => {
  it('returns the result as-is when fn succeeds', async () => {
    const result = await withRepositoryErrorHandling(async () => 42, 'STORAGE_READ_ERROR');
    expect(result).toBe(42);
  });

  it('wraps with DomainError when fn throws an Error', async () => {
    expect.assertions(3);
    const original = new Error('disk failure');

    try {
      await withRepositoryErrorHandling(async () => {
        throw original;
      }, 'STORAGE_READ_ERROR');
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      const domainErr = error as DomainError;
      expect(domainErr.code).toBe('STORAGE_READ_ERROR');
      expect(domainErr.cause).toBe(original);
    }
  });

  it('retains the storage fault and record identity when a read-only store rejects a write', async () => {
    const rejected = ErrorCatalog.createError(
      'STORAGE_WRITE_ERROR',
      { key: 'saved-record' },
      Object.assign(new Error('Permission denied'), { code: 'EACCES' }),
    );
    await expect(
      withRepositoryErrorHandling(
        async () => {
          throw rejected;
        },
        'REPOSITORY_ERROR',
        { recordId: 'record-1' },
      ),
    ).rejects.toMatchObject({ code: 'STORAGE_FAULT', metadata: { recordId: 'record-1' }, cause: rejected });
  });

  it('converts and wraps via toError when fn throws a string', async () => {
    expect.assertions(4);
    try {
      await withRepositoryErrorHandling(async () => {
        throw 'string error';
      }, 'STORAGE_WRITE_ERROR');
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      const domainErr = error as DomainError;
      expect(domainErr.code).toBe('STORAGE_WRITE_ERROR');
      expect(domainErr.cause).toBeInstanceOf(Error);
      expect(domainErr.cause!.message).toBe('string error');
    }
  });

  it('forwards metadata to createError when provided', async () => {
    expect.assertions(2);
    try {
      await withRepositoryErrorHandling(
        async () => {
          throw new Error('fail');
        },
        'STORAGE_READ_ERROR',
        { key: 'settings' },
      );
    } catch (error) {
      const domainErr = error as DomainError;
      expect(domainErr.code).toBe('STORAGE_READ_ERROR');
      expect(domainErr.metadata).toEqual({ key: 'settings' });
    }
  });

  it('correctly returns async results from fn', async () => {
    const result = await withRepositoryErrorHandling(async () => ({ id: 'abc', name: 'test' }), 'STORAGE_READ_ERROR');
    expect(result).toEqual({ id: 'abc', name: 'test' });
  });
});
