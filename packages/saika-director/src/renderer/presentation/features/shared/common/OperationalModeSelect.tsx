import { OPERATIONAL_MODES, type OperationalMode } from '@/shared/ipc/contracts/operationalSettings.schema';

const labels: Record<OperationalMode, string> = { DISABLED: 'Disabled', ADVISORY: 'Advisory', REQUIRED: 'Required' };
export const advisoryFirstModes = [...OPERATIONAL_MODES.slice(1), OPERATIONAL_MODES[0]];

interface Props {
  value: OperationalMode;
  onChange: (mode: OperationalMode) => void;
  modes?: readonly OperationalMode[];
  className: string;
  disabled?: boolean;
  'aria-label'?: string;
}

export function OperationalModeSelect({ value, onChange, modes = OPERATIONAL_MODES, ...props }: Props) {
  return (
    <select
      {...props}
      value={value}
      onChange={(event) => {
        const selected = modes.find((mode) => mode === event.currentTarget.value);
        if (selected) onChange(selected);
      }}
    >
      {modes.map((mode) => (
        <option key={mode} value={mode}>
          {labels[mode]}
        </option>
      ))}
    </select>
  );
}
