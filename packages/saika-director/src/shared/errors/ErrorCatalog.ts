import type { ErrorEntry } from './ErrorCodes';

type ErrorCategory = Record<string, ErrorEntry>;
type Catalog = Record<string, ErrorCategory>;

export const ErrorCatalog = {
  COMPETITION: {
    ALREADY_STARTED: { code: 'COMP_001', message: 'Competition already started' },
    INVALID_PHASE_TRANSITION: { code: 'COMP_002', message: 'Invalid phase transition' },
    NO_LANES_CONNECTED: { code: 'COMP_003', message: 'No lanes connected' },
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
  FINAL_RESULT: {
    ALREADY_FINISHED: {
      code: 'FINAL_001',
      message: 'Cannot add a shot to a completed result',
    },
    SHOT_NOT_REACHED: {
      code: 'FINAL_002',
      message: 'The specified shot number has not been reached',
    },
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
    INVALID_FORMAT: { code: 'PARSE_002', message: 'Invalid data format' },
    SHOTS_ARRAY_EXPECTED: { code: 'PARSE_003', message: 'Shot data must be an array of numbers' },
    INVALID_NUMBER: { code: 'PARSE_004', message: 'The data contains an invalid number' },
  },
  DATA: {
    NOT_FOUND: { code: 'DATA_001', message: 'Data not found' },
    CORRUPTED: { code: 'DATA_002', message: 'Data is corrupted' },
  },
} as const satisfies Catalog;
