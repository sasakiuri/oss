// SPDX-License-Identifier: Apache-2.0
import { X } from 'lucide-react';
import React, { useEffect, useRef, useState, type ComponentType } from 'react';

import { useEscapeKey } from '@/renderer/presentation/hooks/useEscapeKey';
import { useFocusTrap } from '@/renderer/presentation/hooks/useFocusTrap';

import { GeneralSettingsTab } from './settings/GeneralSettingsTab';
import { MqttSettingsTab } from './settings/MqttSettingsTab';
import { SettingsConnectionTab } from './settings/SettingsConnectionTab';
import { SettingsJsonTab } from './settings/SettingsJsonTab';
import { SettingsPrintingTab } from './settings/SettingsPrintingTab';
import { SettingsTargetTab } from './settings/SettingsTargetTab';
import { ShotTimingSettingsPanel } from './settings/ShotTimingSettingsPanel';
import { useGeneralSettingsTab, type GeneralSettingsForm } from './settings/useGeneralSettingsTab';
import { VistaSettingsPanel } from './settings/VistaSettingsPanel';

/** What the dialog passes to every tab panel. */
interface SettingsTabPanelProps {
  /** The General form; the dialog keeps it so that its draft and errors survive tab switches. */
  readonly general: GeneralSettingsForm;
  readonly onClose: () => void;
}

interface SettingsTabDefinition {
  readonly id: string;
  readonly label: string;
  readonly Panel: ComponentType<SettingsTabPanelProps>;
  /** Leaves out the hover and transition styles of the other tabs. */
  readonly plainStyle?: boolean;
}

/** The Connection tab shows the target connection and the shot timing settings. */
function ConnectionSettingsTab() {
  return (
    <>
      <SettingsConnectionTab />
      <ShotTimingSettingsPanel />
    </>
  );
}

/** The tabs in their order. */
const SETTINGS_TABS = [
  { id: 'general', label: 'General', Panel: GeneralSettingsTab },
  { id: 'target', label: 'Target', Panel: SettingsTargetTab },
  { id: 'connection', label: 'Connection', Panel: ConnectionSettingsTab },
  { id: 'mqtt', label: 'MQTT', Panel: MqttSettingsTab },
  { id: 'printing', label: 'Printing', Panel: SettingsPrintingTab },
  // The Vista tab has never had the hover and transition styles of the other tabs.
  { id: 'vista', label: 'Vista', Panel: VistaSettingsPanel, plainStyle: true },
  { id: 'json', label: 'JSON', Panel: SettingsJsonTab },
] as const satisfies readonly SettingsTabDefinition[];

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];

function tabClassName({ plainStyle = false }: SettingsTabDefinition, active: boolean): string {
  if (plainStyle) {
    return `px-4 py-2 text-sm font-medium ${active ? 'border-b-2 border-blue-400 text-blue-400' : 'text-zinc-400'}`;
  }
  return `px-4 py-2 text-sm font-medium transition-colors ${
    active ? 'border-b-2 border-blue-400 text-blue-400' : 'text-zinc-400 hover:text-zinc-200'
  }`;
}

/**
 * SettingsModal component props
 */
export interface SettingsModalProps {
  /** Whether the modal is open */
  isOpen: boolean;
  /** Close callback */
  onClose: () => void;
  /** Initial tab to display */
  initialTab?: SettingsTab;
  /** Optional CSS class name */
  className?: string;
}

/**
 * SettingsModal component. Closes on Escape and keeps focus inside while open, wherever it is shown.
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'general',
  className = '',
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  useEscapeKey(isOpen, onClose);
  useFocusTrap(isOpen, panelRef);
  const general = useGeneralSettingsTab(isOpen);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // Reset active tab only when modal opens or initialTab changes
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const ActivePanel = SETTINGS_TABS.find((tab) => tab.id === activeTab)?.Panel;

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-60 p-4 ${className}`.trim()}
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="flex max-h-full w-[500px] max-w-full flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800 shadow-xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-700 bg-zinc-900 px-4 py-3">
          <h2 id="settings-title" className="text-lg font-semibold text-zinc-100">
            Settings
          </h2>
          <button onClick={onClose} className="text-zinc-400 transition-colors hover:text-zinc-100" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* Tab bar */}
        <div className="flex shrink-0 overflow-x-auto border-b border-zinc-700">
          {SETTINGS_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={tabClassName(tab, activeTab === tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div key={activeTab} className="min-h-0 overflow-y-auto overscroll-contain">
          {ActivePanel && <ActivePanel general={general} onClose={onClose} />}
        </div>
      </div>
    </div>
  );
};
