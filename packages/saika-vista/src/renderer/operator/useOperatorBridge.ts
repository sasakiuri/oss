// SPDX-License-Identifier: Apache-2.0
import type { VistaNode } from '@sasakiuri/saika-protocol/Vista';
import { useState } from 'react';

import type { AppState } from '../../shared/model';
import { useBridgeRefresh } from '../useBridgeRefresh';

import type { Run } from './types';

/** The operator owns one refresh subscription and one discovery result across tabs. */
export function useOperatorBridge() {
  const [state, setState] = useState<AppState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discovered, setDiscovered] = useState<VistaNode[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryComplete, setDiscoveryComplete] = useState(false);

  const refresh = useBridgeRefresh(
    () => window.vista.getState(),
    3000,
    setState,
    (cause, latest) => {
      if (latest) setError(cause instanceof Error ? cause.message : 'Unable to load Vista state.');
    },
  );
  const run: Run = async (command) => {
    setBusy(true);
    setError('');
    try {
      await window.vista.command(command);
      await refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The action could not be completed.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const discover = async () => {
    setDiscovering(true);
    setDiscoveryComplete(false);
    try {
      setDiscovered(await window.vista.discover());
      setDiscoveryComplete(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Discovery failed. Enter the endpoint manually.');
    } finally {
      setDiscovering(false);
    }
  };
  const discovery = { discovered, discover, discovering, discoveryComplete };
  return { state, busy, run, error, dismissError: () => setError(''), discovery };
}
