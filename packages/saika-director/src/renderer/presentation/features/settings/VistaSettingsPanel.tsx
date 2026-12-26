// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Button } from '../shared/common/Button';
import { useVistaAccessKey, useVistaSettings } from './useVistaSettings';

export function VistaSettingsPanel() {
  const accessKey = useVistaAccessKey();
  return <VistaSettings key={accessKey} />;
}

function VistaSettings() {
  const { settings, setSettings, busy, error, save } = useVistaSettings();
  const [reveal, setReveal] = useState(false);
  return (
    <section aria-label="Saika Vista" className="mt-6 space-y-3 border-t border-vscode-border py-4">
      <h3 className="text-sm font-semibold">Saika Vista spectator displays</h3>
      <p className="text-xs text-vscode-text-muted">
        Enable encrypted, read-only access to this Director on the venue network. Enter the pairing secret on the Vista
        operator PC, then select the competition to display.
      </p>
      {error && (
        <p role="alert" className="text-xs text-vscode-error">
          {error}
        </p>
      )}
      {settings && (
        <fieldset disabled={busy} className="space-y-3 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })}
            />
            Enable Vista sharing
          </label>
          <label className="flex items-center gap-2">
            Network port
            <input
              aria-label="Vista network port"
              className="rounded border border-vscode-border bg-vscode-bg p-2"
              type="number"
              min={1}
              max={65535}
              value={settings.port}
              onChange={(event) => setSettings({ ...settings, port: Number(event.target.value) })}
            />
          </label>
          <Button
            onClick={() => void save()}
            disabled={busy || !Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535}
          >
            {busy ? 'Applying…' : 'Apply Vista settings'}
          </Button>
          <p role="status">{settings.running ? 'Sharing enabled' : 'Sharing stopped'}</p>
          {settings.error && <p role="alert">{settings.error}</p>}
          {settings.endpoints.map((endpoint) => (
            <p key={endpoint} className="break-all font-mono">
              {endpoint}
            </p>
          ))}
          <p className="break-all">Source ID: {settings.sourceId}</p>
          <label className="block">
            Pairing secret
            <input
              aria-label="Vista pairing secret"
              readOnly
              type={reveal ? 'text' : 'password'}
              value={settings.pairingSecret}
              className="mt-1 block w-full rounded border border-vscode-border bg-vscode-bg p-2 font-mono"
            />
          </label>
          <button className="underline" type="button" onClick={() => setReveal(!reveal)}>
            {reveal ? 'Hide pairing secret' : 'Show pairing secret'}
          </button>
        </fieldset>
      )}
    </section>
  );
}
