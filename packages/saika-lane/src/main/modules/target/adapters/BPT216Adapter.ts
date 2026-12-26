// SPDX-License-Identifier: Apache-2.0
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Score } from '@/main/modules/session/domain/Score';
import type { AdapterContext, DecodedShot } from '@/main/modules/target/domain/AdapterContext';
import type { RawData } from '@/main/modules/target/domain/RawData';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { isDomainError } from '@/main/shared-infra/errors/isDomainError';

import { BPT216CoordinateConverter } from './bpt216/BPT216CoordinateConverter';
import { BPT216DataParser } from './bpt216/BPT216DataParser';
import { ITargetAdapter } from './ITargetAdapter';

/** Decodes Kohto BPT-216 shot frames; the frame reports no mode, so a shot takes the session mode. */
export class BPT216Adapter implements ITargetAdapter {
  private readonly parser = new BPT216DataParser();
  private readonly coordinateConverter = new BPT216CoordinateConverter();

  convert(rawData: RawData, context: AdapterContext): DecodedShot {
    try {
      if (rawData.manufacturer.value !== 'KOHTO') {
        throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
          reason: 'BPT-216 frame must use the KOHTO manufacturer',
          manufacturer: rawData.manufacturer.value,
        });
      }
      if (!context.discipline.equals(Discipline.beamPistol10m())) {
        throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
          reason: 'BPT-216 only supports BEAM_PISTOL_10M',
          discipline: context.discipline.value,
        });
      }

      const parsed = this.parser.parse(rawData.raw);
      const impactPoint = this.coordinateConverter.toImpactPoint(parsed.xRaw, parsed.yRaw);
      const score = new Score(parsed.scoreTenths);

      return { impactPoint, score, mode: context.mode };
    } catch (error) {
      if (isDomainError(error)) {
        throw error;
      }
      throw ErrorCatalog.createError(
        'DATA_CONVERSION_ERROR',
        {
          manufacturer: 'BPT-216',
          rawDataLength: rawData.raw.length,
        },
        error instanceof Error ? error : undefined,
      );
    }
  }
}
