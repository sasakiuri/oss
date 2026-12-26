// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';

/** One entry of a screen's tab table: `visible` hides the tab, `render` draws its panel. */
export interface SectionTab<Id extends string, Context> {
  id: Id;
  label: string;
  visible?: (context: Context) => boolean;
  render: (context: Context) => ReactNode;
}

/** The tabs of a tab table that are shown for this context. */
export function visibleSectionTabs<Id extends string, Context>(
  tabs: readonly SectionTab<Id, Context>[],
  context: Context,
): SectionTab<Id, Context>[] {
  return tabs.filter((tab) => tab.visible?.(context) ?? true);
}

interface SectionTabsProps<T extends string> {
  label: string;
  tabs: readonly { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  prefix: string;
}

export function SectionTabs<T extends string>({ label, tabs, value, onChange, prefix }: SectionTabsProps<T>) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-x-1 border-b border-vscode-border">
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          id={`${prefix}-${tab.id}-tab`}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          aria-controls={value === tab.id ? `${prefix}-${tab.id}-panel` : undefined}
          tabIndex={value === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            const next =
              event.key === 'ArrowRight'
                ? (index + 1) % tabs.length
                : event.key === 'ArrowLeft'
                  ? (index - 1 + tabs.length) % tabs.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? tabs.length - 1
                      : null;
            if (next === null) return;
            event.preventDefault();
            onChange(tabs[next]!.id);
            document.getElementById(`${prefix}-${tabs[next]!.id}-tab`)?.focus();
          }}
          className={`min-h-10 border-b-2 px-3 py-2 text-[13px] font-medium ${
            value === tab.id
              ? 'border-vscode-primary text-vscode-text'
              : 'border-transparent text-vscode-text-muted hover:bg-vscode-hover hover:text-vscode-text'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** The panel of one tab; its ids match the tab that `SectionTabs` renders with the same prefix. */
export function SectionTabPanel({
  prefix,
  id,
  className,
  hidden,
  children,
}: {
  prefix: string;
  id: string;
  className?: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={`${prefix}-${id}-panel`}
      role="tabpanel"
      aria-labelledby={`${prefix}-${id}-tab`}
      tabIndex={0}
      className={className}
      hidden={hidden}
    >
      {children}
    </div>
  );
}
