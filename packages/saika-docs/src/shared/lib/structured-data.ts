// SPDX-License-Identifier: Apache-2.0
export function structuredData(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}
