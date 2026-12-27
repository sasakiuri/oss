// SPDX-License-Identifier: Apache-2.0
import type { ErrorCatalogEntries } from '../ErrorDefinition';

export const STORAGE_ERRORS = {
  STORAGE_FAULT: {
    message: 'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage access is restored.',
    severity: 'error',
  },
  STORAGE_READ_ERROR: {
    message: 'Failed to read from storage',
    severity: 'error',
  },
  STORAGE_WRITE_ERROR: {
    message: 'Failed to write to storage',
    severity: 'error',
  },
  STORAGE_DELETE_ERROR: {
    message: 'Failed to delete from storage',
    severity: 'error',
  },
  REPOSITORY_ERROR: {
    message: 'Repository operation failed',
    severity: 'error',
  },
} satisfies ErrorCatalogEntries;
