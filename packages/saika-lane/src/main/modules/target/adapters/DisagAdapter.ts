// SPDX-License-Identifier: MIT
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { AdapterContext } from '@/main/modules/target/domain/AdapterContext';
import type { RawData } from '@/main/modules/target/domain/RawData';
import { TargetDesign } from '@/main/modules/target/domain/TargetDesign';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { isDomainError } from '@/main/shared-infra/errors/isDomainError';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

import { RedDotFrameDecodeError, RedDotFrameDecoder } from './disag/RedDotFrameDecoder';
import { ITargetAdapter } from './ITargetAdapter';

const DISTANCE_TOLERANCE_RAW = 0.100001;

/** Converts validated DISAG RedDot frames into the common Shot entity. */
export class DisagAdapter implements ITargetAdapter {
  private readonly decoder = new RedDotFrameDecoder();

  /**
   * Converts RawData to a Shot object.
   */
  convert(rawData: RawData, context: AdapterContext): Shot {
    try {
      if (rawData.manufacturer.value !== 'DISAG') {
        throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
          reason: 'RedDot frame must use the DISAG manufacturer',
          manufacturer: rawData.manufacturer.value,
        });
      }

      const isAirRifle = context.discipline.equals(Discipline.airRifle10m());
      const isAirPistol = context.discipline.equals(Discipline.airPistol10m());
      if (!isAirRifle && !isAirPistol) {
        throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
          reason: 'DISAG RedDot only supports AIR_RIFLE_10M or AIR_PISTOL_10M',
          discipline: context.discipline.value,
        });
      }

      const parsed = this.decoder.decode(rawData.raw);
      const expectedDistanceRaw = Math.hypot(parsed.xRaw, parsed.yRaw);
      if (Math.abs(parsed.distanceRaw - expectedDistanceRaw) > DISTANCE_TOLERANCE_RAW) {
        getLogger().warn('[RedDot] Frame distance differs from coordinates', 'usb', {
          code: 'DISTANCE_MISMATCH',
        });
      }

      const impactPoint = new ImpactPoint(parsed.xMm, parsed.yMm);
      const score = new Score(parsed.scoreTenths);
      const targetDesign = TargetDesign.forDiscipline(context.discipline);

      return Shot.create({
        impactPoint,
        score,
        mode: context.mode,
        timestamp: rawData.timestamp,
        shotNumber: context.shotNumber,
        seriesNumber: 0,
        innerTen: targetDesign.isInnerTen(impactPoint),
        deviceScore: score,
      });
    } catch (error) {
      if (isDomainError(error)) {
        throw error;
      }

      const frameErrorCode = error instanceof RedDotFrameDecodeError ? error.code : undefined;
      throw ErrorCatalog.createError(
        'DATA_CONVERSION_ERROR',
        {
          manufacturer: 'DISAG',
          rawDataLength: rawData.raw.length,
          ...(frameErrorCode === undefined ? {} : { frameErrorCode }),
        },
        error instanceof Error ? error : undefined,
      );
    }
  }
}
