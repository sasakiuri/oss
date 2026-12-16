import type { OperationalProfileMode, OperationalProfilePreviewDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

import { useOperationalTemplates } from './useOperationalTemplates';

export function OperationalTemplatePanel({
  modes,
  settings,
  onChoose,
  disabled,
}: {
  modes: Record<string, OperationalProfileMode>;
  settings: OperationalProfilePreviewDto['changes'] | null;
  onChoose: (modes: Record<string, OperationalProfileMode>) => void;
  disabled: boolean;
}) {
  const {
    templates,
    selectedId,
    selected,
    compatible,
    canSave,
    name,
    setName,
    description,
    setDescription,
    busy,
    error,
    message,
    dismissMessage,
    select,
    save,
    remove,
    reload,
  } = useOperationalTemplates(modes, settings, disabled);

  return (
    <section aria-label="Saved operational templates" className="space-y-2">
      <h3 className="text-sm font-semibold">Saved templates</h3>
      <p className="text-xs text-vscode-text-muted">
        Save the settings you have selected for reuse in other competitions. Loading adds them to the current draft;
        review the changes before applying. Templates are stored on this Director and contain modes only.
      </p>
      {error && (
        <p role="alert" className="text-xs text-vscode-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-xs">
          {message}
        </p>
      )}
      <fieldset disabled={disabled || busy} className="space-y-2">
        <label className="block text-xs">
          Saved operational template
          <select
            value={selectedId}
            onChange={(event) => select(event.target.value)}
            className="ml-2 border border-vscode-border bg-vscode-input p-1"
          >
            <option value="">New template</option>
            {templates?.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={!compatible}
            onClick={() => {
              if (selected && compatible) {
                onChoose({ ...selected.modes });
                dismissMessage();
              }
            }}
          >
            Add template to proposed settings
          </Button>
          <Button size="sm" variant="secondary" onClick={reload}>
            Reload templates
          </Button>
          <Button size="sm" variant="danger" disabled={!selected} onClick={() => void remove()}>
            Remove template
          </Button>
        </div>
        {selected && settings && !compatible && (
          <p className="text-xs">This template contains settings or modes unavailable in this Director.</p>
        )}
        <label className="block text-xs">
          Template name
          <input
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            className="ml-2 border border-vscode-border bg-vscode-input p-1"
          />
        </label>
        <label className="block text-xs">
          Template description
          <input
            value={description}
            maxLength={500}
            onChange={(event) => setDescription(event.target.value)}
            className="ml-2 border border-vscode-border bg-vscode-input p-1"
          />
        </label>
        <p className="text-xs text-vscode-text-muted">{Object.keys(modes).length} selected settings will be saved.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!canSave} onClick={() => void save(false)}>
            Save as new template
          </Button>
          <Button size="sm" variant="secondary" disabled={!canSave || !selected} onClick={() => void save(true)}>
            Replace template with proposed settings
          </Button>
        </div>
      </fieldset>
    </section>
  );
}
