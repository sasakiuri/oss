import { useCallback, useState } from 'react';

import type {
  CreateEstBackupVerificationPayload,
  EstBackupColumnMappingDto,
  ResultScope,
} from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';

import { EstBackupCapturePanel } from '../est-backup-capture/EstBackupCapturePanel';
import { EstBackupSourcesPanel } from '../est-backup-sources/EstBackupSourcesPanel';
import { inputClass, spacedPanelClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { BackupImportFields } from './BackupImportFields';
import {
  initialDraft,
  initialMapping,
  selectedMapping,
  withRecordsText,
  withResultKind,
  withSource,
  type BackupVerificationDraft,
  type FileLayout,
} from './backupVerificationDraft';
import { BackupVerificationRuns } from './BackupVerificationRuns';
import { useEstBackupVerifications } from './useEstBackupVerifications';

export function EstBackupVerificationPanel({
  eventId,
  resultScope = 'QUALIFICATION',
  initialKind = 'INDIVIDUAL',
  onClose,
}: {
  eventId: string;
  resultScope?: ResultScope;
  initialKind?: CreateEstBackupVerificationPayload['resultKind'];
  onClose: () => void;
}) {
  const { runs, error, importing, clearError, commands } = useEstBackupVerifications(eventId, resultScope);
  const [draft, setDraft] = useState<BackupVerificationDraft>(() => initialDraft(initialKind));
  const change = (update: Partial<BackupVerificationDraft>) => setDraft((current) => ({ ...current, ...update }));
  const [sourceGeneration, setSourceGeneration] = useState(0);
  const onCaptured = useCallback(() => setSourceGeneration((value) => value + 1), []);
  const [fileLayout, setFileLayout] = useState<FileLayout>('CANONICAL');
  const [mapping, setMapping] = useState<EstBackupColumnMappingDto>(initialMapping);
  const mappingToImport = fileLayout === 'MAPPED' ? selectedMapping(mapping) : undefined;
  return (
    <section className={spacedPanelClass}>
      <header className="flex justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold text-vscode-text">EST printout / independent-memory verification</h3>
          <p className="text-xs text-vscode-text-muted">
            {resultScope === 'FINAL' ? 'Final' : 'Qualification'} · Top individual / team results from an independent
            source.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </header>
      {error && <InlineError>{error}</InlineError>}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void commands.compare(draft);
        }}
      >
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Result kind">
            <select
              value={draft.kind}
              onChange={(e) => change(withResultKind(e.target.value as BackupVerificationDraft['kind']))}
              className={inputClass}
            >
              <option value="INDIVIDUAL">Individual</option>
              {resultScope === 'QUALIFICATION' && <option value="TEAM">Team</option>}
              <option value="MIXED_TEAM">Mixed Team</option>
            </select>
          </Field>
          <Field label="Comparison key">
            <select
              value={draft.keyType}
              onChange={(e) => change({ keyType: e.target.value as BackupVerificationDraft['keyType'] })}
              className={inputClass}
            >
              <option value="PARTICIPANT_ID">Participant ID</option>
              <option value="START_NUMBER">Start number</option>
              <option value="ISSF_ID">ISSF ID</option>
              <option value="TEAM_ID">Team ID</option>
            </select>
          </Field>
          <Field label="Printout or independent-memory source">
            <input
              required
              value={draft.sourceName}
              onChange={(e) => change({ sourceName: e.target.value })}
              className={inputClass}
            />
          </Field>
          <Field label="Source reference / media identifier">
            <input
              value={draft.sourceReference}
              onChange={(e) => change({ sourceReference: e.target.value })}
              readOnly={draft.importedProvenance}
              className={inputClass}
            />
          </Field>
        </div>
        <BackupImportFields
          fileLayout={fileLayout}
          onFileLayoutChange={setFileLayout}
          mapping={mapping}
          onMappingChange={setMapping}
          importing={importing}
          onImport={() =>
            void commands.importRecords(mappingToImport, (imported) => {
              setDraft((current) => withSource(current, imported, imported.sourceId));
              setSourceGeneration((value) => value + 1);
            })
          }
        />
        <Field label="Required comparison detail">
          <select
            className={inputClass}
            value={draft.detailRequirement}
            onChange={(event) =>
              change({ detailRequirement: event.target.value as BackupVerificationDraft['detailRequirement'] })
            }
          >
            <option value="AVAILABLE">Compare all supplied details</option>
            <option value="SERIES">Require every series</option>
            <option value="SHOTS">Require every shot</option>
            <option value="BOTH">Require every series and shot</option>
          </select>
        </Field>
        <p className="text-xs text-vscode-text-muted">
          Optional shotScores and seriesScores contain scores in shot or series order, starting at 1. Use JSON arrays;
          in CSV, quote the arrays in columns with those names. Scores include recorded corrections; deductions may
          apply only to series or totals. Missing official details cannot be compared. Team series can be compared when
          the results include them.
        </p>
        <Field label='Backup records JSON: [{ "key", "rank" (optional), "totalScore" }]'>
          <textarea
            required
            rows={6}
            value={draft.recordsText}
            onChange={(e) => {
              const recordsText = e.target.value;
              setDraft((current) => withRecordsText(current, recordsText));
            }}
            className={`${inputClass} font-mono`}
          />
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Manual-intervention review statement (required when applicable)">
            <input value={draft.review} onChange={(e) => change({ review: e.target.value })} className={inputClass} />
          </Field>
          <Field label="RTS official">
            <input
              required
              value={draft.official}
              onChange={(e) => change({ official: e.target.value })}
              className={inputClass}
            />
          </Field>
        </div>
        <Button type="submit" size="sm" disabled={importing}>
          Compare and retain
        </Button>
      </form>
      <EstBackupCapturePanel
        key={`capture-${eventId}`}
        eventId={eventId}
        mapping={mappingToImport}
        onCaptured={onCaptured}
      />
      <EstBackupSourcesPanel
        key={eventId}
        eventId={eventId}
        generation={sourceGeneration}
        onSelected={(source) => {
          setDraft((current) => withSource(current, source, source.id));
          clearError();
        }}
      />
      <BackupVerificationRuns runs={runs} />
    </section>
  );
}
