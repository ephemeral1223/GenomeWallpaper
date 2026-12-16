import { importSources, buildTilesHierarchy, compositionStatistics, summarizeAnnotations, scanCatalog, ENZYME_CATALOG, ENZYME_CATALOG_VERSION, analyzeOrf } from '@genome-wallpaper/core';
import type { HandlerContext } from './dispatch.ts';
import { buildHudModelFromDataset } from '../data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../harness/scenario.ts';

/** Runs unchanged core algorithms in an interruptible classic child worker.
 * The coordinator stays responsive to cancel; termination discards the entire
 * uncommitted job. Node-only tests use the identical pure function directly. */
export function computeCoreJob(kind: string, p: any): any {
  if (kind === 'parse') return importSources(p.sources, p.options);
  if (kind === 'tiles') return buildTilesHierarchy(p.revision, p.recordId, p.sequence, p.sequence.length);
  if (kind === 'orf') return analyzeOrf(p.sequence, p.topology, p.options, p.revision, p.analysisRevision, p.recordId);
  if (kind === 'global') {
    const hud = buildHudModelFromDataset(p.dataset, REFERENCE_SCENARIO, p.recordId);
    const hits = hud.restrictions;
    return { hud, hits, summary: { composition: hud.composition, annotations: hud.annotation, restrictionCount: hits.length, enzymeCatalogVersion: ENZYME_CATALOG_VERSION } };
  }
  throw Error('Unknown core job ' + kind);
}

export async function coreJob<T>(kind: string, payload: unknown, context: HandlerContext): Promise<T> {
  if (context.isCancelled()) throw Error('JOB_CANCELLED');
  if (typeof Worker === 'undefined') return computeCoreJob(kind, payload) as T;
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL('core-job.js', self.location.href), { name: 'genome-core-job' });
    let settled = false;
    const finish = (error: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      worker.terminate();
      if (error) reject(error); else resolve(value!);
    };
    const timer = setInterval(() => { if (context.isCancelled()) finish(Error('JOB_CANCELLED')); }, 10);
    worker.onmessage = e => e.data.ok ? finish(null, e.data.value) : finish(Error(e.data.error));
    worker.onerror = () => finish(Error('CORE_JOB_FAILED'));
    worker.onmessageerror = () => finish(Error('CORE_JOB_MESSAGE_FAILED'));
    worker.postMessage({ kind, payload });
  });
}
