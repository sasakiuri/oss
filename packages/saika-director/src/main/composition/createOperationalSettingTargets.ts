// SPDX-License-Identifier: MIT
import {
  booleanOperationalSetting,
  type DirectorOperationalSettingId,
  type OperationalSettingTarget,
} from '@/main/modules/operational-profiles';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type { OperatorServices } from './createOperatorServices';
import type { PublicationServices } from './createPublicationServices';

type Dependencies = Pick<ServiceRegistry, 'appConfigService'> &
  Pick<OperatorServices, 'operatorAccessStore' | 'operatorAccessService'> &
  Pick<PublicationServices, 'backupCaptureReadinessService' | 'relayReadinessService' | 'estInspectionStartService'>;

type PublicationRequirement =
  | 'requireObservationReviews'
  | 'requireEquipmentChecksComplete'
  | 'requireProtestCasesComplete'
  | 'requireIncidentReports'
  | 'requireFinalRecoveriesComplete';

/** The result publication requirements an operational profile can switch: label and config key. */
const publicationRequirements = {
  'publication-observations': [
    'Reviewed unscored shots and firing-window evidence before official publication',
    'requireObservationReviews',
  ],
  'publication-equipment': [
    'Completed equipment checks and adjudications before official publication',
    'requireEquipmentChecksComplete',
  ],
  'publication-protests': ['Completed protest cases before official publication', 'requireProtestCasesComplete'],
  'publication-incidents': ['Incident reports before official publication', 'requireIncidentReports'],
  'publication-recoveries': [
    'Completed final recoveries before official publication',
    'requireFinalRecoveriesComplete',
  ],
} as const satisfies Partial<Record<DirectorOperationalSettingId, readonly [string, PublicationRequirement]>>;

/**
 * The operational settings that live outside the MQTT module, in preview order. The MQTT module adds its own
 * timing, clock and timed target policies after them.
 */
export function createOperationalSettingTargets({
  appConfigService,
  operatorAccessStore,
  operatorAccessService,
  backupCaptureReadinessService: backupCaptureReadiness,
  relayReadinessService: relayReadiness,
  estInspectionStartService: estInspection,
}: Dependencies): readonly OperationalSettingTarget[] {
  const publication = (id: keyof typeof publicationRequirements) => {
    const [label, key] = publicationRequirements[id];
    return booleanOperationalSetting({
      id,
      label,
      read: () => appConfigService.get(`resultPublication.${key}`),
      write: (required) => appConfigService.set(`resultPublication.${key}`, required),
    });
  };
  return [
    {
      id: 'backup-capture' satisfies DirectorOperationalSettingId,
      label: 'Independent backup capture availability',
      scope: 'COMPETITION',
      read: (competitionId) => {
        const current = backupCaptureReadiness.get(competitionId);
        return { mode: current.settings.mode, context: current.revision };
      },
      write: (competitionId, mode) => {
        const current = backupCaptureReadiness.get(competitionId);
        backupCaptureReadiness.save({ ...current.settings, mode, expectedRevision: current.revision });
      },
    },
    publication('publication-observations'),
    publication('publication-equipment'),
    publication('publication-protests'),
    booleanOperationalSetting({
      id: 'operator-access' satisfies DirectorOperationalSettingId,
      label: 'Operator authentication',
      read: () => operatorAccessStore.enabled(),
      write: (required) => operatorAccessService.setEnabledForCurrentActor(required),
    }),
    publication('publication-incidents'),
    publication('publication-recoveries'),
    {
      id: 'relay' satisfies DirectorOperationalSettingId,
      label: 'Relay readiness',
      scope: 'COMPETITION',
      read: (competitionId) => {
        const value = relayReadiness.getStartSettings(competitionId);
        return { mode: value.mode, context: JSON.stringify(value) };
      },
      write: (competitionId, mode) => {
        relayReadiness.setStartSettings({ ...relayReadiness.getStartSettings(competitionId), mode });
      },
    },
    {
      id: 'inspection' satisfies DirectorOperationalSettingId,
      label: 'EST inspection',
      scope: 'COMPETITION',
      read: (competitionId) => {
        const value = estInspection.getSettings(competitionId);
        return { mode: value.mode, context: JSON.stringify(value) };
      },
      write: (competitionId, mode) => {
        estInspection.saveSettings({ ...estInspection.getSettings(competitionId), mode });
      },
    },
  ];
}
