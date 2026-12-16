// SPDX-License-Identifier: MIT
import { X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

import { useEscapeKey } from '@/renderer/presentation/hooks/useEscapeKey';
import { useFocusTrap } from '@/renderer/presentation/hooks/useFocusTrap';

import { GeneralSettingsTab } from './settings/GeneralSettingsTab';
import { MqttSettingsTab } from './settings/MqttSettingsTab';
import { SettingsConnectionTab } from './settings/SettingsConnectionTab';
import { SettingsJsonTab } from './settings/SettingsJsonTab';
import { SettingsPrintingTab } from './settings/SettingsPrintingTab';
import { SettingsTargetTab } from './settings/SettingsTargetTab';
import { ShotTimingSettingsPanel } from './settings/ShotTimingSettingsPanel';
import { useGeneralSettingsTab } from './settings/useGeneralSettingsTab';
import { VistaSettingsPanel } from './settings/VistaSettingsPanel';

export type SettingsTab = 'general' | 'target' | 'connection' | 'mqtt' | 'printing' | 'vista' | 'json';

const tabs: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'target', label: 'Target' },
  { id: 'connection', label: 'Connection' },
  { id: 'mqtt', label: 'MQTT' },
  { id: 'printing', label: 'Printing' },
  { id: 'vista', label: 'Vista' },
  { id: 'json', label: 'JSON' },
];

function tabClassName(tab: SettingsTab, active: boolean): string {
  // The Vista tab has never had the hover and transition styles of the other tabs.
  if (tab === 'vista') {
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
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={tabClassName(tab.id, activeTab === tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div key={activeTab} className="min-h-0 overflow-y-auto overscroll-contain">
          {activeTab === 'printing' && <SettingsPrintingTab />}
          {activeTab === 'general' && <GeneralSettingsTab general={general} onClose={onClose} />}

          {activeTab === 'target' && <SettingsTargetTab />}

          {activeTab === 'connection' && (
            <>
              <SettingsConnectionTab />
              <ShotTimingSettingsPanel />
            </>
          )}

          {activeTab === 'mqtt' && <MqttSettingsTab />}
          {activeTab === 'vista' && <VistaSettingsPanel />}

          {activeTab === 'json' && <SettingsJsonTab />}
        </div>
      </div>
    </div>
  );
};
