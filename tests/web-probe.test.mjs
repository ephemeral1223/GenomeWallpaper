import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { File } from 'node:buffer';

const root = new URL('../dist/we/', import.meta.url);
await import(new URL('probe-core.js', root));
const C = globalThis.DNAProbeCore;
const revision = 'probe-v1';
const base = 'http://127.0.0.1:17853/v1/' + 'a'.repeat(64) + '/';
const instanceA = '00000000-0000-4000-8000-000000000001';
const instanceB = '00000000-0000-4000-8000-000000000002';
const tick = () => new Promise(resolve => setImmediate(resolve));
function manifest() {
  return { schemaVersion: 1, datasetId: 'compat-fixture', datasetRevision: revision, createdAtUtc: '2026-10-31T00:00:00Z',
    title: 'SYNTHETIC CAPABILITY PROBE', importerVersion: 'probe-test', sourceFiles: [], algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: false, statisticsTiles: false, navigationState: true },
    records: Object.entries(C.sequences).map(([id, sequence]) => ({ id, name: id, accession: null, lengthBp: sequence.length,
      molecule: 'DNA', topology: 'linear', topologySource: 'imported', strandedness: 'single', annotationStatus: 'notProvided', sourceFileIds: [] })) };
}
function state(seq = 1, instance = instanceA, recordId = 'probe', focusBp = 3) {
  return { schemaVersion: 1, bridgeInstanceId: instance, stateRevision: seq, datasetId: 'compat-fixture', datasetRevision: revision,
    status: 'ready', navigation: { navCommandSeq: seq, datasetRevision: revision, recordId, focusBp,
      selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: true } };
}
function fixtureFetch(server) {
  return async (input, options) => {
    const url = new URL(input); server.requests.push(url.pathname.split('/').at(-1));
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    if (server.failure) throw new Error('private URL must never appear in observations: ' + base);
    const headers = new Headers({ 'X-DNAWALL-Dataset-Revision': server.badRevision ? 'other' : revision });
    if (url.pathname.endsWith('/state')) return Response.json(server.state, { headers });
    if (url.pathname.endsWith('/manifest')) return Response.json(server.manifest || manifest(), { headers });
    assert.ok(url.pathname.endsWith('/sequence'));
    assert.equal(url.searchParams.get('datasetRevision'), revision);
    const id = url.searchParams.get('recordId'), start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'));
    headers.set('Content-Type', 'application/octet-stream'); headers.set('X-DNAWALL-Record-Id', id);
    headers.set('X-DNAWALL-Start', String(start)); headers.set('X-DNAWALL-End', String(end));
    let data = new TextEncoder().encode(C.sequences[id].slice(start, end));
    if (server.corrupt && id === 'render56') data[0] = 85;
    return new Response(data, { headers });
  };
}
function fakeTimers() {
  let id = 0, now = 0; const tasks = new Map();
  return { setTimeout(fn, delay) { tasks.set(++id, { fn, at: now + delay }); return id; }, clearTimeout(key) { tasks.delete(key); },
    get delays() { return [...tasks.values()].map(t => t.at - now); },
    runNext() { const [key, task] = [...tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0] || [];
      assert.ok(task, 'expected a scheduled timer'); tasks.delete(key); const delay = task.at - now; now = task.at; task.fn(); return delay; } };
}

test('only a literal valid loopback pairing URL is accepted; report strings redact credentials', () => {
  assert.equal(C.parseBase(base), base);
  for (const invalid of [base.replace('http:', 'https:'), base.replace('127.0.0.1', 'localhost'),
    'http://127.0.0.1:17853@remote.invalid/v1/' + 'a'.repeat(64) + '/', base + '?x=1', base + '#x',
    base.replace(':17853', ':80'), base.replace('a'.repeat(64), 'short'), base.replace('/v1/', '/v2/')]) {
    assert.throws(() => C.parseBase(invalid), { code: 'BRIDGE_URL_INVALID' });
  }
  assert.equal(JSON.stringify(C.redact({ error: base, token: 'a'.repeat(64) })).includes('a'.repeat(64)), false);
  assert.equal(JSON.stringify(C.redact({ error: base })).includes('127.0.0.1'), false);
});

test('WE property wrappers merge delta without dropping 0 or false', () => {
  const first = C.mergeProperties({}, { bridgeurl: { value: base }, autotravel: { value: true }, travelspeed: { value: 12 } });
  const next = C.mergeProperties(first, { autotravel: { value: false }, travelspeed: { value: 0 }, locale: { value: 'zh-CN' } });
  assert.equal(next.bridgeurl, base); assert.equal(next.autotravel, false); assert.equal(next.travelspeed, 0);
  assert.equal(C.mergeProperties(next, { bridgeurl: { value: '' } }).bridgeurl, '');
  assert.equal(C.mergeProperties(next, { travelspeed: 999 }).travelspeed, 0);
});

test('clock limits actual draw decisions across refresh rates, and resume excludes paused time', () => {
  for (const refresh of [60, 120, 144]) {
    const clock = new C.FrameClock(); clock.targetFps = 60; clock.hostFps = 15;
    let draws = 0, elapsed = 0;
    for (let i = 0; i <= refresh * 10; i++) { const frame = clock.tick(i * 1000 / refresh); if (frame.draw) draws++; elapsed += frame.deltaSeconds; }
    assert.ok(draws >= 150 && draws <= 152, `draws=${draws}, refresh=${refresh}`);
    assert.ok(Math.abs(elapsed - 10) < 0.08, `elapsed=${elapsed}`);
    clock.setPaused(true); assert.equal(clock.tick(40000).draw, false);
    clock.setPaused(false); assert.equal(clock.tick(50000).deltaSeconds, 0);
    assert.ok(clock.tick(50100).deltaSeconds <= 0.101);
  }
});

test('full bridge snapshot commits atomically, navigation is instance scoped and duplicated polls do not navigate', async () => {
  const server = { state: state(), requests: [] }, navigations = [], snapshots = [], verified = [];
  const client = new C.BridgeClient({ fetch: fixtureFetch(server), onNavigation: nav => navigations.push(nav),
    onSnapshot: snapshot => snapshots.push(snapshot), verifyBuffer: async buffer => { verified.push(buffer.byteLength); } });
  client.setBase(base); await client.pollOnce();
  assert.deepEqual(verified.sort((a, b) => a - b), [23, 56]); assert.equal(snapshots.length, 1); assert.equal(navigations.length, 1);
  assert.equal(new TextDecoder().decode(client.snapshot.sequences.render56), C.sequences.render56);
  await client.pollOnce(); assert.equal(navigations.length, 1); assert.equal(snapshots.length, 1);
  server.state = state(9, instanceA, 'render56', 20); await client.pollOnce(); assert.equal(navigations.at(-1).focusBp, 20);
  server.state = state(1, instanceB); await client.pollOnce(); assert.equal(navigations.length, 3); assert.equal(client.lastNav, 1);
  assert.equal(snapshots.length, 2); client.stop();
});

test('corrupt data, mutated commands and revision mismatch cannot replace the last verified snapshot', async () => {
  const server = { state: state(), requests: [] }, navigations = [];
  const client = new C.BridgeClient({ fetch: fixtureFetch(server), onNavigation: nav => navigations.push(nav) });
  client.setBase(base); await client.pollOnce(); const previous = client.snapshot;
  server.state.navigation.focusBp = 4;
  await assert.rejects(client.pollOnce(), { code: 'NAVIGATION_MUTATED_WITHOUT_SEQUENCE' });
  assert.equal(navigations.length, 1);
  server.state = state(1, instanceB); server.corrupt = true;
  await assert.rejects(client.pollOnce(), { code: 'SEQUENCE_BYTES_INVALID' }); assert.equal(client.snapshot, previous);
  server.corrupt = false; server.badRevision = true;
  await assert.rejects(client.pollOnce(), { code: 'RESPONSE_REVISION_MISMATCH' }); assert.equal(client.snapshot, previous);
  client.stop();
});

test('disconnect retries use 1/2/5s, retain data, then revalidate on recovery without replaying a command', async () => {
  const timers = fakeTimers(), statuses = [], navigations = [], server = { state: state(), requests: [] };
  const client = new C.BridgeClient({ fetch: fixtureFetch(server), ...timers, onStatus: (status, code) => statuses.push([status, code]),
    onNavigation: nav => navigations.push(nav) });
  client.setBase(base); await client.pollOnce(); const previous = client.snapshot;
  server.failure = true; client.start(); assert.equal(timers.runNext(), 0); await tick();
  assert.equal(client.connected, false); assert.equal(client.snapshot, previous); assert.equal(timers.runNext(), 1000); await tick();
  assert.equal(timers.runNext(), 2000); await tick(); assert.equal(timers.runNext(), 5000); await tick();
  server.failure = false; assert.equal(timers.runNext(), 5000); await tick();
  assert.equal(client.connected, true); assert.equal(navigations.length, 1);
  assert.ok(server.requests.filter(path => path === 'manifest').length >= 2);
  assert.ok(statuses.some(([status]) => status === 'disconnected')); client.stop();
});

test('address changes abort old reads, and requests time out after three seconds', async () => {
  const timers = fakeTimers(); let oldSignal;
  const client = new C.BridgeClient({ ...timers, fetch: async (_url, options) => new Promise((_resolve, reject) => {
    oldSignal = options.signal; options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }) });
  client.setBase(base); let pending = client.pollOnce(); client.setBase(base.replace(':17853', ':17854'));
  assert.equal(oldSignal.aborted, true); await assert.rejects(pending, { code: 'STALE_RESPONSE' });
  pending = client.pollOnce(); assert.equal(timers.runNext(), 3000);
  await assert.rejects(pending, { code: 'BRIDGE_TIMEOUT' }); client.stop();
});

test('browser numeric exception codes cannot become public report error codes', async () => {
  const client = new C.BridgeClient({ fetch: async () => { throw { code: 20, message: base }; } });
  client.setBase(base);
  await assert.rejects(client.pollOnce(), error => {
    assert.equal(error.code, 'BRIDGE_REQUEST_FAILED');
    assert.equal(error.message, 'BRIDGE_REQUEST_FAILED');
    return true;
  });
  client.stop();
});

test('default bridge timers retain browser API receiver semantics on connect and cancel', async () => {
  const timers = fakeTimers(), sandboxRoot = {}, statuses = [];
  const context = vm.createContext({ globalThis: sandboxRoot, Uint8Array, AbortController, URL,
    setTimeout: function (callback, delay) {
      if (this !== undefined) throw new TypeError('Illegal invocation');
      return timers.setTimeout(callback, delay);
    },
    clearTimeout: function (id) {
      if (this !== undefined) throw new TypeError('Illegal invocation');
      timers.clearTimeout(id);
    } });
  vm.runInContext(await readFile(new URL('probe-core.js', root), 'utf8'), context);
  const client = new sandboxRoot.DNAProbeCore.BridgeClient({ fetch: async () => { throw new Error('offline'); },
    onStatus: status => statuses.push(status) });
  client.start(); client.setBase(base);
  assert.equal(timers.runNext(), 0); await tick();
  assert.deepEqual(statuses, ['connecting', 'disconnected']);
  assert.deepEqual(timers.delays, [1000]);
  client.stop(); assert.deepEqual(timers.delays, []);
});

test('classic worker transfers an actual buffer back and validates bytes, checksum and revisions', async () => {
  const source = await readFile(new URL('assets/probe-worker.js', root), 'utf8');
  const worker = new Worker(`const { parentPort } = require('node:worker_threads'); globalThis.self=globalThis;
    self.postMessage=(message, transfer)=>parentPort.postMessage(message, transfer);
    parentPort.on('message', data=>self.onmessage({data}));\n${source}`, { eval: true });
  try {
    const bytes = Uint8Array.from({ length: 131079 }, (_, i) => (i * 7 + 3) & 255), expected = bytes.slice();
    const request = { schemaVersion: 1, requestId: 5, datasetRevision: revision, viewRevision: 7, operation: 'analyse', payload: { buffer: bytes.buffer } };
    const response = new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
    worker.postMessage(request, [bytes.buffer]); assert.equal(bytes.buffer.byteLength, 0);
    const reply = await response; const result = C.validateWorkerReply(reply, request, expected);
    assert.equal(result.buffer.byteLength, expected.length);
    assert.throws(() => C.validateWorkerReply({ ...reply, viewRevision: 6 }, request, expected), { code: 'WORKER_ENVELOPE_INVALID' });
    assert.throws(() => C.validateWorkerReply({ ...reply, payload: { ...result, buffer: undefined } }, request, expected), { code: 'WORKER_RESULT_INVALID' });
  } finally { await worker.terminate(); }
});

function makePage() {
  const elements = new Map(), rafs = new Map(), timers = fakeTimers(), nativeMessages = [], messageHandlers = [];
  const documentHandlers = new Map(); let nextRaf = 0, vao = null, drawCount = 0;
  const gl = { VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, FLOAT: 6,
    DYNAMIC_DRAW: 7, COLOR_BUFFER_BIT: 8, LINES: 9, NO_ERROR: 0,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, deleteShader() {},
    createProgram: () => ({}), attachShader() {}, linkProgram() {}, getProgramParameter: () => true,
    createVertexArray: () => ({ attrs: new Set() }), bindVertexArray(value) { vao = value; }, createBuffer: () => ({}), bindBuffer() {},
    enableVertexAttribArray() {}, vertexAttribPointer(index) { assert.ok(vao, 'VAO must be bound before attributes'); vao.attrs.add(index); },
    getUniformLocation: () => ({}), viewport() {}, clearColor() {}, clear() {}, useProgram() {}, bufferData() {}, uniform1f() {},
    drawArrays(_mode, _first, count) { assert.ok(vao.attrs.has(0) && vao.attrs.has(1)); assert.ok(count > 0); drawCount++; }, getError: () => 0 };
  function element(id) {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', className: '', hidden: true, clientWidth: 960, clientHeight: 340,
      width: 960, height: 340, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; }, getContext: () => gl, click() {} });
    return elements.get(id);
  }
  const window = { devicePixelRatio: 1, location: { search: '', pathname: '/index.html' }, addEventListener() {},
    chrome: { webview: { postMessage: message => nativeMessages.push(message), addEventListener: (_event, fn) => messageHandlers.push(fn) } } };
  const context = vm.createContext({ window, globalThis: window,
    document: { readyState: 'loading', hidden: false, getElementById: element, createElement: () => element('anchor'),
      addEventListener: (name, fn) => documentHandlers.set(name, fn) },
    navigator: { userAgent: 'node-test-not-real-browser', language: 'en' }, history: { replaceState() {} },
    URL, URLSearchParams, TextEncoder, TextDecoder, ArrayBuffer, Uint8Array, Float32Array, Blob, File,
    AbortController, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    requestAnimationFrame(fn) { rafs.set(++nextRaf, fn); return nextRaf; }, cancelAnimationFrame(id) { rafs.delete(id); },
    Worker: class { constructor() { throw new Error('No browser Worker in this test; round-trip tested separately'); } },
    fetch() { throw new Error('Unexpected network'); } });
  return { context, window, elements, nativeMessages, messageHandlers, documentHandlers, rafs, timers,
    get drawCount() { return drawCount; }, runFrame(now) { const [id, fn] = rafs.entries().next().value; rafs.delete(id); fn(now); } };
}

test('early WE callbacks survive DOM load; VAO draws, actual caps apply, native pause and correlated report acknowledgement work', async () => {
  const page = makePage();
  vm.runInContext(await readFile(new URL('probe-bootstrap.js', root), 'utf8'), page.context);
  assert.equal(typeof page.window.wallpaperPropertyListener.applyUserProperties, 'function');
  page.window.wallpaperPropertyListener.applyUserProperties({ autotravel: { value: false }, travelspeed: { value: 0 }, targetfps: { value: 60 } });
  page.window.wallpaperPropertyListener.applyGeneralProperties({ fps: 15 });
  vm.runInContext(await readFile(new URL('probe-core.js', root), 'utf8'), page.context);
  vm.runInContext(await readFile(new URL('probe.js', root), 'utf8'), page.context);
  page.documentHandlers.get('DOMContentLoaded')();
  await tick();
  assert.equal(page.elements.get('status-fileapi').textContent, 'PASS');
  for (let i = 0; i <= 120; i++) page.runFrame(i * 1000 / 120);
  assert.ok(page.drawCount >= 15 && page.drawCount <= 17);
  assert.match(page.elements.get('recordContext').textContent, /focus=1 /);
  page.window.wallpaperPropertyListener.applyUserProperties({ locale: { value: 'zh-CN' } });
  assert.equal(page.elements.get('playState').textContent, 'Travel: paused');
  page.messageHandlers[0]({ data: { schemaVersion: 1, id: 'host-pause', type: 'pause', payload: { isPaused: true, reason: 'manual' } } });
  assert.equal(page.rafs.size, 0);
  assert.equal(page.nativeMessages.at(-1).id, 'host-pause');
  page.messageHandlers[0]({ data: { schemaVersion: 1, id: 'host-resume', type: 'pause', payload: { isPaused: false, reason: 'manual' } } });
  page.runFrame(60000); assert.match(page.elements.get('recordContext').textContent, /focus=1 /);
  page.elements.get('reportBtn').handlers.click(); const message = page.nativeMessages.at(-1);
  assert.equal(message.type, 'probeReport'); assert.equal(message.schemaVersion, 1); assert.equal(message.payload.overall, 'INCOMPLETE');
  assert.ok(message.payload.checks.every(check => check.required === false));
  assert.ok(message.payload.checks.every(check => check.status !== 'PASS' || check.evidenceFiles.length > 0));
  const fileCheck = message.payload.checks.find(check => check.id === 'web.observed.fileapi');
  assert.equal(fileCheck.status, 'NOT_TESTED');
  assert.match(fileCheck.observed, /exact fixture bytes/);
  assert.equal(fileCheck.errorCode, 'OBSERVATION_EVIDENCE_NOT_REGISTERED');
  page.messageHandlers[0]({ data: { schemaVersion: 1, id: 'wrong-id', ok: true, result: { accepted: true } } });
  assert.equal(page.elements.get('status-report').textContent, 'NOT_TESTED');
  page.messageHandlers[0]({ data: { schemaVersion: 1, id: message.id, ok: true, result: { accepted: true } } });
  assert.equal(page.elements.get('status-report').textContent, 'PASS');
  assert.ok(JSON.parse(page.elements.get('reportBox').textContent).checks.every(check => check.status !== 'PASS' || check.evidenceFiles.length > 0));
});
