// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';

import { useMqttStore } from '@/renderer/presentation/stores/mqttStore';
import { subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { mqttService } from '@/renderer/services/mqttService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { MqttStatus } from '@/shared/ipc/contracts';

/**
 * The broker settings form and the MQTT connection: loads the saved settings and status on mount, follows
 * status events, and saves, connects and disconnects with the shared loading flag and error.
 */
export function useMqttSettings() {
  const { status, error, isLoading, setStatus, setError, setLoading } = useMqttStore();

  const [enabled, setEnabled] = useState(false);
  const [brokerUrl, setBrokerUrl] = useState('');
  const [laneAlias, setLaneAlias] = useState('');
  const [autoConnect, setAutoConnect] = useState(false);
  const [laneId, setLaneId] = useState('');

  // Loads the settings and the status; a status event newer than the read wins over the read's status.
  useEffect(() => {
    const applyStatus = (next: Pick<MqttStatus, 'status' | 'error'>) => {
      setStatus(next.status);
      setError(next.error ?? null);
    };
    setLoading(true);
    return subscribeThenQuery(
      window.electronAPI.on.mqttStatusChanged,
      () => Promise.all([mqttService.getMqttSettings(), mqttService.getMqttStatus()]),
      {
        onEvent: applyStatus,
        onReply: ([loadedSettings, mqttStatus], superseded) => {
          setEnabled(loadedSettings.enabled);
          setBrokerUrl(loadedSettings.brokerUrl);
          setLaneAlias(loadedSettings.laneAlias);
          setAutoConnect(loadedSettings.autoConnect);
          setLaneId(loadedSettings.laneId);
          if (!superseded) applyStatus(mqttStatus);
          setLoading(false);
        },
        onError: (err) => {
          setError(errorMessage(err));
          setLoading(false);
        },
      },
    );
  }, [setStatus, setError, setLoading]);

  const save = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const newSettings = {
        enabled,
        brokerUrl,
        laneAlias,
        autoConnect,
        laneId,
      };
      await mqttService.saveMqttSettings(newSettings);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [enabled, brokerUrl, laneAlias, autoConnect, laneId, setError, setLoading]);

  const connect = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      setStatus('connecting');
      await mqttService.connectMqtt({
        brokerUrl,
        laneAlias: laneAlias || undefined,
        autoConnect,
      });
      setStatus('connected');
    } catch (err) {
      setStatus('disconnected');
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [brokerUrl, laneAlias, autoConnect, setStatus, setError, setLoading]);

  const disconnect = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      await mqttService.disconnectMqtt();
      setStatus('disconnected');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [setStatus, setError, setLoading]);

  return {
    enabled,
    setEnabled,
    brokerUrl,
    setBrokerUrl,
    laneAlias,
    setLaneAlias,
    autoConnect,
    setAutoConnect,
    laneId,
    status,
    error,
    isLoading,
    save,
    connect,
    disconnect,
  };
}
