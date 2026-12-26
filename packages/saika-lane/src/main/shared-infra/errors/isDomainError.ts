// SPDX-License-Identifier: Apache-2.0
import { DomainError } from './DomainError';

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
