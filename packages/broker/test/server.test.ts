import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  Method,
  Notif,
  ErrorCode,
  type Config,
  type AgentHello,
  type BrokerStatusResult,
  type BrowserHello,
  type JsonRpcRequest,
  type JsonRpcMessage,
  type JsonRpcSuccess,
  type JsonRpcErrorResponse,
} from '@browpilot/shared';
import { startServer, type BrokerServer } from '../src/server.js';
import { RELEASED_CHROME_EXTENSION_ID } from '../src/release-config.js';

const config: Config = { port: 0, token: 'secret-token', extensionId: 'pinnedextid' };
const ORIGIN = 'chrome-extension://pinnedextid';

let server: BrokerServer | null = null;

afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
});

function url(s: BrokerServer): string {
  return `ws://127.0.0.1:${s.port}`;
}

function once<T = JsonRpcMessage>(ws: WebSocket): Promise<T> {
  return new Promise((resolve) => {
    ws.once('message', (data) => resolve(JSON.parse(data.toString()) as T));
  });
}

function open(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

async function connectAgent(s: BrokerServer, token: string, sessionId: string): Promise<WebSocket> {
  const ws = new WebSocket(url(s));
  await open(ws);
  const hello: AgentHello = { type: 'hello', role: 'agent', token, sessionId };
  ws.send(JSON.stringify(hello));
  return ws;
}

async function connectBrowser(
  s: BrokerServer,
  instanceId = 'test-profile',
  label = 'Test',
): Promise<WebSocket> {
  const ws = new WebSocket(url(s), { headers: { Origin: ORIGIN } });
  await open(ws);
  const hello: BrowserHello = { type: 'hello', role: 'browser', extensionId: 'pinnedextid', instanceId, label };
  ws.send(JSON.stringify(hello));
  return ws;
}

describe('broker server', () => {
  it('accepts the released Chrome Store ID by default only with the matching extension Origin', async () => {
    server = await startServer(config);
    const mismatch = new WebSocket(url(server), { headers: { Origin: `chrome-extension://${RELEASED_CHROME_EXTENSION_ID}` } });
    await open(mismatch);
    mismatch.send(JSON.stringify({ type: 'hello', role: 'browser', extensionId: 'pinnedextid', instanceId: 'bad', label: 'Bad' }));
    expect(await new Promise<number>(resolve => mismatch.once('close', resolve))).toBe(4001);
    const valid = new WebSocket(url(server), { headers: { Origin: `chrome-extension://${RELEASED_CHROME_EXTENSION_ID}` } });
    await open(valid);
    valid.send(JSON.stringify({ type: 'hello', role: 'browser', extensionId: RELEASED_CHROME_EXTENSION_ID, instanceId: 'released-store', label: 'Store' }));
    await new Promise<void>(resolve => server!.onBrowserConnected(resolve));
    expect(server.router.connectedBrowserIds()).toContain('released-store');
    valid.close();
  });
  it('accepts a configured store ID only when its Origin matches its hello ID', async () => {
    const storeId = 'a'.repeat(32);
    server = await startServer({ ...config, extensionIds: [storeId] });
    const ws = new WebSocket(url(server), { headers: { Origin: `chrome-extension://${storeId}` } });
    await open(ws);
    ws.send(JSON.stringify({ type: 'hello', role: 'browser', extensionId: 'pinnedextid', instanceId: 'bad', label: 'Bad' }));
    expect(await new Promise<number>(resolve => ws.once('close', resolve))).toBe(4001);
    const valid = new WebSocket(url(server), { headers: { Origin: `chrome-extension://${storeId}` } });
    await open(valid);
    valid.send(JSON.stringify({ type: 'hello', role: 'browser', extensionId: storeId, instanceId: 'store', label: 'Store' }));
    await new Promise<void>(resolve => server!.onBrowserConnected(resolve));
    expect(server.router.connectedBrowserIds()).toContain('store');
    valid.close();
  });
  it('binds 127.0.0.1 and exposes the chosen ephemeral port', async () => {
    server = await startServer(config);
    expect(server.port).toBeGreaterThan(0);
    expect(server.host).toBe('127.0.0.1');
  });

  it('rejects a websocket upgrade carrying an http origin (DNS-rebinding defense)', async () => {
    server = await startServer(config);
    const ws = new WebSocket(url(server), { headers: { Origin: 'http://evil.example' } });
    const code = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('error', () => resolve(401));
    });
    expect(code).toBe(401);
  });

  it('closes an agent connection presenting a wrong token with UNAUTHORIZED', async () => {
    server = await startServer(config);
    const ws = new WebSocket(url(server));
    await open(ws);
    const hello: AgentHello = { type: 'hello', role: 'agent', token: 'wrong', sessionId: 's' };
    ws.send(JSON.stringify(hello));
    const code = await new Promise<number>((resolve) => ws.on('close', (c) => resolve(c)));
    expect(code).toBe(4001);
  });

  it('routes an agent request to the browser and relays the result', async () => {
    server = await startServer(config);
    const browser = await connectBrowser(server);
    const agent = await connectAgent(server, 'secret-token', 'sess-1');

    const req: JsonRpcRequest = { jsonrpc: '2.0', id: 1, method: Method.GET_TABS };
    agent.send(JSON.stringify(req));

    const fwd = await once<JsonRpcRequest>(browser);
    expect(fwd.method).toBe(Method.GET_TABS);
    const resp: JsonRpcSuccess = { jsonrpc: '2.0', id: fwd.id, result: { tabs: [{ id: 5 }] } };
    browser.send(JSON.stringify(resp));

    const agentResp = await once<JsonRpcSuccess<{ tabs: unknown[] }>>(agent);
    expect(agentResp.id).toBe(1);
    expect(agentResp.result.tabs).toEqual([{ id: 5 }]);
  });

  it('rejects pending agent requests with EXTENSION_DISCONNECTED when the browser drops', async () => {
    server = await startServer(config);
    const browser = await connectBrowser(server);
    const agent = await connectAgent(server, 'secret-token', 'sess-1');

    const req: JsonRpcRequest = { jsonrpc: '2.0', id: 7, method: Method.GET_TABS };
    agent.send(JSON.stringify(req));
    await once(browser); // ensure it was forwarded (and thus pending)
    browser.terminate();

    // The agent receives both the EXTENSION_DISCONNECTED response and an ON_PROFILE_CHANGE notif (any order).
    const got = await new Promise<{ err: boolean; status: boolean }>((resolve) => {
      let err = false;
      let status = false;
      agent.on('message', (d) => {
        const m = JSON.parse(d.toString()) as JsonRpcMessage;
        if ('error' in m && (m as JsonRpcErrorResponse).error.code === ErrorCode.EXTENSION_DISCONNECTED) err = true;
        if ('method' in m && (m as { method: string }).method === Notif.ON_PROFILE_CHANGE) status = true;
        if (err && status) resolve({ err, status });
      });
    });
    expect(got.err).toBe(true);
    expect(got.status).toBe(true);
  });

  it('tracks two profiles independently and routes by browserId', async () => {
    server = await startServer(config);
    const b1 = await connectBrowser(server, 'p1', 'One');
    const b2 = await connectBrowser(server, 'p2', 'Two');
    await new Promise((r) => setTimeout(r, 50)); // let both hellos register
    expect(server.hasBrowserConnection()).toBe(true);
    expect(server.router.connectedBrowserIds().sort()).toEqual(['p1', 'p2']);

    const agent = await connectAgent(server, 'secret-token', 'sess-mp');
    const req: JsonRpcRequest = { jsonrpc: '2.0', id: 9, method: Method.GET_TABS, params: { browserId: 'p2' } };
    agent.send(JSON.stringify(req));
    // Only p2 should receive the forwarded request.
    const fwd = await once<JsonRpcRequest>(b2);
    expect(fwd.method).toBe(Method.GET_TABS);
    void b1;
  });

  it('keeps a profile routable after a same-instanceId reconnect (stale close must not deregister)', async () => {
    server = await startServer(config);
    await connectBrowser(server, 'rc', 'RC');
    await new Promise((r) => setTimeout(r, 40));
    const b2 = await connectBrowser(server, 'rc', 'RC'); // same instanceId -> replaces the socket
    await new Promise((r) => setTimeout(r, 80)); // let the stale socket's async close fire
    expect(server.router.connectedBrowserIds()).toEqual(['rc']);
    const agent = await connectAgent(server, 'secret-token', 'sess-rc');
    agent.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: Method.GET_TABS, params: { browserId: 'rc' } }));
    const fwd = await once<JsonRpcRequest>(b2);
    expect(fwd.method).toBe(Method.GET_TABS);
  });

  it('terminates a link that fails to pong within a heartbeat tick', async () => {
    server = await startServer(config, { heartbeatMs: 60 });
    const agent = await connectAgent(server, 'secret-token', 'sess-hb');
    // Suppress the auto-pong so the server sees a dead link.
    agent.pong = (() => {}) as unknown as WebSocket['pong'];
    const closed = await new Promise<boolean>((resolve) => {
      agent.on('close', () => resolve(true));
      setTimeout(() => resolve(false), 1000);
    });
    expect(closed).toBe(true);
  });

  async function ask(ws: WebSocket, method: string, id = 1, params: unknown = {}): Promise<JsonRpcMessage> {
    const reply = new Promise<JsonRpcMessage>((resolve) => {
      const onMessage = (d: unknown): void => {
        const m = JSON.parse(String(d)) as JsonRpcMessage;
        if ('id' in m && m.id === id && !('method' in m)) { ws.off('message', onMessage); resolve(m); }
      };
      ws.on('message', onMessage);
    });
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return reply;
  }
  const result = <R>(m: JsonRpcMessage): R => (m as JsonRpcSuccess<R>).result;

  it('reports its version and logs a refused extension id once, counting attempts', async () => {
    const log = vi.fn();
    server = await startServer(config, { log, version: '1.2.3' });
    const stranger = 'b'.repeat(32);
    for (let i = 0; i < 2; i++) {
      const ws = new WebSocket(url(server), { headers: { Origin: `chrome-extension://${stranger}` } });
      await new Promise((resolve) => ws.once('error', resolve));
    }
    const agent = await connectAgent(server, 'secret-token', 'sess-refused');
    const status = result<BrokerStatusResult>(await ask(agent, Method.GET_PROFILE_STATUS));
    expect(status.brokerVersion).toBe('1.2.3');
    expect(status.refused).toEqual([{ extensionId: stranger, count: 2, lastAt: expect.any(Number) }]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain(stranger);
    const err = (await ask(agent, Method.GET_TABS, 2)) as JsonRpcErrorResponse;
    expect(err.error.message).toMatch(/no browser profile connected.*browser_status/);
  });

  it('does not record web-page origins as refused extensions', async () => {
    server = await startServer(config, { log: () => {} });
    const ws = new WebSocket(url(server), { headers: { Origin: 'http://evil.example' } });
    await new Promise((resolve) => ws.once('error', resolve));
    const agent = await connectAgent(server, 'secret-token', 'sess-web');
    expect(result<BrokerStatusResult>(await ask(agent, Method.GET_PROFILE_STATUS)).refused).toEqual([]);
  });

  it('retires for a newer companion: frees the port at once, then drops everyone and reports it', async () => {
    let retired!: () => void;
    const done = new Promise<void>((r) => { retired = r; });
    server = await startServer(config, { log: () => {}, onRetired: () => retired() });
    const { port } = server;
    const other = await connectAgent(server, 'secret-token', 'sess-other');
    const agent = await connectAgent(server, 'secret-token', 'sess-new');
    const closed = new Promise<number>((r) => agent.once('close', r));
    expect(result(await ask(agent, Method.RETIRE_BROKER))).toEqual({ retiring: true });
    expect(await closed).toBe(1012);
    // The port is free while the other session is still attached and told to retry.
    const next = await startServer({ ...config, port });
    expect(other.readyState).toBe(WebSocket.OPEN);
    const err = (await ask(other, Method.LIST_PROFILES, 5)) as JsonRpcErrorResponse;
    expect(err.error).toMatchObject({ code: ErrorCode.EXTENSION_DISCONNECTED });
    expect(err.error.message).toMatch(/restarting/);
    await done;
    await vi.waitFor(() => expect(other.readyState).toBe(WebSocket.CLOSED));
    server = next;
  });

  it('declines to retire while another session holds a tab or has a request running', async () => {
    const onRetired = vi.fn();
    server = await startServer(config, { log: () => {}, onRetired });
    const browser = await connectBrowser(server);
    const other = await connectAgent(server, 'secret-token', 'sess-busy');
    const agent = await connectAgent(server, 'secret-token', 'sess-new');
    browser.on('message', (d) => {
      const m = JSON.parse(String(d)) as JsonRpcRequest;
      if (m.method === Method.ATTACH) browser.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }));
    });
    const forwarded = once<JsonRpcRequest>(browser);
    other.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: Method.GET_TABS }));
    const pending = await forwarded;
    expect(result(await ask(agent, Method.RETIRE_BROKER))).toMatchObject({ retiring: false });
    browser.send(JSON.stringify({ jsonrpc: '2.0', id: pending.id, result: { tabs: [] } }));
    await ask(other, Method.ATTACH, 2, { tabId: 7 });
    expect(result(await ask(agent, Method.RETIRE_BROKER, 2))).toMatchObject({ retiring: false });
    other.close();
    await vi.waitFor(async () => expect(result(await ask(agent, Method.RETIRE_BROKER, 3))).toEqual({ retiring: true }));
  });
});
