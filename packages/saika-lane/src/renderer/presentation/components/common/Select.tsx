// SPDX-License-Identifier: Apache-2.0
import React from 'react';

/**
 * Option type for Select component
 */
export interface SelectOption {
  /**
   * Display label for the option
   */
  label: string;
  /**
   * Value for the option
   */
  value: string;
}

/**
 * Select component props
 */
export interface SelectProps {
  /**
   * Current selected value
   */
  value: string;
  /**
   * Change handler called when selection changes
   */
  onChange: (value: string) => void;
  /**
   * Available options
   */
  options: SelectOption[];
  /**
   * Optional label displayed above the select
   */
  label?: string;
  /**
   * Additional CSS classes for the select container
   */
  className?: string;
  /**
   * Whether the select is disabled
   */
  disabled?: boolean;
  /**
   * Optional placeholder text
   */
  placeholder?: string;
}

/**
 * Select component with label and options support
 *
 * Provides a styled select dropdown with optional label and full keyboard accessibility.
 *
 * @param props - Select component props
 * @returns Select component
 */
export const Select: React.FC<SelectProps> = ({
  value,
  onChange,
  options,
  label,
  className = '',
  disabled = false,
  placeholder,
}) => {
  const handleChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    onChange(event.target.value);
  };

  const selectId = React.useId();
  const occurrences = new Map<string, number>();

  return (
    <div className={`flex flex-col gap-2 ${className}`.trim()}>
      {label && (
        <label htmlFor={selectId} className="text-sm font-medium text-vscode-text">
          {label}
        </label>
      )}
      <select
        id={selectId}
        value={value}
        onChange={handleChange}
        disabled={disabled}
        className="cursor-pointer rounded border border-vscode-border bg-vscode-bg-light px-3 py-2 text-vscode-text focus:border-transparent focus:outline-none focus:ring-2 focus:ring-vscode-primary disabled:cursor-not-allowed disabled:opacity-50"
        aria-label={label || 'Select option'}
      >
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((option) => {
          // Values can repeat. Count within each value so unrelated insertions keep the same keys.
          const occurrence = occurrences.get(option.value) ?? 0;
          occurrences.set(option.value, occurrence + 1);
          return (
            <option key={`${occurrence}:${option.value}`} value={option.value}>
              {option.label}
            </option>
          );
        })}
      </select>
    </div>
  );
};
