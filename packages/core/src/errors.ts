/**
 * Stable, machine-readable error codes.
 *
 * The project distinguishes caller (programming) errors from displayable
 * input diagnostics. Displayable input diagnostics carry a stable `code` plus
 * the offending input record/coordinate range. Internal invariant failures use
 * `code: 'INTERNAL'` and should never be surfaced as user data.
 */

export type ErrorCode =
  | 'ILLEGAL_BASE'
  | 'INVALID_RANGE'
  | 'NEGATIVE_LENGTH'
  | 'OUT_OF_BOUNDS'
  | 'NON_INTEGER_COORDINATE'
  | 'SAFE_INTEGER_EXCEEDED'
  | 'INVALID_CUT_BOUNDARY'
  | 'LOCATION_UNAVAILABLE'
  | 'CIRCULAR_WINDOW_EXCEEDS_LENGTH'
  | 'MISMATCHED_RECORD'
  | 'INTERNAL';

/** Raised for displayable input diagnostics (stable code + record info). */
export class InputError extends Error {
  readonly code: ErrorCode;
  /** 1-based position, when the error refers to a sequence position. */
  readonly position?: number;
  /** The offending character, when applicable. */
  readonly char?: string;
  readonly details?: Record<string, string | number | boolean | null>;

  constructor(
    code: ErrorCode,
    message: string,
    opts?: {
      position?: number;
      char?: string;
      details?: Record<string, string | number | boolean | null>;
    },
  ) {
    super(message);
    this.name = 'InputError';
    this.code = code;
    this.position = opts?.position;
    this.char = opts?.char;
    this.details = opts?.details;
  }
}

/** Raised for internal invariant violations (programmer error). */
export class InternalError extends Error {
  readonly code: 'INTERNAL';

  constructor(message: string) {
    super(`internal: ${message}`);
    this.name = 'InternalError';
    this.code = 'INTERNAL';
  }
}

export function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', `${label} must be a safe integer`, {
      details: { field: label },
    });
  }
}
