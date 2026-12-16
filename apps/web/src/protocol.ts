/**
 * Worker ↔ host-message protocol (task 04).
 *
 * Every DTO below mirrors `docs/interface-contracts.md` §5 and imports its
 * payload/result shapes from `@genome-wallpaper/core` — the single source of
 * truth. There is no local re-declaration of core DTOs (T04-F02).
 *
 * This module is pure TS: it carries no DOM/Worker dependency so shapes and
 * validation helpers stay unit-testable in node.
 */

import type {
  AnalysisOptions,
  ImportResult,
  OrfResult,
  ParsedDataset,
  RecordAnalysisSummary,
  StatisticsTile,
  ViewSnapshot,
  ViewState,
} from "@genome-wallpaper/core";

export const WORKER_SCHEMA_VERSION = 1 as const;

export type WorkerOperation = 'parse' | 'analyse' | 'queryWindow' | 'buildTiles' | 'cancel';

export type WorkerStatus = 'progress' | 'success' | 'error' | 'cancelled';

/** Base envelope shared by request and reply. */
interface WorkerEnvelope {
  schemaVersion: 1;
  requestId: number;
  datasetRevision: string;
  viewRevision: number;
}

export interface WorkerRequest<T = unknown> extends WorkerEnvelope {
  operation: WorkerOperation;
  payload: T;
}

export type WorkerReply<T = unknown> = WorkerEnvelope & {
  status: WorkerStatus;
  payload?: T;
  error?: { code: string; message: string };
};

/** `parse` success payload is the whole `ImportResult` (contract §5 table). */
export type ParseResult = ImportResult;

export interface ParsePayload {
  files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>;
}

export interface QueryWindowPayload {
  state: ViewState;
  analysisOptions: AnalysisOptions;
  analysisRevision: string;
  enzymeCatalogVersion: string;
  featureOffset: number;
  featureLimit: number; // 默认200，最多1000
  restrictionOffset: number;
  restrictionLimit: number; // 同分页边界
}

/** `queryWindow` success payload (contract §5: a full committed view). */
export type QueryWindowResult = ViewSnapshot;

/**
 * `attachDataset` transfers the resident reference sequence into the worker.
 * The host commits to the store first; the worker never writes the store from
 * `parse` (T04-F02).
 */
export type AnalysePayload =
  | { kind: 'probe'; buffer: ArrayBuffer }
  | { kind: 'attachDataset'; dataset: ParsedDataset }
  | {
      kind: 'record';
      recordId: string;
      options: AnalysisOptions;
      analysisRevision: string;
      enzymeCatalogVersion: string;
    };

export type AnalyseResult =
  | { kind: 'probe'; buffer: ArrayBuffer; length: number; checksum: number; elapsedMs: number }
  | { kind: 'attachDataset'; datasetRevision: string }
  | {
      kind: 'record';
      recordId: string;
      analysisRevision: string;
      summary: RecordAnalysisSummary;
      orfs: OrfResult;
    };

export interface BuildTilesPayload {
  recordId: string;
}

export interface BuildTilesResult {
  recordId: string;
  tiles: StatisticsTile[];
}

export interface CancelPayload {
  targetRequestId: number;
}

/** `accepted:false` means the target had already settled; nothing is rolled back. */
export interface CancelResult {
  targetRequestId: number;
  accepted: boolean;
}

/** Progress envelope payload (buildTiles may extend with a tile batch). */
export interface WorkerProgress {
  stage: string;
  completed: number;
  total: number | null;
  tiles?: StatisticsTile[];
}
