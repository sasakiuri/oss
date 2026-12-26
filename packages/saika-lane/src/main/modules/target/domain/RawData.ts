// SPDX-License-Identifier: Apache-2.0
import type { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';

/** A target record delimited by its protocol, and its reception metadata. */
export interface RawData {
  /** Target-specific bytes, before coordinate and score conversion. */
  raw: Buffer;

  /** Reception time used for the shot record. */
  timestamp: Date;

  /** The manufacturer of the connection profile; some adapters check it. */
  manufacturer: TargetManufacturer;
}
