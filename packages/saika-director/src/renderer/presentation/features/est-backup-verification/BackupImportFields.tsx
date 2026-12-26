// SPDX-License-Identifier: Apache-2.0
import type { EstBackupColumnMappingDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { inputClass } from '../shared/common/formClasses';
import type { FileLayout } from './backupVerificationDraft';

/** The layout of a backup file, the columns of a delimited file, and its import. */
export function BackupImportFields({
  fileLayout,
  onFileLayoutChange,
  mapping,
  onMappingChange,
  importing,
  onImport,
}: {
  fileLayout: FileLayout;
  onFileLayoutChange: (layout: FileLayout) => void;
  mapping: EstBackupColumnMappingDto;
  onMappingChange: (mapping: EstBackupColumnMappingDto) => void;
  importing: boolean;
  onImport: () => void;
}) {
  return (
    <fieldset disabled={importing} className="space-y-3 rounded-[3px] border border-vscode-border p-2">
      <Field label="File layout">
        <select
          className={inputClass}
          value={fileLayout}
          onChange={(event) => onFileLayoutChange(event.target.value as FileLayout)}
        >
          <option value="CANONICAL">Canonical JSON / CSV</option>
          <option value="MAPPED">Column-mapped delimited text</option>
        </select>
      </Field>
      {fileLayout === 'MAPPED' && (
        <div className="space-y-2">
          <p className="text-xs text-vscode-text-muted">
            Enter the exact header names from the exported file. Keys keep leading zeros. Check that the chosen key
            column matches the Comparison key above. Files must use UTF-8.
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Key column">
              <input
                className={inputClass}
                maxLength={100}
                value={mapping.keyColumn}
                onChange={(event) => onMappingChange({ ...mapping, keyColumn: event.target.value })}
              />
            </Field>
            <Field label="Total score column">
              <input
                className={inputClass}
                maxLength={100}
                value={mapping.totalScoreColumn}
                onChange={(event) => onMappingChange({ ...mapping, totalScoreColumn: event.target.value })}
              />
            </Field>
            <Field label="Rank column (optional)">
              <input
                className={inputClass}
                maxLength={100}
                value={mapping.rankColumn ?? ''}
                onChange={(event) => onMappingChange({ ...mapping, rankColumn: event.target.value || null })}
              />
            </Field>
            <Field label="Shot score columns in firing order (one per line, optional)">
              <textarea
                rows={3}
                className={inputClass}
                value={(mapping.shotScoreColumns ?? []).join('\n')}
                onChange={(event) => onMappingChange({ ...mapping, shotScoreColumns: event.target.value.split('\n') })}
              />
            </Field>
            <Field label="Series score columns in order (one per line, optional)">
              <textarea
                rows={3}
                className={inputClass}
                value={(mapping.seriesScoreColumns ?? []).join('\n')}
                onChange={(event) =>
                  onMappingChange({ ...mapping, seriesScoreColumns: event.target.value.split('\n') })
                }
              />
            </Field>
            <Field label="Column separator">
              <select
                className={inputClass}
                value={mapping.delimiter}
                onChange={(event) =>
                  onMappingChange({
                    ...mapping,
                    delimiter: event.target.value as EstBackupColumnMappingDto['delimiter'],
                  })
                }
              >
                <option value=";">Semicolon</option>
                <option value=",">Comma</option>
                <option value={'\t'}>Tab</option>
              </select>
            </Field>
            <Field label="Decimal separator">
              <select
                className={inputClass}
                value={mapping.decimalSeparator}
                onChange={(event) =>
                  onMappingChange({
                    ...mapping,
                    decimalSeparator: event.target.value as EstBackupColumnMappingDto['decimalSeparator'],
                  })
                }
              >
                <option value=".">Point (630.1)</option>
                <option value=",">Comma (630,1)</option>
              </select>
            </Field>
          </div>
        </div>
      )}
      <span className="text-xs text-vscode-text-muted">
        Review the imported records before comparison. The original file hash and any column mapping are retained in the
        source reference.
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={
          importing || (fileLayout === 'MAPPED' && (!mapping.keyColumn.trim() || !mapping.totalScoreColumn.trim()))
        }
        onClick={onImport}
      >
        {importing ? 'Importing...' : fileLayout === 'MAPPED' ? 'Import delimited file' : 'Import JSON / CSV'}
      </Button>
    </fieldset>
  );
}
