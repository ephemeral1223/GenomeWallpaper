import { expect, test } from 'vitest';
import { base64Encode, NativeHostClient, webViewBridge, type HostStatePayload, type PausePayload, type WebViewBridgeLike } from '../src/host/native-host.ts';

interface Sent { schemaVersion: number; id: string; type: string; payload: Record<string, unknown> }

class FakeBridge implements WebViewBridgeLike {
  readonly sent: Sent[] = [];
  handler: ((request: Sent, bridge: FakeBridge) => void) | null = null;
  private listener: ((event: { data: unknown }) => void) | null = null;
  postMessage(message: unknown): void {
    const request = message as Sent;
    this.sent.push(request);
    this.handler?.(request, this);
  }
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void {
    expect(type).toBe('message');
    this.listener = listener;
  }
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void {
    expect(type).toBe('message');
    if (this.listener === listener) this.listener = null;
  }
  receive(data: unknown): void { this.listener?.({ data }); }
  reply(request: Sent, result: unknown): void {
    this.receive({ schemaVersion: 1, id: request.id, ok: true, result });
  }
  fail(request: Sent, code: string, message: string): void {
    this.receive({ schemaVersion: 1, id: request.id, ok: false, error: { code, message } });
  }
}

test('webViewBridge is the documented chrome.webview capability gate', () => {
  const bridge = new FakeBridge();
  expect(webViewBridge({} as Window)).toBeNull();
  expect(webViewBridge({ chrome: { webview: bridge } } as unknown as Window)).toBe(bridge);
});
test('a native dashboard activation opens the controller dashboard through its dedicated callback',()=>{
 const bridge=new FakeBridge();let opened=0;
 const client=new NativeHostClient(bridge,{onOpenDashboard:()=>opened++});
 bridge.receive({schemaVersion:2,type:'openDashboard',payload:{}});expect(opened).toBe(0);
 bridge.receive({schemaVersion:1,type:'openDashboard',payload:{}});expect(opened).toBe(1);
 client.dispose();bridge.receive({schemaVersion:1,type:'openDashboard',payload:{}});expect(opened).toBe(1);
});

test('a request uses the schemaVersion 1 envelope and resolves with the same id', async () => {
  const bridge = new FakeBridge();
  const client = new NativeHostClient(bridge);
  const pending = client.request<{ pong: boolean }>('ping', { answer: 42 });
  expect(bridge.sent).toHaveLength(1);
  const sent = bridge.sent[0]!;
  expect(sent.schemaVersion).toBe(1);
  expect(sent.type).toBe('ping');
  expect(sent.payload).toEqual({ answer: 42 });
  expect(sent.id).toMatch(/^web-1-/);
  bridge.reply(sent, { pong: true });
  await expect(pending).resolves.toEqual({ pong: true });
  client.dispose();
});

test('hostState and pause arrive without an id and reach their callbacks', () => {
  const bridge = new FakeBridge();
  const states: HostStatePayload[] = [];
  const pauses: PausePayload[] = [];
  const client = new NativeHostClient(bridge, { onHostState: state => states.push(state), onPause: pause => pauses.push(pause) });
  bridge.receive({ schemaVersion: 1, type: 'hostState', payload: { role: 'controller', displayId: 'primary', nativeAvailable: true, settings: { autoTravel: false } } });
  bridge.receive({ schemaVersion: 1, type: 'pause', payload: { isPaused: true, reason: 'manual' } });
  expect(states).toEqual([{ role: 'controller', displayId: 'primary', nativeAvailable: true, settings: { autoTravel: false } }]);
  expect(pauses).toEqual([{ isPaused: true, reason: 'manual' }]);
  expect(client.hostState.role).toBe('controller');
  client.dispose();
});

test('selectFiles treats cancellation as a value, not an error', async () => {
  const bridge = new FakeBridge();
  const client = new NativeHostClient(bridge);
  const pending = client.selectFiles();
  bridge.reply(bridge.sent[0]!, { selectionId: null, files: [] });
  await expect(pending).resolves.toEqual({ selectionId: null, files: [] });
  client.dispose();
});

test('failed native operations reject with the host error code', async () => {
  const bridge = new FakeBridge();
  const client = new NativeHostClient(bridge);
  const pending = client.request('navigate', {});
  bridge.fail(bridge.sent[0]!, 'DATASET_REVISION_MISMATCH', 'stale revision');
  await expect(pending).rejects.toMatchObject({ code: 'DATASET_REVISION_MISMATCH', message: 'stale revision' });
  client.dispose();
});

test('readAllSourceFile requests 128 KiB chunks and assembles the exact bytes', async () => {
  const source = new Uint8Array(150_000);
  for (let index = 0; index < source.length; index++) source[index] = (index * 31) & 0xff;
  const bridge = new FakeBridge();
  bridge.handler = (request, target) => {
    if (request.type !== 'readSourceChunk') return;
    const payload = request.payload as { offset: number; length: number };
    const end = Math.min(payload.offset + payload.length, source.length);
    target.reply(request, { offset: payload.offset, bytesBase64: base64Encode(source.subarray(payload.offset, end)), eof: end === source.length });
  };
  const client = new NativeHostClient(bridge);
  const bytes = await client.readAllSourceFile('sel-1', { sourceFileId: 'file-1', displayName: 'pbr322.gb', byteLength: source.length });
  expect(new Uint8Array(bytes)).toEqual(source);
  expect(bridge.sent.map(sent => (sent.payload as { offset: number }).offset)).toEqual([0, 131_072]);
  client.dispose();
});

test('saveSettings carries the display id and a partial patch', async () => {
  const bridge = new FakeBridge();
  const client = new NativeHostClient(bridge);
  const pending = client.saveSettings('primary', { autoTravel: false, travelBpPerSecond: 0 });
  const sent = bridge.sent[0]!;
  expect(sent.type).toBe('saveSettings');
  expect(sent.payload).toEqual({ displayId: 'primary', patch: { autoTravel: false, travelBpPerSecond: 0 } });
  bridge.reply(sent, { autoTravel: false });
  await expect(pending).resolves.toEqual({ autoTravel: false });
  client.dispose();
});

test('dispose ends the listener and rejects every pending request', async () => {
  const bridge = new FakeBridge();
  const client = new NativeHostClient(bridge);
  const pending = client.request('selectFiles', {});
  client.dispose();
  await expect(pending).rejects.toMatchObject({ code: 'NATIVE_HOST_CLOSED' });
  bridge.receive({ schemaVersion: 1, type: 'pause', payload: { isPaused: true, reason: 'manual' } });
  expect(bridge.sent).toHaveLength(1);
});

test('invalid host envelopes and nonboolean pause values cannot resume a page', () => {
  const bridge = new FakeBridge();
  const pauses: PausePayload[] = [];
  const client = new NativeHostClient(bridge, { onPause: pause => pauses.push(pause) });
  bridge.receive({ schemaVersion: 1, type: 'pause', payload: { isPaused: true, reason: 'host' } });
  bridge.receive({ schemaVersion: 2, type: 'pause', payload: { isPaused: false, reason: 'host' } });
  bridge.receive({ schemaVersion: 1, type: 'pause', payload: { isPaused: 0, reason: 'host' } });
  expect(pauses.map(pause => pause.isPaused)).toEqual([true]);
  client.dispose();
});
