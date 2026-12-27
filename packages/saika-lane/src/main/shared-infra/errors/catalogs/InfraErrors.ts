// SPDX-License-Identifier: Apache-2.0
import type { ErrorCatalogEntries } from '../ErrorDefinition';

export const INFRA_ERRORS = {
  COMMAND_HANDLER_NOT_FOUND: {
    message: 'Command handler not found',
    severity: 'error',
  },
  COMMAND_DUPLICATE_HANDLER: {
    message: 'Duplicate command handler registration',
    severity: 'error',
  },
  QUERY_HANDLER_NOT_FOUND: {
    message: 'Query handler not found',
    severity: 'error',
  },
  QUERY_DUPLICATE_HANDLER: {
    message: 'Duplicate query handler registration',
    severity: 'error',
  },
  IPC_HANDLER_MISSING: {
    message: 'IPC handler is missing',
    severity: 'error',
  },
  IPC_DUPLICATE_CHANNEL: {
    message: 'IPC duplicate channel registration',
    severity: 'error',
  },
  IPC_INVALID_RESPONSE: {
    message: 'Invalid IPC response',
    severity: 'error',
  },
  LOGGER_NOT_INITIALIZED: {
    message: 'Logger has not been initialized',
    severity: 'error',
  },
  SETTINGS_NOT_FOUND: {
    message: 'Settings not found',
    severity: 'error',
  },
  STORAGE_DATA_CORRUPTED: {
    message: 'Storage data is corrupted',
    severity: 'error',
  },
  UNKNOWN_ERROR: {
    message: 'Unknown error occurred',
    severity: 'error',
  },
} satisfies ErrorCatalogEntries;
