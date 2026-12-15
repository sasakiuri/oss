import type { ErrorEntry } from './ErrorCodes';

type ErrorCategory = Record<string, ErrorEntry>;
type Catalog = Record<string, ErrorCategory>;

export const ErrorCatalog = {
  COMPETITION: {
    INVALID_PHASE_TRANSITION: { code: 'COMP_002', message: 'Invalid phase transition' },
  },
  CHANNEL: {
    OUT_OF_RANGE: { code: 'CH_001', message: 'Channel number out of range' },
  },
  SCORE: {
    OUT_OF_RANGE: { code: 'SCORE_001', message: 'Score out of range (0.0-10.9)' },
    NOT_FINITE: { code: 'SCORE_002', message: 'Score must be a finite number' },
  },
  TIMER: {
    INVALID_DURATION: { code: 'TIMER_001', message: 'Timer duration must be a non-negative integer' },
  },
  SHOT: {
    CANNOT_EDIT_IN_PHASE: { code: 'SHOT_002', message: 'Cannot edit shots in current phase' },
  },
  IPC: {
    INVALID_PAYLOAD: { code: 'IPC_001', message: 'Invalid IPC payload' },
    INVALID_RESPONSE: { code: 'IPC_002', message: 'Invalid IPC response' },
  },
  PUBLICATION: {
    COMMAND_MISMATCH: {
      code: 'PUBLICATION_002',
      message: 'This publication command ID belongs to a different request.',
    },
    REVISION_CONFLICT: {
      code: 'PUBLICATION_001',
      message: 'The publication journal changed. Review the latest entries.',
    },
  },
  GENERAL: {
    UNKNOWN_ERROR: { code: 'UNKNOWN_ERROR', message: 'An unexpected error occurred' },
  },
  PARSE: {
    JSON_SYNTAX_ERROR: { code: 'PARSE_001', message: 'Invalid JSON syntax' },
    SHOTS_ARRAY_EXPECTED: { code: 'PARSE_003', message: 'Shot data must be an array of numbers' },
    INVALID_NUMBER: { code: 'PARSE_004', message: 'The data contains an invalid number' },
  },
  DATA: {
    NOT_FOUND: { code: 'DATA_001', message: 'Data not found' },
    CORRUPTED: { code: 'DATA_002', message: 'Data is corrupted' },
  },
} as const satisfies Catalog;
