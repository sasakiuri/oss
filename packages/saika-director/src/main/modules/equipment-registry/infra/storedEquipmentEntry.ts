// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import type { EquipmentRegistryEntry } from '@/shared/ipc/contracts';

/**
 * The stored form of an equipment registry entry (`equipment_registry_entries.payload_json`). Parsing fixes the key
 * order of the written JSON, so this schema, not the IPC contract, defines the stored bytes.
 */
const uuid = z.string().uuid();
const text = z.string().trim().min(1).max(1000);
const optionalText = text.nullable();
const date = z.iso.date();
const details = z.object({
  athleteIdentityId: uuid,
  category: z.enum(['RIFLE', 'PISTOL', 'JACKET', 'TROUSERS', 'SHOES', 'CYLINDER', 'OTHER']),
  description: text,
  manufacturer: optionalText,
  serialNumber: optionalText,
  calibre: optionalText,
  sealNumber: optionalText,
  cardReference: optionalText,
  externalRegistrationReference: optionalText,
  manufacturedOn: date.nullable(),
  validUntil: date.nullable(),
  retired: z.boolean(),
});
const base = z.object({
  id: uuid,
  championshipId: uuid,
  officialName: text,
  statement: text,
  recordedAt: z.iso.datetime(),
});
export const storedEquipmentEntrySchema = z.discriminatedUnion('kind', [
  base.extend({ kind: z.literal('EQUIPMENT'), equipmentId: uuid, athleteName: text, details }),
  base.extend({ kind: z.literal('CALIBRATION'), testingDate: date, instrument: text, reference: text }),
  base.extend({
    kind: z.literal('INSPECTION'),
    equipmentId: uuid,
    equipmentRecordId: uuid,
    testingDate: date,
    outcome: z.enum(['PASSED', 'FAILED', 'INCOMPLETE']),
    testedItems: text,
    calibrationIds: z.array(uuid).max(50),
  }),
  base.extend({ kind: z.literal('WITHDRAWAL'), withdrawsId: uuid }),
]);
type StoredEquipmentEntry = z.output<typeof storedEquipmentEntrySchema>;

// The entry and its stored form convert both ways; an IPC change that would change the stored form fails here.
export const toStoredEquipmentEntry = (entry: EquipmentRegistryEntry): z.input<typeof storedEquipmentEntrySchema> =>
  entry;
export const fromStoredEquipmentEntry = (stored: StoredEquipmentEntry): EquipmentRegistryEntry => stored;
