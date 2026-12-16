/**
 * Structured import failure carrying one or more displayable `Diagnostic`s.
 * Parser adapters throw this when a fatal error is found; `import-dataset.ts`
 * converts it into an `ImportResult` with `status: 'error'` and `dataset: null`
 * (never a partial dataset). Non-fatal warnings are returned alongside success.
 */
import type { Diagnostic } from '../types.ts';

export class ImportError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(diagnostics: Diagnostic[]) {
    const first = diagnostics[0];
    super(first ? first.message : 'import failed');
    this.name = 'ImportError';
    this.diagnostics = diagnostics;
  }
}

export function error(code: string, message: string, extra?: Partial<Diagnostic>): Diagnostic {
  return { code, severity: 'error', message, ...extra };
}

export function warning(code: string, message: string, extra?: Partial<Diagnostic>): Diagnostic {
  return { code, severity: 'warning', message, ...extra };
}

export function info(code: string, message: string, extra?: Partial<Diagnostic>): Diagnostic {
  return { code, severity: 'info', message, ...extra };
}
