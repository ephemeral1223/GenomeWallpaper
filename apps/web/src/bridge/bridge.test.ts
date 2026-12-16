import { describe, expect, test, vi } from "vitest";
import type { BridgeState, DatasetManifest, StatisticsTile } from "@genome-wallpaper/core";
import { BridgeClient, BridgeError, type BridgeFetch, type BridgeResponseLike } from "./client.ts";
import { BridgeSession } from "./session.ts";
import { parseBridgeUrl } from "./url.ts";

const TOKEN = "a".repeat(64);
const ENDPOINT = parseBridgeUrl("http://127.0.0.1:17853/v1/" + TOKEN + "/")!;

test('default HTTP transport preserves the browser fetch receiver', async () => {
  const state = bridgeState();
  vi.stubGlobal('fetch', function (this: unknown) {
    expect(this).toBe(globalThis);
    return Promise.resolve(jsonResponse(state));
  });
  try { expect(await new BridgeClient({ endpoint: ENDPOINT }).state()).toEqual(state); }
  finally { vi.unstubAllGlobals(); }
});

function jsonResponse(value: unknown, status = 200): BridgeResponseLike {
  const text = JSON.stringify(value);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
    headers: { get: () => null },
  };
}

function bytesResponse(bytes: Uint8Array, headers: Record<string, string>): BridgeResponseLike {
  return {
    ok: true,
    status: 200,
    text: async () => "",
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    headers: { get: (name) => headers[name] ?? null },
  };
}

function bridgeState(overrides: Partial<BridgeState> = {}): BridgeState {
  return {
    schemaVersion: 1,
    bridgeInstanceId: "instance-a",
    stateRevision: 1,
    datasetId: "demo-pbr322",
    datasetRevision: "rev-1",
    navigation: null,
    status: "ready",
    ...overrides,
  };
}

function manifestOf(datasetRevision: string): DatasetManifest {
  return {
    schemaVersion: 1,
    datasetId: "demo-pbr322",
    datasetRevision,
    createdAtUtc: "2026-11-01T00:00:00Z",
    title: "pBR322",
    sourceFiles: [],
    records: [],
    importerVersion: "0.2.0",
    algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: true },
  };
}

interface ManualTimers {
  setTimer: (handler: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  size: () => number;
  nextDelay: () => number | null;
  runNext: () => Promise<void>;
}

function manualTimers(): ManualTimers {
  const queue: { handler: () => void; ms: number }[] = [];
  return {
    size: () => queue.length,
    nextDelay: () => (queue.length === 0 ? null : queue[0]!.ms),
    setTimer: (handler, ms) => {
      queue.push({ handler, ms });
      return queue.length - 1;
    },
    clearTimer: () => {},
    runNext: async () => {
      const next = queue.shift();
      if (!next) throw new Error("no scheduled poll");
      next.handler();
      await settle();
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("bridge url", () => {
  test("accepts only the canonical loopback bridge address", () => {
    const endpoint = parseBridgeUrl("http://127.0.0.1:17853/v1/" + TOKEN + "/");
    expect(endpoint).toEqual({
      origin: "http://127.0.0.1:17853",
      port: 17853,
      token: TOKEN,
      baseUrl: "http://127.0.0.1:17853/v1/" + TOKEN + "/",
    });
    expect(parseBridgeUrl("http://127.0.0.1:17853/v1/" + TOKEN)).not.toBeNull();
    expect(parseBridgeUrl(" http://127.0.0.1:17853/v1/" + TOKEN + "/ ")).not.toBeNull();
  });

  test("rejects every non-canonical variant", () => {
    const bad = [
      "http://127.0.0.1:17853/v1/" + TOKEN.toUpperCase() + "/",
      "http://127.0.0.1:17853/v1/" + TOKEN.slice(1) + "/",
      "http://localhost:17853/v1/" + TOKEN + "/",
      "http://127.0.0.1:80/v1/" + TOKEN + "/",
      "http://127.0.0.1:017853/v1/" + TOKEN + "/",
      "https://127.0.0.1:17853/v1/" + TOKEN + "/",
      "http://user@127.0.0.1:17853/v1/" + TOKEN + "/",
      "http://127.0.0.1:17853/v1/" + TOKEN + "/?x=1",
      "http://127.0.0.1:17853/v1/" + TOKEN + "/#frag",
      "http://127.0.0.1:17853/v1/" + TOKEN + "/state",
      "",
    ];
    for (const value of bad) expect(parseBridgeUrl(value), value).toBeNull();
  });
});

describe("bridge client", () => {
  test("reads state from the tokenised endpoint", async () => {
    const urls: string[] = [];
    const body = bridgeState();
    const client = new BridgeClient({
      endpoint: ENDPOINT,
      fetchImpl: async (url) => {
        urls.push(url);
        return jsonResponse(body);
      },
    });
    await expect(client.state()).resolves.toEqual(body);
    expect(urls).toEqual([ENDPOINT.baseUrl + "state"]);
  });

  test("keeps the host error code and status", async () => {
    const client = new BridgeClient({
      endpoint: ENDPOINT,
      fetchImpl: async () => jsonResponse({ error: { code: "UNAUTHORIZED", message: "invalid token" } }, 401),
    });
    const error = await client.state().then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe("UNAUTHORIZED");
    expect((error as BridgeError).status).toBe(401);
  });

  test("reports a timeout distinctly from a transport failure", async () => {
    const client = new BridgeClient({
      endpoint: ENDPOINT,
      timeoutMs: 25,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    const error = await client.state().then(() => null, (reason: unknown) => reason);
    expect((error as BridgeError).code).toBe("BRIDGE_TIMEOUT");
  });

  test("validates sequence headers against the request", async () => {
    const bytes = new TextEncoder().encode("ACGTACGT");
    const good = new BridgeClient({
      endpoint: ENDPOINT,
      fetchImpl: async () =>
        bytesResponse(bytes, { "X-DNAWALL-Dataset-Revision": "rev-1", "X-DNAWALL-Record-Id": "r1", "X-DNAWALL-Start": "10", "X-DNAWALL-End": "18" }),
    });
    const window = await good.sequence({ datasetRevision: "rev-1", recordId: "r1", start: 10, end: 18 });
    expect(new TextDecoder().decode(window.sequence)).toBe("ACGTACGT");

    const shifted = new BridgeClient({
      endpoint: ENDPOINT,
      fetchImpl: async () =>
        bytesResponse(bytes, { "X-DNAWALL-Dataset-Revision": "rev-1", "X-DNAWALL-Record-Id": "r1", "X-DNAWALL-Start": "11", "X-DNAWALL-End": "19" }),
    });
    const error = await shifted
      .sequence({ datasetRevision: "rev-1", recordId: "r1", start: 10, end: 18 })
      .then(() => null, (reason: unknown) => reason);
    expect((error as BridgeError).code).toBe("BRIDGE_BAD_PAYLOAD");
    const wrongRevision = new BridgeClient({ endpoint: ENDPOINT, fetchImpl: async () => bytesResponse(bytes, { 'X-DNAWALL-Dataset-Revision':'old', 'X-DNAWALL-Record-Id':'r1', 'X-DNAWALL-Start':'10', 'X-DNAWALL-End':'18' }) });
    await expect(wrongRevision.sequence({ datasetRevision:'rev-1',recordId:'r1',start:10,end:18 })).rejects.toMatchObject({code:'BRIDGE_BAD_PAYLOAD'});
  });

  test('request deadline includes a response body that never completes', async () => {
    const client = new BridgeClient({ endpoint: ENDPOINT, timeoutMs: 15, fetchImpl: async () => ({ ...jsonResponse({}, 200), text: () => new Promise<string>(() => {}) }) });
    await expect(client.state()).rejects.toMatchObject({code:'BRIDGE_TIMEOUT'});
  });

  test("decodes a tile and rejects an unrelated payload", async () => {
    const tile: StatisticsTile = {
      schemaVersion: 1,
      datasetRevision: "rev-1",
      recordId: "r1",
      level: 0,
      tileIndex: 0,
      binSizeBp: 256,
      bins: [],
    };
    const client = new BridgeClient({ endpoint: ENDPOINT, fetchImpl: async () => jsonResponse(tile) });
    await expect(client.tile({ datasetRevision: "rev-1", recordId: "r1", level: 0, tileIndex: 0 })).resolves.toEqual(tile);

    const junk = new BridgeClient({ endpoint: ENDPOINT, fetchImpl: async () => jsonResponse({ nope: true }) });
    const error = await junk
      .tile({ datasetRevision: "rev-1", recordId: "r1", level: 0, tileIndex: 0 })
      .then(() => null, (reason: unknown) => reason);
    expect((error as BridgeError).code).toBe("BRIDGE_BAD_PAYLOAD");
  });
});

interface Harness {
  client: BridgeClient;
  calls: string[];
  setState: (value: BridgeState) => void;
  setManifest: (value: DatasetManifest | null) => void;
  failState: (value: boolean) => void;
  failManifest: (value: boolean) => void;
  timers: ManualTimers;
}

function harness(initialState: BridgeState, initialManifest: DatasetManifest | null): Harness {
  const calls: string[] = [];
  let state = initialState;
  let manifest = initialManifest;
  let stateFails = false;
  let manifestFails = false;
  const timers = manualTimers();
  const fetchImpl: BridgeFetch = async (url) => {
    const endpoint = url.slice(ENDPOINT.baseUrl.length);
    calls.push(endpoint);
    if (endpoint === "state") {
      if (stateFails) throw new Error("socket closed");
      return jsonResponse(state);
    }
    if (endpoint === "manifest") {
      if (manifestFails || manifest === null) throw new Error("socket closed");
      return jsonResponse(manifest);
    }
    throw new Error("unexpected endpoint " + endpoint);
  };
  return {
    calls,
    timers,
    client: new BridgeClient({ endpoint: ENDPOINT, fetchImpl }),
    setState: (value) => { state = value; },
    setManifest: (value) => { manifest = value; },
    failState: (value) => { stateFails = value; },
    failManifest: (value) => { manifestFails = value; },
  };
}

describe("bridge session", () => {
  test("applies a navigation command once per sequence number", async () => {
    const first = bridgeState({
      navigation: { navCommandSeq: 1, datasetRevision: "rev-1", recordId: "r1", focusBp: 3, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: true },
    });
    const h = harness(first, manifestOf("rev-1"));
    const applied: number[] = [];
    const connections: string[] = [];
    const session = new BridgeSession({
      client: h.client,
      setTimer: h.timers.setTimer,
      clearTimer: h.timers.clearTimer,
      onNavigation: (navigation) => applied.push(navigation.navCommandSeq),
      onConnection: (status) => connections.push(status),
    });
    session.start();
    await settle();
    expect(applied).toEqual([1]);
    expect(session.lastAppliedSeq).toBe(1);
    expect(session.status).toBe("connected");
    expect(connections).toEqual(["connected"]);

    await h.timers.runNext();
    expect(applied).toEqual([1]);

    h.setState({ ...first, stateRevision: 2, navigation: { ...first.navigation!, navCommandSeq: 2 } });
    await h.timers.runNext();
    expect(applied).toEqual([1, 2]);
    session.stop();
  });

  test("a new bridge instance clears the applied sequence and revalidates the manifest", async () => {
    const state = bridgeState({
      navigation: { navCommandSeq: 7, datasetRevision: "rev-1", recordId: "r1", focusBp: 5, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: false },
    });
    const h = harness(state, manifestOf("rev-1"));
    const applied: number[] = [];
    const datasets: string[] = [];
    const session = new BridgeSession({
      client: h.client,
      setTimer: h.timers.setTimer,
      clearTimer: h.timers.clearTimer,
      onDataset: (manifest) => {
        datasets.push(manifest.datasetRevision);
      },
      onNavigation: (navigation) => applied.push(navigation.navCommandSeq),
    });
    session.start();
    await settle();
    expect(applied).toEqual([7]);

    h.setState({
      ...state,
      bridgeInstanceId: "instance-b",
      stateRevision: 1,
      navigation: { ...state.navigation!, navCommandSeq: 1 },
    });
    await h.timers.runNext();
    expect(applied).toEqual([7, 1]);
    expect(datasets).toEqual(["rev-1", "rev-1"]);
    expect(h.calls.filter((call) => call === "manifest")).toHaveLength(2);
    session.stop();
  });

  test("a disconnect keeps the last snapshot and backs off 1/2/5/5 s", async () => {
    const state = bridgeState();
    const h = harness(state, manifestOf("rev-1"));
    const connections: string[] = [];
    const session = new BridgeSession({
      client: h.client,
      setTimer: h.timers.setTimer,
      clearTimer: h.timers.clearTimer,
      onConnection: (status) => connections.push(status),
    });
    session.start();
    await settle();
    expect(session.retainedState).not.toBeNull();

    h.failState(true);
    const delays: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      delays.push(h.timers.nextDelay() ?? -1);
      await h.timers.runNext();
    }
    expect(delays).toEqual([500, 1000, 2000, 5000]);
    expect(connections).toEqual(["connected", "disconnected"]);
    expect(session.status).toBe("disconnected");
    expect(session.retainedState?.datasetRevision).toBe("rev-1");
    session.stop();
  });

  test("never navigates on a revision the host cannot validate", async () => {
    const state = bridgeState({
      navigation: { navCommandSeq: 3, datasetRevision: "rev-2", recordId: "r1", focusBp: 1, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: true },
    });
    const h = harness(state, manifestOf("rev-1"));
    const applied: number[] = [];
    const session = new BridgeSession({
      client: h.client,
      setTimer: h.timers.setTimer,
      clearTimer: h.timers.clearTimer,
      onNavigation: (navigation) => applied.push(navigation.navCommandSeq),
    });
    session.start();
    await settle();
    expect(applied).toEqual([]);
    expect(session.lastAppliedSeq).toBe(0);
    expect(session.status).toBe("disconnected");
    expect(session.lastError?.code).toBe("REVISION_MISMATCH");
    session.stop();
  });
});
