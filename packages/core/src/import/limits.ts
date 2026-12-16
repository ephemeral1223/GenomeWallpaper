/**
 * Batch import resource limits (per `docs/tasks/02-input-parsers.md` and
 * `docs/scientific-contract.md` §1). These are the single source of the
 * cumulative caps enforced across a whole import transaction. A parser never
 * truncates the first N entries to pass a limit; a limit is checked and the
 * whole batch refuses when exceeded.
 */
import type { Diagnostic } from '../types.ts';

export const IMPORT_LIMITS = {
  /** 100 MiB of raw input bytes across the whole transaction. */
  rawBytes: 100 * 1024 * 1024,
  /** 20,000,000 bp total (sum of every record's lengthBp). */
  totalBp: 20_000_000,
  /** 64 records total. */
  records: 64,
  /** 200,000 logical features total. */
  features: 200_000,
  /** 1,000,000 source-part / normalized location fragments total. */
  sourceParts: 1_000_000,
} as const;

export interface LimitCounts {
  rawBytes: number;
  totalBp: number;
  records: number;
  features: number;
  sourceParts: number;
}

/** Returns a list of error diagnostics for every limit that is exceeded. */
export function checkLimits(state: LimitCounts): Diagnostic[] {
  const out: Diagnostic[] = [];
  const exceed = (code: string, reason: string): void => {
    out.push({
      code,
      severity: 'error',
      message: reason,
      details: { limit: reason },
    });
  };
  if (state.rawBytes > IMPORT_LIMITS.rawBytes) {
    exceed('IMPORT_RAW_BYTES_EXCEEDED', `raw input bytes ${state.rawBytes} exceed the ${IMPORT_LIMITS.rawBytes} cap`);
  }
  if (state.totalBp > IMPORT_LIMITS.totalBp) {
    exceed('IMPORT_TOTAL_BP_EXCEEDED', `total bases ${state.totalBp} exceed the ${IMPORT_LIMITS.totalBp} cap`);
  }
  if (state.records > IMPORT_LIMITS.records) {
    exceed('IMPORT_RECORDS_EXCEEDED', `${state.records} records exceed the ${IMPORT_LIMITS.records} cap`);
  }
  if (state.features > IMPORT_LIMITS.features) {
    exceed('IMPORT_FEATURES_EXCEEDED', `${state.features} features exceed the ${IMPORT_LIMITS.features} cap`);
  }
  if (state.sourceParts > IMPORT_LIMITS.sourceParts) {
    exceed('IMPORT_SOURCE_PARTS_EXCEEDED', `${state.sourceParts} source parts exceed the ${IMPORT_LIMITS.sourceParts} cap`);
  }
  return out;
}
