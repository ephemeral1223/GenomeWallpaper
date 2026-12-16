import { describe, expect, test } from "vitest";
import type { BridgeState, DatasetManifest, RecordSummary } from "@genome-wallpaper/core";
import { startBridge, startBridgeFromSearch } from "./boot.ts";
import type { BridgeFetch } from "./client.ts";

const BASE = "http://127.0.0.1:17853/v1/" + "b".repeat(64) + "/";

function record(): RecordSummary {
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
  };
}

function manifest(): DatasetManifest {
  return {
    schemaVersion: 1,
    datasetId: "ds-demo",
    datasetRevision: "rev-1",
    createdAtUtc: "2026-11-01T00:00:00.000Z",
    title: "demo",
    sourceFiles: [],
    records: [record()],
    importerVersion: "0.2.0",
    algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: false },
  };
}

function state(seq: number): BridgeState {
  return {
    schemaVersion: 1,
    bridgeInstanceId: "instance-1",
    stateRevision: seq,
    datasetId: "ds-demo",
    datasetRevision: "rev-1",
    status: "ready",
    navigation: {
      navCommandSeq: seq,
      datasetRevision: "rev-1",
      recordId: "SYNPBR322",
      focusBp: 99,
      selectedFeatureId: null,
      selectedRestrictionId: null,
      pauseTravel: true,
    },
  };
}

interface Timers {
  setTimer: (handler: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  size(): number;
}

function manualTimers(): Timers {
  const pending: { handler: () => void; ms: number }[] = [];
  return {
    setTimer: (handler, ms) => {
      const entry = { handler, ms };
      pending.push(entry);
      return entry;
    },
    clearTimer: (handle) => {
      const index = pending.indexOf(handle as { handler: () => void; ms: number });
      if (index >= 0) pending.splice(index, 1);
    },
    size: () => pending.length,
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function bridgeFetch(counter: { stateCalls: number }) {
  const calls: string[] = [];
  const fetchImpl: BridgeFetch = async (url) => {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter((part) => part.length > 0);
    const endpoint = segments[segments.length - 1] ?? "";
    calls.push(endpoint);
    const json = (body: unknown) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => "application/json" },
    });
    if (endpoint === "state") {
      counter.stateCalls += 1;
      return json(state(1));
    }
    if (endpoint === "manifest") return json(manifest());
    if (endpoint === "sequence") {
      const start = Number(parsed.searchParams.get("start"));
      const end = Number(parsed.searchParams.get("end"));
      const bytes = new TextEncoder().encode("A".repeat(Math.max(0, end - start)));
      const headers: Record<string, string> = {
        "X-DNAWALL-Dataset-Revision": parsed.searchParams.get("datasetRevision") ?? "",
        "X-DNAWALL-Record-Id": parsed.searchParams.get("recordId") ?? "",
        "X-DNAWALL-Start": String(start),
        "X-DNAWALL-End": String(end),
      };
      return { ok: true, status: 200, text: async () => "", arrayBuffer: async () => bytes.buffer as ArrayBuffer, headers: { get: (name: string) => headers[name] ?? null } };
    }
    if (endpoint === "features") {
      return json({ schemaVersion: 1, datasetRevision: "rev-1", recordId: "SYNPBR322", total: 0, offset: 0, limit: 256, items: [] });
    }
    if (endpoint === "tiles") {
      return json({ schemaVersion: 1, datasetRevision: "rev-1", recordId: "SYNPBR322", level: 0, tileIndex: 0, binSizeBp: 256, bins: [] });
    }
    throw new Error("unexpected endpoint " + endpoint);
  };
  return { fetchImpl, calls };
}

describe("startBridgeFromSearch", () => {
  test("ignores a page that was opened without a bridge", () => {
    expect(startBridgeFromSearch("?lang=zh")).toBeNull();
    expect(startBridgeFromSearch("")).toBeNull();
  });

  test("rejects an address that is not a loopback bridge URL", () => {
    expect(() => startBridge("http://localhost:17853/v1/" + "b".repeat(64) + "/")).toThrowError(/BRIDGE_URL_INVALID|bridge address/);
  });
});

describe("startBridge", () => {
  test("polls the host, applies one navigation and loads the bounded view", async () => {
    const timers = manualTimers();
    const transport = bridgeFetch({ stateCalls: 0 });
    const views: string[] = [];
    const identities: unknown[] = [];
    const boot = startBridge(BASE, {
      fetchImpl: transport.fetchImpl,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      onView: (view) => { views.push(view.recordId + "@" + view.focusBp + "/" + view.detailBp); identities.push({ instance: view.bridgeInstanceId, seq: view.navCommandSeq }); },
    });
    await flush();
    expect(boot.origin).toBe("http://127.0.0.1:17853");
    expect(boot.origin).not.toContain("b".repeat(64));
    expect(boot.session.lastAppliedSeq).toBe(1);
    expect(views).toEqual(["SYNPBR322@99/56"]);
    expect(identities).toEqual([{ instance: boot.session.retainedState?.bridgeInstanceId, seq: 1 }]);
    const kinds = boot.events.map((event) => event.kind);
    expect(kinds).toContain("manifest");
    expect(kinds).toContain("navigation");
    expect(kinds).toContain("view");
    expect(kinds).toContain("connected");
    expect(boot.events.some((event) => event.detail.includes("b".repeat(64)))).toBe(false);
    expect(transport.calls.filter((name) => name === "sequence")).toEqual(["sequence", "sequence", "sequence", "sequence"]);
    boot.stop();
    expect(boot.events[boot.events.length - 1]!.kind).toBe("stopped");
    expect(timers.size()).toBe(0);
  });

  test("does not re-apply a repeated navCommandSeq", async () => {
    const timers = manualTimers();
    const transport = bridgeFetch({ stateCalls: 0 });
    const boot = startBridge(BASE, {
      fetchImpl: transport.fetchImpl,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    await flush();
    const before = boot.events.filter((event) => event.kind === "navigation").length;
    expect(before).toBe(1);
    boot.stop();
    expect(boot.events.filter((event) => event.kind === "navigation")).toHaveLength(1);
  });
});
