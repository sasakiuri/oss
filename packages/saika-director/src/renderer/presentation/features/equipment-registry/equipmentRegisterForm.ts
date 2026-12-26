// SPDX-License-Identifier: Apache-2.0
import type { EquipmentDetails } from '@/shared/ipc/contracts';

export const blankEquipment: EquipmentDetails = {
  athleteIdentityId: '',
  category: 'RIFLE',
  description: '',
  manufacturer: null,
  serialNumber: null,
  calibre: null,
  sealNumber: null,
  cardReference: null,
  externalRegistrationReference: null,
  manufacturedOn: null,
  validUntil: null,
  retired: false,
};

/** The text details of equipment with their labels; only the description is required. */
export const equipmentTextFields = [
  ['description', 'Equipment description'],
  ['manufacturer', 'Manufacturer'],
  ['serialNumber', 'Serial number'],
  ['calibre', 'Calibre'],
  ['sealNumber', 'Seal number'],
  ['cardReference', 'Equipment card reference'],
  ['externalRegistrationReference', 'External ISSF registration reference'],
] as const;

export const equipmentSelectClass = 'rounded border border-vscode-border bg-vscode-input p-2 text-sm';

export type InspectionOutcome = 'PASSED' | 'FAILED' | 'INCOMPLETE';

/** Today's date at the venue, as a `date` input value. */
export function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
