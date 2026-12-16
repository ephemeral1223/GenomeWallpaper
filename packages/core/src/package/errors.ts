/**
 * Typed failures raised by the `.dnawall` package container.
 *
 * Every code here is a *package* failure (container/manifest/entry integrity),
 * distinct from `ImportError` which covers source-file parsing. Callers map a
 * code to a user-facing diagnostic; nothing in this module mutates global state.
 */

export type PackageErrorCode =
  | 'PACKAGE_NOT_ZIP'
  | 'PACKAGE_ZIP64_UNSUPPORTED'
  | 'PACKAGE_ENCRYPTED_ENTRY'
  | 'PACKAGE_COMPRESSION_UNSUPPORTED'
  | 'PACKAGE_INFLATE_UNAVAILABLE'
  | 'PACKAGE_ENTRY_NAME_INVALID'
  | 'PACKAGE_ENTRY_DUPLICATE'
  | 'PACKAGE_SYMLINK_ENTRY'
  | 'PACKAGE_DIRECTORY_ENTRY'
  | 'PACKAGE_ENTRY_CORRUPT'
  | 'PACKAGE_ENTRY_TOO_LARGE'
  | 'PACKAGE_TOO_LARGE'
  | 'PACKAGE_MANIFEST_MISSING'
  | 'PACKAGE_MANIFEST_INVALID'
  | 'PACKAGE_ENTRY_UNREGISTERED'
  | 'PACKAGE_ENTRY_MISSING'
  | 'PACKAGE_ENTRY_HASH_MISMATCH'
  | 'PACKAGE_JSON_INVALID'
  | 'PACKAGE_RECORD_MISMATCH'
  | 'PACKAGE_SEQUENCE_INVALID';

export class PackageError extends Error {
  readonly code: PackageErrorCode;
  readonly path: string | null;

  constructor(code: PackageErrorCode, message: string, path: string | null = null) {
    super(message);
    this.name = 'PackageError';
    this.code = code;
    this.path = path;
  }
}
