import { test, vi } from 'vitest';
import * as coreJobs from './core-job.ts';
import assert from 'node:assert/strict';
import { Coordinator } from './coordinator.ts';
import { CancellationRegistry, handleWorkerRequest } from './dispatch.ts';
import type { WorkerReply, WorkerRequest } from '../protocol.ts';
import type { ImportResult, ParsedDataset, ViewSnapshot } from '@genome-wallpaper/core';
import { ENZYME_CATALOG_VERSION } from '@genome-wallpaper/core';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import type { HudModel } from '../data/hud-model.ts';

const ENCODE = new TextEncoder();

function asciiBytes(s: string): ArrayBuffer {
  return ENCODE.encode(s).buffer;
}

const FASTA = `>seq1
ACGTACGTACGTACGTACGTACGTACGTACGT
>seq2
GGGGCCCCAAAATTTTGGGGCCCCAAAATTTT
`;

/** In-process worker: the same dispatch path the browser Worker uses. */
function runtime() {
  const coordinator = new Coordinator({ datasetId: "ds1", datasetRevision: "r1" });
  const registry = new CancellationRegistry();
  const replies: WorkerReply[] = [];
  const send = (request: WorkerRequest): Promise<WorkerReply[]> => {
    return new Promise((resolve, reject) => {
      const out: WorkerReply[] = [];
      handleWorkerRequest(request, coordinator.handlers(), (reply) => {
        out.push(reply);
        replies.push(reply);
      }, registry).then(() => resolve(out), reject);
    });
  };
  let next = 0;
  const call = (operation: WorkerRequest["operation"], payload: unknown): Promise<WorkerReply[]> =>
    send({ schemaVersion: 1, requestId: next++, datasetRevision: coordinator.datasetRevision, viewRevision: 1, operation, payload: operation === 'queryWindow' ? { ...payload as object, state: { ...(payload as {state:object}).state, datasetRevision: coordinator.datasetRevision } } : payload });
  return { coordinator, registry, replies, send, call };
}

function withRecord(fileName: string, bytes: ArrayBuffer): WorkerRequest {
  return {
    schemaVersion: 1,
    requestId: 0,
    datasetRevision: "r1",
    viewRevision: 0,
    operation: "parse",
    payload: { files: [{ sourceFileId: "f1", displayName: fileName, bytes }] },
  };
}

async function attachParsed(
  rt: ReturnType<typeof runtime>,
  genbank: string,
  fileName = "demo.gb",
): Promise<ParsedDataset> {
  const replies = await rt.send(withRecord(fileName, asciiBytes(genbank)));
  const parsed = replies.at(-1)?.payload as ImportResult;
  assert.equal(parsed.status, "success");
  assert.ok(parsed.dataset);
  const attached = await rt.call("analyse", { kind: "attachDataset", dataset: parsed.dataset });
  assert.equal(attached.at(-1)?.status, "success");
  return parsed.dataset;
}

const VIEW_STATE = {
  datasetRevision: "r1",
  viewRevision: 1,
  recordId: "SYNPBR322",
  focusBp: 99,
  detailWindowBp: 56,
  contextWindowBp: 2048,
  selectedFeatureId: null,
  selectedRestrictionId: null,
  playing: false,
  travelBpPerSecond: 12,
};

const QUERY = {
  state: VIEW_STATE,
  analysisOptions: { orfEnabled: false, orfTableId: 11, orfMinLengthNt: 90 },
  analysisRevision: "a1",
  enzymeCatalogVersion: "fixed-v1",
  featureOffset: 0,
  featureLimit: 200,
  restrictionOffset: 0,
  restrictionLimit: 200,
};

test("parse returns the whole ImportResult and does not touch resident data", async () => {
  const rt = runtime();
  const replies = await rt.send(withRecord("a.fasta", asciiBytes(FASTA)));
  assert.deepEqual(replies.map((r) => r.status), ["progress", "success"]);
  const result = replies.at(-1)?.payload as ImportResult;
  assert.equal(result.status, "success");
  assert.equal(result.dataset?.records.length, 2);
  // Nothing is resident until the host commits and calls attachDataset.
  assert.equal(rt.coordinator.attached, false);
  const query = await rt.call("queryWindow", QUERY);
  assert.equal(query.at(-1)?.error?.code, "UNKNOWN_RECORD");
});

test("a failed parse leaves the previously attached dataset queryable", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const failed = await rt.send(withRecord("broken.gb", asciiBytes("LOCUS  X 1 bp DNA\n//")));
  const result = failed.at(-1)?.payload as ImportResult;
  assert.equal(result.status, "error");
  const query = await rt.call("queryWindow", QUERY);
  const snapshot = query.at(-1)?.payload as ViewSnapshot;
  assert.equal(snapshot.record.id, "SYNPBR322");
  assert.equal(snapshot.record.lengthBp, 4361);
  assert.equal(snapshot.globalAnalysis.status, "ready");
});

test("queryWindow returns one committed ViewSnapshot for the detail+context windows", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const replies = await rt.call("queryWindow", QUERY);
  assert.equal(replies.length, 1);
  const snapshot = replies[0]?.payload as ViewSnapshot;
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.record.id, "SYNPBR322");
  assert.equal(snapshot.record.accession, "J01749");
  assert.equal(snapshot.record.topology, "circular");
  // detail window: 56bp starting at 72 (focus 99; contract offset 27), one interval, real bases.
  assert.deepEqual(snapshot.detail.intervals, [{ start: 72, end: 128 }]);
  assert.equal(snapshot.detail.sequence.length, 56);
  assert.equal(new TextDecoder().decode(snapshot.detail.sequence).startsWith("TCAGGCACC"), true);
  // context window crosses the origin: two intervals in display order.
  assert.deepEqual(snapshot.contextIntervals, [{ start: 3437, end: 4361 }, { start: 0, end: 1124 }]);
  assert.equal(snapshot.detailStatistics.counts.lengthBp, 56);
  assert.equal(snapshot.contextStatistics.counts.lengthBp, 2048);
  assert.equal(snapshot.contextComposition.counts.lengthBp, 2048);
  // Global analysis is content-derived, not a placeholder.
  assert.equal(snapshot.globalAnalysis.status, "ready");
  const global = snapshot.globalAnalysis.status === "ready" ? snapshot.globalAnalysis.value : null;
  assert.ok(global);
  assert.equal(global.composition.counts.lengthBp, 4361);
  assert.equal(global.annotations.featureCount, 50);
  assert.equal(global.restrictionCount, 6);
  assert.equal(global.enzymeCatalogVersion, ENZYME_CATALOG_VERSION);
  // No ORF request: explicitly unavailable, never a zero-valued result.
  assert.deepEqual(snapshot.orfs, { status: "unavailable", value: null, reasonCode: "ORF_DISABLED" });
  assert.deepEqual(snapshot.statisticsTiles, []);
  assert.equal(snapshot.state.datasetRevision, snapshot.detail.datasetRevision);
});

test("contextFeatures is a real FeaturePage: total counts features, items only the page", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const full = (await rt.call("queryWindow", QUERY)).at(-1)?.payload as ViewSnapshot;
  assert.ok(full.contextFeatures.total > 0);
  assert.equal(full.contextFeatures.recordId, "SYNPBR322");
  assert.equal(full.contextFeatures.datasetRevision, full.record && full.detail.datasetRevision);
  const page = (await rt.call("queryWindow", { ...QUERY, featureOffset: 1, featureLimit: 2 })).at(-1)?.payload as ViewSnapshot;
  assert.equal(page.contextFeatures.total, full.contextFeatures.total);
  assert.equal(page.contextFeatures.items.length, 2);
  assert.equal(page.contextFeatures.offset, 1);
  assert.equal(page.contextFeatures.limit, 2);
  // A page of features is a slice of the same ordered list.
  assert.deepEqual(page.contextFeatures.items.map((f) => f.id), full.contextFeatures.items.slice(1, 3).map((f) => f.id));
});

test('presentation density and annotation total use all overlaps beyond a feature page', async () => {
  const rt = runtime();
  const annotations = 'FEATURES             Location/Qualifiers\n     source          1..4361\n' +
    Array.from({ length: 1200 }, (_, i) => `     misc_feature    join(101..150,141..200)\n                     /label="dense-${i}"\n`).join('');
  await attachParsed(rt, DEMO_GENBANK.replace(/^FEATURES[\s\S]*?(?=^ORIGIN)/m, annotations));
  const result = (await rt.call('queryWindow', { ...QUERY, featureLimit: 2 })).at(-1)?.payload as ViewSnapshot & { presentation: HudModel };
  assert.equal(result.contextFeatures.items.length, 2);
  assert.equal(result.contextFeatures.total, 1201);
  assert.equal(result.presentation.contextFeatureTotal, 1200); // source is not an annotation
  for (const bin of result.presentation.contextBins) {
    const intervals = bin.start + result.presentation.context.start < 4361
      ? [{ start: bin.start + result.presentation.context.start, end: Math.min(4361, bin.end + result.presentation.context.start) },
         { start: 0, end: Math.max(0, bin.end + result.presentation.context.start - 4361) }]
      : [{ start: bin.start + result.presentation.context.start - 4361, end: bin.end + result.presentation.context.start - 4361 }];
    const overlaps = intervals.some(iv => iv.start < 200 && iv.end > 100);
    assert.equal(bin.featureCount, overlaps ? 1200 : 0); // overlapping parts still count once
  }
});

test("contextRestrictions is paged with a true total", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const snapshot = (await rt.call("queryWindow", QUERY)).at(-1)?.payload as ViewSnapshot;
  const page = snapshot.contextRestrictions;
  assert.ok(page.total >= page.items.length);
  assert.equal(page.offset, 0);
  // Every returned hit is an EcoRI-family hit on the current record.
  for (const hit of page.items) assert.equal(hit.recordId, "SYNPBR322");
  const narrow = (await rt.call("queryWindow", { ...QUERY, restrictionLimit: 1 })).at(-1)?.payload as ViewSnapshot;
  assert.equal(narrow.contextRestrictions.total, page.total);
  assert.ok(narrow.contextRestrictions.items.length <= 1);
});

test("selectedTranslations returns the CDS unit of the selected feature", async () => {
  const rt = runtime();
  const dataset = await attachParsed(rt, DEMO_GENBANK);
  const tet = dataset.records[0]?.features.find((f) => f.type === "CDS" && (f.qualifiers.gene ?? []).includes("tet"));
  assert.ok(tet);
  const snapshot = (await rt.call("queryWindow", {
    ...QUERY,
    state: { ...VIEW_STATE, selectedFeatureId: tet.id },
  })).at(-1)?.payload as ViewSnapshot;
  assert.equal(snapshot.selectedFeature?.id, tet.id);
  assert.equal(snapshot.selectedTranslations.status, "ready");
  const units = snapshot.selectedTranslations.status === "ready" ? snapshot.selectedTranslations.value : [];
  assert.equal(units.length, 1);
  assert.equal(units[0]?.featureIds.includes(tet.id), true);
  assert.equal(units[0]?.derivedStatus, "ready");
  assert.equal(units[0]?.datasetRevision, snapshot.detail.datasetRevision);
  // Selecting nothing is a ready empty array, not an unavailable value.
  const none = (await rt.call("queryWindow", QUERY)).at(-1)?.payload as ViewSnapshot;
  assert.deepEqual(none.selectedTranslations, { status: "ready", value: [], reasonCode: null });
});

test("buildTiles streams batches whose last reply is the full result", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const replies = await rt.call("buildTiles", { recordId: "SYNPBR322" });
  assert.equal(replies[0]?.status, "progress");
  assert.equal(replies.at(-1)?.status, "success");
  const progressReplies = replies.filter((r) => r.status === "progress");
  assert.ok(progressReplies.length >= 1);
  const success = replies.at(-1)?.payload as { recordId: string; tiles: Array<{ level: number; bins: unknown[] }> };
  assert.equal(success.recordId, "SYNPBR322");
  assert.ok(success.tiles.length >= 2);
  const levels = progressReplies.flatMap((r) => (r.payload as { tiles?: unknown[] }).tiles ?? []);
  assert.equal(levels.length, success.tiles.length);
  // Tiles are only served once the success reply confirmed them.
  const snapshot = (await rt.call("queryWindow", QUERY)).at(-1)?.payload as ViewSnapshot;
  assert.equal(snapshot.statisticsTiles.length, success.tiles.length);
});

test("buildTiles honours cancellation at its yield points", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const out: WorkerReply[] = [];
  const pending = handleWorkerRequest(
    { schemaVersion: 1, requestId: 100, datasetRevision: "r1", viewRevision: 1, operation: "buildTiles", payload: { recordId: "SYNPBR322" } },
    rt.coordinator.handlers(),
    (reply) => {
      out.push(reply);
      // Cancel the moment the first batch is reported, i.e. mid-job.
      if (out.length === 1) rt.registry.cancel(100);
    },
    rt.registry,
  );
  await pending;
  assert.deepEqual(out.map((r) => r.status), ["progress", "cancelled"]);
  const snapshot = (await rt.call("queryWindow", QUERY)).at(-1)?.payload as ViewSnapshot;
  assert.deepEqual(snapshot.statisticsTiles, []);
});

test("queryWindow rejects an unknown record with a protocol error", async () => {
  const rt = runtime();
  await attachParsed(rt, DEMO_GENBANK);
  const replies = await rt.call("queryWindow", { ...QUERY, state: { ...VIEW_STATE, recordId: "nope" } });
  assert.equal(replies.at(-1)?.status, "error");
  assert.equal(replies.at(-1)?.error?.code, "UNKNOWN_RECORD");
});

test('queryWindow rejects a stale envelope or stale snapshot state explicitly', async () => {
  const rt = runtime();
  const dataset = await attachParsed(rt, DEMO_GENBANK);
  for (const staleState of [true, false]) {
    const replies = await rt.send({ schemaVersion: 1, requestId: staleState ? 200 : 201, datasetRevision: staleState ? dataset.manifest.datasetRevision : 'old', viewRevision: 1, operation: 'queryWindow', payload: { ...QUERY, state: { ...VIEW_STATE, datasetRevision: staleState ? 'old' : dataset.manifest.datasetRevision } } });
    assert.equal(replies.at(-1)?.error?.code, 'STALE_VIEW');
  }
});

test('focus changes reuse global analysis and ORF results until analysisRevision changes', async () => {
  const spy = vi.spyOn(coreJobs, 'coreJob');
  try {
    const rt = runtime(); await attachParsed(rt, DEMO_GENBANK);
    const enabled = { ...QUERY, analysisOptions: { ...QUERY.analysisOptions, orfEnabled: true } };
    await rt.call('queryWindow', enabled);
    await rt.call('queryWindow', { ...enabled, state: { ...VIEW_STATE, focusBp: 150 } });
    assert.equal(spy.mock.calls.filter(c => c[0] === 'global').length, 1);
    assert.equal(spy.mock.calls.filter(c => c[0] === 'orf').length, 1);
    await rt.call('queryWindow', { ...enabled, analysisRevision: 'a2' });
    assert.equal(spy.mock.calls.filter(c => c[0] === 'orf').length, 2);
  } finally { spy.mockRestore(); }
});
