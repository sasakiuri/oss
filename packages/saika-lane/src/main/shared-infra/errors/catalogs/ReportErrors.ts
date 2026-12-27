// SPDX-License-Identifier: Apache-2.0
import type { ErrorCatalogEntries } from '../ErrorDefinition';

export const REPORT_ERRORS = {
  PRINT_FAILED: {
    message: 'Printing failed: {{reason}}',
    severity: 'error',
  },
  PRINTER_UNAVAILABLE: {
    message: 'The saved printer is unavailable. Check Settings > Printing.',
    severity: 'error',
  },
  PRINT_IN_PROGRESS: {
    message: 'A print job is already in progress.',
    severity: 'warning',
  },
  PRINT_WINDOW_CREATION_FAILED: {
    message: 'Failed to create print window',
    severity: 'error',
  },
} satisfies ErrorCatalogEntries;
