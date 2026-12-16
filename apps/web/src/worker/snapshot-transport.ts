import type { PresentedView } from '../client/application.ts';
import type { WorkerLike } from '../client/worker-client.ts';
import type { WorkerReply } from '../protocol.ts';
import type { HudModel } from '../data/hud-model.ts';

// This is private to the dedicated Worker transport. The dispatcher, scheduler,
// application and public consumers still exchange complete ViewSnapshots.
const STATIC_HUD_KEYS = [
  'datasetId', 'datasetRevision', 'recordId', 'recordName', 'accession', 'version',
  'definition', 'demoLabel', 'lengthBp', 'topology', 'topologySource', 'strandedness',
  'molecule', 'sourceFormat', 'sourceFile', 'importerVersion', 'featureCount',
  'annotation', 'composition', 'dinucleotide', 'globalBins', 'features', 'resistance',
  'restrictions', 'diagnostics', 'records', 'enzymeCatalogVersion',
] as const satisfies readonly (keyof HudModel)[];
type StaticHudKey = typeof STATIC_HUD_KEYS[number];
interface SnapshotBase {
  record: PresentedView['record'];
  statisticsTiles: PresentedView['statisticsTiles'];
  globalAnalysis: PresentedView['globalAnalysis'];
  presentation: Pick<HudModel, StaticHudKey>;
}
interface SnapshotPacket {
  transport: 'snapshot-v1';
  baseId: number;
  base?: SnapshotBase;
  reply: WorkerReply;
}

function sameBase(a: SnapshotBase, b: SnapshotBase): boolean {
  return a.record === b.record && a.statisticsTiles === b.statisticsTiles &&
    a.globalAnalysis.status === b.globalAnalysis.status &&
    a.globalAnalysis.reasonCode === b.globalAnalysis.reasonCode &&
    a.globalAnalysis.value === b.globalAnalysis.value &&
    STATIC_HUD_KEYS.every(key => a.presentation[key] === b.presentation[key]);
}

/** One bounded base, in postMessage order; changing records/inputs replaces it. */
export class SnapshotEncoder {
  private base: SnapshotBase | null = null;
  private baseId = 0;

  encode(reply: WorkerReply): WorkerReply | SnapshotPacket {
    const view = reply.payload as PresentedView | undefined;
    if (reply.status !== 'success' || !view?.state || !view.presentation) return reply;
    const presentation = { ...view.presentation };
    const staticHud = {} as SnapshotBase['presentation'];
    for (const key of STATIC_HUD_KEYS) {
      Object.assign(staticHud, { [key]: presentation[key] });
      delete (presentation as Partial<HudModel>)[key];
    }
    const base: SnapshotBase = { record: view.record, statisticsTiles: view.statisticsTiles, globalAnalysis: view.globalAnalysis, presentation: staticHud };
    const changed = this.base === null || !sameBase(this.base, base);
    if (changed) { this.base = base; this.baseId++; }
    const { record, statisticsTiles, globalAnalysis, ...dynamic } = view;
    return { transport: 'snapshot-v1', baseId: this.baseId, ...(changed ? { base } : {}), reply: { ...reply, payload: { ...dynamic, presentation } } };
  }
}

export class SnapshotDecoder {
  private base: SnapshotBase | null = null;
  private baseId = 0;

  clear(): void { this.base = null; this.baseId = 0; }

  decode(message: WorkerReply | SnapshotPacket): WorkerReply {
    if (!('transport' in message) || message.transport !== 'snapshot-v1') return message as WorkerReply;
    if (message.base) { this.base = message.base; this.baseId = message.baseId; }
    const base = this.base;
    const view = message.reply.payload as PresentedView;
    if (!base || this.baseId !== message.baseId ||
        base.presentation.datasetRevision !== message.reply.datasetRevision ||
        base.presentation.datasetRevision !== view.state?.datasetRevision ||
        base.presentation.recordId !== view.state?.recordId || base.record.id !== view.state?.recordId) {
      throw Error('SNAPSHOT_TRANSPORT_BASE_MISSING');
    }
    return { ...message.reply, payload: { ...view, record: base.record, statisticsTiles: base.statisticsTiles, globalAnalysis: base.globalAnalysis, presentation: { ...base.presentation, ...view.presentation } } satisfies PresentedView };
  }
}

/** Hydrate every packet before revision filtering, including late/expired ones.
 * A Worker channel is FIFO and reliable: dropping an application reply must not
 * drop its base. Missing/corrupt bases trigger normal Worker recovery instead
 * of producing an incomplete or mismatched snapshot. Teardown releases it all. */
export class SnapshotWorkerTransport implements WorkerLike {
  private readonly decoder = new SnapshotDecoder();
  private readonly listeners = new Map<string, Set<(event: MessageEvent) => void>>();

  constructor(private readonly raw: WorkerLike) {
    raw.addEventListener('message', event => {
      try { this.emit('message', new MessageEvent('message', { data: this.decoder.decode(event.data) })); }
      catch { this.decoder.clear(); this.emit('messageerror', new MessageEvent('messageerror')); }
    });
    for (const type of ['error', 'messageerror']) (raw as unknown as EventTarget).addEventListener?.(type, () => {
      this.decoder.clear(); this.emit(type, new MessageEvent(type));
    });
  }

  postMessage(message: unknown, transfer?: Transferable[]): void { this.raw.postMessage(message, transfer); }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void { this.listeners.get(type)?.delete(listener); }
  terminate(): void { this.decoder.clear(); this.listeners.clear(); this.raw.terminate?.(); }
  private emit(type: string, event: MessageEvent): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
}
