import { useEffect, useRef, useState } from 'react';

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
  const [templates, setTemplates] = useState<OperationalTemplateDto[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    void operationalTemplatesService
      .list({})
      .then((response) => {
        if (disposed) return;
        setTemplates(unwrap(response));
      })
      .catch((caught: unknown) => {
        if (!disposed) setError(errorMessage(caught));
      });
    return () => {
      disposed = true;
    };
  }, [refresh]);

  const selected = templates?.find((template) => template.id === selectedId);
  const compatible =
    !!settings &&
    !!selected &&
    Object.entries(selected.modes).every(([id, mode]) => {
      const setting = settings.find((item) => item.id === id);
      return !!setting && (setting.supportedModes ?? ['DISABLED', 'ADVISORY', 'REQUIRED']).includes(mode);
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
      if (!mounted.current) return;
      const saved = unwrap(response);
      setTemplates((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]);
      setSelectedId(saved.id);
      setName(saved.name);
      setDescription(saved.description);
      setMessage('Template saved.');
    } catch (caught) {
      if (mounted.current) setError(errorMessage(caught));
    } finally {
      if (mounted.current) setBusy(false);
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
      if (!mounted.current) return;
      unwrap(response, 'Unable to remove template');
      setTemplates((current) => (current ?? []).filter((item) => item.id !== selected.id));
      select('');
      setMessage('Template removed.');
    } catch (caught) {
      if (mounted.current) setError(errorMessage(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  /** Forgets the listed templates and the selection and reads the templates again. */
  const reload = () => {
    setTemplates(null);
    select('');
    setRefresh((value) => value + 1);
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
