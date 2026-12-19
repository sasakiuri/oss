import { OPERATIONAL_MODES } from '@/shared/ipc/contracts/operationalSettings.schema';
import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { operationalTemplatesService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  OperationalProfileMode,
  OperationalProfilePreviewDto,
  OperationalTemplateDto,
} from '@/shared/ipc/contracts';

/**
 * Owns the saved operational templates of this Director: the list, the selected template with its name and
 * description draft, and the commands that save, replace, remove and reload templates. A template is compatible when
 * every mode it holds is supported by the previewed `settings`. Nothing changes once the panel unmounted.
 */
export function useOperationalTemplates(
  modes: Record<string, OperationalProfileMode>,
  settings: OperationalProfilePreviewDto['changes'] | null,
  disabled: boolean,
) {
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // The templates of this Director: one visit while the panel is mounted.
  const query = useScopedQuery<OperationalTemplateDto[]>('templates', {
    fetch: async () => unwrap(await operationalTemplatesService.list({})),
    setError,
  });
  const templates = query.data;
  const setTemplates = query.set;
  const { visit } = query;

  const selected = templates?.find((template) => template.id === selectedId);
  const compatible =
    !!settings &&
    !!selected &&
    Object.entries(selected.modes).every(([id, mode]) => {
      const setting = settings.find((item) => item.id === id);
      return !!setting && (setting.supportedModes ?? OPERATIONAL_MODES).includes(mode);
    });
  const canSave = !!templates && !!settings && name.trim().length > 0 && Object.keys(modes).length > 0;
  const select = (id: string) => {
    const template = templates?.find((item) => item.id === id);
    setSelectedId(id);
    setName(template?.name ?? '');
    setDescription(template?.description ?? '');
    setError(null);
    setMessage(null);
  };
  const save = async (replace: boolean) => {
    if (busy || disabled || !canSave || (replace && !selected)) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await operationalTemplatesService.save({
        name,
        description,
        modes,
        ...(replace && selected ? { id: selected.id, expectedRevision: selected.revision } : { expectedRevision: 0 }),
      });
      if (!visit.active) return;
      const saved = unwrap(response);
      setTemplates((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]);
      setSelectedId(saved.id);
      setName(saved.name);
      setDescription(saved.description);
      setMessage('Template saved.');
    } catch (caught) {
      if (visit.active) setError(errorMessage(caught));
    } finally {
      if (visit.active) setBusy(false);
    }
  };
  const remove = async () => {
    if (busy || disabled || !selected) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await operationalTemplatesService.remove({
        id: selected.id,
        expectedRevision: selected.revision,
      });
      if (!visit.active) return;
      unwrap(response, 'Unable to remove template');
      setTemplates((current) => (current ?? []).filter((item) => item.id !== selected.id));
      select('');
      setMessage('Template removed.');
    } catch (caught) {
      if (visit.active) setError(errorMessage(caught));
    } finally {
      if (visit.active) setBusy(false);
    }
  };
  /** Forgets the listed templates and the selection and reads the templates again. */
  const reload = () => {
    setTemplates(null);
    select('');
    void query.reload();
  };

  return {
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
    dismissMessage: () => setMessage(null),
    select,
    save,
    remove,
    reload,
  };
}
