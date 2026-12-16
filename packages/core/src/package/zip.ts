/**
 * Minimal, strict ZIP container support for `.dnawall` files.
 *
 * Written entries use the *stored* method (no compression) so a package is
 * byte-reproducible: fixed DOS timestamp, fixed `0644` unix mode, entries in
 * the caller's order. Reading accepts stored and deflate-raw entries, and is
 * deliberately paranoid because a package is untrusted input:
 *
 *   - absolute paths, drive letters, backslashes, `.`/`..` segments, empty
 *     segments and NUL are rejected (`PACKAGE_ENTRY_NAME_INVALID`);
 *   - two entries whose names normalise to the same path are rejected
 *     (`PACKAGE_ENTRY_DUPLICATE`) instead of silently overwriting;
 *   - unix symlink entries are rejected (`PACKAGE_SYMLINK_ENTRY`);
 *   - the summed uncompressed size is bounded (`PACKAGE_TOO_LARGE`);
 *   - each entry's CRC-32 and declared size are verified.
 *
 * The container is parsed here rather than delegated to a ZIP helper because
 * those helpers drop the unix mode bits and overwrite duplicate names, which
 * would make the three guarantees above unimplementable.
 */

import { PackageError } from './errors.ts';

export interface ZipWriteEntry {
  path: string;
  data: Uint8Array;
}

export interface ZipFile {
  path: string;
  data: Uint8Array;
  uncompressedSize: number;
}

export interface ZipReadOptions {
  /** Hard ceiling for the summed uncompressed size. */
  maxTotalUncompressedBytes: number;
  /** Hard ceiling for a single entry. */
  maxEntryUncompressedBytes: number;
  /** Hard ceiling for the entry count. */
  maxEntries: number;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** 1980-01-01 00:00:00 in MS-DOS date/time form. */
const DOS_TIME = 0;
const DOS_DATE = 0x0021;
const UNKNOWN_SIZE = 0xffffffff;
const UNKNOWN_16 = 0xffff;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3) as required by the ZIP format. */
export function crc32(data: Uint8Array): number {
  let crc = -1;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ (CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0);
  }
  return (crc ^ -1) >>> 0;
}

const utf8 = new TextEncoder();

/**
 * Normalise and validate an entry path. Returns the normalised path (segments
 * joined with `/`). Throws `PACKAGE_ENTRY_NAME_INVALID` for anything that could
 * escape the extraction root or alias another entry.
 */
export function normaliseEntryPath(raw: string): string {
  if (raw.length === 0 || raw.length > 512) {
    throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name is empty or too long', raw);
  }
  if (raw.includes('\\') || raw.includes('\u0000')) {
    throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name contains a backslash or NUL', raw);
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name is absolute', raw);
  }
  const segments = raw.split('/');
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name has an empty segment', raw);
    }
    if (segment === '.' || segment === '..') {
      throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name escapes the package root', raw);
    }
    for (let i = 0; i < segment.length; i++) {
      const code = segment.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) {
        throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name has a control character', raw);
      }
    }
  }
  return segments.join('/');
}

class ByteWriter {
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  push(part: Uint8Array): void {
    this.parts.push(part);
    this.length += part.length;
  }

  u16(value: number): void {
    this.push(Uint8Array.of(value & 0xff, (value >>> 8) & 0xff));
  }

  u32(value: number): void {
    this.push(
      Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff),
    );
  }

  get size(): number {
    return this.length;
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

/** Write a ZIP archive with every entry stored (method 0), reproducibly. */
export function writeZip(entries: readonly ZipWriteEntry[]): Uint8Array {
  const seen = new Set<string>();
  const writer = new ByteWriter();
  const central = new ByteWriter();
  const names: string[] = [];
  const metas: Array<{ name: Uint8Array; crc: number; size: number; offset: number }> = [];

  for (const entry of entries) {
    const path = normaliseEntryPath(entry.path);
    if (seen.has(path)) {
      throw new PackageError('PACKAGE_ENTRY_DUPLICATE', `duplicate entry name: ${path}`, path);
    }
    seen.add(path);
    const name = utf8.encode(path);
    const data = entry.data;
    const crc = crc32(data);
    const offset = writer.size;

    writer.u32(LOCAL_SIG);
    writer.u16(20); // version needed
    writer.u16(FLAG_UTF8);
    writer.u16(METHOD_STORE);
    writer.u16(DOS_TIME);
    writer.u16(DOS_DATE);
    writer.u32(crc);
    writer.u32(data.length);
    writer.u32(data.length);
    writer.u16(name.length);
    writer.u16(0); // extra field length
    writer.push(name);
    writer.push(data);

    names.push(path);
    metas.push({ name, crc, size: data.length, offset });
  }

  const centralOffset = writer.size;
  for (let i = 0; i < metas.length; i++) {
    const meta = metas[i]!;
    central.u32(CENTRAL_SIG);
    central.u16(0x0314); // made by: unix, spec 2.0
    central.u16(20); // version needed
    central.u16(FLAG_UTF8);
    central.u16(METHOD_STORE);
    central.u16(DOS_TIME);
    central.u16(DOS_DATE);
    central.u32(meta.crc);
    central.u32(meta.size);
    central.u32(meta.size);
    central.u16(meta.name.length);
    central.u16(0); // extra
    central.u16(0); // comment
    central.u16(0); // disk number start
    central.u16(0); // internal attributes
    central.u32(0o100644 << 16); // regular file, 0644
    central.u32(meta.offset);
    central.push(meta.name);
  }

  const centralBytes = central.concat();
  const eocd = new ByteWriter();
  eocd.u32(EOCD_SIG);
  eocd.u16(0);
  eocd.u16(0);
  eocd.u16(names.length);
  eocd.u16(names.length);
  eocd.u32(centralBytes.length);
  eocd.u32(centralOffset);
  eocd.u16(0); // comment length

  const out = new ByteWriter();
  out.push(writer.concat());
  out.push(centralBytes);
  out.push(eocd.concat());
  return out.concat();
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function findEocd(view: DataView): number {
  const max = Math.min(view.byteLength, 22 + 0xffff);
  for (let i = 22; i <= max; i++) {
    const offset = view.byteLength - i;
    if (offset < 0) break;
    if (u32(view, offset) !== EOCD_SIG) continue;
    const commentLength = u16(view, offset + 20);
    if (offset + 22 + commentLength === view.byteLength) return offset;
  }
  throw new PackageError('PACKAGE_NOT_ZIP', 'end of central directory record not found');
}

interface DecompressionStreamLike {
  readable: unknown;
}
type DecompressionStreamCtor = new (format: 'deflate-raw') => { readable: unknown };
interface BlobLike {
  stream(): { pipeThrough(transform: unknown): unknown };
}
type BlobCtor = new (parts: unknown[]) => BlobLike;
type ResponseCtor = new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const scope = globalThis as unknown as {
    DecompressionStream?: DecompressionStreamCtor;
    Blob?: BlobCtor;
    Response?: ResponseCtor;
  };
  const StreamCtor = scope.DecompressionStream;
  const BlobCtorRef = scope.Blob;
  const ResponseCtorRef = scope.Response;
  if (!StreamCtor || !BlobCtorRef || !ResponseCtorRef) {
    throw new PackageError(
      'PACKAGE_INFLATE_UNAVAILABLE',
      'this runtime has no DecompressionStream/Blob/Response; only stored entries can be read',
    );
  }
  const source = new BlobCtorRef([data]).stream();
  const piped = source.pipeThrough(new StreamCtor('deflate-raw'));
  const buffer = await new ResponseCtorRef(piped).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Read every entry of a ZIP archive after validating names, sizes and CRCs.
 * Rejects duplicate normalised paths, symlinks, directories and unsupported
 * compression methods.
 */
export async function readZip(
  bytes: Uint8Array,
  options: ZipReadOptions,
): Promise<ZipFile[]> {
  if (bytes.length < 22) {
    throw new PackageError('PACKAGE_NOT_ZIP', 'file is too short to be a ZIP archive');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view);
  const entryCount = u16(view, eocd + 10);
  const centralSize = u32(view, eocd + 12);
  const centralOffset = u32(view, eocd + 16);
  if (entryCount === UNKNOWN_16 || centralOffset === UNKNOWN_SIZE || centralSize === UNKNOWN_SIZE) {
    throw new PackageError('PACKAGE_ZIP64_UNSUPPORTED', 'ZIP64 archives are not supported');
  }
  if (entryCount > options.maxEntries) {
    throw new PackageError('PACKAGE_TOO_LARGE', `archive has ${entryCount} entries (limit ${options.maxEntries})`);
  }
  if (centralOffset + centralSize > bytes.length) {
    throw new PackageError('PACKAGE_NOT_ZIP', 'central directory runs past the end of the file');
  }

  const files: ZipFile[] = [];
  const seen = new Set<string>();
  let totalUncompressed = 0;
  let cursor = centralOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.length || u32(view, cursor) !== CENTRAL_SIG) {
      throw new PackageError('PACKAGE_NOT_ZIP', 'central directory entry is malformed');
    }
    const flags = u16(view, cursor + 8);
    const method = u16(view, cursor + 10);
    const expectedCrc = u32(view, cursor + 16);
    const compressedSize = u32(view, cursor + 20);
    const uncompressedSize = u32(view, cursor + 24);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const externalAttributes = u32(view, cursor + 38);
    const localOffset = u32(view, cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > bytes.length) {
      throw new PackageError('PACKAGE_NOT_ZIP', 'central directory entry name runs past the end of the file');
    }
    let rawName: string;
    try {
      rawName = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(nameStart, nameEnd));
    } catch {
      throw new PackageError('PACKAGE_ENTRY_NAME_INVALID', 'entry name is not valid UTF-8');
    }
    const path = normaliseEntryPath(rawName);
    if (seen.has(path)) {
      throw new PackageError('PACKAGE_ENTRY_DUPLICATE', `duplicate entry name: ${path}`, path);
    }
    seen.add(path);
    if ((flags & FLAG_ENCRYPTED) !== 0) {
      throw new PackageError('PACKAGE_ENCRYPTED_ENTRY', 'encrypted entries are not supported', path);
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new PackageError(
        'PACKAGE_COMPRESSION_UNSUPPORTED',
        `compression method ${method} is not supported`,
        path,
      );
    }
    const unixMode = (externalAttributes >>> 16) & 0xffff;
    if ((unixMode & 0xf000) === 0xa000) {
      throw new PackageError('PACKAGE_SYMLINK_ENTRY', 'symlink entries are not allowed', path);
    }
    if (rawName.endsWith('/') || (unixMode & 0xf000) === 0x4000) {
      throw new PackageError('PACKAGE_DIRECTORY_ENTRY', 'directory entries are not allowed', path);
    }
    if (uncompressedSize > options.maxEntryUncompressedBytes) {
      throw new PackageError(
        'PACKAGE_ENTRY_TOO_LARGE',
        `entry is ${uncompressedSize} bytes (limit ${options.maxEntryUncompressedBytes})`,
        path,
      );
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > options.maxTotalUncompressedBytes) {
      throw new PackageError(
        'PACKAGE_TOO_LARGE',
        `uncompressed size exceeds ${options.maxTotalUncompressedBytes} bytes`,
      );
    }
    if (localOffset + 30 > bytes.length || u32(view, localOffset) !== LOCAL_SIG) {
      throw new PackageError('PACKAGE_ENTRY_CORRUPT', 'local header is missing', path);
    }
    const localNameLength = u16(view, localOffset + 26);
    const localExtraLength = u16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length || localNameLength !== nameLength) {
      throw new PackageError('PACKAGE_ENTRY_CORRUPT', 'entry payload runs past the end of the file', path);
    }
    const localName = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength),
    );
    if (localName !== rawName) {
      throw new PackageError('PACKAGE_ENTRY_CORRUPT', 'local header name differs from the central directory', path);
    }
    const payload = bytes.subarray(dataStart, dataEnd);
    const data = method === METHOD_STORE ? payload.slice() : await inflateRaw(payload);
    if (data.length !== uncompressedSize) {
      throw new PackageError(
        'PACKAGE_ENTRY_CORRUPT',
        `entry declares ${uncompressedSize} bytes but decoded ${data.length}`,
        path,
      );
    }
    if (crc32(data) !== expectedCrc) {
      throw new PackageError('PACKAGE_ENTRY_CORRUPT', 'CRC-32 mismatch', path);
    }
    files.push({ path, data, uncompressedSize: data.length });
    cursor = nameEnd + extraLength + commentLength;
  }

  return files;
}
