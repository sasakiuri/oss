// SPDX-License-Identifier: Apache-2.0
import { contextBridge } from 'electron';

import { PRINT_WINDOW_ARGUMENT } from '@/shared/ipc/contracts/report.contract';
import { OPERATOR_ARGUMENT } from '@/shared/ipc/contracts/window.contract';

import { buildPreloadAPI, buildPrintPreloadAPI } from './buildPreloadAPI';

// A missing print argument must never grant operator access. Main independently checks each IPC sender.
const roles = process.argv.filter((arg) => arg === OPERATOR_ARGUMENT || arg === PRINT_WINDOW_ARGUMENT);
const [role] = roles;
if (!role || roles.length !== 1) throw new Error('Missing or ambiguous window role');
const electronAPI = role === OPERATOR_ARGUMENT ? buildPreloadAPI() : buildPrintPreloadAPI();

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
