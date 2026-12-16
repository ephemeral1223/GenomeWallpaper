/**
 * Native host client (task 08): the only path from the HUD to the desktop host.
 *
 * The host sends hostState/pause messages without an id; every request is a
 * schemaVersion 1 envelope with a unique id and expects the reply with that id.
 * Source bytes never travel as paths: the page reads them chunk by chunk and
 * imports them back through the host's transactional package writer.
 */
import type { PackageManifest } from '../../../../packages/core/src/index.ts';
import type { WallpaperSettings } from '../settings/settings.ts';
export {DesktopControlsReporter} from './desktop-controls.ts';

export interface WebViewMessageEventLike { data: unknown }
export interface WebViewBridgeLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: WebViewMessageEventLike) => void): void;
  removeEventListener(type: 'message', listener: (event: WebViewMessageEventLike) => void): void;
}

export function webViewBridge(target: Window = window): WebViewBridgeLike | null {
  const chrome = (target as unknown as { chrome?: { webview?: WebViewBridgeLike } }).chrome;
  const bridge = chrome?.webview;
  if (!bridge || typeof bridge.postMessage !== 'function' || typeof bridge.addEventListener !== 'function') return null;
  return bridge;
}

export interface HostStatePayload {
  role?: string;
  mode?: string;
  displayId?: string;
  nativeAvailable?: boolean;
  isSynthetic?: boolean;
  runtimeMode?: string;
  screenIndex?: number;
  desktopInsets?: { bottomRatio?: number };
  settings?: unknown;
}

export interface PausePayload { isPaused: boolean; reason: string }
export interface SourceFileDescriptor { sourceFileId: string; displayName: string; byteLength: number }
export interface SelectionReply { selectionId: string | null; files: SourceFileDescriptor[] }
export interface SourceChunkReply { offset: number; bytesBase64: string; eof: boolean }
export interface BeginImportReply { importSessionId: string; entries: Array<{ entryId: string; path: string }> }
export interface WriteImportReply { acceptedBytes: number; nextOffset: number }
export interface CommitImportReply { status: string; datasetId: string; datasetRevision: string }

export class NativeHostError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = 'NativeHostError'; this.code = code; }
}

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorFrom(value: unknown): NativeHostError {
  if (isRecord(value) && typeof value.code === 'string') return new NativeHostError(value.code, typeof value.message === 'string' ? value.message : value.code);
  return new NativeHostError('NATIVE_OPERATION_FAILED', 'native operation failed');
}

export interface NativeHostOptions {
  onHostState?: (state: HostStatePayload) => void;
  onPause?: (pause: PausePayload) => void;
  onOpenDashboard?:()=>void;
  timeoutMs?: number;
}

export class NativeHostClient {
  private readonly bridge: WebViewBridgeLike;
  private readonly options: NativeHostOptions;
  private readonly pending = new Map<string, Pending>();
  private readonly listener: (event: WebViewMessageEventLike) => void;
  private counter = 0;
  private state: HostStatePayload = {};
  private closed = false;

  constructor(bridge: WebViewBridgeLike, options: NativeHostOptions = {}) {
    this.bridge = bridge;
    this.options = options;
    this.listener = event => this.receive(event.data);
    bridge.addEventListener('message', this.listener);
  }

  get hostState(): Readonly<HostStatePayload> { return this.state; }

  request<T>(type: string, payload: unknown, timeoutOverride?: number): Promise<T> {
    if (this.closed) return Promise.reject(new NativeHostError('NATIVE_HOST_CLOSED', 'native host client is closed'));
    const id = 'web-' + (++this.counter) + '-' + Math.random().toString(36).slice(2, 10);
    const timeoutMs = timeoutOverride ?? this.options.timeoutMs ?? 15_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new NativeHostError('NATIVE_TIMEOUT', 'native request timed out: ' + type));
      }, timeoutMs);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      try { this.bridge.postMessage({ schemaVersion: 1, id, type, payload }); }
      catch (error) {
        clearTimeout(timer); this.pending.delete(id);
        reject(new NativeHostError('NATIVE_POST_FAILED', error instanceof Error ? error.message : String(error)));
      }
    });
  }

  async selectFiles(): Promise<SelectionReply> {
    return this.request<SelectionReply>('selectFiles', {}, 10 * 60_000);
  }

  async releaseSelection(selectionId: string): Promise<unknown> {
    return this.request('releaseSelection', { selectionId });
  }

  async readAllSourceFile(selectionId: string, file: SourceFileDescriptor): Promise<ArrayBuffer> {
    const bytes = new Uint8Array(file.byteLength);
    let offset = 0;
    while (offset < file.byteLength) {
      const length = Math.min(128 * 1024, file.byteLength - offset);
      const reply = await this.request<SourceChunkReply>('readSourceChunk', { selectionId, sourceFileId: file.sourceFileId, offset, length });
      if (reply.offset !== offset || typeof reply.bytesBase64 !== 'string') throw new NativeHostError('NATIVE_CHUNK_INVALID', 'host returned an unexpected source chunk offset');
      const chunk = base64Decode(reply.bytesBase64);
      if (chunk.byteLength > length || offset + chunk.byteLength > bytes.byteLength) throw new NativeHostError('NATIVE_CHUNK_INVALID', 'host returned more source bytes than requested');
      if (chunk.byteLength === 0 && !reply.eof) throw new NativeHostError('NATIVE_CHUNK_INVALID', 'host returned an empty chunk before EOF');
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
      if (reply.eof && offset !== file.byteLength) throw new NativeHostError('NATIVE_CHUNK_INVALID', 'host ended the source before its declared length');
      if (!reply.eof && chunk.byteLength === 0) throw new NativeHostError('NATIVE_CHUNK_INVALID', 'host made no progress');
    }
    return bytes.buffer;
  }

  async beginImport(manifest: PackageManifest): Promise<BeginImportReply> { return this.request('beginImport', { manifest }); }
  async writeImportChunk(importSessionId: string, entryId: string, offset: number, bytesBase64: string): Promise<WriteImportReply> {
    return this.request('writeImportChunk', { importSessionId, entryId, offset, bytesBase64 });
  }
  async commitImport(importSessionId: string): Promise<CommitImportReply> { return this.request('commitImport', { importSessionId }, 5 * 60_000); }
  async cancelImport(importSessionId: string): Promise<unknown> { return this.request('cancelImport', { importSessionId }); }

  async saveSettings(displayId: string, patch: Partial<WallpaperSettings>): Promise<unknown> {
    return this.request('saveSettings', { displayId, patch });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.bridge.removeEventListener('message', this.listener);
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new NativeHostError('NATIVE_HOST_CLOSED', 'native host client is closed')); }
    this.pending.clear();
  }

  private receive(data: unknown): void {
    if (!isRecord(data) || data.schemaVersion !== 1) return;
    if(data.type==='openDashboard'&&isRecord(data.payload)){this.options.onOpenDashboard?.();return;}
    if (data.type === 'hostState' && isRecord(data.payload)) {
      this.state = data.payload as HostStatePayload;
      this.options.onHostState?.(this.state);
      return;
    }
    if (data.type === 'pause' && isRecord(data.payload)) {
      const payload = data.payload;
      if (typeof payload.isPaused !== 'boolean') return;
      const paused = payload.isPaused === true;
      const reason = typeof payload.reason === 'string' && payload.reason.length > 0 ? payload.reason : 'host';
      this.options.onPause?.({ isPaused: paused, reason });
      return;
    }
    if (typeof data.id !== 'string') return;
    const pending = this.pending.get(data.id);
    if (!pending) return;
    this.pending.delete(data.id);
    clearTimeout(pending.timer);
    if (data.ok === true) pending.resolve(data.result);
    else pending.reject(errorFrom(data.error));
  }
}

const BASE64_CHUNK = 0x8000;

export function base64Encode(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(text);
}

export function base64Decode(value: string): Uint8Array {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}
