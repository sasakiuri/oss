// SPDX-License-Identifier: Apache-2.0
import type { ErrorCatalogEntries } from '../ErrorDefinition';

export const TARGET_ERRORS = {
  INVALID_TARGET: {
    message: 'Invalid target configuration',
    severity: 'error',
  },
  INCOMPATIBLE_TARGET_DISCIPLINE: {
    message: 'Target {{deviceId}} requires {{requiredDiscipline}}, but the active session uses {{currentDiscipline}}',
    severity: 'error',
  },
  INVALID_TARGET_DESIGN: {
    message: 'Invalid target design',
    severity: 'error',
  },
  UNKNOWN_DISCIPLINE: {
    message: 'Unknown discipline',
    severity: 'error',
  },
  UNKNOWN_MODE: {
    message: 'Unknown mode',
    severity: 'error',
  },
  UNKNOWN_MANUFACTURER: {
    message: 'Unknown manufacturer',
    severity: 'error',
  },
  UNKNOWN_DEVICE_ID: {
    message: 'Unknown device ID',
    severity: 'error',
  },
  UNKNOWN_CONNECTION_STATUS: {
    message: 'Unknown connection status',
    severity: 'error',
  },
} satisfies ErrorCatalogEntries;
