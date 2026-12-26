// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from 'react';

import { useMqttStore } from '@/renderer/presentation/stores/mqttStore';
import { mqttService } from '@/renderer/services/mqttService';
import { errorMessage } from '@/shared/errors/errorMessage';

/**
 * The broker settings form and the MQTT connection: loads the saved settings on mount and saves, connects and
 * disconnects with one busy flag. It shows the status the Lane follows; its own message (a failed command or read, or
 * none while a command runs) shows until the status changes again, which brings main's error.
 */
export function useMqttSettings() {
  const status = useMqttStore((store) => store.status);
  const statusError = useMqttStore((store) => store.error);
  const revision = useMqttStore((store) => store.revision);
  const applyStatus = useMqttStore((store) => store.applyStatus);

  const [enabled, setEnabled] = useState(false);
  const [brokerUrl, setBrokerUrl] = useState('');
  const [laneAlias, setLaneAlias] = useState('');
  const [autoConnect, setAutoConnect] = useState(false);
  const [laneId, setLaneId] = useState('');
  const [isLoading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string | null; revision: number } | null>(null);

  /** Shows `text` (null shows no error) until the status changes. */
  const showMessage = useCallback((text: string | null) => {
    setMessage({ text, revision: useMqttStore.getState().revision });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void mqttService.getMqttSettings().then(
      (loadedSettings) => {
        if (cancelled) return;
        setEnabled(loadedSettings.enabled);
        setBrokerUrl(loadedSettings.brokerUrl);
        setLaneAlias(loadedSettings.laneAlias);
        setAutoConnect(loadedSettings.autoConnect);
        setLaneId(loadedSettings.laneId);
        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        // Shown together with the enabled form, as one update.
        showMessage(errorMessage(err));
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [showMessage]);

  const save = useCallback(async () => {
    try {
      setLoading(true);
      showMessage(null);
      const newSettings = {
        enabled,
        brokerUrl,
        laneAlias,
        autoConnect,
        laneId,
      };
      await mqttService.saveMqttSettings(newSettings);
    } catch (err) {
      showMessage(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [enabled, brokerUrl, laneAlias, autoConnect, laneId, showMessage]);

  const connect = useCallback(async () => {
    try {
      setLoading(true);
      applyStatus({ status: 'connecting' });
      await mqttService.connectMqtt({
        brokerUrl,
        laneAlias: laneAlias || undefined,
        autoConnect,
      });
      applyStatus({ status: 'connected' });
    } catch (err) {
      applyStatus({ status: 'disconnected' });
      showMessage(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [brokerUrl, laneAlias, autoConnect, applyStatus, showMessage]);

  const disconnect = useCallback(async () => {
    try {
      setLoading(true);
      showMessage(null);
      await mqttService.disconnectMqtt();
      applyStatus({ status: 'disconnected' });
    } catch (err) {
      showMessage(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [applyStatus, showMessage]);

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
    error: message?.revision === revision ? message.text : statusError,
    isLoading,
    save,
    connect,
    disconnect,
  };
}
