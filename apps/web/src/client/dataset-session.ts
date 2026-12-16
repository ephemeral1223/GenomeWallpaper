/**
 * Import session (task 04): the single path that turns a parsed dataset into a
 * persisted, worker-resident one. The ordering is fixed and observable:
 *
 *   parse (worker; raw bytes transferred)
 *   -> commit (one atomic store write, which also moves the active pointer)
 *   -> attachDataset (the worker takes ownership of the sequences)
 *
 * A commit failure leaves the previous active pointer untouched and stops
 * before attach, so the worker never holds a dataset the store does not have.
 */
import type { Diagnostic, ImportResult, ParsedDataset } from '@genome-wallpaper/core';
import type { RevisionContext, WorkerClient } from './worker-client.ts';
import type { CommitDataset, RecordBlocks, SequenceBlockEntry, Store } from '../store/types.ts';

export const DEFAULT_BLOCK_SIZE_BP = 64 * 1024;

export interface ImportSessionOptions {
  blockSizeBp?: number;
}

export interface ImportSessionResult {
  status: 'success' | 'error';
  dataset: ParsedDataset | null;
  diagnostics: Diagnostic[];
  /** The store accepted the whole dataset (the active pointer moved). */
  committed: boolean;
  /** The worker accepted the dataset as its resident reference. */
  attached: boolean;
  errorCode: string | null;
}

/** Split a parsed dataset into the block layout the store persists. */
export function buildCommit(
  dataset: ParsedDataset,
  options: ImportSessionOptions = {},
): CommitDataset {
  const blockSizeBp = options.blockSizeBp ?? DEFAULT_BLOCK_SIZE_BP;
  if (!Number.isSafeInteger(blockSizeBp) || blockSizeBp <= 0) {
    throw new Error('blockSizeBp must be a positive safe integer');
  }
  const blocks: SequenceBlockEntry[] = [];
  const blocksMeta: RecordBlocks[] = [];
  for (const record of dataset.records) {
    const lengthBp = record.summary.lengthBp;
    if (record.sequence.byteLength !== lengthBp) {
      throw new Error(
        `record '${record.summary.id}' declares ${lengthBp} bp but carries ${record.sequence.byteLength} bases`,
      );
    }
    const blockCount = Math.ceil(lengthBp / blockSizeBp);
    for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
      const start = blockIndex * blockSizeBp;
      const end = Math.min(lengthBp, start + blockSizeBp);
      blocks.push({
        recordId: record.summary.id,
        blockIndex,
        start,
        end,
        // Copy: the store may outlive the buffer handed to the worker.
        data: record.sequence.subarray(start, end).slice(),
      });
    }
    blocksMeta.push({
      recordId: record.summary.id,
      lengthBp,
      blockSizeBp,
      blockCount,
      featureCount: record.features.length,
      topology: record.summary.topology,
    });
  }
  return {
    datasetId: dataset.manifest.datasetId,
    datasetRevision: dataset.manifest.datasetRevision,
    parsed: dataset,
    blocks,
    blocksMeta,
  };
}

/**
 * Parse, persist, then attach. Sequence buffers are transferred to the worker
 * only after the store has them on disk, so losing the worker cannot lose the
 * only copy of an imported reference.
 */
export async function importAndAttach(
  store: Store,
  client: WorkerClient,
  files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>,
  context: RevisionContext,
  options: ImportSessionOptions = {},
): Promise<ImportSessionResult> {
  const reply = await client.parse(files, context);
  if (reply.status !== 'success' || !reply.payload) {
    return {
      status: 'error',
      dataset: null,
      diagnostics: replyDiagnostics(reply.error, reply.status),
      committed: false,
      attached: false,
      errorCode: reply.error?.code ?? (reply.status === 'cancelled' ? 'IMPORT_CANCELLED' : 'IMPORT_FAILED'),
    };
  }
  const result = reply.payload as ImportResult;
  if (result.status !== 'success') {
    return {
      status: 'error',
      dataset: null,
      diagnostics: result.diagnostics,
      committed: false,
      attached: false,
      errorCode: result.status === 'cancelled' ? 'IMPORT_CANCELLED' : 'IMPORT_FAILED',
    };
  }
  const dataset = result.dataset;
  try {
    await store.commitDataset(buildCommit(dataset, options));
  } catch (error) {
    return {
      status: 'error',
      dataset,
      diagnostics: result.diagnostics,
      committed: false,
      attached: false,
      errorCode: storeErrorCode(error),
    };
  }

  const datasetRevision = dataset.manifest.datasetRevision;
  client.setActiveRevision(datasetRevision);
  const attach = await client.attachDataset(dataset, {
    datasetRevision,
    viewRevision: context.viewRevision + 1,
  });
  if (attach.status !== 'success') {
    return {
      status: 'error',
      dataset,
      diagnostics: result.diagnostics,
      committed: true,
      attached: false,
      errorCode: attach.error?.code ?? 'ATTACH_FAILED',
    };
  }
  return {
    status: 'success',
    dataset,
    diagnostics: result.diagnostics,
    committed: true,
    attached: true,
    errorCode: null,
  };
}

function replyDiagnostics(
  error: { code: string; message: string } | undefined,
  status: string,
): Diagnostic[] {
  if (!error) {
    return status === 'cancelled'
      ? [{ code: 'IMPORT_CANCELLED', severity: 'info', message: 'the import request was cancelled' }]
      : [];
  }
  return [{ code: error.code, severity: 'error', message: error.message }];
}

function storeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return 'STORE_COMMIT_FAILED';
}
