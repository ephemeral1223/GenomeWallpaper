import { describe, expect, test } from "vitest";
import type { DatasetManifest, Feature, RecordSummary } from "@genome-wallpaper/core";
import { BridgeClient, BridgeError, type BridgeFetch } from "./client.ts";
import { loadBridgeView, mergeFeaturePages } from "./load.ts";
import { parseBridgeUrl } from "./url.ts";

const TOKEN = "a".repeat(64);
const ENDPOINT = parseBridgeUrl("http://127.0.0.1:17853/v1/" + TOKEN + "/")!;

function record(overrides: Partial<RecordSummary> = {}): RecordSummary {
  return {
    id: "SYNPBR322",
    name: "pBR322",
    accession: "J01749",
    lengthBp: 4361,
    molecule: "DNA",
    topology: "circular",
    topologySource: "imported",
    strandedness: "double",
    annotationStatus: "provided",
    sourceFileIds: ["demo-pbr322"],
    ...overrides,
  };
}

function manifest(summary: RecordSummary): DatasetManifest {
  return {
    schemaVersion: 1,
    datasetId: "ds-demo",
    datasetRevision: "rev-demo",
    createdAtUtc: "2026-11-01T00:00:00.000Z",
    title: "demo",
    sourceFiles: [],
    records: [summary],
    importerVersion: "0.2.0",
    algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: false },
  };
}

function featureWithParts(id: string, ranges: [number, number][]): Feature {
  const parts = ranges.map(([start, end], index) => ({
    start,
    end,
    sourcePartId: id + ":" + index,
    strand: "+" as const,
    phase: null,
    partialStart: false,
    partialEnd: false,
  }));
  return {
    id,
    recordId: "SYNPBR322",
    type: "gene",
    label: id,
    parentIds: [],
    location: { kind: "range", start: ranges[0]![0], end: ranges[0]![1], startFuzz: "exact", endFuzz: "exact" },
    rawLocation: ranges.map(([start, end]) => start + ".." + end).join(","),
    parts,
    sourceParts: [],
    biologicalPartOrder: parts.map((_, index) => index),
    strand: "+",
    qualifiers: {},
    evidence: "imported",
    sourceFileIds: ["demo-pbr322"],
    extractionStatus: "exact",
    diagnosticCodes: [],
  };
}

function feature(id: string, start: number, end: number): Feature {
  return {
    id,
    recordId: "SYNPBR322",
    type: "gene",
    label: id,
    parentIds: [],
    location: { kind: "range", start, end, startFuzz: "exact", endFuzz: "exact" },
    rawLocation: start + ".." + end,
    parts: [{ start, end, sourcePartId: id + ":1", strand: "+", phase: null, partialStart: false, partialEnd: false }],
    sourceParts: [],
    biologicalPartOrder: [0],
    strand: "+",
    qualifiers: {},
    evidence: "imported",
    sourceFileIds: ["demo-pbr322"],
    extractionStatus: "exact",
    diagnosticCodes: [],
  };
}

interface BridgeHarness {
  client: BridgeClient;
  calls: { endpoint: string; params: Record<string, string> }[];
  setFeatures(items: Feature[]): void;
  setFeatureTotal(total: number): void;
}

function harness(): BridgeHarness {
  const calls: { endpoint: string; params: Record<string, string> }[] = [];
  let features: Feature[] = [];
  let featureTotal: number | null = null;
  const fetchImpl: BridgeFetch = async (url) => {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter((part) => part.length > 0);
    const endpoint = segments[segments.length - 1] ?? "";
    const params: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      params[key] = value;
    });
    calls.push({ endpoint, params });
    if (endpoint === "sequence") {
      const start = Number(params.start);
      const end = Number(params.end);
      const bytes = new TextEncoder().encode("A".repeat(Math.max(0, end - start)));
      const headers: Record<string, string> = {
        "X-DNAWALL-Dataset-Revision": parsed.searchParams.get("datasetRevision") ?? "",
        "X-DNAWALL-Record-Id": params.recordId ?? "",
        "X-DNAWALL-Start": String(start),
        "X-DNAWALL-End": String(end),
      };
      return {
        ok: true,
        status: 200,
        text: async () => "",
        arrayBuffer: async () => bytes.buffer as ArrayBuffer,
        headers: { get: (name: string) => headers[name] ?? null },
      };
    }
    if (endpoint === "features") {
      const start = Number(params.start);
      const end = Number(params.end);
      const overlapping = features.filter((item) => item.parts.some((part) => part.start < end && part.end > start));
      const offset = Number(params.offset ?? 0);
      const limit = Number(params.limit ?? 200);
      const body = {
        schemaVersion: 1,
        datasetRevision: params.datasetRevision,
        recordId: params.recordId,
        total: featureTotal ?? overlapping.length,
        offset,
        limit,
        items: overlapping.slice(offset, offset + limit),
      };
      return { ok: true, status: 200, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "application/json" } };
    }
    if (endpoint === "tiles") {
      const body = {
        schemaVersion: 1,
        datasetRevision: params.datasetRevision,
        recordId: params.recordId,
        level: Number(params.level),
        tileIndex: Number(params.tileIndex),
        binSizeBp: 256,
        bins: [],
      };
      return { ok: true, status: 200, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "application/json" } };
    }
    throw new Error("unexpected endpoint " + endpoint);
  };
  return {
    client: new BridgeClient({ endpoint: ENDPOINT, fetchImpl }),
    calls,
    setFeatures: (items) => { features = items; },
    setFeatureTotal: (total) => { featureTotal = total; },
  };
}

describe("loadBridgeView", () => {
  test('loads every feature page before handing a dataset to the production worker', async () => {
    const bridge = harness();
    bridge.setFeatures(Array.from({ length: 1501 }, (_, i) => feature('dense-' + i, 10, 20)));
    const data = await loadBridgeView(bridge.client, { manifest: manifest(record()), recordId: 'SYNPBR322', focusBp: 99, detailWindowBp: 56, contextWindowBp: 2048 });
    expect(data.dataset.records[0]?.features.length).toBe(1501);
    expect(new Set(data.dataset.records[0]?.features.map(f => f.id)).size).toBe(1501);
    const full = bridge.calls.filter(c => c.endpoint === 'features' && c.params.end === '4361' && c.params.start === '0');
    expect(full.map(c => c.params.offset)).toEqual(['0', '1000']);
  });
  test("reads detail, context, features and the focus tile of a circular record", async () => {
    const bridge = harness();
    const data = await loadBridgeView(bridge.client, {
      manifest: manifest(record()),
      recordId: "SYNPBR322",
      focusBp: 99,
      detailWindowBp: 56,
      contextWindowBp: 2048,
    });
    expect(data.datasetRevision).toBe("rev-demo");
    expect(data.record.id).toBe("SYNPBR322");
    expect(data.detail.map((slice) => [slice.start, slice.end])).toEqual([[72, 128]]);
    expect(data.context.map((slice) => [slice.start, slice.end])).toEqual([[3437, 4361], [0, 1124]]);
    expect(data.detail[0]!.sequence.byteLength).toBe(56);
    expect(data.context.map((slice) => slice.sequence.byteLength)).toEqual([924, 1124]);
    const sequences = bridge.calls.filter((call) => call.endpoint === "sequence").map((call) => [Number(call.params.start), Number(call.params.end)]);
    expect(sequences).toEqual([[0, 4361], [72, 128], [3437, 4361], [0, 1124]]);
    const pages = bridge.calls.filter((call) => call.endpoint === "features");
    expect(pages.map((call) => [Number(call.params.start), Number(call.params.end)])).toEqual([[0, 4361], [3437, 4361], [0, 1124]]);
    expect(pages.every((call) => call.params.datasetRevision === "rev-demo" && call.params.recordId === "SYNPBR322")).toBe(true);
    const tiles = bridge.calls.filter((call) => call.endpoint === "tiles");
    expect(tiles).toHaveLength(1);
    expect(tiles[0]!.params.level).toBe("0");
    expect(tiles[0]!.params.tileIndex).toBe("0");
    expect(data.tile?.tileIndex).toBe(0);
  });

  test("rejects an unknown record without issuing any request", async () => {
    const bridge = harness();
    await expect(
      loadBridgeView(bridge.client, {
        manifest: manifest(record()),
        recordId: "MISSING",
        focusBp: 0,
        detailWindowBp: 56,
        contextWindowBp: 2048,
      }),
    ).rejects.toMatchObject({ code: "RECORD_NOT_FOUND" });
    expect(bridge.calls).toHaveLength(0);
  });

  test("clamps a linear record shorter than the context window", async () => {
    const bridge = harness();
    const data = await loadBridgeView(bridge.client, {
      manifest: manifest(record({ lengthBp: 400, topology: "linear", topologySource: "userOverride" })),
      recordId: "SYNPBR322",
      focusBp: 0,
      detailWindowBp: 56,
      contextWindowBp: 2048,
    });
    expect(data.detail.map((slice) => [slice.start, slice.end])).toEqual([[0, 56]]);
    expect(data.context.map((slice) => [slice.start, slice.end])).toEqual([[0, 400]]);
    expect(data.contextBp).toBe(400);
  });

  test("rejects focus outside the record", async () => {
    const bridge = harness();
    await expect(
      loadBridgeView(bridge.client, {
        manifest: manifest(record({ lengthBp: 400 })),
        recordId: "SYNPBR322",
        focusBp: 400,
        detailWindowBp: 56,
        contextWindowBp: 2048,
      }),
    ).rejects.toBeInstanceOf(BridgeError);
    expect(bridge.calls).toHaveLength(0);
  });
});

describe("mergeFeaturePages", () => {
  test("counts a feature that straddles the origin once", async () => {
    const straddler = featureWithParts("f-straddle", [[4340, 4361], [0, 20]]);
    const inside = feature("f-inside", 100, 200);
    const bridge = harness();
    bridge.setFeatures([straddler, inside]);
    const data = await loadBridgeView(bridge.client, {
      manifest: manifest(record()),
      recordId: "SYNPBR322",
      focusBp: 0,
      detailWindowBp: 56,
      contextWindowBp: 2048,
    });
    const merged = mergeFeaturePages(data.contextFeatures);
    expect(merged.items.map((item) => item.id)).toEqual(["f-straddle", "f-inside"]);
    expect(merged.incomplete).toBe(false);
  });

  test("flags truncation when a page reports more hits than it returns", () => {
    const page = {
      schemaVersion: 1 as const,
      datasetRevision: "rev-demo",
      recordId: "SYNPBR322",
      total: 5,
      offset: 0,
      limit: 2,
      items: [feature("f1", 1, 2), feature("f2", 3, 4)],
    };
    const merged = mergeFeaturePages([page]);
    expect(merged.items).toHaveLength(2);
    expect(merged.incomplete).toBe(true);
  });
});
