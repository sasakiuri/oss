// SPDX-License-Identifier: MIT
import { createServiceMethod } from './createServiceMethod';

export const sessionService = {
  switchMode: createServiceMethod((api) => api.session.switchMode),
  getSessionScore: createServiceMethod((api) => api.session.getSessionScore),
  getShotHistory: createServiceMethod((api) => api.session.getShotHistory),
};
