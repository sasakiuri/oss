// SPDX-License-Identifier: Apache-2.0
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import type { DecodedShot } from '@/main/modules/target/domain/AdapterContext';
import type { RawData } from '@/main/modules/target/domain/RawData';
import { DomainError } from '@/main/shared-infra/errors/DomainError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import { ITargetAdapter } from './ITargetAdapter';
import { MT201CoordinateConverter } from './mt201/MT201CoordinateConverter';
import { MT201DataParser } from './mt201/MT201DataParser';

/** Decodes MT201 text records with the parser and the coordinate converter. */
export class MT201Adapter implements ITargetAdapter {
  private readonly dataParser = new MT201DataParser();
  private readonly coordinateConverter = new MT201CoordinateConverter();

  /**
   * Decodes one record. The device's R/S mode is the shot's mode.
   *
   * @throws DATA_CONVERSION_ERROR - If data conversion fails
   * @throws VALIDATION_ERROR - If data format is invalid
   */
  convert(rawData: RawData): DecodedShot {
    const logger = getLogger();

    try {
      logger.debug('[MT201] Converting raw data', 'usb', {
        rawLength: rawData.raw.length,
        rawHex: rawData.raw.toString('hex'),
        rawUtf8: rawData.raw.toString('utf-8'),
      });

      // 1. Parse
      const parsedData = this.dataParser.parse(rawData.raw);
      logger.debug('[MT201] Parsed data', 'usb', {
        mode: parsedData.mode,
        score: parsedData.score,
        xHex: parsedData.xHex,
        yHex: parsedData.yHex,
        checksum: parsedData.checksum,
      });

      // The device's R/S mode overrides the mode selected in the application.
      const mode: Mode = parsedData.mode === 'R' ? Mode.match() : Mode.sighting();

      // 2. Miss shot determination
      // parsedData.score is the raw float value from the device parser (before ×10 conversion)
      const isMiss = parsedData.xHex === '7FFF' && parsedData.yHex === '7FFF' && parsedData.score === 0.0;

      if (isMiss) {
        return { impactPoint: null, score: Score.miss(), mode };
      }

      // 3. Coordinate conversion
      const impactPoint = this.coordinateConverter.toImpactPoint(parsedData.xHex, parsedData.yHex);
      logger.debug('[MT201] Converted coordinates', 'usb', {
        x: impactPoint.x,
        y: impactPoint.y,
      });

      // 4. Score
      return { impactPoint, score: new Score(Math.round(parsedData.score * 10)), mode };
    } catch (error) {
      // Re-throw DomainError as-is
      if (error instanceof DomainError) {
        throw error;
      }

      // For Score validation errors, preserve the message and wrap
      if (error instanceof Error && error.message.includes('Score value')) {
        throw DomainError.wrap(error, 'DATA_CONVERSION_ERROR');
      }

      // Wrap other errors in DATA_CONVERSION_ERROR
      throw ErrorCatalog.createError(
        'DATA_CONVERSION_ERROR',
        {
          manufacturer: 'MT201',
          rawDataLength: rawData.raw.length,
          errorMessage: errorMessage(error),
        },
        error instanceof Error ? error : undefined,
      );
    }
  }
}
