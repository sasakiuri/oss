// SPDX-License-Identifier: Apache-2.0
import type { IResultPublicationReadiness } from '@/main/modules/result-publication';

export function snapshotOf<Source>(source: Source, transaction: <T>(read: () => T) => T = (read) => read()) {
  return { withSnapshot: <T>(read: (current: Source) => T): T => transaction(() => read(source)) };
}

export function readinessSource(source: IResultPublicationReadiness) {
  return { ...snapshotOf(source), getCurrent: source.getCurrent.bind(source) };
}
