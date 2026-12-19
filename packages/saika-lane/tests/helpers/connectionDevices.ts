// SPDX-License-Identifier: MIT
import type { TargetDeviceDto } from '@/shared/ipc/contracts';

export const kohto: TargetDeviceDto = {
  id: 'MT201',
  manufacturer: 'KOHTO',
  displayName: 'MT201',
  baudRate: 9600,
  supportedDisciplines: ['BEAM_RIFLE_10M'],
};
export const pistol: TargetDeviceDto = {
  ...kohto,
  baudRate: 115200,
  id: 'BPT216',
  displayName: 'BPT-216',
  supportedDisciplines: ['BEAM_PISTOL_10M'],
};
export const redDot: TargetDeviceDto = {
  ...kohto,
  id: 'DISAG_KT_RDT_ZIE_1_RIFLE',
  manufacturer: 'DISAG',
  displayName: 'RedDot',
};
export const listed = (...devices: TargetDeviceDto[]) => ({ success: true as const, data: { devices } });
