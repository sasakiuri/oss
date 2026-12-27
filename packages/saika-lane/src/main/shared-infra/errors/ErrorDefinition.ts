// SPDX-License-Identifier: Apache-2.0
export type ErrorSeverity = 'error' | 'warning' | 'info';

export interface ErrorDefinition {
  code: string;
  message: string;
  severity: ErrorSeverity;
}

/** Each domain supplies messages and severities keyed by its error codes. */
export type ErrorCatalogEntries = Readonly<Record<string, Omit<ErrorDefinition, 'code'>>>;
