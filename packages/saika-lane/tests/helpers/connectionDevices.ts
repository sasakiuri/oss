// SPDX-License-Identifier: Apache-2.0
import type { TargetDeviceDto } from '@/shared/ipc/contracts';

export const kohto: TargetDeviceDto = {
  id: 'MT201',
  manufacturer: 'KOHTO',
  displayName: 'MT201',
  baudRate: 9600,
};
export const pistol: TargetDeviceDto = {
  ...kohto,
  baudRate: 115200,
  id: 'BPT216',
  displayName: 'BPT-216',
};
export const redDot: TargetDeviceDto = {
  ...kohto,
  id: 'DISAG_KT_RDT_ZIE_1_RIFLE',
  manufacturer: 'DISAG',
  displayName: 'RedDot',
};
export const listed = (...devices: TargetDeviceDto[]) => ({ success: true as const, data: { devices } });
