// SPDX-License-Identifier: Apache-2.0
import { contextBridge } from 'electron';

import { PRINT_WINDOW_ARGUMENT } from '@/shared/ipc/contracts/report.contract';

import { buildPreloadAPI, buildPrintPreloadAPI } from './buildPreloadAPI';

/**
 * Preload script
 *
 * Exposes the type-safe ElectronAPI to the Renderer Process
 * using contract-generated bridges.
 */
const electronAPI = process.argv.includes(PRINT_WINDOW_ARGUMENT) ? buildPrintPreloadAPI() : buildPreloadAPI();

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
