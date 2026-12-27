// SPDX-License-Identifier: Apache-2.0
import { competitionModule } from '@/main/modules/competition/competition.module';
import { connectionModule } from '@/main/modules/connection/connection.module';
import { mqttModule } from '@/main/modules/mqtt/mqtt.module';
import { reportModule } from '@/main/modules/report/report.module';
import { sessionModule } from '@/main/modules/session/session.module';
import { settingsModule } from '@/main/modules/settings/settings.module';
import { targetModule } from '@/main/modules/target/target.module';
import { timedTargetModule } from '@/main/modules/timed-target/timedTarget.module';
import { vistaModule } from '@/main/modules/vista/vista.module';
import type { ModuleDefinition } from '@/main/shared-infra/module/ModuleDefinition';

/** Registration order is explicit because modules install handlers consumed by later modules. */
export const laneModules = [
  targetModule,
  sessionModule,
  timedTargetModule,
  connectionModule,
  settingsModule,
  competitionModule,
  reportModule,
  mqttModule,
  vistaModule,
] satisfies readonly ModuleDefinition[];
