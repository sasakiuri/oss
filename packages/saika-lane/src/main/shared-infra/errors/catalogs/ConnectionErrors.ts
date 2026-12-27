// SPDX-License-Identifier: Apache-2.0
import type { ErrorCatalogEntries } from '../ErrorDefinition';

export const CONNECTION_ERRORS = {
  CONNECTION_FAILED: {
    message: 'Failed to connect to target',
    severity: 'error',
  },
  DATA_CONVERSION_ERROR: {
    message: 'Failed to convert data',
    severity: 'error',
  },
  USB_WRITE_FAILED: {
    message: 'Failed to write to USB port',
    severity: 'error',
  },
  USB_PARSE_ERROR: {
    message: 'Failed to parse USB data',
    severity: 'error',
  },
  RED_DOT_INITIALIZATION_FAILED: {
    message: 'RedDot target-type initialization failed',
    severity: 'error',
  },
  INVALID_PORT_PATH: {
    message: 'Invalid port path',
    severity: 'error',
  },
  INVALID_BAUD_RATE: {
    message: 'Invalid baud rate',
    severity: 'error',
  },
  CONNECTION_NOT_FOUND: {
    message: 'Connection not found',
    severity: 'error',
  },
  CONNECTION_TIMEOUT: {
    message: 'Connection timeout: No response from target within {{timeoutMs}}ms',
    severity: 'error',
  },
  MAX_RECONNECT_EXCEEDED: {
    message: 'Max reconnect attempts exceeded',
    severity: 'warning',
  },
} satisfies ErrorCatalogEntries;
