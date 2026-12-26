// SPDX-License-Identifier: Apache-2.0
import type { AdapterContext, DecodedShot } from '@/main/modules/target/domain/AdapterContext';
import type { RawData } from '@/main/modules/target/domain/RawData';

/** Decodes one whole target record, which its protocol session delimited. */
export interface ITargetAdapter {
  /**
   * @throws DATA_CONVERSION_ERROR when parsing fails or the record does not suit the session's discipline.
   * @throws VALIDATION_ERROR when shot values are invalid.
   */
  convert(rawData: RawData, context: AdapterContext): DecodedShot;
}
