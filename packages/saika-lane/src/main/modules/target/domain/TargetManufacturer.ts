// SPDX-License-Identifier: Apache-2.0
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import {
  type TargetManufacturer as TargetManufacturerValue,
  TargetManufacturerSchema,
} from '@/shared/ipc/schemas/common';

const DISPLAY_NAMES: Record<TargetManufacturerValue, string> = {
  SIUS: 'SIUS',
  MEYTON: 'Meyton',
  DISAG: 'DISAG',
  CUSTOM: 'Custom',
  KOHTO: 'Kohto Electronics',
};

/** Electronic-target manufacturer identifier and display name. */
export class TargetManufacturer {
  /** One of the manufacturer values the IPC schema accepts. */
  readonly value: TargetManufacturerValue;

  readonly displayName: string;

  private constructor(value: TargetManufacturerValue) {
    this.value = value;
    this.displayName = DISPLAY_NAMES[value];

    Object.freeze(this);
  }

  static sius(): TargetManufacturer {
    return new TargetManufacturer('SIUS');
  }

  static meyton(): TargetManufacturer {
    return new TargetManufacturer('MEYTON');
  }

  static disag(): TargetManufacturer {
    return new TargetManufacturer('DISAG');
  }

  static custom(): TargetManufacturer {
    return new TargetManufacturer('CUSTOM');
  }

  static kohto(): TargetManufacturer {
    return new TargetManufacturer('KOHTO');
  }

  equals(other: TargetManufacturer): boolean {
    return this.value === other.value;
  }

  /**
   * Reconstructs a TargetManufacturer from a string value.
   *
   * @param value - Manufacturer value
   * @returns TargetManufacturer instance
   * @throws {Error} If the value is invalid
   */
  static fromValue(value: string): TargetManufacturer {
    const parsed = TargetManufacturerSchema.safeParse(value);
    if (!parsed.success) {
      throw ErrorCatalog.createError('UNKNOWN_MANUFACTURER', { detail: `Unknown manufacturer value: ${value}` });
    }

    return new TargetManufacturer(parsed.data);
  }
}
