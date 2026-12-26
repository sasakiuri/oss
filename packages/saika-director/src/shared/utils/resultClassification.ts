// SPDX-License-Identifier: Apache-2.0

/** Entry statuses and sanctions a result list shows in place of a rank. */
export const RESULT_LIST_CLASSIFICATION_CODES = ['RPO', 'MQS', 'OOC', 'DNS', 'DNF', 'DSQ', 'DQB', 'AD_DSQ'] as const;
export type ResultListClassificationCode = (typeof RESULT_LIST_CLASSIFICATION_CODES)[number];

/** Public result views retain the classification without publishing an ineligible score. */
export function classificationSuppressesScore(code: string | null): boolean {
  return code === 'DNS' || code === 'DSQ' || code === 'DQB' || code === 'AD_DSQ';
}
